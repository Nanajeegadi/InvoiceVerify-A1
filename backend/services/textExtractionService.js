const fs = require('fs');
const { PDFParse } = require('pdf-parse');
const { createWorker } = require('tesseract.js');

// If a PDF yields fewer than this many non-whitespace characters, treat it as
// likely scanned/image-only and attempt OCR fallback when possible.
const MIN_DIGITAL_PDF_TEXT_LENGTH = 40;
const MAX_OCR_PDF_PAGES = 3;

/**
 * Removes pdf-parse v2 page footer markers (e.g. "-- 1 of 1 --") and collapses
 * excessive blank lines so downstream text sent to Gemini is clean.
 */
function cleanExtractedText(raw = '') {
  return String(raw || '')
    .replace(/--\s*\d+\s+of\s+\d+\s*--/gi, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Maps low-level PDF parsing errors to clear, user-facing diagnostics.
 */
function classifyPdfError(err) {
  const msg = String(err?.message || 'Unknown PDF parsing error');
  const lower = msg.toLowerCase();

  if (lower.includes('password')) {
    return {
      code: 'ENCRYPTED_PDF',
      message: 'PDF is password-protected and cannot be parsed automatically.',
    };
  }
  if (
    lower.includes('invalid pdf') ||
    lower.includes('bad xref') ||
    lower.includes('no pdf header') ||
    lower.includes('formaterror') ||
    lower.includes('invalidpdfexception')
  ) {
    return {
      code: 'INVALID_PDF',
      message: `PDF file appears corrupted or incomplete: ${msg}`,
    };
  }
  return {
    code: 'PDF_PARSE_ERROR',
    message: `PDF text extraction failed: ${msg}`,
  };
}

/**
 * Extracts embedded text from a digital PDF using pdf-parse v2.
 */
async function extractTextFromPdf(filePath) {
  const buffer = fs.readFileSync(filePath);
  if (!buffer.length) {
    const err = new Error('Uploaded PDF file is empty (0 bytes).');
    err.code = 'EMPTY_FILE';
    throw err;
  }

  const parser = new PDFParse({ data: buffer });

  try {
    const result = await parser.getText();
    const rawText = cleanExtractedText(result?.text || '');
    const pageCount =
      typeof result?.total === 'number'
        ? result.total
        : Array.isArray(result?.pages)
          ? result.pages.length
          : null;

    return {
      rawText,
      pageCount,
      parser,
    };
  } catch (err) {
    if (typeof parser.destroy === 'function') {
      await parser.destroy().catch(() => {});
    }
    throw err;
  }
}

/**
 * Runs OCR via Tesseract.js on an image file path or Buffer.
 */
async function runOcrOnImage(imageSource) {
  const worker = await createWorker('eng');
  try {
    const result = await worker.recognize(imageSource);
    const text = cleanExtractedText(result?.data?.text || '');
    const confidence =
      typeof result?.data?.confidence === 'number'
        ? Number((result.data.confidence / 100).toFixed(3))
        : null;
    return { text, confidence };
  } finally {
    await worker.terminate().catch(() => {});
  }
}

/**
 * Extracts raw text from PDF, JPG, JPEG, or PNG invoices.
 *
 * Strategy:
 * - Digital PDFs: extract embedded text via pdf-parse v2.
 * - Scanned/image-only PDFs (minimal embedded text): render up to 3 pages to
 *   PNG via pdf-parse getScreenshot() and run Tesseract OCR fallback.
 * - Images (JPG/JPEG/PNG): run Tesseract OCR directly.
 *
 * Returns structured diagnostics including `warnings` and `error` so failures
 * are visible to clerks instead of silently producing empty text.
 */
async function extractTextFromInvoiceFile(filePath, mimeType) {
  const ocrEnabled =
    String(process.env.ENABLE_OCR_FALLBACK || 'true').toLowerCase() !== 'false';

  const result = {
    method: 'none',
    rawText: '',
    pageCount: null,
    ocrConfidence: null,
    extractedAt: new Date(),
    warnings: [],
    error: null,
  };

  if (!filePath || !fs.existsSync(filePath)) {
    result.error = 'Invoice file could not be found on disk for text extraction.';
    result.warnings.push(result.error);
    return result;
  }

  try {
    if (mimeType === 'application/pdf') {
      let pdfResult;
      try {
        pdfResult = await extractTextFromPdf(filePath);
      } catch (pdfErr) {
        const classified = classifyPdfError(pdfErr);
        result.error = classified.message;
        result.warnings.push(`[${classified.code}] ${classified.message}`);
        return result;
      }

      const { parser } = pdfResult;
      result.pageCount = pdfResult.pageCount;
      result.rawText = pdfResult.rawText;
      result.method = 'pdf-parse';

      const compactLength = pdfResult.rawText.replace(/\s+/g, '').length;

      // Scanned PDF fallback: very little embedded text detected
      if (compactLength < MIN_DIGITAL_PDF_TEXT_LENGTH) {
        if (!ocrEnabled) {
          result.warnings.push(
            'PDF contains minimal embedded text (likely scanned), but OCR fallback is disabled (ENABLE_OCR_FALLBACK=false).'
          );
        } else {
          try {
            if (typeof parser.getScreenshot !== 'function') {
              result.warnings.push(
                'PDF appears scanned, but page rendering is unavailable in this pdf-parse runtime.'
              );
            } else {
              const maxPages = Math.min(pdfResult.pageCount || MAX_OCR_PDF_PAGES, MAX_OCR_PDF_PAGES);
              const pageNumbers = Array.from({ length: maxPages }, (_, i) => i + 1);
              const screenshots = await parser.getScreenshot({
                partial: pageNumbers,
                scale: 1.5,
              });

              const ocrChunks = [];
              const confidences = [];
              for (const page of screenshots?.pages || []) {
                if (page?.data) {
                  const ocr = await runOcrOnImage(Buffer.from(page.data));
                  if (ocr.text) ocrChunks.push(ocr.text);
                  if (typeof ocr.confidence === 'number') {
                    confidences.push(ocr.confidence);
                  }
                }
              }

              if (ocrChunks.length > 0) {
                result.rawText = cleanExtractedText(
                  [pdfResult.rawText, ...ocrChunks].filter(Boolean).join('\n\n')
                );
                result.method = pdfResult.rawText ? 'pdf-parse+ocr' : 'ocr';
                result.ocrConfidence =
                  confidences.length > 0
                    ? Number(
                        (
                          confidences.reduce((sum, c) => sum + c, 0) /
                          confidences.length
                        ).toFixed(3)
                      )
                    : null;
              } else {
                result.warnings.push(
                  'PDF appears scanned and OCR produced no readable text. Gemini multimodal vision may still extract values once configured.'
                );
              }
            }
          } catch (ocrErr) {
            result.warnings.push(
              `[OCR_FALLBACK_FAILED] Scanned PDF OCR fallback failed: ${ocrErr.message}`
            );
          }
        }
      }

      if (typeof parser.destroy === 'function') {
        await parser.destroy().catch(() => {});
      }
      return result;
    }

    // Image invoice (JPEG / PNG)
    if (mimeType === 'image/jpeg' || mimeType === 'image/png') {
      result.pageCount = 1;
      if (!ocrEnabled) {
        result.warnings.push(
          'OCR fallback is disabled (ENABLE_OCR_FALLBACK=false). Configure GEMINI_API_KEY for multimodal extraction or enable OCR.'
        );
        return result;
      }

      const ocr = await runOcrOnImage(filePath);
      result.rawText = ocr.text;
      result.ocrConfidence = ocr.confidence;
      result.method = 'ocr';

      if (!ocr.text) {
        result.warnings.push(
          'OCR completed but detected no readable text. The image may be blank, too blurry, or heavily skewed.'
        );
      } else if (typeof ocr.confidence === 'number' && ocr.confidence < 0.65) {
        result.warnings.push(
          `OCR confidence is low (${Math.round(
            ocr.confidence * 100
          )}%). Please carefully verify extracted fields against the original scan.`
        );
      }
      return result;
    }

    result.error = `Unsupported MIME type for text extraction: ${mimeType}`;
    result.warnings.push(result.error);
    return result;
  } catch (err) {
    result.error = `Text extraction failed: ${err.message}`;
    result.warnings.push(result.error);
    return result;
  }
}

module.exports = {
  extractTextFromInvoiceFile,
  cleanExtractedText,
  classifyPdfError,
  MIN_DIGITAL_PDF_TEXT_LENGTH,
};

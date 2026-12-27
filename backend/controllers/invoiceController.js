const Invoice = require('../models/Invoice');
const { extractTextFromInvoiceFile } = require('../services/textExtractionService');
const { isAiConfigured, getGeminiModel, extractInvoiceWithAI } = require('../services/aiService');
const { validateInvoiceData } = require('../utils/invoiceValidator');
const { detectDuplicates } = require('../utils/duplicateDetector');
const { safeDeleteFile } = require('../middleware/upload');

/**
 * Parses and validates a positive integer invoice ID from route params or JSON body.
 */
function parseInvoiceId(rawId) {
  if (rawId === null || rawId === undefined) return null;
  const str = String(rawId).trim();
  if (!/^\d+$/.test(str)) return null;
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num <= 0) return null;
  return num;
}

/**
 * Deep-compares two values for field-level audit trail change tracking.
 */
function valuesEqual(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Determines the post-processing review status.
 * IMPORTANT: Invoices are NEVER automatically approved based on AI output.
 */
function deriveReviewStatus({ validation, duplicateCheck, aiStatus }) {
  const hasIssues =
    !validation.isValid ||
    validation.hasUncertainFields ||
    duplicateCheck.isDuplicate ||
    duplicateCheck.hasPossibleDuplicates ||
    aiStatus !== 'completed';

  return hasIssues ? 'needs_review' : 'pending_review';
}

/**
 * Executes text extraction -> Gemini AI extraction -> validation -> duplicate check
 * on an existing SQLite invoice record and persists everything atomically.
 */
async function processInvoiceExtraction(invoiceId, actor = 'system') {
  const existing = Invoice.findById(invoiceId);
  const fileInfo = Invoice.getInternalFileInfo(invoiceId);

  if (!existing || !fileInfo) {
    const err = new Error('Invoice not found.');
    err.statusCode = 404;
    err.code = 'INVOICE_NOT_FOUND';
    throw err;
  }

  const auditEntries = [];

  // Step 1: Parse embedded PDF text or run OCR on scanned images/PDFs
  const textResult = await extractTextFromInvoiceFile(
    fileInfo.path,
    fileInfo.mimeType
  );
  const textExtraction = {
    method: textResult.method,
    rawText: textResult.rawText,
    pageCount: textResult.pageCount,
    ocrConfidence: textResult.ocrConfidence,
    extractedAt:
      textResult.extractedAt instanceof Date
        ? textResult.extractedAt.toISOString()
        : new Date().toISOString(),
  };

  const textNote = textResult.error
    ? `Text extraction error (${textResult.error})`
    : `Text extraction completed using method "${textResult.method}" (${textResult.rawText.length} chars).`;

  auditEntries.push({
    action: 'TEXT_EXTRACTED',
    actor: 'system',
    note: textNote,
    metadata: {
      method: textResult.method,
      pageCount: textResult.pageCount,
      ocrConfidence: textResult.ocrConfidence,
      error: textResult.error || null,
      warnings: textResult.warnings,
    },
  });

  // Step 2: Run Gemini AI structured extraction (if configured)
  const hasExistingOriginal = Boolean(
    existing.originalExtracted &&
      (existing.originalExtracted.vendorName ||
        existing.originalExtracted.invoiceNumber ||
        existing.originalExtracted.totalAmount !== null)
  );
  let originalExtracted = existing.originalExtracted || {};
  let aiExtraction = { ...existing.aiExtraction };

  if (!isAiConfigured()) {
    aiExtraction = {
      ...aiExtraction,
      status: 'skipped',
      model: getGeminiModel(),
      extractedAt: new Date().toISOString(),
      errorMessage:
        'GEMINI_API_KEY is not configured in server environment variables (backend/.env locally). Set a valid key, restart the backend, and call POST /api/invoices/extract with { "invoiceId": <id> }.',
    };

    auditEntries.push({
      action: 'AI_EXTRACTION_FAILED',
      actor,
      note: 'Skipped Gemini extraction because GEMINI_API_KEY is not configured.',
    });
  } else {
    try {
      const aiResult = await extractInvoiceWithAI({
        filePath: fileInfo.path,
        mimeType: fileInfo.mimeType,
        rawText: textResult.rawText,
      });

      // Preserve existing originalExtracted snapshot if already populated from an
      // earlier successful extraction; never erase audited AI output silently.
      if (!hasExistingOriginal) {
        originalExtracted = aiResult.extractedData;
      }

      aiExtraction = {
        status: 'completed',
        model: aiResult.model,
        extractedAt:
          aiResult.extractedAt instanceof Date
            ? aiResult.extractedAt.toISOString()
            : new Date().toISOString(),
        fieldConfidence: aiResult.fieldConfidence,
        uncertainFields: aiResult.uncertainFields,
        notes: aiResult.notes,
        errorMessage: null,
      };

      auditEntries.push({
        action: 'AI_EXTRACTED',
        actor,
        note: hasExistingOriginal
          ? `Re-ran Gemini "${aiResult.model}"; preserved existing original AI extraction snapshot.`
          : `Structured fields extracted using Gemini model "${aiResult.model}".`,
        metadata: {
          model: aiResult.model,
          preservedExistingOriginal: hasExistingOriginal,
          uncertainFields: aiResult.uncertainFields,
          lineItemCount: aiResult.extractedData.lineItems.length,
        },
      });
    } catch (aiErr) {
      aiExtraction = {
        ...aiExtraction,
        status: 'failed',
        model: aiErr.model || getGeminiModel(),
        extractedAt: new Date().toISOString(),
        errorMessage: aiErr.message,
      };

      auditEntries.push({
        action: 'AI_EXTRACTION_FAILED',
        actor,
        note: `Gemini extraction failed (${aiErr.code || 'AI_ERROR'}): ${aiErr.message}`,
        metadata: {
          code: aiErr.code || 'AI_EXTRACTION_FAILED',
        },
      });
    }
  }

  // Merge originalExtracted with any existing clerk corrections
  const effectiveData = Invoice.mergeEffectiveData(
    originalExtracted,
    existing.correctedData || {}
  );

  // Step 3: Deterministic calculation & field completeness validation
  const validation = validateInvoiceData(effectiveData, {
    aiUncertainFields: aiExtraction.uncertainFields || [],
    fieldConfidence: aiExtraction.fieldConfidence || {},
  });

  auditEntries.push({
    action: 'VALIDATED',
    actor: 'system',
    note: validation.summary,
    metadata: {
      isValid: validation.isValid,
      missingFields: validation.missingFields,
      calculationErrorCount: validation.calculationErrors.length,
    },
  });

  // Step 4: Duplicate detection against all other SQLite invoice records
  const candidates = Invoice.getDuplicateCandidates(invoiceId);
  const duplicateCheck = detectDuplicates(effectiveData, candidates);

  auditEntries.push({
    action: 'DUPLICATE_CHECKED',
    actor: 'system',
    note:
      duplicateCheck.status === 'clear'
        ? 'No duplicate invoices detected.'
        : `Duplicate check flagged "${duplicateCheck.status}" (${duplicateCheck.matchCount} match(es)).`,
    metadata: {
      status: duplicateCheck.status,
      matchCount: duplicateCheck.matchCount,
    },
  });

  // Step 5: Set status for human review (never auto-approve)
  const status = deriveReviewStatus({
    validation,
    duplicateCheck,
    aiStatus: aiExtraction.status,
  });

  return Invoice.saveProcessingResult(invoiceId, {
    textExtraction,
    originalExtracted,
    effectiveData,
    aiExtraction,
    validation,
    duplicateCheck,
    status,
    auditEntries,
  });
}

/**
 * Collects high-level warning messages for convenient frontend display.
 */
function buildAlertSummary(invoice) {
  const alerts = [];

  // Surface PDF/OCR parsing errors or warnings from latest TEXT_EXTRACTED audit entry
  const textAudit = Array.isArray(invoice.auditTrail)
    ? [...invoice.auditTrail].reverse().find((e) => e.action === 'TEXT_EXTRACTED')
    : null;
  if (textAudit?.metadata?.error) {
    alerts.push({
      type: 'text_extraction_error',
      severity: 'error',
      message: textAudit.metadata.error,
    });
  } else if (
    Array.isArray(textAudit?.metadata?.warnings) &&
    textAudit.metadata.warnings.length > 0
  ) {
    for (const warning of textAudit.metadata.warnings) {
      alerts.push({
        type: 'text_extraction_warning',
        severity: 'warning',
        message: warning,
      });
    }
  }

  if (invoice.aiExtraction?.status === 'pending') {
    alerts.push({
      type: 'ai_extraction_pending',
      severity: 'warning',
      message:
        'AI extraction has not run yet (upload was deferred). Click "Run AI Extraction" to extract invoice fields now.',
    });
  } else if (invoice.aiExtraction?.status === 'skipped') {
    if (isAiConfigured()) {
      alerts.push({
        type: 'ai_extraction_pending',
        severity: 'warning',
        message:
          'This invoice was uploaded before GEMINI_API_KEY was set. Click "Re-run AI Extract" to process it with Gemini now.',
      });
    } else {
      alerts.push({
        type: 'ai_not_configured',
        severity: 'error',
        message: invoice.aiExtraction.errorMessage,
      });
    }
  } else if (invoice.aiExtraction?.status === 'failed') {
    alerts.push({
      type: 'ai_extraction_failed',
      severity: 'error',
      message: `AI extraction failed: ${invoice.aiExtraction.errorMessage}`,
    });
  }

  if (invoice.duplicateCheck?.isDuplicate) {
    alerts.push({
      type: 'exact_duplicate',
      severity: 'error',
      message: `Exact duplicate detected (${invoice.duplicateCheck.matchCount} matching invoice(s)).`,
    });
  } else if (invoice.duplicateCheck?.hasPossibleDuplicates) {
    alerts.push({
      type: 'possible_duplicate',
      severity: 'warning',
      message: `Possible duplicate detected (${invoice.duplicateCheck.matchCount} similar invoice(s)). Verify vendor name and invoice number.`,
    });
  }

  if (invoice.validation?.hasCalculationMismatch) {
    alerts.push({
      type: 'calculation_mismatch',
      severity: 'error',
      message: `${invoice.validation.calculationErrors.length} calculation mismatch(es) found. Review subtotal, tax, line items, and total amount.`,
    });
  }

  if (invoice.validation?.hasMissingFields) {
    alerts.push({
      type: 'missing_fields',
      severity: 'error',
      message: `Missing required field(s): ${invoice.validation.missingFields.join(', ')}.`,
    });
  }

  if (invoice.validation?.hasUncertainFields) {
    alerts.push({
      type: 'uncertain_fields',
      severity: 'warning',
      message: `Uncertain field(s) flagged for review: ${invoice.validation.uncertainFields.join(', ')}.`,
    });
  }

  return alerts;
}

/**
 * Normalizes and validates clerk-submitted numeric/string field edits.
 */
function sanitizeCorrectionPayload(body = {}) {
  const allowedFields = Invoice.DATA_FIELDS;
  const sanitized = {};
  const invalidFields = [];

  for (const field of allowedFields) {
    if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
    const rawVal = body[field];

    if (field === 'lineItems') {
      if (!Array.isArray(rawVal)) {
        invalidFields.push('lineItems must be an array');
        continue;
      }
      sanitized.lineItems = rawVal.map((item) => ({
        description:
          item?.description !== undefined && item?.description !== null
            ? String(item.description).trim() || null
            : null,
        quantity:
          item?.quantity === null || item?.quantity === undefined || item?.quantity === ''
            ? null
            : Number(item.quantity),
        unitPrice:
          item?.unitPrice === null || item?.unitPrice === undefined || item?.unitPrice === ''
            ? null
            : Number(item.unitPrice),
        amount:
          item?.amount === null || item?.amount === undefined || item?.amount === ''
            ? null
            : Number(item.amount),
        confidence:
          item?.confidence === null || item?.confidence === undefined
            ? null
            : Number(item.confidence),
      }));

      const hasNaNLine = sanitized.lineItems.some(
        (li) =>
          (li.quantity !== null && Number.isNaN(li.quantity)) ||
          (li.unitPrice !== null && Number.isNaN(li.unitPrice)) ||
          (li.amount !== null && Number.isNaN(li.amount))
      );
      if (hasNaNLine) {
        invalidFields.push(
          'lineItems quantity, unitPrice, and amount must be valid numbers or null'
        );
      }
      continue;
    }

    if (['subtotal', 'tax', 'totalAmount'].includes(field)) {
      if (rawVal === null || rawVal === '') {
        sanitized[field] = null;
      } else {
        const num = Number(rawVal);
        if (!Number.isFinite(num)) {
          invalidFields.push(`${field} must be a valid number or null`);
        } else {
          sanitized[field] = num;
        }
      }
      continue;
    }

    if (field === 'currency') {
      sanitized.currency =
        rawVal === null || rawVal === undefined
          ? null
          : String(rawVal).trim().toUpperCase() || null;
      continue;
    }

    sanitized[field] =
      rawVal === null || rawVal === undefined
        ? null
        : String(rawVal).trim() || null;
  }

  return { sanitized, invalidFields };
}

/**
 * POST /api/invoices/upload
 * Uploads a supplier invoice (PDF, JPG, JPEG, PNG) and runs the full processing pipeline
 * (unless skipExtraction=true or autoExtract=false is explicitly requested).
 */
async function uploadInvoice(req, res, next) {
  try {
    const uploadedBy =
      (req.body?.uploadedBy && String(req.body.uploadedBy).trim()) ||
      'accounts-clerk';
    const skipExtraction =
      String(req.query?.skipExtraction || '').toLowerCase() === 'true' ||
      String(req.body?.autoExtract || '').toLowerCase() === 'false';

    let invoice = Invoice.createFromUpload({
      originalName: req.file.originalname,
      storedName: req.file.filename,
      filePath: req.file.path,
      mimeType: req.file.normalizedMimeType || req.file.mimetype,
      sizeBytes: req.file.size,
      uploadedBy,
    });

    if (!skipExtraction) {
      invoice = await processInvoiceExtraction(invoice.id, uploadedBy);
    }

    return res.status(201).json({
      success: true,
      message: skipExtraction
        ? 'Invoice uploaded successfully. Call POST /api/invoices/extract to process it.'
        : 'Invoice uploaded and processed. Human verification is required before approval.',
      alerts: buildAlertSummary(invoice),
      data: invoice,
    });
  } catch (err) {
    if (req.file?.path) {
      safeDeleteFile(req.file.path);
    }
    return next(err);
  }
}

/**
 * POST /api/invoices/extract
 * Extracts invoice fields using Gemini AI. Supports two usage patterns:
 *   1. JSON body: { "invoiceId": 1 } to (re-)extract an uploaded invoice.
 *   2. multipart/form-data with "file" or "invoice" to upload and extract in one call.
 */
async function extractInvoice(req, res, next) {
  try {
    const actor =
      (req.body?.requestedBy && String(req.body.requestedBy).trim()) ||
      'accounts-clerk';

    let targetId;

    if (req.file) {
      const created = Invoice.createFromUpload({
        originalName: req.file.originalname,
        storedName: req.file.filename,
        filePath: req.file.path,
        mimeType: req.file.normalizedMimeType || req.file.mimetype,
        sizeBytes: req.file.size,
        uploadedBy: actor,
      });
      targetId = created.id;
    } else if (req.body?.invoiceId !== undefined && req.body?.invoiceId !== '') {
      const parsedId = parseInvoiceId(req.body.invoiceId);
      if (!parsedId) {
        return res.status(400).json({
          success: false,
          error: 'Invalid invoiceId format. Provide a positive integer invoice ID.',
          code: 'INVALID_ID',
        });
      }

      const existing = Invoice.findById(parsedId, {
        includeRawText: false,
        includeHistory: false,
      });
      if (!existing) {
        return res.status(404).json({
          success: false,
          error: 'Invoice not found.',
          code: 'INVOICE_NOT_FOUND',
        });
      }

      if (existing.status === 'approved' || existing.status === 'rejected') {
        return res.status(409).json({
          success: false,
          error: `Cannot re-extract an invoice that has already been ${existing.status}.`,
          code: 'INVOICE_FINALIZED',
        });
      }

      targetId = parsedId;
    } else {
      return res.status(400).json({
        success: false,
        error:
          'Provide either a multipart/form-data invoice file ("file" or "invoice") or a JSON body containing "invoiceId".',
        code: 'MISSING_INPUT',
      });
    }

    const invoice = await processInvoiceExtraction(targetId, actor);

    const lastAiFailAudit = Array.isArray(invoice.auditTrail)
      ? [...invoice.auditTrail].reverse().find((e) => e.action === 'AI_EXTRACTION_FAILED')
      : null;
    const aiErrorCode =
      invoice.aiExtraction.status === 'skipped'
        ? 'AI_NOT_CONFIGURED'
        : lastAiFailAudit?.metadata?.code || 'AI_EXTRACTION_FAILED';

    const statusCodeMap = {
      AI_NOT_CONFIGURED: 503,
      AI_INVALID_KEY: 401,
      AI_RATE_LIMITED: 429,
      AI_MODEL_NOT_FOUND: 400,
      AI_SERVICE_UNAVAILABLE: 503,
      AI_TIMEOUT: 504,
      AI_EXTRACTION_FAILED: 502,
    };

    const statusCode =
      invoice.aiExtraction.status === 'completed'
        ? 200
        : statusCodeMap[aiErrorCode] || 502;

    return res.status(statusCode).json({
      success: invoice.aiExtraction.status === 'completed',
      ...(invoice.aiExtraction.status !== 'completed' ? { code: aiErrorCode } : {}),
      message:
        invoice.aiExtraction.status === 'completed'
          ? 'Invoice data extracted via Gemini AI, validated, and checked for duplicates. Human verification is required before approval.'
          : invoice.aiExtraction.errorMessage || 'AI extraction did not complete.',
      alerts: buildAlertSummary(invoice),
      data: invoice,
    });
  } catch (err) {
    if (req.file?.path) {
      safeDeleteFile(req.file.path);
    }
    return next(err);
  }
}

/**
 * GET /api/invoices
 * Lists invoice history with filtering, search, sorting, and pagination.
 */
async function listInvoices(req, res, next) {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));

    let status = null;
    if (req.query.status) {
      const allowedStatuses = [
        'uploaded',
        'pending_review',
        'needs_review',
        'approved',
        'rejected',
      ];
      if (!allowedStatuses.includes(req.query.status)) {
        return res.status(400).json({
          success: false,
          error: `Invalid status filter. Allowed values: ${allowedStatuses.join(', ')}.`,
          code: 'INVALID_FILTER',
        });
      }
      status = req.query.status;
    }

    let isDuplicate = null;
    if (req.query.isDuplicate === 'true') isDuplicate = true;
    else if (req.query.isDuplicate === 'false') isDuplicate = false;

    const hasWarnings = req.query.hasWarnings === 'true';
    const vendor = req.query.vendor ? String(req.query.vendor).trim() : null;
    const search = req.query.search ? String(req.query.search).trim() : null;
    const sortBy = req.query.sortBy || 'createdAt';
    const sortOrder = req.query.sortOrder || 'desc';

    const result = Invoice.findAll({
      page,
      limit,
      status,
      isDuplicate,
      hasWarnings,
      vendor,
      search,
      sortBy,
      sortOrder,
    });

    return res.status(200).json({
      success: true,
      pagination: {
        page: result.page,
        limit: result.limit,
        total: result.total,
        totalPages: result.totalPages,
      },
      data: result.items.map((inv) => ({
        ...inv,
        alerts: buildAlertSummary(inv),
      })),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/invoices/:id
 * Retrieves a single invoice with full extracted data, corrections, validation,
 * duplicate matches, decision history, and complete audit trail.
 */
async function getInvoiceById(req, res, next) {
  try {
    const id = parseInvoiceId(req.params.id);
    if (!id) {
      return res.status(400).json({
        success: false,
        error: 'Invalid invoice ID format. Expected a positive integer ID.',
        code: 'INVALID_ID',
      });
    }

    const invoice = Invoice.findById(id);
    if (!invoice) {
      return res.status(404).json({
        success: false,
        error: 'Invoice not found.',
        code: 'INVOICE_NOT_FOUND',
      });
    }

    return res.status(200).json({
      success: true,
      alerts: buildAlertSummary(invoice),
      data: invoice,
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * PUT /api/invoices/:id
 * Allows accounts clerks to correct extracted fields without mutating
 * originalExtracted. Automatically re-validates totals and re-checks duplicates.
 */
async function updateInvoice(req, res, next) {
  try {
    const id = parseInvoiceId(req.params.id);
    if (!id) {
      return res.status(400).json({
        success: false,
        error: 'Invalid invoice ID format. Expected a positive integer ID.',
        code: 'INVALID_ID',
      });
    }

    const existing = Invoice.findById(id, {
      includeRawText: false,
      includeHistory: false,
    });
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Invoice not found.',
        code: 'INVOICE_NOT_FOUND',
      });
    }

    if (existing.status === 'approved' || existing.status === 'rejected') {
      return res.status(409).json({
        success: false,
        error: `Cannot modify an invoice that has already been ${existing.status}.`,
        code: 'INVOICE_FINALIZED',
      });
    }

    const updatedBy =
      (req.body?.updatedBy && String(req.body.updatedBy).trim()) || null;
    if (!updatedBy) {
      return res.status(400).json({
        success: false,
        error:
          'Field "updatedBy" (clerk name, email, or staff ID) is required for audit trail accountability.',
        code: 'ACTOR_REQUIRED',
      });
    }

    const { sanitized, invalidFields } = sanitizeCorrectionPayload(req.body);
    if (invalidFields.length > 0) {
      return res.status(400).json({
        success: false,
        error: 'One or more correction fields are invalid.',
        details: invalidFields,
        code: 'INVALID_CORRECTION_DATA',
      });
    }

    const note =
      (req.body?.note && String(req.body.note).trim()) ||
      (req.body?.reason && String(req.body.reason).trim()) ||
      null;
    const markVerified = req.body?.markVerified === true;

    const previousEffective = existing.effectiveData;
    const updatedCorrectedData = { ...(existing.correctedData || {}) };
    const changes = [];

    for (const [field, newValue] of Object.entries(sanitized)) {
      const oldValue = previousEffective[field];
      if (!valuesEqual(oldValue, newValue)) {
        updatedCorrectedData[field] = newValue;
        changes.push({
          field,
          before: oldValue ?? null,
          after: newValue ?? null,
        });
      }
    }

    if (changes.length === 0 && !markVerified) {
      return res.status(400).json({
        success: false,
        error: 'No valid changes or verification confirmation provided.',
        code: 'NO_CHANGES',
      });
    }

    const effectiveData = Invoice.mergeEffectiveData(
      existing.originalExtracted,
      updatedCorrectedData
    );
    const auditEntries = [];
    let validation = existing.validation;
    let duplicateCheck = existing.duplicateCheck;
    let humanVerification = { ...existing.humanVerification };

    if (changes.length > 0) {
      validation = validateInvoiceData(effectiveData, {
        aiUncertainFields: existing.aiExtraction?.uncertainFields || [],
        fieldConfidence: existing.aiExtraction?.fieldConfidence || {},
      });

      const candidates = Invoice.getDuplicateCandidates(id);
      duplicateCheck = detectDuplicates(effectiveData, candidates);

      auditEntries.push({
        action: 'CORRECTED',
        actor: updatedBy,
        note: note || `Corrected ${changes.length} field(s).`,
        changes,
      });

      auditEntries.push({
        action: 'VALIDATED',
        actor: 'system',
        note: `Re-validated after correction: ${validation.summary}`,
      });

      auditEntries.push({
        action: 'DUPLICATE_CHECKED',
        actor: 'system',
        note:
          duplicateCheck.status === 'clear'
            ? 'Re-checked duplicates after correction: clear.'
            : `Re-checked duplicates after correction: "${duplicateCheck.status}" (${duplicateCheck.matchCount} match(es)).`,
      });

      // Reset verification whenever data changes unless explicitly re-confirmed
      if (!markVerified) {
        humanVerification = {
          verified: false,
          verifiedBy: null,
          verifiedAt: null,
          notes: null,
        };
      }
    }

    if (markVerified) {
      humanVerification = {
        verified: true,
        verifiedBy: updatedBy,
        verifiedAt: new Date().toISOString(),
        notes: note || 'Marked as human-verified during clerk review.',
      };
      auditEntries.push({
        action: 'HUMAN_VERIFIED',
        actor: updatedBy,
        note: note || 'Invoice confirmed as verified against original document.',
      });
    }

    const status = deriveReviewStatus({
      validation,
      duplicateCheck,
      aiStatus: existing.aiExtraction?.status,
    });

    const updated = Invoice.applyCorrection(id, {
      correctedData: updatedCorrectedData,
      effectiveData,
      validation,
      duplicateCheck,
      humanVerification,
      status,
      auditEntries,
    });

    return res.status(200).json({
      success: true,
      message:
        changes.length > 0
          ? `Saved ${changes.length} correction(s). Original AI-extracted data has been preserved separately.`
          : 'Invoice marked as human-verified.',
      alerts: buildAlertSummary(updated),
      data: updated,
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/invoices/:id/approve
 * Approves an invoice ONLY after:
 *   1. It is not already approved/rejected.
 *   2. A human reviewer confirms verification (confirmHumanVerification: true or previously verified).
 *   3. All required fields are present and calculation checks pass (no unresolved mismatches).
 *   4. Any duplicate / possible duplicate warning is absent OR explicitly overridden
 *      with acknowledgeDuplicate: true and a mandatory overrideReason (logged permanently).
 */
async function approveInvoice(req, res, next) {
  try {
    const id = parseInvoiceId(req.params.id);
    if (!id) {
      return res.status(400).json({
        success: false,
        error: 'Invalid invoice ID format. Expected a positive integer ID.',
        code: 'INVALID_ID',
      });
    }

    const existing = Invoice.findById(id, {
      includeRawText: false,
      includeHistory: false,
    });
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Invoice not found.',
        code: 'INVOICE_NOT_FOUND',
      });
    }

    if (existing.status === 'approved' || existing.status === 'rejected') {
      return res.status(409).json({
        success: false,
        error: `Invoice has already been ${existing.status}.`,
        code: 'INVOICE_FINALIZED',
      });
    }

    const reviewedBy =
      (req.body?.reviewedBy && String(req.body.reviewedBy).trim()) ||
      (req.body?.approvedBy && String(req.body.approvedBy).trim()) ||
      null;

    if (!reviewedBy) {
      return res.status(400).json({
        success: false,
        error:
          'Field "reviewedBy" (approving officer name, email, or staff ID) is required.',
        code: 'REVIEWER_REQUIRED',
      });
    }

    const confirmHumanVerification =
      req.body?.confirmHumanVerification === true ||
      req.body?.humanVerified === true;

    const isVerified =
      confirmHumanVerification || existing.humanVerification?.verified === true;

    if (!isVerified) {
      return res.status(422).json({
        success: false,
        error:
          'Human verification is required before approval. AI output alone can never approve an invoice. Pass "confirmHumanVerification": true or verify via PUT /api/invoices/:id.',
        code: 'HUMAN_VERIFICATION_REQUIRED',
      });
    }

    // Re-run validation & duplicate detection fresh immediately before approval
    const validation = validateInvoiceData(existing.effectiveData, {
      aiUncertainFields: existing.aiExtraction?.uncertainFields || [],
      fieldConfidence: existing.aiExtraction?.fieldConfidence || {},
    });
    const candidates = Invoice.getDuplicateCandidates(id);
    const duplicateCheck = detectDuplicates(existing.effectiveData, candidates);

    const blockingIssues = [];

    if (!validation.isValid) {
      if (validation.hasMissingFields) {
        blockingIssues.push({
          code: 'MISSING_REQUIRED_FIELDS',
          message: `Missing required fields: ${validation.missingFields.join(', ')}.`,
        });
      }
      if (validation.hasCalculationMismatch) {
        blockingIssues.push({
          code: 'CALCULATION_MISMATCH',
          message: 'Calculation mismatch(es) must be corrected before approval.',
          errors: validation.calculationErrors,
        });
      }
      const invalidDateErr = validation.warnings.find(
        (w) => w.code === 'INVALID_DATE_FORMAT' && w.field === 'invoiceDate'
      );
      if (invalidDateErr) {
        blockingIssues.push({
          code: 'INVALID_INVOICE_DATE',
          message: invalidDateErr.message,
        });
      }
    }

    const hasDupWarning =
      duplicateCheck.isDuplicate || duplicateCheck.hasPossibleDuplicates;
    const acknowledgeDuplicate = req.body?.acknowledgeDuplicate === true;
    const overrideReason =
      (req.body?.overrideReason && String(req.body.overrideReason).trim()) ||
      null;

    if (hasDupWarning && (!acknowledgeDuplicate || !overrideReason)) {
      blockingIssues.push({
        code: duplicateCheck.isDuplicate
          ? 'EXACT_DUPLICATE_BLOCK'
          : 'POSSIBLE_DUPLICATE_BLOCK',
        message:
          'Duplicate warning detected. Resolve the duplicate or explicitly provide "acknowledgeDuplicate": true along with a non-empty "overrideReason" to justify approval.',
        matches: duplicateCheck.matches,
      });
    }

    if (blockingIssues.length > 0) {
      const refreshed = Invoice.updateCheckSnapshots(id, {
        validation,
        duplicateCheck,
        status: 'needs_review',
      });

      return res.status(422).json({
        success: false,
        error: 'Invoice cannot be approved until all required checks pass.',
        code: 'APPROVAL_BLOCKED',
        blockingIssues,
        alerts: buildAlertSummary(refreshed),
      });
    }

    const note =
      (req.body?.note && String(req.body.note).trim()) ||
      (req.body?.reason && String(req.body.reason).trim()) ||
      null;
    const now = new Date().toISOString();
    const auditEntries = [];
    let humanVerification = null;

    if (confirmHumanVerification) {
      humanVerification = {
        verified: true,
        verifiedBy: reviewedBy,
        verifiedAt: now,
        notes: note || 'Verified and approved by officer.',
      };
      auditEntries.push({
        action: 'HUMAN_VERIFIED',
        actor: reviewedBy,
        note: note || 'Human verification confirmed during approval.',
        timestamp: now,
      });
    }

    const decision = {
      status: 'approved',
      decidedBy: reviewedBy,
      decidedAt: now,
      reason: note || 'Verified and approved for payment.',
      duplicateOverride: Boolean(hasDupWarning && acknowledgeDuplicate),
      overrideReason: hasDupWarning && acknowledgeDuplicate ? overrideReason : null,
    };

    auditEntries.push({
      action: 'APPROVED',
      actor: reviewedBy,
      note: decision.duplicateOverride
        ? `Approved with documented duplicate override: ${overrideReason}`
        : decision.reason,
      metadata: {
        duplicateOverride: decision.duplicateOverride,
        overrideReason: decision.overrideReason,
        totalAmount: existing.effectiveData.totalAmount,
        currency: existing.effectiveData.currency,
      },
      timestamp: now,
    });

    const approved = Invoice.recordDecision(id, {
      decision,
      status: 'approved',
      humanVerification,
      validation,
      duplicateCheck,
      snapshotTotalAmount: existing.effectiveData.totalAmount,
      snapshotCurrency: existing.effectiveData.currency,
      auditEntries,
    });

    return res.status(200).json({
      success: true,
      message: 'Invoice approved successfully.',
      alerts: buildAlertSummary(approved),
      data: approved,
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/invoices/:id/reject
 * Rejects an invoice with a mandatory reason logged permanently in both
 * invoice_decisions and invoice_audit_log.
 */
async function rejectInvoice(req, res, next) {
  try {
    const id = parseInvoiceId(req.params.id);
    if (!id) {
      return res.status(400).json({
        success: false,
        error: 'Invalid invoice ID format. Expected a positive integer ID.',
        code: 'INVALID_ID',
      });
    }

    const existing = Invoice.findById(id, {
      includeRawText: false,
      includeHistory: false,
    });
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Invoice not found.',
        code: 'INVOICE_NOT_FOUND',
      });
    }

    if (existing.status === 'approved' || existing.status === 'rejected') {
      return res.status(409).json({
        success: false,
        error: `Invoice has already been ${existing.status}.`,
        code: 'INVOICE_FINALIZED',
      });
    }

    const reason = (req.body?.reason && String(req.body.reason).trim()) || null;
    if (!reason) {
      return res.status(400).json({
        success: false,
        error: 'A rejection "reason" is required.',
        code: 'REASON_REQUIRED',
      });
    }

    const reviewedBy =
      (req.body?.reviewedBy && String(req.body.reviewedBy).trim()) ||
      (req.body?.rejectedBy && String(req.body.rejectedBy).trim()) ||
      null;

    if (!reviewedBy) {
      return res.status(400).json({
        success: false,
        error:
          'Field "reviewedBy" (officer name, email, or staff ID) is required.',
        code: 'REVIEWER_REQUIRED',
      });
    }

    const now = new Date().toISOString();
    const decision = {
      status: 'rejected',
      decidedBy: reviewedBy,
      decidedAt: now,
      reason,
      duplicateOverride: false,
      overrideReason: null,
    };

    const rejected = Invoice.recordDecision(id, {
      decision,
      status: 'rejected',
      snapshotTotalAmount: existing.effectiveData.totalAmount,
      snapshotCurrency: existing.effectiveData.currency,
      auditEntries: [
        {
          action: 'REJECTED',
          actor: reviewedBy,
          note: `Invoice rejected: ${reason}`,
          metadata: { reason },
          timestamp: now,
        },
      ],
    });

    return res.status(200).json({
      success: true,
      message: 'Invoice rejected successfully.',
      data: rejected,
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  uploadInvoice,
  extractInvoice,
  listInvoices,
  getInvoiceById,
  updateInvoice,
  approveInvoice,
  rejectInvoice,
};

const fs = require('fs');
const { GoogleGenAI, Type } = require('@google/genai');

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_FALLBACK_MODELS = [
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
  'gemini-3.5-flash',
];

function normalizeModelName(name) {
  return String(name || '')
    .trim()
    .replace(/^models\//i, '');
}

/**
 * Checks whether a real Gemini API key appears to be configured in process.env.
 */
function isAiConfigured() {
  const key = process.env.GEMINI_API_KEY;
  if (!key || typeof key !== 'string') return false;
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (trimmed === 'your_gemini_api_key_here') return false;
  return true;
}

/**
 * Returns the active Gemini model name from environment variables.
 * Strips an optional leading "models/" prefix for consistency with @google/genai.
 */
function getGeminiModel() {
  const configured = normalizeModelName(process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL);
  return configured || DEFAULT_GEMINI_MODEL;
}

/**
 * Returns the ordered, deduplicated list of candidate Gemini models:
 * primary GEMINI_MODEL first, followed by GEMINI_FALLBACK_MODELS (if set)
 * and built-in verified fallback models for transient 503/404 resilience.
 */
function getCandidateGeminiModels() {
  const primary = getGeminiModel();
  const envFallbacks = (process.env.GEMINI_FALLBACK_MODELS || '')
    .split(',')
    .map(normalizeModelName)
    .filter(Boolean);

  const ordered = [primary, ...envFallbacks, ...DEFAULT_FALLBACK_MODELS];
  return Array.from(new Set(ordered.filter(Boolean)));
}

/**
 * Returns an initialized GoogleGenAI client reading GEMINI_API_KEY from env.
 */
function getGenAIClient() {
  if (!isAiConfigured()) {
    const err = new Error(
      'GEMINI_API_KEY is not configured in server environment variables (backend/.env locally). Set a valid Google AI Studio key and restart the backend.'
    );
    err.code = 'AI_NOT_CONFIGURED';
    err.statusCode = 503;
    throw err;
  }
  return new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY.trim() });
}

/**
 * Extracts a concise human-readable message from an SDK error string (which may be JSON).
 */
function extractReadableApiDetail(safeMsg) {
  try {
    const parsed = JSON.parse(safeMsg);
    if (parsed?.error?.message) {
      return String(parsed.error.message).trim();
    }
  } catch {
    // Plain text message
  }
  return safeMsg;
}

/**
 * Classifies errors from the official @google/genai SDK into meaningful codes
 * and actionable messages without ever leaking API keys.
 */
function classifyAiError(err, model) {
  if (err?.code && String(err.code).startsWith('AI_')) {
    return err;
  }

  const rawMsg = String(err?.message || 'Unknown Gemini API error');
  // Defense-in-depth: scrub the active key if an SDK error ever echoes it
  const activeKey = (process.env.GEMINI_API_KEY || '').trim();
  const safeMsg = activeKey ? rawMsg.split(activeKey).join('[REDACTED]') : rawMsg;
  const detail = extractReadableApiDetail(safeMsg);
  const lower = detail.toLowerCase();
  const status = err?.status || err?.statusCode;

  const wrapped = new Error(detail);
  wrapped.statusCode = 502;

  if (
    status === 401 ||
    status === 403 ||
    lower.includes('api key not valid') ||
    lower.includes('api_key_invalid') ||
    lower.includes('permission denied') ||
    lower.includes('unauthenticated')
  ) {
    wrapped.code = 'AI_INVALID_KEY';
    wrapped.statusCode = 401;
    wrapped.message =
      'Gemini API rejected GEMINI_API_KEY (API_KEY_INVALID). Verify your active Google AI Studio key in server environment variables (backend/.env locally) and restart the backend.';
  } else if (
    status === 429 ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted')
  ) {
    wrapped.code = 'AI_RATE_LIMITED';
    wrapped.statusCode = 429;
    wrapped.message = `Gemini API rate limit or quota exceeded: ${detail}`;
  } else if (
    status === 404 ||
    (lower.includes('model') &&
      (lower.includes('not found') ||
        lower.includes('no longer available') ||
        lower.includes('not supported')))
  ) {
    wrapped.code = 'AI_MODEL_NOT_FOUND';
    wrapped.statusCode = 400;
    const reasonSuffix =
      detail && detail.toLowerCase() !== 'model not found' ? ` (${detail})` : '';
    wrapped.message = `Configured Gemini model "${model}" is unavailable or not found${reasonSuffix}. Update GEMINI_MODEL in server environment variables (backend/.env locally) to a supported model (for example "gemini-3.5-flash-lite").`;
  } else if (
    status === 503 ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded')
  ) {
    wrapped.code = 'AI_SERVICE_UNAVAILABLE';
    wrapped.statusCode = 503;
    wrapped.message = `Gemini model "${model}" is temporarily unavailable (${detail}). Please retry shortly or switch GEMINI_MODEL in server environment variables (backend/.env locally).`;
  } else if (lower.includes('timed out') || lower.includes('timeout')) {
    wrapped.code = 'AI_TIMEOUT';
    wrapped.statusCode = 504;
    wrapped.message =
      'Gemini AI extraction timed out while processing this invoice. Please retry.';
  } else {
    wrapped.code = 'AI_EXTRACTION_FAILED';
    wrapped.message = `Gemini AI extraction failed: ${detail}`;
  }

  return wrapped;
}

/**
 * Structured JSON schema enforcing consistent extraction output from Gemini.
 */
const INVOICE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    vendorName: {
      type: Type.STRING,
      nullable: true,
      description: 'Legal or trading name of the supplier issuing the invoice.',
    },
    vendorAddress: {
      type: Type.STRING,
      nullable: true,
      description: 'Full mailing address of the supplier, single formatted string.',
    },
    invoiceNumber: {
      type: Type.STRING,
      nullable: true,
      description: 'Unique invoice identifier/reference number printed on the invoice.',
    },
    invoiceDate: {
      type: Type.STRING,
      nullable: true,
      description: 'Invoice issue date strictly normalized to YYYY-MM-DD format.',
    },
    dueDate: {
      type: Type.STRING,
      nullable: true,
      description: 'Payment due date strictly normalized to YYYY-MM-DD format.',
    },
    currency: {
      type: Type.STRING,
      nullable: true,
      description: '3-letter ISO 4217 currency code (e.g. GBP, USD, EUR).',
    },
    lineItems: {
      type: Type.ARRAY,
      description: 'All billable line items shown on the invoice.',
      items: {
        type: Type.OBJECT,
        properties: {
          description: { type: Type.STRING, nullable: true },
          quantity: { type: Type.NUMBER, nullable: true },
          unitPrice: { type: Type.NUMBER, nullable: true },
          amount: {
            type: Type.NUMBER,
            nullable: true,
            description: 'Line item extended total as printed on the invoice.',
          },
          confidence: {
            type: Type.NUMBER,
            nullable: true,
            description: 'Confidence score from 0.0 to 1.0 for this line item.',
          },
        },
        required: ['description'],
      },
    },
    subtotal: {
      type: Type.NUMBER,
      nullable: true,
      description: 'Subtotal before tax as printed on the invoice. Do not invent.',
    },
    tax: {
      type: Type.NUMBER,
      nullable: true,
      description: 'Total tax/VAT/GST amount as printed on the invoice. Do not invent.',
    },
    totalAmount: {
      type: Type.NUMBER,
      nullable: true,
      description: 'Grand total payable as printed on the invoice. Do not recalculate.',
    },
    fieldConfidence: {
      type: Type.OBJECT,
      description: 'Estimated extraction confidence (0.0 to 1.0) per top-level field.',
      properties: {
        vendorName: { type: Type.NUMBER, nullable: true },
        vendorAddress: { type: Type.NUMBER, nullable: true },
        invoiceNumber: { type: Type.NUMBER, nullable: true },
        invoiceDate: { type: Type.NUMBER, nullable: true },
        dueDate: { type: Type.NUMBER, nullable: true },
        currency: { type: Type.NUMBER, nullable: true },
        lineItems: { type: Type.NUMBER, nullable: true },
        subtotal: { type: Type.NUMBER, nullable: true },
        tax: { type: Type.NUMBER, nullable: true },
        totalAmount: { type: Type.NUMBER, nullable: true },
      },
    },
    uncertainFields: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description:
        'List of field names that are blurry, ambiguous, partially obscured, or inferred.',
    },
    notes: {
      type: Type.STRING,
      nullable: true,
      description:
        'Brief observations about scan quality, multiple tax rates, PO references, or ambiguities.',
    },
  },
  required: [
    'vendorName',
    'invoiceNumber',
    'invoiceDate',
    'currency',
    'lineItems',
    'totalAmount',
    'uncertainFields',
  ],
};

function toNullableNumber(val) {
  if (val === null || val === undefined || val === '') return null;
  const num = typeof val === 'number' ? val : Number(String(val).replace(/,/g, ''));
  return Number.isFinite(num) ? num : null;
}

function toNullableString(val) {
  if (val === null || val === undefined) return null;
  const str = String(val).trim();
  return str === '' ? null : str;
}

function clampConfidence(val) {
  const num = toNullableNumber(val);
  if (num === null) return null;
  return Math.max(0, Math.min(1, Number(num.toFixed(3))));
}

/**
 * Sanitizes parsed Gemini JSON into the exact structure stored in originalExtracted.
 */
function sanitizeExtractedPayload(raw = {}) {
  const currencyRaw = toNullableString(raw.currency);
  const currency = currencyRaw ? currencyRaw.toUpperCase() : null;

  const lineItems = Array.isArray(raw.lineItems)
    ? raw.lineItems.map((item) => ({
        description: toNullableString(item?.description),
        quantity: toNullableNumber(item?.quantity),
        unitPrice: toNullableNumber(item?.unitPrice),
        amount: toNullableNumber(item?.amount),
        confidence: clampConfidence(item?.confidence),
      }))
    : [];

  const extractedData = {
    vendorName: toNullableString(raw.vendorName),
    vendorAddress: toNullableString(raw.vendorAddress),
    invoiceNumber: toNullableString(raw.invoiceNumber),
    invoiceDate: toNullableString(raw.invoiceDate),
    dueDate: toNullableString(raw.dueDate),
    currency,
    lineItems,
    subtotal: toNullableNumber(raw.subtotal),
    tax: toNullableNumber(raw.tax),
    totalAmount: toNullableNumber(raw.totalAmount),
  };

  const fieldConfidence = {};
  if (raw.fieldConfidence && typeof raw.fieldConfidence === 'object') {
    for (const [k, v] of Object.entries(raw.fieldConfidence)) {
      const clamped = clampConfidence(v);
      if (clamped !== null) {
        fieldConfidence[k] = clamped;
      }
    }
  }

  const uncertainFields = Array.isArray(raw.uncertainFields)
    ? Array.from(
        new Set(
          raw.uncertainFields
            .map((f) => toNullableString(f))
            .filter(Boolean)
        )
      )
    : [];

  return {
    extractedData,
    fieldConfidence,
    uncertainFields,
    notes: toNullableString(raw.notes),
  };
}

/**
 * Builds the Gemini extraction prompt, emphasizing faithful transcription so
 * deterministic accounting checks can detect supplier math mistakes.
 */
function buildExtractionPrompt(rawText = '') {
  const promptParts = [
    'You are an expert invoice extraction assistant for a City Council accounts payable team.',
    'Extract all structured fields from the attached supplier invoice document.',
    '',
    'CRITICAL ACCURACY RULES:',
    '1. Transcribe values EXACTLY as printed on the invoice. NEVER silently recalculate or "fix" subtotal, tax, line item amounts, or totalAmount if the supplier made an arithmetic mistake.',
    '2. If a field is missing, unreadable, or not present on the invoice, return null for that field and list its name in uncertainFields.',
    '3. Normalize dates to YYYY-MM-DD format when unambiguous. If ambiguous (e.g. 03/04/2026 without locale cues), make your best effort AND include that field in uncertainFields with a note.',
    '4. Convert currency symbols (£, $, €) to 3-letter ISO 4217 codes (GBP, USD, EUR) when clear from address/context; otherwise flag currency in uncertainFields.',
    '5. Provide realistic confidence scores (0.0 to 1.0) in fieldConfidence and per line item.',
    '6. Output valid JSON strictly matching the response schema.',
  ];

  if (rawText && rawText.trim().length > 0) {
    const clippedText = rawText.trim().slice(0, 12000);
    promptParts.push(
      '',
      'Supplementary OCR / PDF-parsed text (cross-check against the visual document; prefer the visual document if OCR introduced typos):',
      '---',
      clippedText,
      '---'
    );
  }

  return promptParts.join('\n');
}

/**
 * Uses the official @google/genai SDK to extract structured invoice data from
 * the uploaded document (multimodal inlineData) plus optional OCR/PDF text.
 * Never returns fake or hardcoded data.
 */
async function extractInvoiceWithAI({ filePath, mimeType, rawText = '' }) {
  const model = getGeminiModel();
  const ai = getGenAIClient();

  if (!filePath || !fs.existsSync(filePath)) {
    const err = new Error('Invoice file is missing on disk; cannot run AI extraction.');
    err.code = 'AI_FILE_MISSING';
    err.statusCode = 404;
    throw err;
  }

  const fileBuffer = fs.readFileSync(filePath);
  const base64Data = fileBuffer.toString('base64');
  const promptText = buildExtractionPrompt(rawText);
  const timeoutMs = Number(process.env.GEMINI_TIMEOUT_MS) || 45000;
  const candidateModels = getCandidateGeminiModels();

  let response;
  let usedModel = model;
  let lastError = null;

  for (let i = 0; i < candidateModels.length; i += 1) {
    const currentModel = candidateModels[i];
    try {
      const generatePromise = ai.models.generateContent({
        model: currentModel,
        contents: [
          {
            inlineData: {
              mimeType,
              data: base64Data,
            },
          },
          {
            text: promptText,
          },
        ],
        config: {
          temperature: 0,
          responseMimeType: 'application/json',
          responseJsonSchema: INVOICE_RESPONSE_SCHEMA,
        },
      });

      const timeoutPromise = new Promise((_, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Request timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      });

      response = await Promise.race([generatePromise, timeoutPromise]);
      usedModel = currentModel;
      lastError = null;
      break;
    } catch (err) {
      const classified = classifyAiError(err, currentModel);
      classified.model = currentModel;
      lastError = classified;

      const canFallback =
        (classified.code === 'AI_SERVICE_UNAVAILABLE' ||
          classified.code === 'AI_MODEL_NOT_FOUND') &&
        i < candidateModels.length - 1;

      if (canFallback) {
        if (process.env.NODE_ENV !== 'test') {
          console.warn(
            `[AI] Model "${currentModel}" failed (${classified.code}); retrying with fallback "${candidateModels[i + 1]}".`
          );
        }
        continue;
      }

      throw classified;
    }
  }

  if (!response) {
    throw lastError || new Error('Gemini AI extraction failed without a response.');
  }

  const textOutput = response?.text;
  if (!textOutput) {
    const err = new Error('Gemini returned an empty response for invoice extraction.');
    err.code = 'AI_EMPTY_RESPONSE';
    err.statusCode = 502;
    err.model = usedModel;
    throw err;
  }

  let parsed;
  try {
    parsed = JSON.parse(textOutput);
  } catch (parseErr) {
    const err = new Error(`Gemini returned malformed JSON output: ${parseErr.message}`);
    err.code = 'AI_INVALID_JSON';
    err.statusCode = 502;
    err.model = usedModel;
    throw err;
  }

  const sanitized = sanitizeExtractedPayload(parsed);

  return {
    model: usedModel,
    extractedAt: new Date(),
    ...sanitized,
  };
}

module.exports = {
  isAiConfigured,
  getGeminiModel,
  getCandidateGeminiModels,
  classifyAiError,
  buildExtractionPrompt,
  extractInvoiceWithAI,
  sanitizeExtractedPayload,
  INVOICE_RESPONSE_SCHEMA,
};

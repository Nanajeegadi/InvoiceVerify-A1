const { getDB } = require('../config/db');
const {
  normalizeVendorName,
  normalizeInvoiceNumber,
  canonicalizeInvoiceNumber,
} = require('../utils/duplicateDetector');

const INVOICE_DATA_FIELDS = [
  'vendorName',
  'vendorAddress',
  'invoiceNumber',
  'invoiceDate',
  'dueDate',
  'currency',
  'lineItems',
  'subtotal',
  'tax',
  'totalAmount',
];

function safeJsonParse(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/**
 * Merges clerk corrections onto the preserved original AI extraction.
 * Fields explicitly present in correctedData override originalExtracted.
 */
function mergeEffectiveData(original = {}, corrected = {}) {
  const merged = {};
  for (const field of INVOICE_DATA_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(corrected, field)) {
      merged[field] = corrected[field];
    } else if (original[field] !== undefined) {
      merged[field] = original[field];
    } else {
      merged[field] = field === 'lineItems' ? [] : null;
    }
  }
  return merged;
}

/**
 * Ensures originalExtracted contains all standard invoice keys.
 */
function normalizeExtractedObject(data = {}) {
  const out = {};
  for (const field of INVOICE_DATA_FIELDS) {
    if (field === 'lineItems') {
      out.lineItems = Array.isArray(data?.lineItems) ? data.lineItems : [];
    } else {
      out[field] = data?.[field] !== undefined ? data[field] : null;
    }
  }
  return out;
}

/**
 * Converts a SQLite invoice row (+ optional history rows) into the API JSON shape.
 * Intentionally omits internal disk path (file_path) from serialized output.
 */
function mapRowToInvoice(
  row,
  { auditTrail = null, decisionHistory = null, includeRawText = true } = {}
) {
  if (!row) return null;

  const originalExtracted = normalizeExtractedObject(
    safeJsonParse(row.original_extracted_json, {})
  );
  const correctedData = safeJsonParse(row.corrected_data_json, {});
  const effectiveData = {
    vendorName: row.vendor_name,
    vendorAddress: row.vendor_address,
    invoiceNumber: row.invoice_number,
    invoiceDate: row.invoice_date,
    dueDate: row.due_date,
    currency: row.currency,
    lineItems: safeJsonParse(row.line_items, []),
    subtotal: row.subtotal,
    tax: row.tax,
    totalAmount: row.total_amount,
  };

  const validation = safeJsonParse(row.validation_json, {
    isValid: Boolean(row.validation_is_valid),
    hasMissingFields: Boolean(row.validation_has_missing_fields),
    hasCalculationMismatch: Boolean(row.validation_has_calculation_mismatch),
    hasUncertainFields: Boolean(row.validation_has_uncertain_fields),
    missingFields: [],
    uncertainFields: [],
    calculationErrors: [],
    warnings: [],
    computedLineItemsSum: null,
    checkedAt: null,
    summary: 'Pending extraction and validation.',
  });

  const duplicateCheck = safeJsonParse(row.duplicate_check_json, {
    isDuplicate: Boolean(row.is_duplicate),
    hasPossibleDuplicates: Boolean(row.has_possible_duplicates),
    status: row.duplicate_status || 'unchecked',
    matchCount: 0,
    checkedAt: null,
    matches: [],
  });

  const textExtraction = {
    method: row.text_method || 'none',
    pageCount: row.text_page_count,
    ocrConfidence: row.text_ocr_confidence,
    extractedAt: row.text_extracted_at,
  };
  if (includeRawText) {
    textExtraction.rawText = row.text_raw || '';
  }

  const invoice = {
    id: row.id,
    status: row.status,
    file: {
      originalName: row.file_original_name,
      storedName: row.file_stored_name,
      mimeType: row.file_mime_type,
      sizeBytes: row.file_size_bytes,
      uploadedAt: row.uploaded_at,
      uploadedBy: row.uploaded_by,
    },
    textExtraction,
    originalExtracted,
    correctedData,
    effectiveData,
    normalized: {
      vendorName: row.normalized_vendor_name || '',
      invoiceNumber: row.normalized_invoice_number || '',
      canonicalInvoiceNumber: row.canonical_invoice_number || '',
    },
    aiExtraction: {
      status: row.ai_status || 'pending',
      model: row.ai_model,
      extractedAt: row.ai_extracted_at,
      fieldConfidence: safeJsonParse(row.ai_field_confidence_json, {}),
      uncertainFields: safeJsonParse(row.ai_uncertain_fields_json, []),
      notes: row.ai_notes,
      errorMessage: row.ai_error_message,
    },
    validation,
    duplicateCheck,
    humanVerification: {
      verified: Boolean(row.human_verified),
      verifiedBy: row.human_verified_by,
      verifiedAt: row.human_verified_at,
      notes: row.human_verification_notes,
    },
    decision: {
      status: row.decision_status || 'pending',
      decidedBy: row.decision_by,
      decidedAt: row.decision_at,
      reason: row.decision_reason,
      duplicateOverride: Boolean(row.decision_duplicate_override),
      overrideReason: row.decision_override_reason,
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  if (auditTrail !== null) {
    invoice.auditTrail = auditTrail;
  }
  if (decisionHistory !== null) {
    invoice.decisionHistory = decisionHistory;
  }

  return invoice;
}

function mapAuditRow(row) {
  return {
    id: row.id,
    action: row.action,
    actor: row.actor,
    note: row.note,
    changes: safeJsonParse(row.changes_json, []),
    metadata: row.metadata_json ? safeJsonParse(row.metadata_json, null) : null,
    timestamp: row.created_at,
  };
}

function mapDecisionRow(row) {
  return {
    id: row.id,
    invoiceId: row.invoice_id,
    decision: row.decision,
    decidedBy: row.decided_by,
    reason: row.reason,
    duplicateOverride: Boolean(row.duplicate_override),
    overrideReason: row.override_reason,
    snapshotTotalAmount: row.snapshot_total_amount,
    snapshotCurrency: row.snapshot_currency,
    decidedAt: row.created_at,
  };
}

function insertAuditEntryStmt(db, invoiceId, entry, fallbackTimestamp) {
  db.prepare(
    `INSERT INTO invoice_audit_log
       (invoice_id, action, actor, note, changes_json, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    invoiceId,
    entry.action,
    entry.actor || 'system',
    entry.note || null,
    JSON.stringify(Array.isArray(entry.changes) ? entry.changes : []),
    entry.metadata !== undefined && entry.metadata !== null
      ? JSON.stringify(entry.metadata)
      : null,
    entry.timestamp || fallbackTimestamp || new Date().toISOString()
  );
}

/**
 * Fetches chronological audit trail entries for an invoice.
 */
function getAuditTrail(invoiceId) {
  const db = getDB();
  const rows = db
    .prepare(
      `SELECT id, action, actor, note, changes_json, metadata_json, created_at
       FROM invoice_audit_log
       WHERE invoice_id = ?
       ORDER BY id ASC`
    )
    .all(invoiceId);
  return rows.map(mapAuditRow);
}

/**
 * Fetches approval and rejection history for an invoice.
 */
function getDecisionHistory(invoiceId) {
  const db = getDB();
  const rows = db
    .prepare(
      `SELECT id, invoice_id, decision, decided_by, reason, duplicate_override,
              override_reason, snapshot_total_amount, snapshot_currency, created_at
       FROM invoice_decisions
       WHERE invoice_id = ?
       ORDER BY id ASC`
    )
    .all(invoiceId);
  return rows.map(mapDecisionRow);
}

/**
 * Creates a new invoice record from an uploaded file and writes the UPLOADED audit entry.
 */
function createFromUpload({
  originalName,
  storedName,
  filePath,
  mimeType,
  sizeBytes,
  uploadedBy = 'accounts-clerk',
}) {
  const db = getDB();
  const now = new Date().toISOString();

  const createTx = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO invoices (
           file_original_name, file_stored_name, file_path, file_mime_type,
           file_size_bytes, uploaded_at, uploaded_by, status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'uploaded', ?, ?)`
      )
      .run(
        originalName,
        storedName,
        filePath,
        mimeType,
        sizeBytes,
        now,
        uploadedBy,
        now,
        now
      );

    const invoiceId = Number(info.lastInsertRowid);

    insertAuditEntryStmt(
      db,
      invoiceId,
      {
        action: 'UPLOADED',
        actor: uploadedBy,
        note: `Uploaded invoice file "${originalName}" (${sizeBytes} bytes).`,
      },
      now
    );

    return invoiceId;
  });

  const invoiceId = createTx();
  return findById(invoiceId);
}

/**
 * Retrieves an invoice by numeric primary key ID.
 */
function findById(id, { includeRawText = true, includeHistory = true } = {}) {
  const db = getDB();
  const row = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id);
  if (!row) return null;

  const auditTrail = includeHistory ? getAuditTrail(row.id) : null;
  const decisionHistory = includeHistory ? getDecisionHistory(row.id) : null;

  return mapRowToInvoice(row, {
    auditTrail,
    decisionHistory,
    includeRawText,
  });
}

/**
 * Internal helper returning the stored absolute disk path for extraction/AI processing.
 * Never exposed directly in API responses.
 */
function getInternalFileInfo(id) {
  const db = getDB();
  const row = db
    .prepare(
      'SELECT id, file_path, file_mime_type, file_original_name FROM invoices WHERE id = ?'
    )
    .get(id);
  if (!row) return null;
  return {
    id: row.id,
    path: row.file_path,
    mimeType: row.file_mime_type,
    originalName: row.file_original_name,
  };
}

/**
 * Lists invoices with parameterized SQL filtering, search, sorting, and pagination.
 */
function findAll({
  page = 1,
  limit = 20,
  status = null,
  isDuplicate = null,
  hasWarnings = false,
  vendor = null,
  search = null,
  sortBy = 'createdAt',
  sortOrder = 'desc',
} = {}) {
  const db = getDB();
  const whereClauses = [];
  const params = [];

  if (status) {
    whereClauses.push('status = ?');
    params.push(status);
  }

  if (isDuplicate === true) {
    whereClauses.push('(is_duplicate = 1 OR has_possible_duplicates = 1)');
  } else if (isDuplicate === false) {
    whereClauses.push('(is_duplicate = 0 AND has_possible_duplicates = 0)');
  }

  if (hasWarnings === true) {
    whereClauses.push(
      '(validation_is_valid = 0 OR validation_has_uncertain_fields = 1 OR is_duplicate = 1 OR has_possible_duplicates = 1)'
    );
  }

  if (vendor) {
    whereClauses.push('LOWER(COALESCE(vendor_name, \'\')) LIKE LOWER(?)');
    params.push(`%${vendor}%`);
  }

  if (search) {
    whereClauses.push(
      `(LOWER(COALESCE(vendor_name, '')) LIKE LOWER(?)
        OR LOWER(COALESCE(invoice_number, '')) LIKE LOWER(?)
        OR LOWER(COALESCE(file_original_name, '')) LIKE LOWER(?))`
    );
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern);
  }

  const whereSql =
    whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  // Allowlisted ORDER BY mapping prevents SQL injection
  const sortableColumns = {
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    invoiceDate: 'invoice_date',
    dueDate: 'due_date',
    totalAmount: 'total_amount',
    vendorName: 'vendor_name',
    status: 'status',
  };
  const orderCol = sortableColumns[sortBy] || 'created_at';
  const orderDir = String(sortOrder).toLowerCase() === 'asc' ? 'ASC' : 'DESC';

  const offset = (page - 1) * limit;

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS total FROM invoices ${whereSql}`)
    .get(...params);
  const total = totalRow ? totalRow.total : 0;

  const rows = db
    .prepare(
      `SELECT * FROM invoices
       ${whereSql}
       ORDER BY ${orderCol} ${orderDir}, id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);

  const items = rows.map((row) =>
    mapRowToInvoice(row, {
      includeRawText: false,
      auditTrail: getAuditTrail(row.id),
      decisionHistory: getDecisionHistory(row.id),
    })
  );

  return {
    items,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit) || 1,
  };
}

/**
 * Loads lightweight invoice snapshots (excluding excludeId) for duplicate detection.
 */
function getDuplicateCandidates(excludeId) {
  const db = getDB();
  const rows = db
    .prepare(
      `SELECT id, status, vendor_name, invoice_number, invoice_date,
              total_amount, currency, normalized_vendor_name,
              normalized_invoice_number, canonical_invoice_number
       FROM invoices
       WHERE id != ?`
    )
    .all(excludeId);

  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    vendorName: row.vendor_name,
    invoiceNumber: row.invoice_number,
    invoiceDate: row.invoice_date,
    totalAmount: row.total_amount,
    currency: row.currency,
    normalized: {
      vendorName: row.normalized_vendor_name || '',
      invoiceNumber: row.normalized_invoice_number || '',
      canonicalInvoiceNumber: row.canonical_invoice_number || '',
    },
  }));
}

/**
 * Persists extraction, validation, duplicate check results, and audit entries
 * in a single atomic SQLite transaction. Never overwrites corrected_data_json.
 */
function saveProcessingResult(
  id,
  {
    textExtraction,
    originalExtracted,
    effectiveData,
    aiExtraction,
    validation,
    duplicateCheck,
    status,
    auditEntries = [],
  }
) {
  const db = getDB();
  const now = new Date().toISOString();

  const normalizedVendor = normalizeVendorName(effectiveData.vendorName);
  const normalizedInvoice = normalizeInvoiceNumber(effectiveData.invoiceNumber);
  const canonicalInvoice = canonicalizeInvoiceNumber(effectiveData.invoiceNumber);

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE invoices SET
         vendor_name = ?,
         vendor_address = ?,
         invoice_number = ?,
         invoice_date = ?,
         due_date = ?,
         currency = ?,
         line_items = ?,
         subtotal = ?,
         tax = ?,
         total_amount = ?,
         normalized_vendor_name = ?,
         normalized_invoice_number = ?,
         canonical_invoice_number = ?,
         original_extracted_json = ?,
         text_method = ?,
         text_raw = ?,
         text_page_count = ?,
         text_ocr_confidence = ?,
         text_extracted_at = ?,
         ai_status = ?,
         ai_model = ?,
         ai_extracted_at = ?,
         ai_field_confidence_json = ?,
         ai_uncertain_fields_json = ?,
         ai_notes = ?,
         ai_error_message = ?,
         validation_is_valid = ?,
         validation_has_missing_fields = ?,
         validation_has_calculation_mismatch = ?,
         validation_has_uncertain_fields = ?,
         validation_json = ?,
         is_duplicate = ?,
         has_possible_duplicates = ?,
         duplicate_status = ?,
         duplicate_check_json = ?,
         human_verified = 0,
         human_verified_by = NULL,
         human_verified_at = NULL,
         human_verification_notes = NULL,
         status = ?,
         updated_at = ?
       WHERE id = ?`
    ).run(
      effectiveData.vendorName ?? null,
      effectiveData.vendorAddress ?? null,
      effectiveData.invoiceNumber ?? null,
      effectiveData.invoiceDate ?? null,
      effectiveData.dueDate ?? null,
      effectiveData.currency ?? null,
      JSON.stringify(Array.isArray(effectiveData.lineItems) ? effectiveData.lineItems : []),
      effectiveData.subtotal ?? null,
      effectiveData.tax ?? null,
      effectiveData.totalAmount ?? null,
      normalizedVendor,
      normalizedInvoice,
      canonicalInvoice,
      JSON.stringify(normalizeExtractedObject(originalExtracted)),
      textExtraction.method || 'none',
      textExtraction.rawText || '',
      textExtraction.pageCount ?? null,
      textExtraction.ocrConfidence ?? null,
      textExtraction.extractedAt instanceof Date
        ? textExtraction.extractedAt.toISOString()
        : textExtraction.extractedAt || null,
      aiExtraction.status || 'pending',
      aiExtraction.model || null,
      aiExtraction.extractedAt instanceof Date
        ? aiExtraction.extractedAt.toISOString()
        : aiExtraction.extractedAt || null,
      JSON.stringify(aiExtraction.fieldConfidence || {}),
      JSON.stringify(aiExtraction.uncertainFields || []),
      aiExtraction.notes || null,
      aiExtraction.errorMessage || null,
      validation.isValid ? 1 : 0,
      validation.hasMissingFields ? 1 : 0,
      validation.hasCalculationMismatch ? 1 : 0,
      validation.hasUncertainFields ? 1 : 0,
      JSON.stringify(validation),
      duplicateCheck.isDuplicate ? 1 : 0,
      duplicateCheck.hasPossibleDuplicates ? 1 : 0,
      duplicateCheck.status || 'unchecked',
      JSON.stringify(duplicateCheck),
      status,
      now,
      id
    );

    for (const entry of auditEntries) {
      insertAuditEntryStmt(db, id, entry, now);
    }
  });

  tx();
  return findById(id);
}

/**
 * Saves clerk corrections into corrected_data_json and updates effective columns
 * WITHOUT modifying original_extracted_json.
 */
function applyCorrection(
  id,
  {
    correctedData,
    effectiveData,
    validation,
    duplicateCheck,
    humanVerification,
    status,
    auditEntries = [],
  }
) {
  const db = getDB();
  const now = new Date().toISOString();

  const normalizedVendor = normalizeVendorName(effectiveData.vendorName);
  const normalizedInvoice = normalizeInvoiceNumber(effectiveData.invoiceNumber);
  const canonicalInvoice = canonicalizeInvoiceNumber(effectiveData.invoiceNumber);

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE invoices SET
         vendor_name = ?,
         vendor_address = ?,
         invoice_number = ?,
         invoice_date = ?,
         due_date = ?,
         currency = ?,
         line_items = ?,
         subtotal = ?,
         tax = ?,
         total_amount = ?,
         normalized_vendor_name = ?,
         normalized_invoice_number = ?,
         canonical_invoice_number = ?,
         corrected_data_json = ?,
         validation_is_valid = ?,
         validation_has_missing_fields = ?,
         validation_has_calculation_mismatch = ?,
         validation_has_uncertain_fields = ?,
         validation_json = ?,
         is_duplicate = ?,
         has_possible_duplicates = ?,
         duplicate_status = ?,
         duplicate_check_json = ?,
         human_verified = ?,
         human_verified_by = ?,
         human_verified_at = ?,
         human_verification_notes = ?,
         status = ?,
         updated_at = ?
       WHERE id = ?`
    ).run(
      effectiveData.vendorName ?? null,
      effectiveData.vendorAddress ?? null,
      effectiveData.invoiceNumber ?? null,
      effectiveData.invoiceDate ?? null,
      effectiveData.dueDate ?? null,
      effectiveData.currency ?? null,
      JSON.stringify(Array.isArray(effectiveData.lineItems) ? effectiveData.lineItems : []),
      effectiveData.subtotal ?? null,
      effectiveData.tax ?? null,
      effectiveData.totalAmount ?? null,
      normalizedVendor,
      normalizedInvoice,
      canonicalInvoice,
      JSON.stringify(correctedData || {}),
      validation.isValid ? 1 : 0,
      validation.hasMissingFields ? 1 : 0,
      validation.hasCalculationMismatch ? 1 : 0,
      validation.hasUncertainFields ? 1 : 0,
      JSON.stringify(validation),
      duplicateCheck.isDuplicate ? 1 : 0,
      duplicateCheck.hasPossibleDuplicates ? 1 : 0,
      duplicateCheck.status || 'unchecked',
      JSON.stringify(duplicateCheck),
      humanVerification.verified ? 1 : 0,
      humanVerification.verifiedBy || null,
      humanVerification.verifiedAt || null,
      humanVerification.notes || null,
      status,
      now,
      id
    );

    for (const entry of auditEntries) {
      insertAuditEntryStmt(db, id, entry, now);
    }
  });

  tx();
  return findById(id);
}

/**
 * Refreshes validation and duplicate snapshots (e.g. when approval is blocked).
 */
function updateCheckSnapshots(id, { validation, duplicateCheck, status }) {
  const db = getDB();
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE invoices SET
       validation_is_valid = ?,
       validation_has_missing_fields = ?,
       validation_has_calculation_mismatch = ?,
       validation_has_uncertain_fields = ?,
       validation_json = ?,
       is_duplicate = ?,
       has_possible_duplicates = ?,
       duplicate_status = ?,
       duplicate_check_json = ?,
       status = ?,
       updated_at = ?
     WHERE id = ?`
  ).run(
    validation.isValid ? 1 : 0,
    validation.hasMissingFields ? 1 : 0,
    validation.hasCalculationMismatch ? 1 : 0,
    validation.hasUncertainFields ? 1 : 0,
    JSON.stringify(validation),
    duplicateCheck.isDuplicate ? 1 : 0,
    duplicateCheck.hasPossibleDuplicates ? 1 : 0,
    duplicateCheck.status || 'unchecked',
    JSON.stringify(duplicateCheck),
    status,
    now,
    id
  );

  return findById(id);
}

/**
 * Records an approval or rejection decision atomically:
 *   1. Updates the invoice status and latest decision columns
 *   2. Appends a row to the invoice_decisions history table
 *   3. Appends entries to invoice_audit_log
 */
function recordDecision(
  id,
  {
    decision,
    status,
    humanVerification = null,
    validation = null,
    duplicateCheck = null,
    snapshotTotalAmount = null,
    snapshotCurrency = null,
    auditEntries = [],
  }
) {
  const db = getDB();
  const now = decision.decidedAt || new Date().toISOString();

  const tx = db.transaction(() => {
    const sets = [
      'status = ?',
      'decision_status = ?',
      'decision_by = ?',
      'decision_at = ?',
      'decision_reason = ?',
      'decision_duplicate_override = ?',
      'decision_override_reason = ?',
      'updated_at = ?',
    ];
    const params = [
      status,
      decision.status,
      decision.decidedBy,
      now,
      decision.reason || null,
      decision.duplicateOverride ? 1 : 0,
      decision.overrideReason || null,
      now,
    ];

    if (humanVerification) {
      sets.push(
        'human_verified = ?',
        'human_verified_by = ?',
        'human_verified_at = ?',
        'human_verification_notes = ?'
      );
      params.push(
        humanVerification.verified ? 1 : 0,
        humanVerification.verifiedBy || null,
        humanVerification.verifiedAt || null,
        humanVerification.notes || null
      );
    }

    if (validation) {
      sets.push(
        'validation_is_valid = ?',
        'validation_has_missing_fields = ?',
        'validation_has_calculation_mismatch = ?',
        'validation_has_uncertain_fields = ?',
        'validation_json = ?'
      );
      params.push(
        validation.isValid ? 1 : 0,
        validation.hasMissingFields ? 1 : 0,
        validation.hasCalculationMismatch ? 1 : 0,
        validation.hasUncertainFields ? 1 : 0,
        JSON.stringify(validation)
      );
    }

    if (duplicateCheck) {
      sets.push(
        'is_duplicate = ?',
        'has_possible_duplicates = ?',
        'duplicate_status = ?',
        'duplicate_check_json = ?'
      );
      params.push(
        duplicateCheck.isDuplicate ? 1 : 0,
        duplicateCheck.hasPossibleDuplicates ? 1 : 0,
        duplicateCheck.status || 'unchecked',
        JSON.stringify(duplicateCheck)
      );
    }

    params.push(id);
    db.prepare(`UPDATE invoices SET ${sets.join(', ')} WHERE id = ?`).run(
      ...params
    );

    db.prepare(
      `INSERT INTO invoice_decisions (
         invoice_id, decision, decided_by, reason, duplicate_override,
         override_reason, snapshot_total_amount, snapshot_currency, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      decision.status,
      decision.decidedBy,
      decision.reason || null,
      decision.duplicateOverride ? 1 : 0,
      decision.overrideReason || null,
      snapshotTotalAmount,
      snapshotCurrency,
      now
    );

    for (const entry of auditEntries) {
      insertAuditEntryStmt(db, id, entry, now);
    }
  });

  tx();
  return findById(id);
}

/**
 * Deletes an invoice by ID (cascades to invoice_audit_log and invoice_decisions).
 */
function deleteById(id) {
  const db = getDB();
  const info = db.prepare('DELETE FROM invoices WHERE id = ?').run(id);
  return info.changes > 0;
}

module.exports = {
  DATA_FIELDS: INVOICE_DATA_FIELDS,
  mergeEffectiveData,
  normalizeExtractedObject,
  createFromUpload,
  findById,
  getInternalFileInfo,
  findAll,
  getDuplicateCandidates,
  getAuditTrail,
  getDecisionHistory,
  saveProcessingResult,
  applyCorrection,
  updateCheckSnapshots,
  recordDecision,
  deleteById,
};

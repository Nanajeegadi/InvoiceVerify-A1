const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

let dbInstance = null;
let activeDbPath = null;

/**
 * Resolves the configured SQLite database file path.
 * Supports ":memory:" for isolated automated testing.
 */
function resolveDbPath(customPath) {
  const configured =
    customPath || process.env.SQLITE_DB_PATH || path.join('data', 'invoices.db');

  if (configured === ':memory:') {
    return ':memory:';
  }

  return path.isAbsolute(configured)
    ? configured
    : path.resolve(__dirname, '..', configured);
}

/**
 * Creates all required SQLite tables and indexes if they do not already exist.
 *
 * Tables:
 *   - invoices: Core invoice record, effective fields, normalized duplicate keys,
 *     separate original_extracted_json vs corrected_data_json, validation & duplicate snapshots.
 *   - invoice_audit_log: Append-only event log (upload, extract, correct, verify, decision).
 *   - invoice_decisions: Dedicated approval and rejection history table.
 */
function initializeSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,

      -- Source file metadata
      file_original_name TEXT NOT NULL,
      file_stored_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      file_mime_type TEXT NOT NULL,
      file_size_bytes INTEGER NOT NULL,
      uploaded_at TEXT NOT NULL,
      uploaded_by TEXT NOT NULL DEFAULT 'accounts-clerk',

      -- Core effective invoice columns (original overlaid with clerk corrections)
      vendor_name TEXT,
      vendor_address TEXT,
      invoice_number TEXT,
      invoice_date TEXT,
      due_date TEXT,
      currency TEXT,
      line_items TEXT NOT NULL DEFAULT '[]',
      subtotal REAL,
      tax REAL,
      total_amount REAL,

      -- Normalized keys for fast exact & fuzzy duplicate detection
      normalized_vendor_name TEXT NOT NULL DEFAULT '',
      normalized_invoice_number TEXT NOT NULL DEFAULT '',
      canonical_invoice_number TEXT NOT NULL DEFAULT '',

      -- Separate snapshots: original AI extraction is preserved separately from corrections
      original_extracted_json TEXT NOT NULL DEFAULT '{}',
      corrected_data_json TEXT NOT NULL DEFAULT '{}',

      -- Text extraction / OCR metadata
      text_method TEXT NOT NULL DEFAULT 'none',
      text_raw TEXT NOT NULL DEFAULT '',
      text_page_count INTEGER,
      text_ocr_confidence REAL,
      text_extracted_at TEXT,

      -- Gemini AI extraction metadata
      ai_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (ai_status IN ('pending', 'completed', 'failed', 'skipped')),
      ai_model TEXT,
      ai_extracted_at TEXT,
      ai_field_confidence_json TEXT NOT NULL DEFAULT '{}',
      ai_uncertain_fields_json TEXT NOT NULL DEFAULT '[]',
      ai_notes TEXT,
      ai_error_message TEXT,

      -- Deterministic validation snapshot
      validation_is_valid INTEGER NOT NULL DEFAULT 0,
      validation_has_missing_fields INTEGER NOT NULL DEFAULT 0,
      validation_has_calculation_mismatch INTEGER NOT NULL DEFAULT 0,
      validation_has_uncertain_fields INTEGER NOT NULL DEFAULT 0,
      validation_json TEXT NOT NULL DEFAULT '{}',

      -- Duplicate check snapshot
      is_duplicate INTEGER NOT NULL DEFAULT 0,
      has_possible_duplicates INTEGER NOT NULL DEFAULT 0,
      duplicate_status TEXT NOT NULL DEFAULT 'unchecked'
        CHECK (duplicate_status IN ('unchecked', 'clear', 'possible_duplicate', 'exact_duplicate')),
      duplicate_check_json TEXT NOT NULL DEFAULT '{}',

      -- Human verification tracking (required before approval)
      human_verified INTEGER NOT NULL DEFAULT 0,
      human_verified_by TEXT,
      human_verified_at TEXT,
      human_verification_notes TEXT,

      -- Latest approval / rejection decision summary
      decision_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (decision_status IN ('pending', 'approved', 'rejected')),
      decision_by TEXT,
      decision_at TEXT,
      decision_reason TEXT,
      decision_duplicate_override INTEGER NOT NULL DEFAULT 0,
      decision_override_reason TEXT,

      -- Workflow status (never auto-approved from AI output)
      status TEXT NOT NULL DEFAULT 'uploaded'
        CHECK (status IN ('uploaded', 'pending_review', 'needs_review', 'approved', 'rejected')),

      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invoice_audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      action TEXT NOT NULL CHECK (action IN (
        'UPLOADED',
        'TEXT_EXTRACTED',
        'AI_EXTRACTED',
        'AI_EXTRACTION_FAILED',
        'VALIDATED',
        'DUPLICATE_CHECKED',
        'CORRECTED',
        'HUMAN_VERIFIED',
        'APPROVED',
        'REJECTED'
      )),
      actor TEXT NOT NULL DEFAULT 'system',
      note TEXT,
      changes_json TEXT NOT NULL DEFAULT '[]',
      metadata_json TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS invoice_decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
      decided_by TEXT NOT NULL,
      reason TEXT,
      duplicate_override INTEGER NOT NULL DEFAULT 0,
      override_reason TEXT,
      snapshot_total_amount REAL,
      snapshot_currency TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_invoices_normalized_pair
      ON invoices(normalized_vendor_name, normalized_invoice_number);

    CREATE INDEX IF NOT EXISTS idx_invoices_canonical_inv
      ON invoices(canonical_invoice_number);

    CREATE INDEX IF NOT EXISTS idx_invoices_status
      ON invoices(status);

    CREATE INDEX IF NOT EXISTS idx_invoices_created_at
      ON invoices(created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_audit_invoice_id
      ON invoice_audit_log(invoice_id, id);

    CREATE INDEX IF NOT EXISTS idx_decisions_invoice_id
      ON invoice_decisions(invoice_id, id);
  `);
}

/**
 * Opens (or returns the existing) SQLite database connection via better-sqlite3,
 * configures durability pragmas, and ensures the schema is initialized.
 */
function connectDB(customPath) {
  const targetPath = resolveDbPath(customPath);

  if (dbInstance && dbInstance.open && activeDbPath === targetPath) {
    return dbInstance;
  }

  if (dbInstance && dbInstance.open) {
    dbInstance.close();
  }

  if (targetPath !== ':memory:') {
    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new Database(targetPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  initializeSchema(db);

  dbInstance = db;
  activeDbPath = targetPath;

  if (process.env.NODE_ENV !== 'test') {
    const displayPath = targetPath === ':memory:' ? ':memory:' : path.basename(targetPath);
    console.log(`[SQLite] Connected successfully (${displayPath})`);
  }

  return dbInstance;
}

/**
 * Returns the active SQLite database instance, throwing a clear error if not initialized.
 */
function getDB() {
  if (!dbInstance || !dbInstance.open) {
    return connectDB();
  }
  return dbInstance;
}

/**
 * Closes the active SQLite connection cleanly.
 */
function disconnectDB() {
  if (dbInstance && dbInstance.open) {
    dbInstance.close();
  }
  dbInstance = null;
  activeDbPath = null;
}

/**
 * Returns current SQLite database health metadata for GET /api/health.
 */
function getDBStatus() {
  const connected = Boolean(dbInstance && dbInstance.open);
  let invoiceCount = null;

  if (connected) {
    try {
      const row = dbInstance.prepare('SELECT COUNT(*) AS count FROM invoices').get();
      invoiceCount = row ? row.count : 0;
    } catch {
      invoiceCount = null;
    }
  }

  return {
    engine: 'SQLite (better-sqlite3)',
    state: connected ? 'connected' : 'disconnected',
    connected,
    databaseFile:
      connected && activeDbPath
        ? activeDbPath === ':memory:'
          ? ':memory:'
          : path.basename(activeDbPath)
        : null,
    invoiceCount,
  };
}

module.exports = {
  connectDB,
  getDB,
  disconnectDB,
  getDBStatus,
  resolveDbPath,
};

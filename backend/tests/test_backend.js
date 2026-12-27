/**
 * Automated Backend Verification Script (SQLite + Express API + Business Logic)
 *
 * Uses an isolated in-memory SQLite database (:memory:) so running tests never
 * modifies real application data in data/invoices.db.
 *
 * Run with: npm test
 */

process.env.NODE_ENV = 'test';
process.env.SQLITE_DB_PATH = ':memory:';
process.env.GEMINI_API_KEY = '';
process.env.ENABLE_OCR_FALLBACK = 'false';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');

const { connectDB, disconnectDB, getDB } = require('./../config/db');
const Invoice = require('../models/Invoice');
const { validateInvoiceData } = require('../utils/invoiceValidator');
const {
  normalizeVendorName,
  normalizeInvoiceNumber,
  canonicalizeInvoiceNumber,
  detectDuplicates,
} = require('../utils/duplicateDetector');
const { sanitizeExtractedPayload, classifyAiError, buildExtractionPrompt } = require('../services/aiService');
const { extractTextFromInvoiceFile } = require('../services/textExtractionService');
const { app } = require('../server');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  PASS  ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.stack || err.message}`);
    failed += 1;
  }
}

function httpRequest({ port, method, path: reqPath, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: reqPath, method, headers },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(raw);
          } catch {
            // Non-JSON response
          }
          resolve({ status: res.statusCode, headers: res.headers, raw, json });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function jsonRequest(port, method, reqPath, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  return httpRequest({
    port,
    method,
    path: reqPath,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': body.length,
    },
    body,
  });
}

function buildMultipartBody({ fieldName = 'file', filename, mimeType, content }) {
  const boundary = '----InvoiceTestBoundary7MA4YWxkTrZu0gW';
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n`
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat([head, Buffer.from(content), tail]),
  };
}

function cleanupUploadedTestFiles() {
  const uploadsDir = path.resolve(__dirname, '..', 'uploads');
  if (!fs.existsSync(uploadsDir)) return;
  for (const name of fs.readdirSync(uploadsDir)) {
    if (name !== '.gitkeep') {
      fs.unlinkSync(path.join(uploadsDir, name));
    }
  }
}

async function runTests() {
  console.log('\n=== 1. Invoice Validator Tests ===');

  await test('accepts mathematically accurate invoice with all required fields', () => {
    const res = validateInvoiceData({
      vendorName: 'Acme Supplies Ltd',
      vendorAddress: '10 High St, Bristol',
      invoiceNumber: 'INV-2026-001',
      invoiceDate: '2026-12-01',
      dueDate: '2026-12-31',
      currency: 'GBP',
      lineItems: [
        { description: 'Cones', quantity: 5, unitPrice: 20, amount: 100 },
        { description: 'Tape', quantity: 2, unitPrice: 12.5, amount: 25 },
      ],
      subtotal: 125,
      tax: 25,
      totalAmount: 150,
    });
    assert.strictEqual(res.isValid, true);
    assert.strictEqual(res.hasCalculationMismatch, false);
    assert.strictEqual(res.hasMissingFields, false);
    assert.strictEqual(res.computedLineItemsSum, 125);
  });

  await test('detects grand total mismatch (subtotal + tax != totalAmount)', () => {
    const res = validateInvoiceData({
      vendorName: 'Acme Supplies Ltd',
      invoiceNumber: 'INV-2026-002',
      invoiceDate: '2026-12-01',
      currency: 'GBP',
      lineItems: [{ description: 'Item A', quantity: 2, unitPrice: 50, amount: 100 }],
      subtotal: 100,
      tax: 20,
      totalAmount: 130,
    });
    assert.strictEqual(res.isValid, false);
    assert.strictEqual(res.hasCalculationMismatch, true);
    assert.ok(res.calculationErrors.some((e) => e.code === 'TOTAL_MISMATCH'));
  });

  await test('detects subtotal and line-item arithmetic mismatches', () => {
    const res = validateInvoiceData({
      vendorName: 'City Paving Co',
      invoiceNumber: 'INV-2026-003',
      invoiceDate: '2026-12-01',
      currency: 'GBP',
      lineItems: [{ description: 'Asphalt', quantity: 3, unitPrice: 40, amount: 100 }],
      subtotal: 110,
      tax: 22,
      totalAmount: 132,
    });
    assert.strictEqual(res.isValid, false);
    assert.ok(res.calculationErrors.some((e) => e.code === 'LINE_ITEM_MATH_MISMATCH'));
    assert.ok(res.calculationErrors.some((e) => e.code === 'SUBTOTAL_MISMATCH'));
  });

  await test('flags missing required fields, invalid date order, and low confidence', () => {
    const res = validateInvoiceData(
      {
        vendorName: 'Test Vendor',
        invoiceDate: '2026-12-20',
        dueDate: '2026-12-10',
        currency: 'GBP',
        totalAmount: 50,
      },
      {
        aiUncertainFields: ['vendorName'],
        fieldConfidence: { totalAmount: 0.55 },
      }
    );
    assert.strictEqual(res.isValid, false);
    assert.ok(res.missingFields.includes('invoiceNumber'));
    assert.ok(res.uncertainFields.includes('vendorName'));
    assert.ok(res.uncertainFields.includes('totalAmount'));
    assert.ok(res.warnings.some((w) => w.code === 'DUE_DATE_BEFORE_INVOICE_DATE'));
  });

  console.log('\n=== 2. Duplicate Detector Tests ===');

  await test('normalizes vendor names stripping punctuation & legal suffixes', () => {
    assert.strictEqual(normalizeVendorName('Acme Supplies, Ltd.'), 'acme supplies');
    assert.strictEqual(normalizeVendorName('The Acme Supplies Limited'), 'acme supplies');
    assert.strictEqual(normalizeInvoiceNumber('INV-2026/0042'), 'INV20260042');
    assert.strictEqual(canonicalizeInvoiceNumber('INV-2026-0042'), 'INV202642');
  });

  await test('detects exact duplicate across different formatting & legal suffixes', () => {
    const existing = [
      {
        id: 1,
        status: 'approved',
        vendorName: 'Acme Supplies Limited',
        invoiceNumber: 'INV-2026-0042',
        invoiceDate: '2026-12-01',
        totalAmount: 240,
        currency: 'GBP',
      },
    ];
    const res = detectDuplicates(
      {
        vendorName: 'ACME Supplies, Ltd.',
        invoiceNumber: 'INV 2026 / 42',
        invoiceDate: '2026-12-01',
        totalAmount: 240,
      },
      existing
    );
    assert.strictEqual(res.isDuplicate, true);
    assert.strictEqual(res.status, 'exact_duplicate');
    assert.strictEqual(res.matches[0].invoiceId, 1);
  });

  await test('flags possible duplicate when vendor name has minor spelling differences', () => {
    const existing = [
      {
        id: 2,
        status: 'pending_review',
        vendorName: 'Bristol Water Utilities Ltd',
        invoiceNumber: 'BW-9901',
        invoiceDate: '2026-11-15',
        totalAmount: 850.5,
        currency: 'GBP',
      },
    ];
    const res = detectDuplicates(
      {
        vendorName: 'Bristol Watr Utilites Limited',
        invoiceNumber: 'BW-9901',
        invoiceDate: '2026-11-15',
        totalAmount: 850.5,
      },
      existing
    );
    assert.strictEqual(res.isDuplicate, false);
    assert.strictEqual(res.hasPossibleDuplicates, true);
    assert.strictEqual(res.status, 'possible_duplicate');
  });

  await test('flags OCR-confusable invoice number typo as possible duplicate', () => {
    const existing = [
      {
        id: 4,
        status: 'pending_review',
        vendorName: 'Metro Lighting Corp',
        invoiceNumber: 'INV-2026-0001',
        invoiceDate: '2026-12-01',
        totalAmount: 600,
      },
    ];
    const res = detectDuplicates(
      {
        vendorName: 'Metro Lighting Corporation',
        invoiceNumber: 'INV-2026-00O1',
        invoiceDate: '2026-12-02',
        totalAmount: 605,
      },
      existing
    );
    assert.strictEqual(res.hasPossibleDuplicates, true);
    assert.strictEqual(res.status, 'possible_duplicate');
  });

  await test('does not flag sequential vendor invoices with different dates and totals', () => {
    const existing = [
      {
        id: 5,
        status: 'approved',
        vendorName: 'Metro Lighting Corp',
        invoiceNumber: 'INV-2026-0011',
        invoiceDate: '2026-11-01',
        totalAmount: 500,
      },
    ];
    const res = detectDuplicates(
      {
        vendorName: 'Metro Lighting Corp',
        invoiceNumber: 'INV-2026-0012',
        invoiceDate: '2026-12-01',
        totalAmount: 720,
      },
      existing
    );
    assert.strictEqual(res.isDuplicate, false);
    assert.strictEqual(res.hasPossibleDuplicates, false);
    assert.strictEqual(res.status, 'clear');
  });

  console.log('\n=== 3. AI Output Sanitizer Test ===');

  await test('sanitizes Gemini JSON output safely', () => {
    const sanitized = sanitizeExtractedPayload({
      vendorName: '  Roadworks UK Ltd  ',
      currency: 'gbp',
      subtotal: '1,000.50',
      tax: '200.10',
      totalAmount: 1200.6,
      lineItems: [
        {
          description: 'Gravel',
          quantity: '2',
          unitPrice: '500.25',
          amount: 1000.5,
          confidence: 1.2,
        },
      ],
      fieldConfidence: { vendorName: 0.95, tax: -0.2 },
      uncertainFields: ['dueDate', 'dueDate', ''],
    });
    assert.strictEqual(sanitized.extractedData.vendorName, 'Roadworks UK Ltd');
    assert.strictEqual(sanitized.extractedData.currency, 'GBP');
    assert.strictEqual(sanitized.extractedData.subtotal, 1000.5);
    assert.strictEqual(sanitized.extractedData.lineItems[0].confidence, 1);
    assert.strictEqual(sanitized.fieldConfidence.tax, 0);
    assert.deepStrictEqual(sanitized.uncertainFields, ['dueDate']);
  });

  console.log('\n=== 4. SQLite Schema & Full HTTP API Integration Tests ===');
  connectDB(':memory:');
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();

  try {
    let invoice1Id;
    let invoice2Id;
    let invoice3Id;

    await test('SQLite initializes invoices, invoice_audit_log, and invoice_decisions tables', () => {
      const db = getDB();
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
        .all()
        .map((r) => r.name);
      assert.ok(tables.includes('invoices'));
      assert.ok(tables.includes('invoice_audit_log'));
      assert.ok(tables.includes('invoice_decisions'));
    });

    await test('GET /api/health returns 200 ok with SQLite connected', async () => {
      const res = await httpRequest({ port, method: 'GET', path: '/api/health' });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.json.status, 'ok');
      assert.strictEqual(res.json.database.engine, 'SQLite (better-sqlite3)');
      assert.strictEqual(res.json.database.connected, true);
      assert.strictEqual(res.json.database.invoiceCount, 0);
    });

    await test('POST /api/invoices/upload rejects missing file, .exe, and spoofed PDF', async () => {
      const missing = await httpRequest({
        port,
        method: 'POST',
        path: '/api/invoices/upload',
      });
      assert.strictEqual(missing.status, 400);
      assert.strictEqual(missing.json.code, 'FILE_REQUIRED');

      const exeMp = buildMultipartBody({
        filename: 'malware.exe',
        mimeType: 'application/octet-stream',
        content: 'MZFAKEBINARY',
      });
      const exeRes = await httpRequest({
        port,
        method: 'POST',
        path: '/api/invoices/upload',
        headers: {
          'Content-Type': exeMp.contentType,
          'Content-Length': exeMp.body.length,
        },
        body: exeMp.body,
      });
      assert.strictEqual(exeRes.status, 400);
      assert.strictEqual(exeRes.json.code, 'INVALID_FILE_TYPE');

      const spoofMp = buildMultipartBody({
        filename: 'fake.pdf',
        mimeType: 'application/pdf',
        content: 'Plain text pretending to be PDF',
      });
      const spoofRes = await httpRequest({
        port,
        method: 'POST',
        path: '/api/invoices/upload',
        headers: {
          'Content-Type': spoofMp.contentType,
          'Content-Length': spoofMp.body.length,
        },
        body: spoofMp.body,
      });
      assert.strictEqual(spoofRes.status, 400);
      assert.strictEqual(spoofRes.json.code, 'INVALID_FILE_SIGNATURE');
    });

    await test('POST /api/invoices/upload?skipExtraction=true persists valid PDF in SQLite', async () => {
      const mp = buildMultipartBody({
        filename: 'acme-0042.pdf',
        mimeType: 'application/pdf',
        content: '%PDF-1.4\n% Minimal test header\n',
      });
      const res = await httpRequest({
        port,
        method: 'POST',
        path: '/api/invoices/upload?skipExtraction=true',
        headers: {
          'Content-Type': mp.contentType,
          'Content-Length': mp.body.length,
        },
        body: mp.body,
      });
      assert.strictEqual(res.status, 201);
      assert.strictEqual(res.json.success, true);
      assert.strictEqual(res.json.data.status, 'uploaded');
      assert.strictEqual(res.json.data.file.path, undefined); // disk path hidden
      assert.strictEqual(res.json.data.auditTrail[0].action, 'UPLOADED');
      invoice1Id = res.json.data.id;
    });

    await test('POST /api/invoices/upload runs pipeline cleanly and skips AI without key', async () => {
      const mp = buildMultipartBody({
        filename: 'dup-0042.pdf',
        mimeType: 'application/pdf',
        content: '%PDF-1.4\n% Duplicate test header\n',
      });
      const res = await httpRequest({
        port,
        method: 'POST',
        path: '/api/invoices/upload',
        headers: {
          'Content-Type': mp.contentType,
          'Content-Length': mp.body.length,
        },
        body: mp.body,
      });
      assert.strictEqual(res.status, 201);
      assert.strictEqual(res.json.data.aiExtraction.status, 'skipped');
      assert.strictEqual(res.json.data.status, 'needs_review');
      assert.ok(res.json.alerts.some((a) => a.type === 'ai_not_configured'));
      invoice2Id = res.json.data.id;
    });

    await test('POST /api/invoices/extract validates input and returns 503 when Gemini key missing', async () => {
      const badId = await jsonRequest(port, 'POST', '/api/invoices/extract', {
        invoiceId: 'abc',
      });
      assert.strictEqual(badId.status, 400);
      assert.strictEqual(badId.json.code, 'INVALID_ID');

      const empty = await jsonRequest(port, 'POST', '/api/invoices/extract', {});
      assert.strictEqual(empty.status, 400);
      assert.strictEqual(empty.json.code, 'MISSING_INPUT');

      const skipped = await jsonRequest(port, 'POST', '/api/invoices/extract', {
        invoiceId: invoice1Id,
      });
      assert.strictEqual(skipped.status, 503);
      assert.strictEqual(skipped.json.data.aiExtraction.status, 'skipped');
    });

    await test('Original AI extraction stays immutable when clerk corrects data via PUT /api/invoices/:id', async () => {
      // Seed invoice 1 with a simulated AI extraction containing a total mismatch (£250 instead of £240)
      const originalExtracted = {
        vendorName: 'Acme Supplies Ltd',
        vendorAddress: '14 High St, Bristol',
        invoiceNumber: 'INV-2026-0042',
        invoiceDate: '2026-12-15',
        dueDate: '2027-01-14',
        currency: 'GBP',
        lineItems: [{ description: 'Cones', quantity: 5, unitPrice: 40, amount: 200 }],
        subtotal: 200,
        tax: 40,
        totalAmount: 250, // Deliberate mismatch
      };
      const initialVal = validateInvoiceData(originalExtracted);
      Invoice.saveProcessingResult(invoice1Id, {
        textExtraction: { method: 'pdf-parse', rawText: 'Sample text', pageCount: 1 },
        originalExtracted,
        effectiveData: originalExtracted,
        aiExtraction: { status: 'completed', model: 'gemini-2.5-flash', fieldConfidence: {}, uncertainFields: [] },
        validation: initialVal,
        duplicateCheck: { isDuplicate: false, hasPossibleDuplicates: false, status: 'clear', matchCount: 0, matches: [] },
        status: 'needs_review',
        auditEntries: [{ action: 'AI_EXTRACTED', actor: 'system', note: 'Seeded AI extraction.' }],
      });

      // Attempt approve while math mismatch exists -> blocked (422)
      const blockedMath = await jsonRequest(port, 'POST', `/api/invoices/${invoice1Id}/approve`, {
        reviewedBy: 'carol.finance@council.gov.uk',
        confirmHumanVerification: true,
      });
      assert.strictEqual(blockedMath.status, 422);
      assert.strictEqual(blockedMath.json.code, 'APPROVAL_BLOCKED');
      assert.ok(blockedMath.json.blockingIssues.some((i) => i.code === 'CALCULATION_MISMATCH'));

      // Missing updatedBy -> 400
      const noActor = await jsonRequest(port, 'PUT', `/api/invoices/${invoice1Id}`, {
        totalAmount: 240,
      });
      assert.strictEqual(noActor.status, 400);
      assert.strictEqual(noActor.json.code, 'ACTOR_REQUIRED');

      // Clerk fixes totalAmount to 240
      const fixed = await jsonRequest(port, 'PUT', `/api/invoices/${invoice1Id}`, {
        updatedBy: 'bob.clerk@council.gov.uk',
        note: 'Fixed OCR digit on totalAmount.',
        totalAmount: 240,
      });
      assert.strictEqual(fixed.status, 200);
      assert.strictEqual(fixed.json.data.originalExtracted.totalAmount, 250); // Preserved!
      assert.strictEqual(fixed.json.data.correctedData.totalAmount, 240);
      assert.strictEqual(fixed.json.data.effectiveData.totalAmount, 240);
      assert.strictEqual(fixed.json.data.validation.isValid, true);
      assert.strictEqual(fixed.json.data.status, 'pending_review');
      assert.ok(
        fixed.json.data.auditTrail.some(
          (e) =>
            e.action === 'CORRECTED' &&
            e.changes.some((c) => c.field === 'totalAmount' && c.before === 250 && c.after === 240)
        )
      );
    });

    await test('POST /api/invoices/:id/approve enforces human verification and logs decision history', async () => {
      const noVerify = await jsonRequest(port, 'POST', `/api/invoices/${invoice1Id}/approve`, {
        reviewedBy: 'carol.finance@council.gov.uk',
      });
      assert.strictEqual(noVerify.status, 422);
      assert.strictEqual(noVerify.json.code, 'HUMAN_VERIFICATION_REQUIRED');

      const approved = await jsonRequest(port, 'POST', `/api/invoices/${invoice1Id}/approve`, {
        reviewedBy: 'carol.finance@council.gov.uk',
        confirmHumanVerification: true,
        note: 'Verified against PO-8821.',
      });
      assert.strictEqual(approved.status, 200);
      assert.strictEqual(approved.json.data.status, 'approved');
      assert.strictEqual(approved.json.data.decisionHistory.length, 1);
      assert.strictEqual(approved.json.data.decisionHistory[0].decision, 'approved');
      assert.strictEqual(approved.json.data.decisionHistory[0].snapshotTotalAmount, 240);

      // Re-approving finalized invoice -> 409
      const reApprove = await jsonRequest(port, 'POST', `/api/invoices/${invoice1Id}/approve`, {
        reviewedBy: 'carol.finance@council.gov.uk',
        confirmHumanVerification: true,
      });
      assert.strictEqual(reApprove.status, 409);
      assert.strictEqual(reApprove.json.code, 'INVOICE_FINALIZED');

      // Modifying approved invoice -> 409
      const editApproved = await jsonRequest(port, 'PUT', `/api/invoices/${invoice1Id}`, {
        updatedBy: 'bob.clerk@council.gov.uk',
        totalAmount: 245,
      });
      assert.strictEqual(editApproved.status, 409);
      assert.strictEqual(editApproved.json.code, 'INVOICE_FINALIZED');
    });

    await test('Duplicate invoice detection blocks unacknowledged approval and allows audited override', async () => {
      // Update invoice 2 to be an exact duplicate of invoice 1 (different casing, legal suffix & slash)
      const dupUpdate = await jsonRequest(port, 'PUT', `/api/invoices/${invoice2Id}`, {
        updatedBy: 'bob.clerk@council.gov.uk',
        vendorName: 'ACME Supplies, Limited',
        vendorAddress: '14 High St, Bristol',
        invoiceNumber: 'INV 2026 / 42',
        invoiceDate: '2026-12-15',
        dueDate: '2027-01-14',
        currency: 'GBP',
        lineItems: [{ description: 'Cones', quantity: 5, unitPrice: 40, amount: 200 }],
        subtotal: 200,
        tax: 40,
        totalAmount: 240,
      });
      assert.strictEqual(dupUpdate.status, 200);
      assert.strictEqual(dupUpdate.json.data.duplicateCheck.isDuplicate, true);
      assert.strictEqual(dupUpdate.json.data.status, 'needs_review');

      // Blocked without override
      const blocked = await jsonRequest(port, 'POST', `/api/invoices/${invoice2Id}/approve`, {
        reviewedBy: 'carol.finance@council.gov.uk',
        confirmHumanVerification: true,
      });
      assert.strictEqual(blocked.status, 422);
      assert.ok(blocked.json.blockingIssues.some((i) => i.code === 'EXACT_DUPLICATE_BLOCK'));

      // Allowed with acknowledgeDuplicate + overrideReason
      const overridden = await jsonRequest(port, 'POST', `/api/invoices/${invoice2Id}/approve`, {
        reviewedBy: 'carol.finance@council.gov.uk',
        confirmHumanVerification: true,
        acknowledgeDuplicate: true,
        overrideReason: 'Confirmed legitimate reissue from separate depot.',
      });
      assert.strictEqual(overridden.status, 200);
      assert.strictEqual(overridden.json.data.decision.duplicateOverride, true);
      assert.strictEqual(overridden.json.data.decisionHistory[0].duplicateOverride, true);
    });

    await test('POST /api/invoices/:id/reject requires reason and records rejection history', async () => {
      const created = Invoice.createFromUpload({
        originalName: 'reject-me.pdf',
        storedName: 'reject-me.pdf',
        filePath: path.resolve(__dirname, '..', 'uploads', 'nonexistent.pdf'),
        mimeType: 'application/pdf',
        sizeBytes: 1234,
        uploadedBy: 'alice.clerk@council.gov.uk',
      });
      invoice3Id = created.id;

      const noReason = await jsonRequest(port, 'POST', `/api/invoices/${invoice3Id}/reject`, {
        reviewedBy: 'carol.finance@council.gov.uk',
      });
      assert.strictEqual(noReason.status, 400);
      assert.strictEqual(noReason.json.code, 'REASON_REQUIRED');

      const rejected = await jsonRequest(port, 'POST', `/api/invoices/${invoice3Id}/reject`, {
        reviewedBy: 'carol.finance@council.gov.uk',
        reason: 'Missing purchase order reference.',
      });
      assert.strictEqual(rejected.status, 200);
      assert.strictEqual(rejected.json.data.status, 'rejected');
      assert.strictEqual(rejected.json.data.decisionHistory.length, 1);
      assert.strictEqual(rejected.json.data.decisionHistory[0].decision, 'rejected');
      assert.strictEqual(
        rejected.json.data.decisionHistory[0].reason,
        'Missing purchase order reference.'
      );
    });

    await test('GET /api/invoices supports filtering, search, pagination, and GET /:id', async () => {
      const all = await httpRequest({ port, method: 'GET', path: '/api/invoices?limit=10' });
      assert.strictEqual(all.status, 200);
      assert.strictEqual(all.json.pagination.total, 3);

      const rejectedOnly = await httpRequest({
        port,
        method: 'GET',
        path: '/api/invoices?status=rejected',
      });
      assert.strictEqual(rejectedOnly.status, 200);
      assert.strictEqual(rejectedOnly.json.pagination.total, 1);
      assert.strictEqual(rejectedOnly.json.data[0].id, invoice3Id);

      const dupsOnly = await httpRequest({
        port,
        method: 'GET',
        path: '/api/invoices?isDuplicate=true',
      });
      assert.strictEqual(dupsOnly.status, 200);
      assert.strictEqual(dupsOnly.json.pagination.total, 1);
      assert.strictEqual(dupsOnly.json.data[0].id, invoice2Id);

      const searchAcme = await httpRequest({
        port,
        method: 'GET',
        path: '/api/invoices?search=acme&sortBy=vendorName&sortOrder=asc',
      });
      assert.strictEqual(searchAcme.status, 200);
      assert.strictEqual(searchAcme.json.pagination.total, 2);

      const single = await httpRequest({
        port,
        method: 'GET',
        path: `/api/invoices/${invoice1Id}`,
      });
      assert.strictEqual(single.status, 200);
      assert.strictEqual(single.json.data.id, invoice1Id);

      const badId = await httpRequest({
        port,
        method: 'GET',
        path: '/api/invoices/not-an-id',
      });
      assert.strictEqual(badId.status, 400);
      assert.strictEqual(badId.json.code, 'INVALID_ID');

      const notFound = await httpRequest({
        port,
        method: 'GET',
        path: '/api/invoices/99999',
      });
      assert.strictEqual(notFound.status, 404);
      assert.strictEqual(notFound.json.code, 'INVOICE_NOT_FOUND');
    });

    await test('Invoice.deleteById cascades delete to audit log and decisions tables', () => {
      const db = getDB();
      const deleted = Invoice.deleteById(invoice1Id);
      assert.strictEqual(deleted, true);
      const auditsLeft = db
        .prepare('SELECT COUNT(*) AS c FROM invoice_audit_log WHERE invoice_id = ?')
        .get(invoice1Id).c;
      const decisionsLeft = db
        .prepare('SELECT COUNT(*) AS c FROM invoice_decisions WHERE invoice_id = ?')
        .get(invoice1Id).c;
      assert.strictEqual(auditsLeft, 0);
      assert.strictEqual(decisionsLeft, 0);
    });

    await test('Unknown route returns 404 JSON', async () => {
      const res = await httpRequest({
        port,
        method: 'GET',
        path: '/api/does-not-exist',
      });
      assert.strictEqual(res.status, 404);
      assert.strictEqual(res.json.code, 'NOT_FOUND');
    });

    await test('classifyAiError maps Gemini API failures to actionable error codes', () => {
      const invalidKey = classifyAiError({ status: 401, message: 'API_KEY_INVALID' }, 'gemini-2.5-flash');
      assert.strictEqual(invalidKey.code, 'AI_INVALID_KEY');
      assert.strictEqual(invalidKey.statusCode, 401);

      const rateLimit = classifyAiError({ status: 429, message: 'RESOURCE_EXHAUSTED quota' }, 'gemini-2.5-flash');
      assert.strictEqual(rateLimit.code, 'AI_RATE_LIMITED');
      assert.strictEqual(rateLimit.statusCode, 429);

      const badModel = classifyAiError({ status: 404, message: 'model not found' }, 'bad-model');
      assert.strictEqual(badModel.code, 'AI_MODEL_NOT_FOUND');
      assert.strictEqual(badModel.statusCode, 400);

      const deprecatedModel = classifyAiError(
        {
          status: 404,
          message: JSON.stringify({
            error: {
              code: 404,
              message: 'This model models/gemini-2.5-flash is no longer available to new users.',
              status: 'NOT_FOUND',
            },
          }),
        },
        'gemini-2.5-flash'
      );
      assert.strictEqual(deprecatedModel.code, 'AI_MODEL_NOT_FOUND');
      assert.strictEqual(deprecatedModel.statusCode, 400);
      assert.ok(deprecatedModel.message.includes('no longer available to new users'));

      const unavailable = classifyAiError(
        {
          status: 503,
          message: JSON.stringify({
            error: {
              code: 503,
              message: 'This model is currently experiencing high demand.',
              status: 'UNAVAILABLE',
            },
          }),
        },
        'gemini-3.5-flash'
      );
      assert.strictEqual(unavailable.code, 'AI_SERVICE_UNAVAILABLE');
      assert.strictEqual(unavailable.statusCode, 503);
      assert.ok(unavailable.message.includes('high demand'));

      const timeout = classifyAiError(new Error('Request timed out after 45000ms'), 'gemini-3.5-flash-lite');
      assert.strictEqual(timeout.code, 'AI_TIMEOUT');
      assert.strictEqual(timeout.statusCode, 504);

      const prompt = buildExtractionPrompt('Vendor: Test Ltd');
      assert.ok(prompt.includes('Vendor: Test Ltd'));
      assert.ok(prompt.includes('NEVER silently recalculate'));
    });

    await test('Real PDF & OCR extraction works on all 5 realistic sample invoices + corrupted PDF error', async () => {
      const prevOcr = process.env.ENABLE_OCR_FALLBACK;
      process.env.ENABLE_OCR_FALLBACK = 'true';
      const sampleDir = path.resolve(__dirname, 'sample_invoices');
      try {
        const cleanPdf = await extractTextFromInvoiceFile(
          path.join(sampleDir, '01_clean_digital_acme.pdf'),
          'application/pdf'
        );
        assert.strictEqual(cleanPdf.method, 'pdf-parse');
        assert.ok(cleanPdf.rawText.includes('Acme Supplies Ltd'));
        assert.ok(cleanPdf.rawText.includes('INV-2026-1001'));

        const dupPdf = await extractTextFromInvoiceFile(
          path.join(sampleDir, '02_fuzzy_duplicate_acme.pdf'),
          'application/pdf'
        );
        assert.strictEqual(dupPdf.method, 'pdf-parse');
        assert.ok(dupPdf.rawText.includes('Acme Supply, Limited'));

        const mathPdf = await extractTextFromInvoiceFile(
          path.join(sampleDir, '03_math_mismatch_paving.pdf'),
          'application/pdf'
        );
        assert.strictEqual(mathPdf.method, 'pdf-parse');
        assert.ok(mathPdf.rawText.includes('750.00'));

        const scannedPdf = await extractTextFromInvoiceFile(
          path.join(sampleDir, '04_scanned_image_only.pdf'),
          'application/pdf'
        );
        assert.strictEqual(scannedPdf.method, 'ocr');
        assert.ok(scannedPdf.rawText.toUpperCase().includes('THAMES WATER'));
        assert.ok(scannedPdf.ocrConfidence > 0.7);

        const messyPng = await extractTextFromInvoiceFile(
          path.join(sampleDir, '05_messy_skewed_scan.png'),
          'image/png'
        );
        assert.strictEqual(messyPng.method, 'ocr');
        assert.ok(messyPng.rawText.toUpperCase().includes('METRO LIGHTING'));
        assert.ok(messyPng.ocrConfidence > 0.7);

        const corruptPdf = await extractTextFromInvoiceFile(
          path.join(sampleDir, '06_corrupted_header_only.pdf'),
          'application/pdf'
        );
        assert.strictEqual(corruptPdf.method, 'none');
        assert.ok(corruptPdf.error && corruptPdf.error.includes('corrupted'));
        assert.ok(corruptPdf.warnings.some((w) => w.includes('INVALID_PDF')));
      } finally {
        process.env.ENABLE_OCR_FALLBACK = prevOcr;
      }
    });

    await test('Uploading corrupted PDF via HTTP surfaces meaningful text_extraction_error alert', async () => {
      const samplePath = path.resolve(__dirname, 'sample_invoices', '06_corrupted_header_only.pdf');
      const content = fs.readFileSync(samplePath);
      const mp = buildMultipartBody({
        filename: 'corrupted.pdf',
        mimeType: 'application/pdf',
        content,
      });
      const res = await httpRequest({
        port,
        method: 'POST',
        path: '/api/invoices/upload',
        headers: {
          'Content-Type': mp.contentType,
          'Content-Length': mp.body.length,
        },
        body: mp.body,
      });
      assert.strictEqual(res.status, 201);
      assert.strictEqual(res.json.data.status, 'needs_review');
      assert.ok(res.json.alerts.some((a) => a.type === 'text_extraction_error'));
    });
  } finally {
    server.close();
    disconnectDB();
    cleanupUploadedTestFiles();
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('Fatal test runner error:', err);
  disconnectDB();
  cleanupUploadedTestFiles();
  process.exit(1);
});

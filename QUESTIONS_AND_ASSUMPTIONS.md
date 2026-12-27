# Questions and Assumptions — InvoiceVerify AI

This document records the open business/governance questions to clarify with the City Council accounts payable team, along with the technical and operational assumptions made while building **InvoiceVerify AI**.

---

## Part 1: Questions to Ask the City Council

### Workflow, Approvals & Controls
1. **Approval Thresholds & Separation of Duties**: Do invoices above specific monetary thresholds (e.g., £1,000, £10,000, £50,000) require multi-tier approval or a different approver than the clerk who edited the invoice?
2. **Duplicate Override Authority**: Who is authorized to override a `possible_duplicate` or `exact_duplicate` flag (e.g., senior AP manager only), and what supporting evidence must be attached?
3. **Finalization & Re-opening**: Should `approved` or `rejected` invoices remain permanently locked (as implemented), or is there a controlled reversal/re-open process for payment disputes?
4. **Rejection Notifications**: When an invoice is rejected, should the system automatically draft or send a notification email to the supplier and internal budget holder?

### Accounting, Tax & Validation Rules
5. **Tolerance Threshold**: Is the default rounding tolerance of `0.01` (`AMOUNT_TOLERANCE`) acceptable, or do specific supplier categories allow penny/VAT rounding variance up to `0.02`–`0.05`?
6. **Credit Notes & Negative Amounts**: How should credit notes (negative totals/subtotals) be distinguished from regular invoices, and should they be linked to an original invoice record?
7. **Multi-Rate VAT, Discounts & Shipping**: Do council suppliers regularly submit mixed-VAT invoices (e.g., 0%, 5%, 20%), trade discounts, retention holds, or carriage/delivery charges that must be extracted separately?
8. **Purchase Order (PO) & Goods-Receipt Matching**: Should the system integrate with the council's ERP/finance system to perform 2-way or 3-way matching against POs and approved supplier master lists?
9. **Currency & Date Locale**: Are all invoices expected in `GBP` with UK date format (`DD/MM/YYYY`), or do international suppliers submit `USD`/`EUR` invoices with ambiguous dates (e.g., `03/04/2026`)?

### Compliance, Data Privacy & Retention
10. **AI Data Processing & Sovereignty**: Does the council's information governance policy permit sending supplier invoice documents (which may contain bank details, addresses, or sole-trader personal data) to the Google Gemini external cloud API? Are regional residency or zero-data-retention guarantees required?
11. **Document Retention Policy**: How long must original invoice files, immutable AI extraction snapshots, clerk edits, and audit logs be retained (e.g., 6–7 years for statutory UK public-sector financial records)?
12. **Authentication & Identity Provider**: Which SSO / identity system (e.g., Microsoft Entra ID, Okta) should replace caller-supplied `uploadedBy`, `updatedBy`, and `reviewedBy` fields in production?
13. **Accessibility & Audit Export**: What audit export formats (CSV, PDF, JSON) are required for internal/external auditors and Freedom of Information (FOI) requests?

### Operations & Scale
14. **Document Volume & Multi-Page Invoices**: What is the expected monthly invoice volume, maximum file size, and typical page count? (Current OCR fallback inspects up to 3 pages per scanned PDF.)
15. **Supported File Formats**: Beyond `PDF`, `JPG`, `JPEG`, and `PNG`, do suppliers submit `TIFF`, `HEIC`, Word/Excel invoices, or password-protected PDFs?

---

## Part 2: Assumptions Made

### Functional & Domain Assumptions
- **Human-in-the-Loop Mandate**: AI extraction is treated strictly as an assistive step. No invoice is ever automatically approved; explicit human verification (`confirmHumanVerification: true` or prior `markVerified: true`) is required.
- **Faithful Transcription Over AI "Correction"**: The Gemini extraction prompt instructs the model to copy amounts as printed without recalculating them so deterministic accounting checks catch real supplier arithmetic errors.
- **Required Fields for Approval**: `vendorName`, `invoiceNumber`, `invoiceDate`, `currency`, and `totalAmount` are required before approval. `vendorAddress`, `dueDate`, `subtotal`, and `tax` generate warnings if absent but do not block approval on their own.
- **Simple Tax Equation**: When `subtotal` and `totalAmount` are present, `subtotal + (tax || 0) ≈ totalAmount` (within `AMOUNT_TOLERANCE`) is assumed to hold. If `subtotal` is omitted, the validator falls back to `sum(lineItems) + (tax || 0) ≈ totalAmount`.
- **Duplicate Matching Heuristics**:
  - Legal suffixes (`Ltd`, `Limited`, `Inc`, `LLC`, `Corp`, `Co`, `PLC`, etc.), punctuation, and diacritics are stripped when normalizing vendor names.
  - Invoice number separators and leading zeros within numeric segments are ignored during canonicalization.
  - Visually confusable OCR characters (`O`/`0`, `I`/`L`/`1`, `S`/`5`, `B`/`8`) are compared as possible duplicates rather than exact duplicates.
  - Fuzzy invoice-number matches require matching date or total amount to reduce false positives on sequential invoices (e.g., `INV-0011` vs `INV-0012`).
- **Immutability of Finalized Records**: Once an invoice is `approved` or `rejected`, edits and re-extraction are blocked (`409 INVOICE_FINALIZED`).

### Technical & Deployment Assumptions
- **Local Single-Node Deployment**: For the assignment scope, embedded SQLite (`better-sqlite3` with WAL mode) and local disk storage (`backend/uploads/`) are assumed sufficient; no external database server is required.
- **API Credentials & Connectivity**: Live AI extraction requires a valid `GEMINI_API_KEY` in `backend/.env` and outbound internet access. Without a key, the app degrades gracefully (`aiExtraction.status = "skipped"`) with no fabricated or hardcoded invoice data.
- **Single Invoice per Uploaded File**: Each uploaded file is assumed to represent one supplier invoice (`files: 1` limit in Multer). Multi-invoice batch PDFs are not split automatically.
- **English OCR Language**: Tesseract OCR is configured with the English language pack (`eng`).
- **Prototype Identity Attribution**: Reviewer and clerk identities (`uploadedBy`, `updatedBy`, `reviewedBy`) are passed as strings in API requests pending integration with a real authentication layer.

# InvoiceVerify AI

An AI-powered supplier invoice verification system designed for a City Council accounts payable team. Staff upload supplier invoices (`PDF`, `JPG`, `JPEG`, or `PNG`); the backend extracts text and structured fields using **pdf-parse**, **Tesseract OCR (`tesseract.js`)**, and **Google Gemini (`@google/genai`)**, stores everything locally in **SQLite (`better-sqlite3`)**, performs deterministic arithmetic and field validation, detects exact and fuzzy/OCR-confusable duplicates, preserves original AI output separately from clerk corrections, and enforces human verification before approval.

---

## Table of Contents

- [Project Overview](#project-overview)
- [Features](#features)
- [Technologies Used](#technologies-used)
- [Project Structure](#project-structure)
- [Installation & Setup](#installation--setup)
- [Environment Variables Configuration](#environment-variables-configuration)
- [Production Deployment (Render + Vercel)](#production-deployment-render--vercel)
- [API Details](#api-details)
- [Design Choices](#design-choices)
- [Questions and Assumptions](#questions-and-assumptions)
- [Known Limitations](#known-limitations)
- [Testing & Verification](#testing--verification)
- [Security](#security)
- [License](#license)

---

## Project Overview

Accounts payable teams process supplier invoices arriving in mixed formats—clean digital PDFs, scanned image-only PDFs, and skewed or noisy photographs. Manual data entry is slow and prone to missed arithmetic errors or duplicate payments.

**InvoiceVerify AI** automates document ingestion and flagging while keeping humans firmly in control:

1. **Upload & Validate**: Accepts a single `PDF`, `JPG`, `JPEG`, or `PNG` file checked against extension, MIME type, file size, and header magic bytes.
2. **Text Extraction & OCR**: Extracts embedded PDF text with `pdf-parse`; falls back to `tesseract.js` OCR for scanned image-only PDFs (up to 3 pages) and uploaded images.
3. **Structured AI Extraction**: Sends the document (multimodal `inlineData`) plus extracted text to Google Gemini (`@google/genai`) with a strict JSON schema and instructions to transcribe values *as printed* without fixing supplier mistakes.
4. **Deterministic Validation**: Independently verifies required fields, ISO dates, currency codes, line-item math (`quantity × unitPrice ≈ amount`), subtotal (`sum(lineItems) ≈ subtotal`), and grand total (`subtotal + tax ≈ totalAmount`).
5. **Duplicate Detection**: Compares against existing SQLite records to flag exact duplicates, legal-suffix/punctuation variants, fuzzy vendor spelling variations, leading-zero invoice number differences, OCR-confusable characters (`0`/`O`, `1`/`I`/`L`, `5`/`S`, `8`/`B`), and same-vendor/date/total matches.
6. **Human-Gated Review**: Stores `original_extracted_json` immutably alongside clerk edits (`corrected_data_json`). Approval requires explicit human verification and blocks unresolved errors or unacknowledged duplicates.

---

## Features

- **Document Upload Security**: Extension, MIME type, size limit (`MAX_FILE_SIZE_MB`), and magic-byte signature validation (`%PDF`, JPEG SOI, PNG header); randomized UUID server-side filenames.
- **Hybrid Extraction Pipeline**: `pdf-parse` v2 for digital PDFs + `tesseract.js` OCR fallback for scanned PDFs/images + Google Gemini multimodal structured extraction with model fallback handling.
- **Structured Field Extraction**: Vendor name, vendor address, invoice number, invoice date, due date, ISO 4217 currency code, line items (`description`, `quantity`, `unitPrice`, `amount`, `confidence`), subtotal, tax, total amount, per-field confidence scores, uncertain fields, and notes.
- **Independent Accounting Validation**: Flags missing required/optional fields, invalid dates, due date before invoice date, low-confidence fields, negative amounts, and line-item/subtotal/grand-total calculation mismatches.
- **Exact & Fuzzy Duplicate Detection**: Normalized vendor/invoice keys plus Levenshtein edit distance, token Jaccard similarity, compact-name comparison, leading-zero canonicalization, and OCR skeleton matching.
- **Immutable AI Output & Full Audit Trail**: Original AI extraction is never overwritten by clerk edits. Every upload, extraction, validation, duplicate check, correction (with field-level `before`/`after` diffs), verification, approval, and rejection is logged in SQLite.
- **Human-in-the-Loop Approval Workflow**: AI never auto-approves invoices. Duplicate overrides require explicit acknowledgment and a written justification.
- **React Dashboard UI**: Multi-page interface for Dashboard overview, Upload, Invoice Review & Corrections, Verification, History (filter/search/sort/paginate), and Approval Management.

---

## Technologies Used

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 18, React Router v6, Vite 6, Axios, Lucide React, CSS |
| **Backend** | Node.js (`>= 20.0.0`, recommended `22 LTS`), Express 4, Multer, CORS, Helmet, Morgan, dotenv |
| **Database** | SQLite via `better-sqlite3` (`^12.9.0`) with WAL mode & foreign keys |
| **Text / OCR** | `pdf-parse` (`^2.4.5`), `tesseract.js` (`^6.0.0`) |
| **AI Extraction** | Google Gemini API via official `@google/genai` SDK (`^1.0.0`) |
| **Testing** | Built-in Node.js test runner script (`backend/tests/test_backend.js`) with in-memory SQLite + Python sample generator (`generate_samples.py`) |

---

## Project Structure

```text
Ai-invoice-verification-system/
├── backend/
│   ├── config/
│   │   └── db.js                      # SQLite connection, schema (3 tables), WAL pragmas
│   ├── controllers/
│   │   └── invoiceController.js       # Upload, extract, list, detail, edit, approve, reject
│   ├── data/
│   │   └── .gitkeep                   # Local SQLite database directory (DB files git-ignored)
│   ├── middleware/
│   │   └── upload.js                  # Multer upload checks + magic byte verification
│   ├── models/
│   │   └── Invoice.js                 # Parameterized SQLite repository layer
│   ├── routes/
│   │   └── invoiceRoutes.js           # Express routes mounted at /api/invoices
│   ├── services/
│   │   ├── aiService.js               # Google Gemini (@google/genai) structured extraction
│   │   └── textExtractionService.js   # pdf-parse v2 + tesseract.js OCR fallback
│   ├── tests/
│   │   ├── generate_samples.py        # Generates 5 sample invoices + 1 corrupted PDF
│   │   ├── sample_invoices/           # Test fixture invoices
│   │   └── test_backend.js            # Automated unit, OCR, SQLite & HTTP API tests
│   ├── uploads/
│   │   └── .gitkeep                   # Local uploaded files directory (contents git-ignored)
│   ├── utils/
│   │   ├── duplicateDetector.js       # Exact, fuzzy & OCR-aware duplicate detection
│   │   └── invoiceValidator.js        # Deterministic accounting & field validation
│   ├── .env.example                   # Backend environment template
│   ├── .gitignore                     # Backend ignore rules
│   ├── package.json
│   └── server.js                      # Express app entry point & health route
├── frontend/
│   ├── src/
│   │   ├── assets/logo.svg
│   │   ├── components/                # AlertBanner, EmptyState, FileDropzone, InvoiceSelector,
│   │   │                              # Layout, LoadingSpinner, Sidebar, StatCard, StatusBadge, ToastContainer
│   │   ├── hooks/                     # useHealth.js, useInvoices.js, useToast.jsx
│   │   ├── pages/                     # Dashboard, UploadInvoice, InvoiceReview, InvoiceHistory,
│   │   │                              # Verification, ApprovalManagement
│   │   ├── services/api.js            # Axios client reading VITE_API_URL (fallback: VITE_API_BASE_URL)
│   │   ├── utils/formatters.js        # Currency/date/status formatting helpers
│   │   ├── App.jsx                    # Client-side routes
│   │   ├── index.css                  # Application styling
│   │   └── main.jsx                   # React root entry point
│   ├── .env.example                   # Frontend environment template
│   ├── .gitignore                     # Frontend ignore rules
│   ├── index.html
│   ├── package.json
│   ├── vercel.json                    # Vercel SPA rewrite & security header config
│   └── vite.config.js                 # Vite config (port 5173)
├── .gitignore                         # Root ignore rules (protects .env, DBs, uploads, node_modules)
├── render.yaml                        # Render Blueprint for backend + persistent disk
├── QUESTIONS_AND_ASSUMPTIONS.md       # Stakeholder questions & system assumptions
├── VERIFICATION_LOG.md                # Test cases, executed results & pending checks
└── README.md
```

---

## Installation & Setup

### Prerequisites

- **Node.js** `>= 20.16.0` (LTS `22` recommended; required by `better-sqlite3`, `@google/genai`, and `pdf-parse`)
- **No separate database server required** — SQLite runs embedded and automatically creates `backend/data/invoices.db` on startup
- **Google Gemini API key** from [Google AI Studio](https://aistudio.google.com/) (required for live AI extraction; without it, PDF/OCR extraction and validation still run and AI status cleanly reports `skipped`)

### 1. Clone the Repository

```bash
git clone https://github.com/Nanajeegadi/InvoiceVerify-A1.git
cd InvoiceVerify-A1
```

### 2. Backend Setup

```bash
cd backend
npm install
```

Create `backend/.env` from the template:

```bash
# macOS / Linux / Git Bash
cp .env.example .env

# Windows PowerShell
Copy-Item .env.example .env
```

Edit `backend/.env` and set your real `GEMINI_API_KEY`.

Start the backend server (runs on `http://localhost:5000`):

```bash
npm run dev     # development mode with nodemon auto-reload
# or
npm start       # standard Node.js start
```

### 3. Frontend Setup

Open a second terminal:

```bash
cd frontend
npm install
```

Optionally create `frontend/.env` from the template (defaults to `http://localhost:5000` if omitted):

```bash
# macOS / Linux / Git Bash
cp .env.example .env

# Windows PowerShell
Copy-Item .env.example .env
```

Start the frontend development server (runs on `http://localhost:5173`):

```bash
npm run dev
```

To verify a production build:

```bash
npm run build
```

### 4. Run Automated Backend Tests

```bash
cd backend
npm test
```

The test suite uses an isolated in-memory SQLite database (`SQLITE_DB_PATH=:memory:`) and does not modify `backend/data/invoices.db`.

---

## Environment Variables Configuration

### Backend (`backend/.env`)

Based on `backend/.env.example`:

| Variable | Default / Example | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | Runtime mode (`development`, `production`, `test`) |
| `PORT` | `5000` | HTTP port for the Express API server |
| `SQLITE_DB_PATH` | `data/invoices.db` | Path to SQLite DB file (relative to `backend/`, absolute, or `:memory:`) |
| `GEMINI_API_KEY` | `your_gemini_api_key_here` | Google AI Studio API key (never expose in frontend or commit to Git) |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Primary Gemini model name |
| `GEMINI_FALLBACK_MODELS` | `gemini-3.1-flash-lite,gemini-3-flash-preview,gemini-3.5-flash` | Comma-separated fallback models on 404/503 errors |
| `GEMINI_TIMEOUT_MS` | `45000` | Per-request Gemini timeout in milliseconds |
| `MAX_FILE_SIZE_MB` | `10` | Maximum allowed upload file size (MB) |
| `UPLOAD_DIR` | `uploads` | Directory for storing uploaded invoice files |
| `CORS_ORIGIN` | `http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000` | Comma-separated allowed browser origins |
| `AMOUNT_TOLERANCE` | `0.01` | Rounding tolerance for arithmetic comparisons |
| `FUZZY_VENDOR_THRESHOLD` | `0.72` | Similarity threshold (`0–1`) for fuzzy duplicate vendor matching |
| `MIN_FIELD_CONFIDENCE` | `0.80` | Confidence threshold below which fields are flagged as uncertain |
| `ENABLE_OCR_FALLBACK` | `true` | Enables Tesseract OCR for images and scanned/image-only PDFs |

### Frontend (`frontend/.env`)

Based on `frontend/.env.example`:

| Variable | Default / Example | Purpose |
| --- | --- | --- |
| `VITE_API_URL` | `http://localhost:5000` | Backend API base URL (`VITE_API_BASE_URL` also accepted as legacy fallback; never place Gemini API keys here) |
| `VITE_MAX_FILE_SIZE_MB` | `10` | Client-side file size validation hint (MB) |

---

## Production Deployment (Render + Vercel)

Deploy the **backend API** to **Render** and the **React/Vite frontend** to **Vercel**. The repository includes [`render.yaml`](./render.yaml) and [`frontend/vercel.json`](./frontend/vercel.json) pre-configured for both platforms.

> [!IMPORTANT]
> **Security & Access Control Notice:** This app does not yet include built-in user authentication/RBAC. Before exposing a public production URL with real supplier invoices or a billed Gemini API key, add authentication (SSO/JWT), restrict access, and configure Gemini API usage quotas/billing alerts in Google AI Studio.

### 1. Deploy the Backend on Render

#### Option A: Blueprint Deploy (Recommended)
1. Push your latest code to GitHub (confirm `git status` shows **no** `.env`, `*.db*`, `uploads/*`, or `*.traineddata` files).
2. In the [Render Dashboard](https://dashboard.render.com/), click **New → Blueprint** and select your repository.
3. Render detects `render.yaml` (`rootDir: backend`, `buildCommand: npm ci --omit=dev && npm run build`, `startCommand: npm start`, `healthCheckPath: /api/health`, `NODE_VERSION: 22`, and a **1 GB persistent disk** mounted at `/var/data`).
4. When prompted for the `sync: false` variables, enter:
   - `GEMINI_API_KEY`: Your real Google AI Studio API key (stored encrypted on Render; never commit it).
   - `CORS_ORIGIN`: Your exact Vercel frontend URL (e.g., `https://invoice-verify-a1.vercel.app`, no trailing slash). You can set a placeholder initially and update it right after deploying Vercel.
5. Click **Apply** and wait for the deploy to finish. Confirm `GET https://<your-render-service>.onrender.com/api/health` returns `200 OK` with `"connected": true` and `"configured": true`.

#### Option B: Manual Web Service Setup
- **Root Directory:** `backend`
- **Runtime:** `Node` (set `NODE_VERSION=22`)
- **Build Command:** `npm ci --omit=dev && npm rebuild better-sqlite3`
- **Start Command:** `npm start`
- **Health Check Path:** `/api/health`
- **Persistent Disk:** Mount a disk (e.g. `1 GB`) at `/var/data` and set:
  - `SQLITE_DB_PATH=/var/data/invoices.db`
  - `UPLOAD_DIR=/var/data/uploads`
- **Required Env Vars:** `NODE_ENV=production`, `GEMINI_API_KEY`, `CORS_ORIGIN` (exact Vercel origin, comma-separated if multiple). Do **not** set `PORT` manually; Render injects it automatically.

#### SQLite Persistence & Plan Trade-Offs
- Render's default container filesystem is **ephemeral** — without a Persistent Disk, both `invoices.db` and uploaded invoices are wiped on every restart or redeploy.
- **Persistent Disks require a paid Render Web Service plan (`starter` or higher)** and a **single instance** (SQLite WAL mode is not safe across multiple replicas).
- If you only want to demo on Render's **Free** tier, remove the `disk:` block and change `plan:` to `free` in `render.yaml`, and note that data/uploads will reset after redeploys or idle restarts (cold starts also take ~30–60s).
- On low-memory instances (e.g., 512 MB RAM), Tesseract OCR + PDF screenshot rendering can spike memory; set `ENABLE_OCR_FALLBACK=false` if needed (Gemini multimodal vision still extracts scanned PDFs and images).
- Set up periodic backups of `/var/data/invoices.db` (e.g., using SQLite's `.backup` command or Render disk snapshots).

### 2. Deploy the Frontend on Vercel

1. In the [Vercel Dashboard](https://vercel.com/new), import the same GitHub repository.
2. Configure the project settings:
   - **Root Directory:** `frontend`
   - **Framework Preset:** `Vite` (auto-detected via `frontend/vercel.json`)
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
3. Under **Environment Variables**, add:
   - `VITE_API_URL` = `https://invoiceverify-a1.onrender.com` *(no trailing slash; `VITE_API_BASE_URL` is also supported as a legacy alias)*
   - `VITE_MAX_FILE_SIZE_MB` = `10`
   - **Never** add `GEMINI_API_KEY` or any secret to Vercel environment variables — all `VITE_*` variables are embedded into the public browser bundle.
4. Click **Deploy**. `frontend/vercel.json` automatically configures SPA rewrites (`/(.*) -> /index.html`) so refreshing deep links like `/upload`, `/review/1`, `/history`, `/verification`, and `/approvals` does not return 404.

### 3. Connect CORS & Verify End-to-End

1. Copy your live Vercel URL (e.g., `https://invoice-verify-a1.vercel.app`).
2. In Render → **Environment**, set `CORS_ORIGIN` to your exact origin(s), comma-separated (wildcard `*` origins are rejected/ignored by the backend). Save and let Render redeploy/restart.
   - `https://invoice-verify-a1.vercel.app` and `http://localhost:5173` are also included in the backend's default exact allowlist.
3. Verify the production checklist:
   - `GET https://<render-url>/api/health` → `200`, `database.connected: true`, `ai.configured: true`.
   - Open your Vercel URL → sidebar shows backend connected and **Gemini AI Ready**; zero CORS errors in browser DevTools Console.
   - Refresh directly on `/upload` and `/history` → loads properly (no 404).
   - Upload a test invoice → verify extraction, validation, and duplicate check work.
   - Restart the Render service (with persistent disk attached) → confirm the uploaded invoice still appears in History.

---

## API Details

Base URL: `http://localhost:5000`

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/` | API overview and endpoint listing |
| `GET` | `/api/health` | Health check returning SQLite connection status, invoice count, and Gemini configuration flag |
| `POST` | `/api/invoices/upload` | Upload invoice (`multipart/form-data`, field `file` or `invoice`). Runs text/OCR, Gemini extraction, validation, and duplicate check unless `?skipExtraction=true` or body `autoExtract=false`. Returns `201`. |
| `POST` | `/api/invoices/extract` | Run/re-run AI extraction via JSON `{ "invoiceId": <id> }` or direct `multipart/form-data` upload. Preserves existing non-empty `originalExtracted`. Returns `200` on success, `503`/`401`/`429`/`400`/`504`/`502` on AI errors. |
| `GET` | `/api/invoices` | List invoices with pagination & filters: `page`, `limit` (max 100), `status`, `isDuplicate`, `hasWarnings`, `vendor`, `search`, `sortBy`, `sortOrder`. |
| `GET` | `/api/invoices/:id` | Get a single invoice including `originalExtracted`, `correctedData`, `effectiveData`, `validation`, `duplicateCheck`, `humanVerification`, `decisionHistory`, `auditTrail`, and `alerts`. |
| `PUT` | `/api/invoices/:id` | Save clerk corrections (`updatedBy` required) and/or `markVerified: true`. Leaves `originalExtracted` immutable, automatically re-validates math and re-checks duplicates, resets prior verification if fields changed. |
| `POST` | `/api/invoices/:id/approve` | Approve invoice (`reviewedBy` required). Requires `confirmHumanVerification: true` or prior verification. Blocks if required fields missing, date invalid, math mismatched, or duplicate warning lacks `acknowledgeDuplicate: true` + `overrideReason`. |
| `POST` | `/api/invoices/:id/reject` | Reject invoice (`reviewedBy` and `reason` required). Permanently recorded in `invoice_decisions` and `invoice_audit_log`. |

### Database Tables (`SQLite`)

- **`invoices`**: File metadata, effective columns, normalized duplicate keys, immutable `original_extracted_json`, `corrected_data_json`, text/OCR metadata, AI metadata, validation snapshot, duplicate check snapshot, human verification state, latest decision summary, workflow `status` (`uploaded`, `pending_review`, `needs_review`, `approved`, `rejected`).
- **`invoice_audit_log`**: Append-only trail recording `UPLOADED`, `TEXT_EXTRACTED`, `AI_EXTRACTED`, `AI_EXTRACTION_FAILED`, `VALIDATED`, `DUPLICATE_CHECKED`, `CORRECTED` (with `before`/`after` field diffs), `HUMAN_VERIFIED`, `APPROVED`, and `REJECTED`.
- **`invoice_decisions`**: Permanent approval/rejection records including `duplicate_override`, `override_reason`, and invoice amount snapshot.

---

## Design Choices

1. **Human-in-the-Loop Governance**: AI output never auto-approves an invoice. Invoices always land in `pending_review` or `needs_review` and require explicit reviewer verification.
2. **Immutable Original AI Output**: Separating `original_extracted_json` from `corrected_data_json` enables full auditability of what the AI read versus what a clerk corrected.
3. **Transcribe-Then-Validate**: Gemini is explicitly prompted *not* to recalculate or fix supplier mistakes; deterministic validation (`utils/invoiceValidator.js`) independently checks arithmetic so genuine billing errors surface.
4. **Multi-Layered Duplicate Detection**: Combines normalized exact matching, leading-zero canonicalization, OCR-confusable character skeletons, Levenshtein distance, and token Jaccard similarity while requiring date/total corroboration for fuzzy invoice-number matches to limit false positives on sequential invoices.
5. **Embedded SQLite with Transactions**: `better-sqlite3` eliminates external DB setup for local deployment while enforcing foreign keys, WAL mode, parameterized queries, and atomic multi-table transactions.
6. **Defense-in-Depth Upload Handling**: Validates extension, MIME type, file size, and magic bytes before retaining files under UUID names. API error messages scrub `GEMINI_API_KEY` if ever echoed.
7. **Graceful Degradation Without API Key**: When `GEMINI_API_KEY` is absent, PDF/OCR parsing still runs and AI extraction cleanly reports `skipped` (`AI_NOT_CONFIGURED`) without returning fake or hardcoded invoice data.

---

## Questions and Assumptions

See [QUESTIONS_AND_ASSUMPTIONS.md](./QUESTIONS_AND_ASSUMPTIONS.md) for the full list of questions to clarify with the City Council accounts payable team and the technical/business assumptions made in this implementation.

---

## Known Limitations

- **Live AI Requires API Key & Internet**: Gemini extraction requires a valid `GEMINI_API_KEY`, available model quota, and outbound internet access.
- **No Built-In Authentication / RBAC**: `uploadedBy`, `updatedBy`, and `reviewedBy` are currently caller-supplied text identifiers; SSO/JWT authentication and role-based permissions are not yet implemented.
- **OCR Page Limit**: For scanned/image-only PDFs, Tesseract OCR fallback currently processes up to 3 pages per PDF (`MAX_OCR_PDF_PAGES = 3`).
- **Complex/Degraded Scans**: Heavily blurred, handwritten, multi-column, or skewed invoices may produce OCR or extraction errors requiring manual correction.
- **Single-Currency / Simple Tax Model**: Validation checks `subtotal + tax ≈ totalAmount` and does not currently parse multi-rate VAT breakdowns, discounts, shipping lines, or partial payments/credit-note matching automatically.
- **No ERP / PO Matching Integration**: Purchase orders, goods-received notes, and vendor master registries are not connected.
- **Local File & DB Storage**: Uploaded documents and SQLite DB live on the local filesystem; production multi-user deployment should migrate to managed storage and a client-server RDBMS with backups.

---

## Testing & Verification

See [VERIFICATION_LOG.md](./VERIFICATION_LOG.md) for detailed test cases (including clean digital PDFs, fuzzy duplicates, math mismatches, scanned/messy OCR samples, corrupted PDF handling, approval gating, and pending live-Gemini/E2E checks).

---

## Security

- Never commit `.env` files, `GEMINI_API_KEY`, uploaded invoice documents (`backend/uploads/*`), or local database files (`backend/data/*.db*`).
- Keep `GEMINI_API_KEY` strictly on the backend; never add it to `frontend/.env` or client-side code.
- Review `git status` and staged diffs before pushing any commit.

---

## License

This project was developed as part of a technical assignment. (Backend package metadata declares `MIT`.)

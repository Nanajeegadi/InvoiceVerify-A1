import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Sparkles,
  UploadCloud,
  ArrowRight,
  ShieldAlert,
  FileSearch,
  RefreshCw,
} from 'lucide-react';
import FileDropzone from '../components/FileDropzone';
import AlertBanner from '../components/AlertBanner';
import { StatusBadge, DuplicateBadge } from '../components/StatusBadge';
import { useToast } from '../hooks/useToast';
import {
  extractInvoice,
  getApiErrorMessage,
  uploadInvoice,
} from '../services/api';
import { formatCurrency, formatDate } from '../utils/formatters';

export default function UploadInvoice() {
  const { toast } = useToast();
  const [file, setFile] = useState(null);
  const [uploadedBy, setUploadedBy] = useState('accounts-clerk');
  const [skipExtraction, setSkipExtraction] = useState(false);
  const [fileError, setFileError] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [reExtracting, setReExtracting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [apiError, setApiError] = useState(null);
  const [result, setResult] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!file) {
      setFileError('Please select a PDF, JPG, JPEG, or PNG invoice first.');
      return;
    }

    setUploading(true);
    setProgress(0);
    setApiError(null);
    setResult(null);

    try {
      const response = await uploadInvoice(file, {
        uploadedBy: uploadedBy.trim() || 'accounts-clerk',
        skipExtraction,
        onUploadProgress: setProgress,
      });
      setProgress(100);
      setResult(response);
      const aiStatus = response?.data?.aiExtraction?.status;
      const aiErrMsg = response?.data?.aiExtraction?.errorMessage;

      if (!skipExtraction && (aiStatus === 'skipped' || aiStatus === 'failed')) {
        const msg =
          aiErrMsg ||
          response?.message ||
          'Gemini AI extraction did not complete. Check the alert details below.';
        setApiError(msg);
        toast.error(msg);
      } else if (skipExtraction || aiStatus === 'pending') {
        toast.warning(
          'Invoice uploaded without running AI extraction. Click "Run AI Extraction" below to extract fields.'
        );
      } else {
        toast.success('Invoice uploaded, extracted via Gemini AI, and validated for review.');
      }
      setFile(null);
    } catch (err) {
      const message = getApiErrorMessage(err, 'Invoice upload failed.');
      setApiError(message);
      toast.error(message);
    } finally {
      setUploading(false);
    }
  };

  const handleRetryExtract = async () => {
    const invoiceId = result?.data?.id;
    if (!invoiceId) return;

    setReExtracting(true);
    setApiError(null);
    try {
      const response = await extractInvoice({
        invoiceId,
        requestedBy: uploadedBy.trim() || 'accounts-clerk',
      });
      setResult(response);
      if (response?.data?.aiExtraction?.status === 'completed') {
        toast.success('AI extraction completed successfully.');
      } else {
        const msg =
          response?.data?.aiExtraction?.errorMessage ||
          response?.message ||
          'AI extraction did not complete.';
        setApiError(msg);
        toast.warning(msg);
      }
    } catch (err) {
      // Backend returns 503/502 with data attached when Gemini is skipped/failed
      if (err.response?.data?.data) {
        setResult(err.response.data);
      }
      const message = getApiErrorMessage(err, 'AI extraction failed.');
      setApiError(message);
      toast.error(message);
    } finally {
      setReExtracting(false);
    }
  };

  const invoice = result?.data;
  const extracted = invoice?.effectiveData || invoice?.originalExtracted || {};
  const alerts = result?.alerts || [];

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h2>Upload Supplier Invoice</h2>
          <p>
            Upload PDF or scanned image invoices for text/OCR parsing, Gemini AI extraction,
            validation, and duplicate detection.
          </p>
        </div>
      </div>

      <div className="grid-asymmetric">
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">
              <UploadCloud size={17} color="#2563eb" />
              <span>Invoice Document Upload</span>
            </h3>
          </div>
          <form onSubmit={handleSubmit}>
            <div className="card-body stack-md">
              <FileDropzone
                file={file}
                onFileSelect={setFile}
                onError={setFileError}
                disabled={uploading}
              />

              {fileError && <AlertBanner severity="error" message={fileError} />}

              <div className="form-group">
                <label className="form-label" htmlFor="uploadedBy">
                  Uploaded By (Clerk Name / Email)
                </label>
                <input
                  id="uploadedBy"
                  type="text"
                  className="form-control"
                  value={uploadedBy}
                  onChange={(e) => setUploadedBy(e.target.value)}
                  placeholder="e.g. alice.clerk@council.gov.uk"
                  disabled={uploading}
                />
                <span className="form-hint">
                  Recorded permanently in the invoice audit trail.
                </span>
              </div>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={skipExtraction}
                  onChange={(e) => setSkipExtraction(e.target.checked)}
                  disabled={uploading}
                />
                <div>
                  <div style={{ fontWeight: 600, color: '#0f1e36' }}>
                    Upload only (defer Gemini AI extraction)
                  </div>
                  <div style={{ fontSize: 12.5, color: '#64748b' }}>
                    Sends <code>?skipExtraction=true</code> so you can trigger{' '}
                    <code>POST /api/invoices/extract</code> manually afterward.
                  </div>
                </div>
              </label>

              {uploading && (
                <div className="stack-sm">
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 13,
                      fontWeight: 600,
                      color: '#1e3a5f',
                    }}
                  >
                    <span>
                      {progress < 100
                        ? 'Uploading invoice file...'
                        : 'Processing OCR, Gemini AI & validation...'}
                    </span>
                    <span>{progress}%</span>
                  </div>
                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                </div>
              )}

              {apiError && (
                <AlertBanner
                  severity="error"
                  title="Processing Alert"
                  message={apiError}
                />
              )}
            </div>

            <div className="card-footer">
              <span style={{ fontSize: 12.5, color: '#64748b' }}>
                Uploaded invoices always require human verification before approval.
              </span>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={!file || uploading}
              >
                <Sparkles size={15} />
                <span>
                  {uploading
                    ? 'Processing...'
                    : skipExtraction
                      ? 'Upload Invoice'
                      : 'Upload & Extract with AI'}
                </span>
              </button>
            </div>
          </form>
        </div>

        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Processing Checklist</h3>
          </div>
          <div className="card-body stack-md">
            <div className="stack-sm" style={{ color: '#334155', fontSize: 13.5 }}>
              <div>
                <strong>1. File Security Validation</strong>
                <div style={{ color: '#64748b', fontSize: 12.5 }}>
                  Extension, MIME type, size limit, and binary magic-byte header checks.
                </div>
              </div>
              <div>
                <strong>2. Text & OCR Extraction</strong>
                <div style={{ color: '#64748b', fontSize: 12.5 }}>
                  Digital PDFs parsed via pdf-parse; scans processed via Tesseract OCR.
                </div>
              </div>
              <div>
                <strong>3. Gemini AI Field Extraction</strong>
                <div style={{ color: '#64748b', fontSize: 12.5 }}>
                  Extracts vendor, dates, currency, line items, subtotal, tax & total as printed.
                </div>
              </div>
              <div>
                <strong>4. Automated Checks</strong>
                <div style={{ color: '#64748b', fontSize: 12.5 }}>
                  Reconciles line items, subtotal, tax & grand total, and flags exact/fuzzy duplicates.
                </div>
              </div>
              <div>
                <strong>5. Human Verification Gate</strong>
                <div style={{ color: '#64748b', fontSize: 12.5 }}>
                  AI never auto-approves. Clerks review, correct, and approve or reject.
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {invoice && (
        <div className="card">
          <div className="card-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h3 className="card-title">
                Extraction Result — Invoice #{invoice.id}
              </h3>
              <StatusBadge status={invoice.status} />
              <DuplicateBadge duplicateCheck={invoice.duplicateCheck} />
            </div>
            <div className="header-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleRetryExtract}
                disabled={reExtracting}
              >
                <RefreshCw size={14} className={reExtracting ? 'spin' : ''} />
                <span>{reExtracting ? 'Extracting...' : 'Run AI Extraction'}</span>
              </button>
              <Link
                to={`/verification/${invoice.id}`}
                className="btn btn-secondary btn-sm"
              >
                <ShieldAlert size={14} />
                <span>Verification</span>
              </Link>
              <Link
                to={`/review/${invoice.id}`}
                className="btn btn-primary btn-sm"
              >
                <FileSearch size={14} />
                <span>Review & Edit</span>
                <ArrowRight size={14} />
              </Link>
            </div>
          </div>

          <div className="card-body stack-md">
            {alerts.map((alert, idx) => (
              <AlertBanner
                key={idx}
                severity={
                  alert.severity === 'error' ||
                  alert.type === 'ai_not_configured' ||
                  alert.type === 'ai_extraction_failed'
                    ? 'error'
                    : 'warning'
                }
                message={alert.message}
              />
            ))}

            <div className="form-grid-3">
              <div>
                <div className="form-hint">Vendor Name</div>
                <div style={{ fontWeight: 600, color: '#0f1e36' }}>
                  {extracted.vendorName || 'Not extracted'}
                </div>
              </div>
              <div>
                <div className="form-hint">Invoice Number</div>
                <div style={{ fontWeight: 600, color: '#0f1e36' }}>
                  {extracted.invoiceNumber || 'Not extracted'}
                </div>
              </div>
              <div>
                <div className="form-hint">AI Status</div>
                <div style={{ fontWeight: 600, textTransform: 'capitalize' }}>
                  {invoice.aiExtraction?.status || 'pending'} (
                  {invoice.aiExtraction?.model ||
                    (invoice.aiExtraction?.status === 'pending' ? 'not run yet' : 'default')}
                  )
                </div>
              </div>
              <div>
                <div className="form-hint">Invoice Date</div>
                <div>{formatDate(extracted.invoiceDate)}</div>
              </div>
              <div>
                <div className="form-hint">Due Date</div>
                <div>{formatDate(extracted.dueDate)}</div>
              </div>
              <div>
                <div className="form-hint">Grand Total</div>
                <div style={{ fontWeight: 700, color: '#1e3a5f', fontSize: 16 }}>
                  {formatCurrency(extracted.totalAmount, extracted.currency)}
                </div>
              </div>
            </div>

            {Array.isArray(extracted.lineItems) && extracted.lineItems.length > 0 && (
              <div className="table-wrap" style={{ border: '1px solid #e2e8f0', borderRadius: 10 }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Description</th>
                      <th className="td-right">Qty</th>
                      <th className="td-right">Unit Price</th>
                      <th className="td-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {extracted.lineItems.map((li, idx) => (
                      <tr key={idx}>
                        <td>{li.description || '—'}</td>
                        <td className="td-right">{li.quantity ?? '—'}</td>
                        <td className="td-right">
                          {formatCurrency(li.unitPrice, extracted.currency)}
                        </td>
                        <td className="td-right">
                          {formatCurrency(li.amount, extracted.currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="totals-box">
              <div className="totals-row">
                <span>Subtotal</span>
                <span>{formatCurrency(extracted.subtotal, extracted.currency)}</span>
              </div>
              <div className="totals-row">
                <span>Tax / VAT</span>
                <span>{formatCurrency(extracted.tax, extracted.currency)}</span>
              </div>
              <div className="totals-row grand">
                <span>Grand Total</span>
                <span>{formatCurrency(extracted.totalAmount, extracted.currency)}</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

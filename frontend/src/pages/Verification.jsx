import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ShieldCheck,
  AlertTriangle,
  Copy,
  Calculator,
  HelpCircle,
  CheckCircle2,
  FileSearch,
  CheckSquare,
  UploadCloud,
} from 'lucide-react';
import {
  getApiErrorMessage,
  getInvoiceById,
  updateInvoice,
} from '../services/api';
import { useInvoices } from '../hooks/useInvoices';
import { useToast } from '../hooks/useToast';
import InvoiceSelector from '../components/InvoiceSelector';
import { StatusBadge, DuplicateBadge } from '../components/StatusBadge';
import AlertBanner from '../components/AlertBanner';
import EmptyState from '../components/EmptyState';
import LoadingSpinner from '../components/LoadingSpinner';
import {
  formatCurrency,
  formatDateTime,
  humanizeFieldName,
} from '../utils/formatters';

export default function Verification() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { invoices, loading: listLoading, refresh: refreshList } = useInvoices(
    {},
    { fetchAll: true }
  );

  const [invoice, setInvoice] = useState(null);
  const [loading, setLoading] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifierName, setVerifierName] = useState('accounts-clerk');
  const [verifyNote, setVerifyNote] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState(null);

  const activeId = id || (invoices[0]?.id ? String(invoices[0].id) : '');

  const loadInvoice = useCallback(async (targetId) => {
    if (!targetId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await getInvoiceById(targetId);
      setInvoice(res.data);
      setConfirmed(false);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load verification details.'));
      setInvoice(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeId) {
      loadInvoice(activeId);
    }
  }, [activeId, loadInvoice]);

  const handleMarkVerified = async () => {
    if (!invoice || !confirmed || !verifierName.trim()) return;
    setVerifying(true);
    setError(null);
    try {
      const res = await updateInvoice(invoice.id, {
        updatedBy: verifierName.trim(),
        note:
          verifyNote.trim() ||
          'Verified extracted invoice data and warnings against source document.',
        markVerified: true,
      });
      setInvoice(res.data);
      setVerifyNote('');
      setConfirmed(false);
      refreshList();
      toast.success('Human verification recorded in audit trail.');
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Could not record human verification.');
      setError(msg);
      toast.error(msg);
    } finally {
      setVerifying(false);
    }
  };

  if (listLoading && !invoice) {
    return (
      <div className="card">
        <LoadingSpinner label="Loading invoices..." />
      </div>
    );
  }

  if (!listLoading && invoices.length === 0) {
    return (
      <div className="card">
        <EmptyState
          icon={UploadCloud}
          title="No invoices to verify"
          description="Upload a supplier invoice to run automated field, calculation, and duplicate checks."
          action={
            <Link to="/upload" className="btn btn-primary">
              <UploadCloud size={15} />
              <span>Upload Invoice</span>
            </Link>
          }
        />
      </div>
    );
  }

  const val = invoice?.validation || {};
  const dup = invoice?.duplicateCheck || {};
  const conf = invoice?.aiExtraction?.fieldConfidence || {};
  const isFinalized =
    invoice?.status === 'approved' || invoice?.status === 'rejected';

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h2>Verification & Anomaly Checks</h2>
          <p>
            Review missing fields, calculation mismatches, duplicate matches, and
            uncertain AI values before human verification.
          </p>
        </div>
        <div className="header-actions">
          <InvoiceSelector
            invoices={invoices}
            selectedId={activeId}
            onSelect={(nextId) => navigate(`/verification/${nextId}`)}
          />
        </div>
      </div>

      {error && <AlertBanner severity="error" message={error} />}

      {loading || !invoice ? (
        <div className="card">
          <LoadingSpinner label="Running verification view..." />
        </div>
      ) : (
        <>
          <div className="card">
            <div className="card-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <h3 className="card-title">
                  #{invoice.id} ·{' '}
                  {invoice.effectiveData?.vendorName || invoice.file?.originalName}
                </h3>
                <StatusBadge status={invoice.status} />
                <DuplicateBadge duplicateCheck={dup} />
              </div>
              <div className="header-actions">
                <Link
                  to={`/review/${invoice.id}`}
                  className="btn btn-secondary btn-sm"
                >
                  <FileSearch size={14} />
                  <span>Edit Fields</span>
                </Link>
                <Link
                  to={`/approvals/${invoice.id}`}
                  className="btn btn-primary btn-sm"
                >
                  <CheckSquare size={14} />
                  <span>Proceed to Approval</span>
                </Link>
              </div>
            </div>
            <div className="card-body">
              <AlertBanner
                severity={
                  !val.isValid || dup.isDuplicate
                    ? 'error'
                    : val.hasUncertainFields || dup.hasPossibleDuplicates
                      ? 'warning'
                      : 'success'
                }
                title="Validation Summary"
                message={val.summary || 'Pending validation.'}
              />
            </div>
          </div>

          <div className="grid-2">
            {/* Missing Fields */}
            <div className="card">
              <div className="card-header">
                <h3 className="card-title">
                  <AlertTriangle size={16} color="#dc2626" />
                  <span>Missing Required Fields</span>
                </h3>
                <span
                  className={`badge ${
                    val.missingFields?.length ? 'badge-rejected' : 'badge-approved'
                  }`}
                >
                  {val.missingFields?.length || 0} missing
                </span>
              </div>
              <div className="card-body">
                {val.missingFields?.length ? (
                  <div className="chip-list">
                    {val.missingFields.map((field) => (
                      <span key={field} className="chip chip-danger">
                        {humanizeFieldName(field)}
                      </span>
                    ))}
                  </div>
                ) : (
                  <div style={{ color: '#047857', display: 'flex', gap: 8, alignItems: 'center' }}>
                    <CheckCircle2 size={16} />
                    <span>All required fields are present.</span>
                  </div>
                )}
              </div>
            </div>

            {/* Uncertain AI Fields */}
            <div className="card">
              <div className="card-header">
                <h3 className="card-title">
                  <HelpCircle size={16} color="#d97706" />
                  <span>Uncertain AI-Extracted Values</span>
                </h3>
                <span
                  className={`badge ${
                    val.uncertainFields?.length ? 'badge-warning' : 'badge-approved'
                  }`}
                >
                  {val.uncertainFields?.length || 0} flagged
                </span>
              </div>
              <div className="card-body stack-sm">
                {val.uncertainFields?.length ? (
                  <div className="chip-list">
                    {val.uncertainFields.map((field) => (
                      <span key={field} className="chip chip-warning">
                        {humanizeFieldName(field)}
                        {typeof conf[field] === 'number'
                          ? ` (${Math.round(conf[field] * 100)}%)`
                          : ''}
                      </span>
                    ))}
                  </div>
                ) : (
                  <div style={{ color: '#047857', display: 'flex', gap: 8, alignItems: 'center' }}>
                    <CheckCircle2 size={16} />
                    <span>No uncertain fields flagged by Gemini AI.</span>
                  </div>
                )}
                {invoice.aiExtraction?.notes && (
                  <div className="form-hint" style={{ marginTop: 6 }}>
                    AI note: {invoice.aiExtraction.notes}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Calculation Mismatches */}
          <div className="card">
            <div className="card-header">
              <h3 className="card-title">
                <Calculator size={16} color="#1e3a5f" />
                <span>Total & Line-Item Calculation Checks</span>
              </h3>
              <span
                className={`badge ${
                  val.calculationErrors?.length ? 'badge-rejected' : 'badge-approved'
                }`}
              >
                {val.calculationErrors?.length
                  ? `${val.calculationErrors.length} mismatch(es)`
                  : 'Reconciled'}
              </span>
            </div>
            <div className="card-body">
              {val.calculationErrors?.length ? (
                <div className="stack-sm">
                  {val.calculationErrors.map((err, idx) => (
                    <AlertBanner key={idx} severity="error" title={err.code} message={err.message}>
                      <div style={{ fontSize: 12, marginTop: 4 }}>
                        Expected: <strong>{err.expected}</strong> · Found:{' '}
                        <strong>{err.actual}</strong> · Difference:{' '}
                        <strong>{err.difference}</strong>
                      </div>
                    </AlertBanner>
                  ))}
                </div>
              ) : (
                <div style={{ color: '#047857', display: 'flex', gap: 8, alignItems: 'center' }}>
                  <CheckCircle2 size={16} />
                  <span>
                    Subtotal, tax, line items, and grand total reconcile cleanly.
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Duplicate Warnings */}
          <div className="card">
            <div className="card-header">
              <h3 className="card-title">
                <Copy size={16} color="#d97706" />
                <span>Duplicate Invoice Detection</span>
              </h3>
              <span
                className={`badge ${
                  dup.isDuplicate
                    ? 'badge-rejected'
                    : dup.hasPossibleDuplicates
                      ? 'badge-warning'
                      : 'badge-approved'
                }`}
              >
                {dup.status?.replace(/_/g, ' ') || 'unchecked'}
              </span>
            </div>
            <div className="card-body">
              {dup.matches?.length ? (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Matched Invoice</th>
                        <th>Match Type</th>
                        <th>Vendor Similarity</th>
                        <th>Total</th>
                        <th>Reasons</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {dup.matches.map((m, idx) => (
                        <tr key={idx}>
                          <td>
                            <div className="vendor-cell">
                              <strong>
                                #{m.invoiceId} · {m.vendorName || '—'}
                              </strong>
                              <span>Inv: {m.invoiceNumber || '—'}</span>
                            </div>
                          </td>
                          <td>
                            <span
                              className={`badge ${
                                m.matchType === 'exact_duplicate'
                                  ? 'badge-rejected'
                                  : 'badge-warning'
                              }`}
                            >
                              {m.matchType.replace(/_/g, ' ')}
                            </span>
                          </td>
                          <td className="td-mono">
                            {Math.round((m.vendorSimilarity || 0) * 100)}%
                          </td>
                          <td className="td-mono">
                            {formatCurrency(m.totalAmount, m.currency)}
                          </td>
                          <td style={{ fontSize: 12.5, color: '#475569' }}>
                            {(m.reasons || []).join(' ')}
                          </td>
                          <td className="td-right">
                            <Link
                              to={`/review/${m.invoiceId}`}
                              className="btn btn-secondary btn-sm"
                            >
                              View #{m.invoiceId}
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div style={{ color: '#047857', display: 'flex', gap: 8, alignItems: 'center' }}>
                  <CheckCircle2 size={16} />
                  <span>No exact or possible duplicate invoices found.</span>
                </div>
              )}
            </div>
          </div>

          {/* Human Verification Gate */}
          <div className="card">
            <div className="card-header">
              <h3 className="card-title">
                <ShieldCheck size={17} color="#2563eb" />
                <span>Human Verification Gate</span>
              </h3>
              <span
                className={`badge ${
                  invoice.humanVerification?.verified
                    ? 'badge-approved'
                    : 'badge-warning'
                }`}
              >
                {invoice.humanVerification?.verified ? 'Verified' : 'Awaiting Human Check'}
              </span>
            </div>
            <div className="card-body stack-md">
              {invoice.humanVerification?.verified ? (
                <AlertBanner
                  severity="success"
                  title="Invoice verified by human reviewer"
                  message={`Verified by ${invoice.humanVerification.verifiedBy} on ${formatDateTime(
                    invoice.humanVerification.verifiedAt
                  )}.`}
                />
              ) : isFinalized ? (
                <AlertBanner
                  severity="info"
                  message={`This invoice has already been ${invoice.status}.`}
                />
              ) : (
                <>
                  <div className="form-grid">
                    <div className="form-group">
                      <label className="form-label" htmlFor="verifierName">
                        Verifying Clerk *
                      </label>
                      <input
                        id="verifierName"
                        type="text"
                        className="form-control"
                        value={verifierName}
                        onChange={(e) => setVerifierName(e.target.value)}
                        placeholder="clerk.name@council.gov.uk"
                      />
                    </div>
                    <div className="form-group">
                      <label className="form-label" htmlFor="verifyNote">
                        Verification Note
                      </label>
                      <input
                        id="verifyNote"
                        type="text"
                        className="form-control"
                        value={verifyNote}
                        onChange={(e) => setVerifyNote(e.target.value)}
                        placeholder="e.g. Matches original PDF and PO reference"
                      />
                    </div>
                  </div>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(e) => setConfirmed(e.target.checked)}
                    />
                    <div>
                      <div style={{ fontWeight: 600, color: '#0f1e36' }}>
                        I have personally verified this invoice against the uploaded document
                      </div>
                      <div style={{ fontSize: 12.5, color: '#64748b' }}>
                        AI extraction alone can never approve an invoice. Checking this box
                        records your sign-off before final approval.
                      </div>
                    </div>
                  </label>
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={!confirmed || !verifierName.trim() || verifying}
                      onClick={handleMarkVerified}
                    >
                      <ShieldCheck size={15} />
                      <span>
                        {verifying ? 'Recording...' : 'Confirm Human Verification'}
                      </span>
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

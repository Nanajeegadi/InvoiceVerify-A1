import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  CheckCircle2,
  XCircle,
  FileSearch,
  ShieldAlert,
  UploadCloud,
} from 'lucide-react';
import {
  approveInvoice,
  getApiErrorMessage,
  getInvoiceById,
  rejectInvoice,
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
  formatDate,
  formatDateTime,
  hasDuplicateFlag,
} from '../utils/formatters';

export default function ApprovalManagement() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { invoices, loading: listLoading, refresh: refreshList } = useInvoices(
    {},
    { fetchAll: true }
  );

  const [invoice, setInvoice] = useState(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [blockingIssues, setBlockingIssues] = useState([]);

  const [reviewedBy, setReviewedBy] = useState('finance.officer@council.gov.uk');
  const [confirmHumanVerification, setConfirmHumanVerification] = useState(false);
  const [approvalNote, setApprovalNote] = useState('');
  const [acknowledgeDuplicate, setAcknowledgeDuplicate] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [rejectReason, setRejectReason] = useState('');

  const activeId = id || (invoices[0]?.id ? String(invoices[0].id) : '');

  const loadInvoice = useCallback(async (targetId) => {
    if (!targetId) return;
    setLoading(true);
    setError(null);
    setBlockingIssues([]);
    try {
      const res = await getInvoiceById(targetId);
      setInvoice(res.data);
      setConfirmHumanVerification(Boolean(res.data?.humanVerification?.verified));
      setAcknowledgeDuplicate(false);
      setOverrideReason('');
      setApprovalNote('');
      setRejectReason('');
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load invoice for approval.'));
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

  const handleApprove = async () => {
    if (!invoice) return;
    if (!reviewedBy.trim()) {
      toast.error('Please enter the approving officer name or email.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setBlockingIssues([]);

    try {
      const payload = {
        reviewedBy: reviewedBy.trim(),
        confirmHumanVerification,
        note: approvalNote.trim() || undefined,
      };
      if (hasDuplicateFlag(invoice) && acknowledgeDuplicate) {
        payload.acknowledgeDuplicate = true;
        payload.overrideReason = overrideReason.trim();
      }

      const res = await approveInvoice(invoice.id, payload);
      setInvoice(res.data);
      refreshList();
      toast.success(`Invoice #${invoice.id} approved.`);
    } catch (err) {
      const data = err.response?.data;
      if (Array.isArray(data?.blockingIssues)) {
        setBlockingIssues(data.blockingIssues);
      }
      const msg = getApiErrorMessage(err, 'Approval was blocked.');
      setError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async () => {
    if (!invoice) return;
    if (!reviewedBy.trim()) {
      toast.error('Please enter the reviewing officer name or email.');
      return;
    }
    if (!rejectReason.trim()) {
      toast.error('A rejection reason is required.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setBlockingIssues([]);

    try {
      const res = await rejectInvoice(invoice.id, {
        reviewedBy: reviewedBy.trim(),
        reason: rejectReason.trim(),
      });
      setInvoice(res.data);
      refreshList();
      toast.info(`Invoice #${invoice.id} rejected.`);
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Rejection failed.');
      setError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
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
          title="No invoices awaiting decision"
          description="Upload and review supplier invoices before managing approvals or rejections."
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

  const isFinalized =
    invoice?.status === 'approved' || invoice?.status === 'rejected';
  const duplicateFlag = hasDuplicateFlag(invoice);

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h2>Approval Management</h2>
          <p>
            Approve verified invoices for payment or reject invoices with a documented
            reason. Every decision is stored in the SQLite history table.
          </p>
        </div>
        <div className="header-actions">
          <InvoiceSelector
            invoices={invoices}
            selectedId={activeId}
            onSelect={(nextId) => navigate(`/approvals/${nextId}`)}
          />
        </div>
      </div>

      {error && <AlertBanner severity="error" title="Action Blocked" message={error} />}

      {blockingIssues.length > 0 && (
        <div className="stack-sm">
          {blockingIssues.map((issue, idx) => (
            <AlertBanner
              key={idx}
              severity="error"
              title={issue.code}
              message={issue.message}
            />
          ))}
        </div>
      )}

      {loading || !invoice ? (
        <div className="card">
          <LoadingSpinner label="Loading invoice decision details..." />
        </div>
      ) : (
        <>
          <div className="card">
            <div className="card-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <h3 className="card-title">
                  Invoice #{invoice.id} ·{' '}
                  {invoice.effectiveData?.vendorName || invoice.file?.originalName}
                </h3>
                <StatusBadge status={invoice.status} />
                <DuplicateBadge duplicateCheck={invoice.duplicateCheck} />
              </div>
              <div className="header-actions">
                <Link
                  to={`/review/${invoice.id}`}
                  className="btn btn-secondary btn-sm"
                >
                  <FileSearch size={14} />
                  <span>Edit Invoice</span>
                </Link>
                <Link
                  to={`/verification/${invoice.id}`}
                  className="btn btn-secondary btn-sm"
                >
                  <ShieldAlert size={14} />
                  <span>Verification</span>
                </Link>
              </div>
            </div>
            <div className="card-body">
              <div className="form-grid-3">
                <div>
                  <div className="form-hint">Invoice Number</div>
                  <div style={{ fontWeight: 600 }}>
                    {invoice.effectiveData?.invoiceNumber || '—'}
                  </div>
                </div>
                <div>
                  <div className="form-hint">Invoice Date / Due Date</div>
                  <div>
                    {formatDate(invoice.effectiveData?.invoiceDate)} /{' '}
                    {formatDate(invoice.effectiveData?.dueDate)}
                  </div>
                </div>
                <div>
                  <div className="form-hint">Grand Total</div>
                  <div style={{ fontWeight: 700, fontSize: 17, color: '#0f1e36' }}>
                    {formatCurrency(
                      invoice.effectiveData?.totalAmount,
                      invoice.effectiveData?.currency
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {isFinalized ? (
            <AlertBanner
              severity={invoice.status === 'approved' ? 'success' : 'error'}
              title={`Invoice has been ${invoice.status}`}
              message={`Decided by ${invoice.decision?.decidedBy || 'unknown'} on ${formatDateTime(
                invoice.decision?.decidedAt
              )}. Reason: ${invoice.decision?.reason || '—'}`}
            />
          ) : (
            <>
              <div className="card">
                <div className="card-body">
                  <div className="form-group" style={{ maxWidth: 420 }}>
                    <label className="form-label" htmlFor="reviewedBy">
                      Reviewing / Approving Officer *
                    </label>
                    <input
                      id="reviewedBy"
                      type="text"
                      className="form-control"
                      value={reviewedBy}
                      onChange={(e) => setReviewedBy(e.target.value)}
                      placeholder="officer.name@council.gov.uk"
                    />
                  </div>
                </div>
              </div>

              <div className="grid-2">
                {/* Approve Panel */}
                <div className="card">
                  <div className="card-header">
                    <h3 className="card-title">
                      <CheckCircle2 size={17} color="#059669" />
                      <span>Approve for Payment</span>
                    </h3>
                  </div>
                  <div className="card-body stack-md">
                    {!invoice.validation?.isValid && (
                      <AlertBanner
                        severity="error"
                        message="Validation issues must be resolved in Invoice Review before approval will succeed."
                      />
                    )}

                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={confirmHumanVerification}
                        onChange={(e) =>
                          setConfirmHumanVerification(e.target.checked)
                        }
                      />
                      <div>
                        <div style={{ fontWeight: 600, color: '#0f1e36' }}>
                          Confirm Human Verification *
                        </div>
                        <div style={{ fontSize: 12.5, color: '#64748b' }}>
                          Required before approval. Confirms a clerk checked all fields
                          against the original supplier document.
                        </div>
                      </div>
                    </label>

                    {duplicateFlag && (
                      <div className="stack-sm">
                        <AlertBanner
                          severity="warning"
                          title="Duplicate Warning Active"
                          message="Approval is blocked unless you explicitly acknowledge the duplicate warning and document an override reason."
                        />
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={acknowledgeDuplicate}
                            onChange={(e) =>
                              setAcknowledgeDuplicate(e.target.checked)
                            }
                          />
                          <div>
                            <div style={{ fontWeight: 600, color: '#92400e' }}>
                              Acknowledge Duplicate Override
                            </div>
                          </div>
                        </label>
                        {acknowledgeDuplicate && (
                          <div className="form-group">
                            <label className="form-label" htmlFor="overrideReason">
                              Override Reason (Mandatory) *
                            </label>
                            <textarea
                              id="overrideReason"
                              rows={2}
                              className="form-control"
                              value={overrideReason}
                              onChange={(e) => setOverrideReason(e.target.value)}
                              placeholder="Explain why this invoice should be paid despite duplicate warning..."
                            />
                          </div>
                        )}
                      </div>
                    )}

                    <div className="form-group">
                      <label className="form-label" htmlFor="approvalNote">
                        Approval Note (Optional)
                      </label>
                      <textarea
                        id="approvalNote"
                        rows={2}
                        className="form-control"
                        value={approvalNote}
                        onChange={(e) => setApprovalNote(e.target.value)}
                        placeholder="e.g. Checked against PO-8821 and goods received note."
                      />
                    </div>
                  </div>
                  <div className="card-footer">
                    <span className="form-hint">Logs permanently in SQLite</span>
                    <button
                      type="button"
                      className="btn btn-success"
                      disabled={submitting}
                      onClick={handleApprove}
                    >
                      <CheckCircle2 size={15} />
                      <span>{submitting ? 'Submitting...' : 'Approve Invoice'}</span>
                    </button>
                  </div>
                </div>

                {/* Reject Panel */}
                <div className="card">
                  <div className="card-header">
                    <h3 className="card-title">
                      <XCircle size={17} color="#dc2626" />
                      <span>Reject Invoice</span>
                    </h3>
                  </div>
                  <div className="card-body stack-md">
                    <div className="form-group">
                      <label className="form-label" htmlFor="rejectReason">
                        Rejection Reason (Required) *
                      </label>
                      <textarea
                        id="rejectReason"
                        rows={5}
                        className="form-control"
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder="e.g. Duplicate submission of INV-2026-0042 already paid, or invalid VAT calculation..."
                      />
                      <span className="form-hint">
                        Rejected invoices are locked from further edits and retained in
                        the audit trail.
                      </span>
                    </div>
                  </div>
                  <div className="card-footer">
                    <span className="form-hint">Mandatory reason logged</span>
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={submitting || !rejectReason.trim()}
                      onClick={handleReject}
                    >
                      <XCircle size={15} />
                      <span>{submitting ? 'Submitting...' : 'Reject Invoice'}</span>
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}

          {/* Decision History Table */}
          <div className="card">
            <div className="card-header">
              <h3 className="card-title">Approval & Rejection History</h3>
            </div>
            {invoice.decisionHistory?.length ? (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Decision</th>
                      <th>Officer</th>
                      <th>Reason</th>
                      <th>Override</th>
                      <th className="td-right">Snapshot Total</th>
                      <th>Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoice.decisionHistory.map((d) => (
                      <tr key={d.id}>
                        <td>
                          <StatusBadge status={d.decision} />
                        </td>
                        <td style={{ fontWeight: 500 }}>{d.decidedBy}</td>
                        <td>{d.reason || '—'}</td>
                        <td>
                          {d.duplicateOverride ? (
                            <span className="badge badge-warning">
                              Yes: {d.overrideReason}
                            </span>
                          ) : (
                            'No'
                          )}
                        </td>
                        <td className="td-right">
                          {formatCurrency(d.snapshotTotalAmount, d.snapshotCurrency)}
                        </td>
                        <td style={{ fontSize: 12.5, color: '#64748b' }}>
                          {formatDateTime(d.decidedAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="card-body" style={{ color: '#64748b' }}>
                No approval or rejection decisions recorded for this invoice yet.
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Save,
  Plus,
  Trash2,
  ShieldAlert,
  CheckSquare,
  RefreshCw,
  UploadCloud,
} from 'lucide-react';
import {
  extractInvoice,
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
  round2,
} from '../utils/formatters';

function toFormState(inv) {
  const eff = inv?.effectiveData || {};
  return {
    vendorName: eff.vendorName ?? '',
    vendorAddress: eff.vendorAddress ?? '',
    invoiceNumber: eff.invoiceNumber ?? '',
    invoiceDate: eff.invoiceDate ?? '',
    dueDate: eff.dueDate ?? '',
    currency: eff.currency ?? 'GBP',
    subtotal: eff.subtotal ?? '',
    tax: eff.tax ?? '',
    totalAmount: eff.totalAmount ?? '',
    lineItems: Array.isArray(eff.lineItems)
      ? eff.lineItems.map((li) => ({
          description: li.description ?? '',
          quantity: li.quantity ?? '',
          unitPrice: li.unitPrice ?? '',
          amount: li.amount ?? '',
        }))
      : [],
  };
}

function toNullableNum(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export default function InvoiceReview() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { invoices, loading: listLoading, refresh: refreshList } = useInvoices(
    {},
    { fetchAll: true }
  );

  const [invoice, setInvoice] = useState(null);
  const [alerts, setAlerts] = useState([]);
  const [form, setForm] = useState(null);
  const [updatedBy, setUpdatedBy] = useState('accounts-clerk');
  const [note, setNote] = useState('');
  const [markVerified, setMarkVerified] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reExtracting, setReExtracting] = useState(false);
  const [error, setError] = useState(null);

  const activeId = id || (invoices[0]?.id ? String(invoices[0].id) : '');

  const loadInvoice = useCallback(async (targetId) => {
    if (!targetId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await getInvoiceById(targetId);
      setInvoice(res.data);
      setAlerts(res.alerts || []);
      setForm(toFormState(res.data));
      setMarkVerified(false);
      setNote('');
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load invoice details.'));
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

  const isFinalized =
    invoice?.status === 'approved' || invoice?.status === 'rejected';

  const handleLineItemChange = (index, field, value) => {
    setForm((prev) => {
      const next = [...prev.lineItems];
      next[index] = { ...next[index], [field]: value };
      return { ...prev, lineItems: next };
    });
  };

  const addLineItem = () => {
    setForm((prev) => ({
      ...prev,
      lineItems: [
        ...prev.lineItems,
        { description: '', quantity: 1, unitPrice: 0, amount: 0 },
      ],
    }));
  };

  const removeLineItem = (index) => {
    setForm((prev) => ({
      ...prev,
      lineItems: prev.lineItems.filter((_, i) => i !== index),
    }));
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!invoice || !form) return;
    if (!updatedBy.trim()) {
      toast.error('Please enter your name or email in "Updated By" for the audit trail.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const payload = {
        updatedBy: updatedBy.trim(),
        note: note.trim() || undefined,
        markVerified,
        vendorName: form.vendorName.trim() || null,
        vendorAddress: form.vendorAddress.trim() || null,
        invoiceNumber: form.invoiceNumber.trim() || null,
        invoiceDate: form.invoiceDate.trim() || null,
        dueDate: form.dueDate.trim() || null,
        currency: form.currency.trim().toUpperCase() || null,
        subtotal: toNullableNum(form.subtotal),
        tax: toNullableNum(form.tax),
        totalAmount: toNullableNum(form.totalAmount),
        lineItems: form.lineItems.map((li) => ({
          description: li.description.trim() || null,
          quantity: toNullableNum(li.quantity),
          unitPrice: toNullableNum(li.unitPrice),
          amount: toNullableNum(li.amount),
        })),
      };

      const res = await updateInvoice(invoice.id, payload);
      setInvoice(res.data);
      setAlerts(res.alerts || []);
      setForm(toFormState(res.data));
      setNote('');
      setMarkVerified(false);
      refreshList();
      toast.success(res.message || 'Invoice corrections saved.');
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Failed to save corrections.');
      setError(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleReExtract = async () => {
    if (!invoice) return;
    setReExtracting(true);
    setError(null);
    try {
      const res = await extractInvoice({
        invoiceId: invoice.id,
        requestedBy: updatedBy.trim() || 'accounts-clerk',
      });
      setInvoice(res.data);
      setAlerts(res.alerts || []);
      setForm(toFormState(res.data));
      refreshList();
      toast.success('AI extraction refreshed.');
    } catch (err) {
      if (err.response?.data?.data) {
        setInvoice(err.response.data.data);
        setAlerts(err.response.data.alerts || []);
      }
      const msg = getApiErrorMessage(err, 'AI extraction failed.');
      setError(msg);
      toast.warning(msg);
    } finally {
      setReExtracting(false);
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
          title="No invoices available to review"
          description="Upload a supplier invoice first so you can inspect and edit extracted fields."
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

  const lineItemsSum = form
    ? round2(
        form.lineItems.reduce((sum, li) => {
          const amt = toNullableNum(li.amount);
          return sum + (amt ?? 0);
        }, 0)
      )
    : 0;

  const missingSet = new Set(invoice?.validation?.missingFields || []);
  const uncertainSet = new Set(invoice?.validation?.uncertainFields || []);
  const errorFields = new Set(
    (invoice?.validation?.calculationErrors || []).map((e) => e.field)
  );

  const fieldClass = (name) => {
    if (missingSet.has(name) || errorFields.has(name)) return 'form-control input-error';
    if (uncertainSet.has(name)) return 'form-control input-warning';
    return 'form-control';
  };

  const diffFields = [
    'vendorName',
    'vendorAddress',
    'invoiceNumber',
    'invoiceDate',
    'dueDate',
    'currency',
    'subtotal',
    'tax',
    'totalAmount',
  ];

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h2>Invoice Review & Corrections</h2>
          <p>
            Edit extracted invoice data while preserving the original AI output separately
            for audit compliance.
          </p>
        </div>
        <div className="header-actions">
          <InvoiceSelector
            invoices={invoices}
            selectedId={activeId}
            onSelect={(nextId) => navigate(`/review/${nextId}`)}
          />
        </div>
      </div>

      {error && <AlertBanner severity="error" message={error} />}

      {loading || !invoice || !form ? (
        <div className="card">
          <LoadingSpinner label="Loading invoice details..." />
        </div>
      ) : (
        <>
          <div className="card">
            <div className="card-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <h3 className="card-title">
                  Invoice #{invoice.id} — {invoice.file?.originalName}
                </h3>
                <StatusBadge status={invoice.status} />
                <DuplicateBadge duplicateCheck={invoice.duplicateCheck} />
              </div>
              <div className="header-actions">
                {!isFinalized && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleReExtract}
                    disabled={reExtracting}
                  >
                    <RefreshCw size={14} className={reExtracting ? 'spin' : ''} />
                    <span>{reExtracting ? 'Extracting...' : 'Re-run AI Extract'}</span>
                  </button>
                )}
                <Link
                  to={`/verification/${invoice.id}`}
                  className="btn btn-secondary btn-sm"
                >
                  <ShieldAlert size={14} />
                  <span>Verification</span>
                </Link>
                <Link
                  to={`/approvals/${invoice.id}`}
                  className="btn btn-navy btn-sm"
                >
                  <CheckSquare size={14} />
                  <span>Approve / Reject</span>
                </Link>
              </div>
            </div>

            <form onSubmit={handleSave}>
              <div className="card-body stack-lg">
                {isFinalized && (
                  <AlertBanner
                    severity={invoice.status === 'approved' ? 'success' : 'error'}
                    title={`Invoice is ${invoice.status}`}
                    message="Finalized invoices are locked from further edits to preserve the audit trail."
                  />
                )}

                {alerts.length > 0 && (
                  <div className="stack-sm">
                    {alerts.map((a, idx) => (
                      <AlertBanner
                        key={idx}
                        severity={a.severity === 'error' ? 'error' : 'warning'}
                        message={a.message}
                      />
                    ))}
                  </div>
                )}

                <div className="form-grid">
                  <div className="form-group">
                    <label className="form-label" htmlFor="vendorName">
                      Vendor Name *
                    </label>
                    <input
                      id="vendorName"
                      type="text"
                      className={fieldClass('vendorName')}
                      value={form.vendorName}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, vendorName: e.target.value }))
                      }
                      disabled={isFinalized}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="invoiceNumber">
                      Invoice Number *
                    </label>
                    <input
                      id="invoiceNumber"
                      type="text"
                      className={fieldClass('invoiceNumber')}
                      value={form.invoiceNumber}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, invoiceNumber: e.target.value }))
                      }
                      disabled={isFinalized}
                    />
                  </div>
                  <div className="form-group full">
                    <label className="form-label" htmlFor="vendorAddress">
                      Vendor Address
                    </label>
                    <input
                      id="vendorAddress"
                      type="text"
                      className={fieldClass('vendorAddress')}
                      value={form.vendorAddress}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, vendorAddress: e.target.value }))
                      }
                      disabled={isFinalized}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="invoiceDate">
                      Invoice Date (YYYY-MM-DD) *
                    </label>
                    <input
                      id="invoiceDate"
                      type="date"
                      className={fieldClass('invoiceDate')}
                      value={form.invoiceDate}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, invoiceDate: e.target.value }))
                      }
                      disabled={isFinalized}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="dueDate">
                      Due Date (YYYY-MM-DD)
                    </label>
                    <input
                      id="dueDate"
                      type="date"
                      className={fieldClass('dueDate')}
                      value={form.dueDate}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, dueDate: e.target.value }))
                      }
                      disabled={isFinalized}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="currency">
                      Currency (ISO 4217) *
                    </label>
                    <input
                      id="currency"
                      type="text"
                      maxLength={3}
                      className={fieldClass('currency')}
                      value={form.currency}
                      onChange={(e) =>
                        setForm((p) => ({
                          ...p,
                          currency: e.target.value.toUpperCase(),
                        }))
                      }
                      disabled={isFinalized}
                    />
                  </div>
                </div>

                {/* Line Items */}
                <div className="stack-sm">
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <h4 style={{ margin: 0, color: '#0f1e36' }}>Line Items</h4>
                    {!isFinalized && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={addLineItem}
                      >
                        <Plus size={14} />
                        <span>Add Line Item</span>
                      </button>
                    )}
                  </div>

                  <div
                    className="table-wrap"
                    style={{ border: '1px solid #e2e8f0', borderRadius: 10 }}
                  >
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Description</th>
                          <th style={{ width: 110 }}>Qty</th>
                          <th style={{ width: 140 }}>Unit Price</th>
                          <th style={{ width: 140 }}>Amount</th>
                          {!isFinalized && <th style={{ width: 56 }}></th>}
                        </tr>
                      </thead>
                      <tbody>
                        {form.lineItems.length === 0 ? (
                          <tr>
                            <td
                              colSpan={isFinalized ? 4 : 5}
                              style={{ textAlign: 'center', color: '#64748b' }}
                            >
                              No line items extracted. Add items manually if present on the
                              supplier invoice.
                            </td>
                          </tr>
                        ) : (
                          form.lineItems.map((li, idx) => (
                            <tr key={idx}>
                              <td>
                                <input
                                  type="text"
                                  className="form-control"
                                  value={li.description}
                                  disabled={isFinalized}
                                  onChange={(e) =>
                                    handleLineItemChange(idx, 'description', e.target.value)
                                  }
                                />
                              </td>
                              <td>
                                <input
                                  type="number"
                                  step="any"
                                  className="form-control td-right"
                                  value={li.quantity}
                                  disabled={isFinalized}
                                  onChange={(e) =>
                                    handleLineItemChange(idx, 'quantity', e.target.value)
                                  }
                                />
                              </td>
                              <td>
                                <input
                                  type="number"
                                  step="any"
                                  className="form-control td-right"
                                  value={li.unitPrice}
                                  disabled={isFinalized}
                                  onChange={(e) =>
                                    handleLineItemChange(idx, 'unitPrice', e.target.value)
                                  }
                                />
                              </td>
                              <td>
                                <input
                                  type="number"
                                  step="any"
                                  className="form-control td-right"
                                  value={li.amount}
                                  disabled={isFinalized}
                                  onChange={(e) =>
                                    handleLineItemChange(idx, 'amount', e.target.value)
                                  }
                                />
                              </td>
                              {!isFinalized && (
                                <td>
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    onClick={() => removeLineItem(idx)}
                                    title="Remove row"
                                  >
                                    <Trash2 size={14} color="#dc2626" />
                                  </button>
                                </td>
                              )}
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                  <div className="form-hint" style={{ textAlign: 'right' }}>
                    Sum of displayed line item amounts:{' '}
                    <strong>{formatCurrency(lineItemsSum, form.currency)}</strong>
                  </div>
                </div>

                {/* Totals */}
                <div className="form-grid-3">
                  <div className="form-group">
                    <label className="form-label" htmlFor="subtotal">
                      Subtotal
                    </label>
                    <input
                      id="subtotal"
                      type="number"
                      step="any"
                      className={fieldClass('subtotal')}
                      value={form.subtotal}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, subtotal: e.target.value }))
                      }
                      disabled={isFinalized}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="tax">
                      Tax / VAT
                    </label>
                    <input
                      id="tax"
                      type="number"
                      step="any"
                      className={fieldClass('tax')}
                      value={form.tax}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, tax: e.target.value }))
                      }
                      disabled={isFinalized}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="totalAmount">
                      Grand Total *
                    </label>
                    <input
                      id="totalAmount"
                      type="number"
                      step="any"
                      className={fieldClass('totalAmount')}
                      value={form.totalAmount}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, totalAmount: e.target.value }))
                      }
                      disabled={isFinalized}
                    />
                  </div>
                </div>

                {!isFinalized && (
                  <div className="form-grid">
                    <div className="form-group">
                      <label className="form-label" htmlFor="updatedBy">
                        Updated By (Required for Audit Trail) *
                      </label>
                      <input
                        id="updatedBy"
                        type="text"
                        className="form-control"
                        value={updatedBy}
                        onChange={(e) => setUpdatedBy(e.target.value)}
                        placeholder="clerk.name@council.gov.uk"
                        required
                      />
                    </div>
                    <div className="form-group">
                      <label className="form-label" htmlFor="correctionNote">
                        Correction Note
                      </label>
                      <input
                        id="correctionNote"
                        type="text"
                        className="form-control"
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder="Reason for edits (e.g. fixed OCR digit)"
                      />
                    </div>
                    <div className="form-group full">
                      <label className="checkbox-row">
                        <input
                          type="checkbox"
                          checked={markVerified}
                          onChange={(e) => setMarkVerified(e.target.checked)}
                        />
                        <div>
                          <div style={{ fontWeight: 600, color: '#0f1e36' }}>
                            Mark as Human Verified
                          </div>
                          <div style={{ fontSize: 12.5, color: '#64748b' }}>
                            Confirm you checked these fields against the original supplier
                            document.
                          </div>
                        </div>
                      </label>
                    </div>
                  </div>
                )}
              </div>

              {!isFinalized && (
                <div className="card-footer">
                  <span style={{ fontSize: 12.5, color: '#64748b' }}>
                    Original AI extraction is preserved separately on save.
                  </span>
                  <button type="submit" className="btn btn-primary" disabled={saving}>
                    <Save size={15} />
                    <span>{saving ? 'Saving...' : 'Save Corrections'}</span>
                  </button>
                </div>
              )}
            </form>
          </div>

          <div className="grid-2">
            {/* Original vs Corrected Comparison */}
            <div className="card">
              <div className="card-header">
                <h3 className="card-title">Original AI vs Corrected Data</h3>
              </div>
              <div className="table-wrap">
                <table className="data-table diff-table">
                  <thead>
                    <tr>
                      <th>Field</th>
                      <th>Original AI</th>
                      <th>Effective (Current)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {diffFields.map((field) => {
                      const origVal = invoice.originalExtracted?.[field] ?? null;
                      const effVal = invoice.effectiveData?.[field] ?? null;
                      const changed = JSON.stringify(origVal) !== JSON.stringify(effVal);
                      return (
                        <tr key={field}>
                          <td style={{ fontWeight: 500 }}>{humanizeFieldName(field)}</td>
                          <td style={{ color: '#64748b' }}>
                            {origVal !== null ? String(origVal) : '—'}
                          </td>
                          <td className={changed ? 'diff-changed' : ''}>
                            {effVal !== null ? String(effVal) : '—'}
                            {changed && (
                              <span
                                className="badge badge-info"
                                style={{ marginLeft: 8 }}
                              >
                                Edited
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Audit Trail */}
            <div className="card">
              <div className="card-header">
                <h3 className="card-title">Audit Trail</h3>
              </div>
              <div className="card-body">
                {(!invoice.auditTrail || invoice.auditTrail.length === 0) ? (
                  <div style={{ color: '#64748b' }}>No audit entries recorded.</div>
                ) : (
                  <div className="timeline">
                    {invoice.auditTrail.map((entry) => {
                      const dotClass =
                        entry.action === 'APPROVED'
                          ? 'approved'
                          : entry.action === 'REJECTED'
                            ? 'rejected'
                            : entry.action === 'AI_EXTRACTION_FAILED'
                              ? 'warning'
                              : '';
                      return (
                        <div key={entry.id} className="timeline-item">
                          <span className={`timeline-dot ${dotClass}`} />
                          <div className="timeline-body">
                            <div className="timeline-meta">
                              <strong style={{ color: '#0f1e36', fontSize: 13 }}>
                                {entry.action.replace(/_/g, ' ')}
                              </strong>
                              <span style={{ fontSize: 12, color: '#64748b' }}>
                                by {entry.actor}
                              </span>
                              <span style={{ fontSize: 12, color: '#94a3b8' }}>
                                · {formatDateTime(entry.timestamp)}
                              </span>
                            </div>
                            {entry.note && (
                              <div style={{ fontSize: 13, color: '#475569' }}>
                                {entry.note}
                              </div>
                            )}
                            {Array.isArray(entry.changes) && entry.changes.length > 0 && (
                              <div className="timeline-changes">
                                {entry.changes.map((c, idx) => (
                                  <div key={idx}>
                                    <strong>{humanizeFieldName(c.field)}:</strong>{' '}
                                    {JSON.stringify(c.before)} →{' '}
                                    <strong>{JSON.stringify(c.after)}</strong>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

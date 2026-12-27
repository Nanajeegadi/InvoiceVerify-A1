import React, { useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  FileText,
  Clock,
  CheckCircle2,
  XCircle,
  Copy,
  RefreshCw,
  UploadCloud,
  ArrowRight,
  AlertTriangle,
} from 'lucide-react';
import { useInvoices } from '../hooks/useInvoices';
import StatCard from '../components/StatCard';
import { StatusBadge, DuplicateBadge } from '../components/StatusBadge';
import AlertBanner from '../components/AlertBanner';
import EmptyState from '../components/EmptyState';
import LoadingSpinner from '../components/LoadingSpinner';
import {
  formatCurrency,
  formatDateTime,
  hasDuplicateFlag,
} from '../utils/formatters';

export default function Dashboard() {
  const { invoices, loading, error, refresh } = useInvoices({}, { fetchAll: true });

  const stats = useMemo(() => {
    const total = invoices.length;
    const pending = invoices.filter((i) =>
      ['uploaded', 'pending_review', 'needs_review'].includes(i.status)
    ).length;
    const needsReview = invoices.filter((i) => i.status === 'needs_review').length;
    const approved = invoices.filter((i) => i.status === 'approved').length;
    const rejected = invoices.filter((i) => i.status === 'rejected').length;
    const duplicates = invoices.filter((i) => hasDuplicateFlag(i)).length;
    const mathErrors = invoices.filter(
      (i) => i.validation?.hasCalculationMismatch
    ).length;
    const approvedTotal = invoices
      .filter((i) => i.status === 'approved' && typeof i.effectiveData?.totalAmount === 'number')
      .reduce((sum, i) => sum + i.effectiveData.totalAmount, 0);

    return {
      total,
      pending,
      needsReview,
      approved,
      rejected,
      duplicates,
      mathErrors,
      approvedTotal,
    };
  }, [invoices]);

  const recentInvoices = useMemo(() => invoices.slice(0, 6), [invoices]);

  const duplicateInvoices = useMemo(
    () => invoices.filter((i) => hasDuplicateFlag(i)).slice(0, 5),
    [invoices]
  );

  const statusBreakdown = [
    {
      label: 'Needs Review',
      count: stats.needsReview,
      color: '#d97706',
    },
    {
      label: 'Pending Review',
      count: invoices.filter((i) => i.status === 'pending_review').length,
      color: '#2563eb',
    },
    {
      label: 'Uploaded (Unextracted)',
      count: invoices.filter((i) => i.status === 'uploaded').length,
      color: '#64748b',
    },
    {
      label: 'Approved',
      count: stats.approved,
      color: '#059669',
    },
    {
      label: 'Rejected',
      count: stats.rejected,
      color: '#dc2626',
    },
  ];

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h2>Dashboard Overview</h2>
          <p>
            Track supplier invoices awaiting verification and approval.
          </p>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={refresh}
            disabled={loading}
          >
            <RefreshCw size={15} className={loading ? 'spin' : ''} />
            <span>Refresh</span>
          </button>
          <Link to="/upload" className="btn btn-primary">
            <UploadCloud size={15} />
            <span>Upload Invoice</span>
          </Link>
        </div>
      </div>

      {error && (
        <AlertBanner
          severity="error"
          title="Could not load dashboard metrics"
          message={error}
        />
      )}

      {loading ? (
        <div className="card">
          <LoadingSpinner label="Fetching live invoice statistics..." />
        </div>
      ) : (
        <>
          <div className="stats-grid">
            <StatCard
              label="Total Invoices"
              value={stats.total}
              meta={`${stats.mathErrors} calculation issue(s)`}
              icon={FileText}
              tone="navy"
            />
            <StatCard
              label="Pending Review"
              value={stats.pending}
              meta={`${stats.needsReview} flagged for attention`}
              icon={Clock}
              tone="blue"
            />
            <StatCard
              label="Approved"
              value={stats.approved}
              meta={
                stats.approved > 0
                  ? `${formatCurrency(stats.approvedTotal)} cleared`
                  : 'Human verified only'
              }
              icon={CheckCircle2}
              tone="green"
            />
            <StatCard
              label="Rejected"
              value={stats.rejected}
              meta="With recorded reasons"
              icon={XCircle}
              tone="red"
            />
            <StatCard
              label="Duplicate Warnings"
              value={stats.duplicates}
              meta="Exact & fuzzy matches"
              icon={Copy}
              tone="amber"
            />
          </div>

          {stats.total === 0 ? (
            <div className="card">
              <EmptyState
                icon={UploadCloud}
                title="No invoices uploaded yet"
                description="Upload your first supplier invoice (PDF, JPG, JPEG, or PNG) to extract fields with Gemini AI, validate totals, and detect duplicates."
                action={
                  <Link to="/upload" className="btn btn-primary">
                    <UploadCloud size={16} />
                    <span>Upload First Invoice</span>
                  </Link>
                }
              />
            </div>
          ) : (
            <div className="grid-asymmetric">
              <div className="card">
                <div className="card-header">
                  <h3 className="card-title">Recent Invoice Activity</h3>
                  <Link to="/history" className="btn btn-ghost btn-sm">
                    <span>View All</span>
                    <ArrowRight size={14} />
                  </Link>
                </div>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Vendor / File</th>
                        <th>Invoice #</th>
                        <th className="td-right">Total</th>
                        <th>Status</th>
                        <th>Updated</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentInvoices.map((inv) => (
                        <tr key={inv.id}>
                          <td>
                            <div className="vendor-cell">
                              <strong>
                                {inv.effectiveData?.vendorName || 'Unextracted Vendor'}
                              </strong>
                              <span>{inv.file?.originalName}</span>
                            </div>
                          </td>
                          <td className="td-mono">
                            {inv.effectiveData?.invoiceNumber || '—'}
                          </td>
                          <td className="td-right">
                            {formatCurrency(
                              inv.effectiveData?.totalAmount,
                              inv.effectiveData?.currency
                            )}
                          </td>
                          <td>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <StatusBadge status={inv.status} />
                              <DuplicateBadge duplicateCheck={inv.duplicateCheck} />
                            </div>
                          </td>
                          <td style={{ color: '#64748b', fontSize: 12.5, whiteSpace: 'nowrap' }}>
                            {formatDateTime(inv.updatedAt)}
                          </td>
                          <td className="td-right">
                            <Link
                              to={`/review/${inv.id}`}
                              className="btn btn-secondary btn-sm"
                            >
                              Review
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="stack-lg">
                <div className="card">
                  <div className="card-header">
                    <h3 className="card-title">Status Breakdown</h3>
                  </div>
                  <div className="card-body">
                    <div className="bar-list">
                      {statusBreakdown.map((item) => {
                        const pct =
                          stats.total > 0
                            ? Math.round((item.count / stats.total) * 100)
                            : 0;
                        return (
                          <div key={item.label}>
                            <div className="bar-item-header">
                              <span style={{ color: '#334155', fontWeight: 500 }}>
                                {item.label}
                              </span>
                              <span style={{ color: '#0f172a', fontWeight: 600 }}>
                                {item.count} ({pct}%)
                              </span>
                            </div>
                            <div className="progress-track">
                              <div
                                style={{
                                  height: '100%',
                                  width: `${pct}%`,
                                  backgroundColor: item.color,
                                  transition: 'width 0.3s ease',
                                }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="card">
                  <div className="card-header">
                    <h3 className="card-title">
                      <AlertTriangle size={16} color="#d97706" />
                      <span>Duplicate Warnings</span>
                    </h3>
                    <Link
                      to="/history?isDuplicate=true"
                      className="btn btn-ghost btn-sm"
                    >
                      View
                    </Link>
                  </div>
                  <div className="card-body">
                    {duplicateInvoices.length === 0 ? (
                      <div style={{ color: '#64748b', fontSize: 13 }}>
                        No duplicate invoice warnings detected across current records.
                      </div>
                    ) : (
                      <div className="stack-sm">
                        {duplicateInvoices.map((inv) => (
                          <Link
                            key={inv.id}
                            to={`/verification/${inv.id}`}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 10,
                              padding: '10px 12px',
                              borderRadius: 8,
                              border: '1px solid #fde68a',
                              background: '#fffbeb',
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div
                                style={{
                                  fontWeight: 600,
                                  fontSize: 13,
                                  color: '#92400e',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                #{inv.id} ·{' '}
                                {inv.effectiveData?.vendorName ||
                                  inv.file?.originalName}
                              </div>
                              <div style={{ fontSize: 12, color: '#b45309' }}>
                                Inv: {inv.effectiveData?.invoiceNumber || '—'} ·{' '}
                                {inv.duplicateCheck?.matchCount || 0} match(es)
                              </div>
                            </div>
                            <DuplicateBadge duplicateCheck={inv.duplicateCheck} />
                          </Link>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

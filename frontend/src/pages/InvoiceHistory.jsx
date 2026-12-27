import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Search,
  RefreshCw,
  FileSearch,
  ShieldAlert,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  UploadCloud,
} from 'lucide-react';
import { useInvoices } from '../hooks/useInvoices';
import { StatusBadge, DuplicateBadge } from '../components/StatusBadge';
import AlertBanner from '../components/AlertBanner';
import EmptyState from '../components/EmptyState';
import LoadingSpinner from '../components/LoadingSpinner';
import { formatCurrency, formatDate } from '../utils/formatters';

export default function InvoiceHistory() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [searchInput, setSearchInput] = useState(searchParams.get('search') || '');
  const [appliedSearch, setAppliedSearch] = useState(searchParams.get('search') || '');
  const [status, setStatus] = useState(searchParams.get('status') || '');
  const [isDuplicate, setIsDuplicate] = useState(searchParams.get('isDuplicate') || '');
  const [hasWarnings, setHasWarnings] = useState(searchParams.get('hasWarnings') || '');
  const [sortBy, setSortBy] = useState('createdAt');
  const [sortOrder, setSortOrder] = useState('desc');
  const [page, setPage] = useState(1);

  useEffect(() => {
    const timer = setTimeout(() => {
      setAppliedSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    const next = {};
    if (appliedSearch) next.search = appliedSearch;
    if (status) next.status = status;
    if (isDuplicate) next.isDuplicate = isDuplicate;
    if (hasWarnings) next.hasWarnings = hasWarnings;
    setSearchParams(next, { replace: true });
  }, [appliedSearch, status, isDuplicate, hasWarnings, setSearchParams]);

  const { invoices, pagination, loading, error, refresh } = useInvoices({
    page,
    limit: 12,
    search: appliedSearch,
    status,
    isDuplicate,
    hasWarnings,
    sortBy,
    sortOrder,
  });

  const clearFilters = () => {
    setSearchInput('');
    setAppliedSearch('');
    setStatus('');
    setIsDuplicate('');
    setHasWarnings('');
    setPage(1);
  };

  const hasActiveFilters = Boolean(
    appliedSearch || status || isDuplicate || hasWarnings
  );

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h2>Invoice History</h2>
          <p>
            Search, filter, and inspect all supplier invoices stored in SQLite.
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

      <div className="card">
        <div className="card-body">
          <div className="filter-bar">
            <div className="search-input-wrap">
              <Search size={16} />
              <input
                type="text"
                className="form-control"
                placeholder="Search by vendor name, invoice number, or filename..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>

            <select
              className="form-control"
              style={{ width: 170 }}
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by status"
            >
              <option value="">All Statuses</option>
              <option value="uploaded">Uploaded</option>
              <option value="pending_review">Pending Review</option>
              <option value="needs_review">Needs Review</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
            </select>

            <select
              className="form-control"
              style={{ width: 190 }}
              value={isDuplicate}
              onChange={(e) => {
                setIsDuplicate(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by duplicate status"
            >
              <option value="">All Duplicate States</option>
              <option value="true">Duplicates Flagged</option>
              <option value="false">No Duplicates</option>
            </select>

            <select
              className="form-control"
              style={{ width: 160 }}
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              aria-label="Sort by"
            >
              <option value="createdAt">Sort: Uploaded</option>
              <option value="invoiceDate">Sort: Invoice Date</option>
              <option value="dueDate">Sort: Due Date</option>
              <option value="totalAmount">Sort: Amount</option>
              <option value="vendorName">Sort: Vendor</option>
            </select>

            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setSortOrder((o) => (o === 'desc' ? 'asc' : 'desc'))}
            >
              {sortOrder === 'desc' ? 'Newest / High' : 'Oldest / Low'}
            </button>

            {hasActiveFilters && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={clearFilters}
              >
                Clear Filters
              </button>
            )}
          </div>
        </div>
      </div>

      {error && (
        <AlertBanner
          severity="error"
          title="Failed to load invoice history"
          message={error}
        />
      )}

      <div className="card">
        {loading ? (
          <LoadingSpinner label="Loading invoices..." />
        ) : invoices.length === 0 ? (
          <EmptyState
            title={hasActiveFilters ? 'No matching invoices' : 'No invoices uploaded yet'}
            description={
              hasActiveFilters
                ? 'Try adjusting your search query or clearing active filters.'
                : 'Upload your first supplier invoice to start tracking and verifying accounts payable.'
            }
            action={
              hasActiveFilters ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={clearFilters}
                >
                  Clear Filters
                </button>
              ) : (
                <Link to="/upload" className="btn btn-primary">
                  <UploadCloud size={15} />
                  <span>Upload Invoice</span>
                </Link>
              )
            }
          />
        ) : (
          <>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Vendor / Document</th>
                    <th>Invoice #</th>
                    <th>Invoice Date</th>
                    <th>Due Date</th>
                    <th className="td-right">Total</th>
                    <th>Status & Flags</th>
                    <th className="td-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.map((inv) => (
                    <tr key={inv.id}>
                      <td className="td-mono" style={{ color: '#64748b' }}>
                        #{inv.id}
                      </td>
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
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {formatDate(inv.effectiveData?.invoiceDate)}
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {formatDate(inv.effectiveData?.dueDate)}
                      </td>
                      <td className="td-right" style={{ fontWeight: 600 }}>
                        {formatCurrency(
                          inv.effectiveData?.totalAmount,
                          inv.effectiveData?.currency
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <StatusBadge status={inv.status} />
                          <DuplicateBadge duplicateCheck={inv.duplicateCheck} />
                          {inv.validation?.hasCalculationMismatch && (
                            <span className="badge badge-rejected">Math Mismatch</span>
                          )}
                        </div>
                      </td>
                      <td>
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'flex-end',
                            gap: 6,
                          }}
                        >
                          <Link
                            to={`/review/${inv.id}`}
                            className="btn btn-secondary btn-sm"
                            title="Review & edit invoice"
                          >
                            <FileSearch size={13} />
                            <span>Review</span>
                          </Link>
                          <Link
                            to={`/verification/${inv.id}`}
                            className="btn btn-ghost btn-sm"
                            title="Verification checks"
                          >
                            <ShieldAlert size={14} />
                          </Link>
                          <Link
                            to={`/approvals/${inv.id}`}
                            className="btn btn-ghost btn-sm"
                            title="Approval decision"
                          >
                            <CheckSquare size={14} />
                          </Link>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="card-footer">
              <span style={{ fontSize: 13, color: '#64748b' }}>
                Showing page <strong>{pagination.page}</strong> of{' '}
                <strong>{pagination.totalPages}</strong> ({pagination.total} total)
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={pagination.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft size={14} />
                  <span>Previous</span>
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={pagination.page >= pagination.totalPages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  <span>Next</span>
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

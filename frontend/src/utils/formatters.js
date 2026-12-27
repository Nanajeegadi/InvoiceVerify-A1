/**
 * Formatting & display utilities for the AI Invoice Verification UI.
 */

export function formatCurrency(amount, currency = 'GBP') {
  if (amount === null || amount === undefined || Number.isNaN(Number(amount))) {
    return '—';
  }
  const code = /^[A-Z]{3}$/.test(String(currency || '').toUpperCase())
    ? String(currency).toUpperCase()
    : 'GBP';
  try {
    return new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Number(amount));
  } catch {
    return `${code} ${Number(amount).toFixed(2)}`;
  }
}

export function formatDate(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return String(dateStr);
  return d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatDateTime(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return String(dateStr);
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatBytes(bytes) {
  if (!Number.isFinite(Number(bytes)) || Number(bytes) <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, i);
  return `${value >= 10 || i === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[i]}`;
}

export function humanizeStatus(status) {
  const map = {
    uploaded: 'Uploaded',
    pending_review: 'Pending Review',
    needs_review: 'Needs Review',
    approved: 'Approved',
    rejected: 'Rejected',
  };
  return map[status] || status || 'Unknown';
}

export function humanizeFieldName(field) {
  const map = {
    vendorName: 'Vendor Name',
    vendorAddress: 'Vendor Address',
    invoiceNumber: 'Invoice Number',
    invoiceDate: 'Invoice Date',
    dueDate: 'Due Date',
    currency: 'Currency',
    lineItems: 'Line Items',
    subtotal: 'Subtotal',
    tax: 'Tax / VAT',
    totalAmount: 'Grand Total',
  };
  return map[field] || field;
}

export function round2(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

export function hasDuplicateFlag(invoice) {
  return Boolean(
    invoice?.duplicateCheck?.isDuplicate ||
      invoice?.duplicateCheck?.hasPossibleDuplicates
  );
}

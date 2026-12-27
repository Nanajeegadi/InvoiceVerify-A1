import React from 'react';
import { formatCurrency, humanizeStatus } from '../utils/formatters';

/**
 * Reusable dropdown allowing users to switch between uploaded invoices on
 * Review, Verification, and Approval pages.
 */
export default function InvoiceSelector({
  invoices = [],
  selectedId,
  onSelect,
  label = 'Select Invoice',
}) {
  return (
    <div className="form-group" style={{ minWidth: 280 }}>
      <label className="form-label" htmlFor="invoice-selector">
        {label}
      </label>
      <select
        id="invoice-selector"
        className="form-control"
        value={selectedId || ''}
        onChange={(e) => onSelect(e.target.value)}
      >
        <option value="" disabled>
          Choose an invoice...
        </option>
        {invoices.map((inv) => {
          const vendor = inv.effectiveData?.vendorName || inv.file?.originalName;
          const number = inv.effectiveData?.invoiceNumber || 'No Inv #';
          const total = formatCurrency(
            inv.effectiveData?.totalAmount,
            inv.effectiveData?.currency
          );
          return (
            <option key={inv.id} value={inv.id}>
              #{inv.id} · {vendor} · {number} · {total} ({humanizeStatus(inv.status)})
            </option>
          );
        })}
      </select>
    </div>
  );
}

/**
 * Invoice Validation Utility
 *
 * Performs deterministic accounting checks independent of the AI model:
 *   - Required field completeness
 *   - Missing and low-confidence/uncertain fields
 *   - Line item math: quantity * unitPrice === amount
 *   - Subtotal math: sum(lineItems.amount) === subtotal
 *   - Grand total math: subtotal + tax === totalAmount
 *   - Date format and dueDate >= invoiceDate checks
 *   - Currency code sanity checks
 */

const REQUIRED_FIELDS = [
  'vendorName',
  'invoiceNumber',
  'invoiceDate',
  'currency',
  'totalAmount',
];

const OPTIONAL_REVIEW_FIELDS = ['vendorAddress', 'dueDate', 'subtotal', 'tax'];

const VALID_CURRENCIES = new Set([
  'GBP',
  'USD',
  'EUR',
  'AUD',
  'CAD',
  'NZD',
  'INR',
  'SGD',
  'CHF',
  'JPY',
  'ZAR',
  'AED',
]);

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isBlank(value) {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string' && value.trim() === '') return true;
  return false;
}

function parseIsoDate(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return null;
  const trimmed = dateStr.trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

/**
 * Validates effective invoice fields and produces structured errors & warnings.
 *
 * @param {object} data - Effective invoice data
 * @param {object} options
 * @param {Array<string>} options.aiUncertainFields - Fields flagged by Gemini as uncertain
 * @param {object} options.fieldConfidence - Map of field name -> confidence score (0..1)
 * @param {number} options.amountTolerance - Rounding tolerance (default 0.01)
 * @param {number} options.minConfidence - Threshold below which a field is flagged uncertain
 */
function validateInvoiceData(data = {}, options = {}) {
  const tolerance =
    Number(options.amountTolerance) ||
    Number(process.env.AMOUNT_TOLERANCE) ||
    0.01;
  const minConfidence =
    Number(options.minConfidence) ||
    Number(process.env.MIN_FIELD_CONFIDENCE) ||
    0.8;

  const missingFields = [];
  const uncertainFieldsSet = new Set(
    Array.isArray(options.aiUncertainFields) ? options.aiUncertainFields : []
  );
  const calculationErrors = [];
  const warnings = [];

  // 1. Required fields check
  for (const field of REQUIRED_FIELDS) {
    if (isBlank(data[field])) {
      missingFields.push(field);
      warnings.push({
        code: 'MISSING_REQUIRED_FIELD',
        severity: 'error',
        field,
        message: `Required field "${field}" is missing.`,
      });
    }
  }

  // 2. Recommended / optional fields (warn, do not block approval on their own)
  for (const field of OPTIONAL_REVIEW_FIELDS) {
    if (isBlank(data[field])) {
      warnings.push({
        code: 'MISSING_OPTIONAL_FIELD',
        severity: 'warning',
        field,
        message: `Field "${field}" is missing and should be checked by a clerk.`,
      });
    }
  }

  // 3. AI confidence check
  const fieldConfidence = options.fieldConfidence || {};
  for (const [field, score] of Object.entries(fieldConfidence)) {
    if (isFiniteNumber(score) && score < minConfidence) {
      uncertainFieldsSet.add(field);
      warnings.push({
        code: 'LOW_CONFIDENCE_FIELD',
        severity: 'warning',
        field,
        message: `Field "${field}" has low extraction confidence (${Math.round(
          score * 100
        )}%).`,
      });
    }
  }

  // 4. Currency validation
  if (!isBlank(data.currency)) {
    const currencyUpper = String(data.currency).trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currencyUpper)) {
      warnings.push({
        code: 'INVALID_CURRENCY_FORMAT',
        severity: 'warning',
        field: 'currency',
        message: `Currency "${data.currency}" should be a 3-letter ISO 4217 code (e.g., GBP, USD, EUR).`,
      });
      uncertainFieldsSet.add('currency');
    } else if (!VALID_CURRENCIES.has(currencyUpper)) {
      warnings.push({
        code: 'UNCOMMON_CURRENCY',
        severity: 'warning',
        field: 'currency',
        message: `Currency "${currencyUpper}" is uncommon; please confirm with the supplier invoice.`,
      });
    }
  }

  // 5. Date validation
  const invoiceDateObj = parseIsoDate(data.invoiceDate);
  const dueDateObj = parseIsoDate(data.dueDate);

  if (!isBlank(data.invoiceDate) && !invoiceDateObj) {
    warnings.push({
      code: 'INVALID_DATE_FORMAT',
      severity: 'error',
      field: 'invoiceDate',
      message: `invoiceDate "${data.invoiceDate}" is not a valid YYYY-MM-DD date.`,
    });
    uncertainFieldsSet.add('invoiceDate');
  }

  if (!isBlank(data.dueDate) && !dueDateObj) {
    warnings.push({
      code: 'INVALID_DATE_FORMAT',
      severity: 'warning',
      field: 'dueDate',
      message: `dueDate "${data.dueDate}" is not a valid YYYY-MM-DD date.`,
    });
    uncertainFieldsSet.add('dueDate');
  }

  if (invoiceDateObj && dueDateObj && dueDateObj < invoiceDateObj) {
    warnings.push({
      code: 'DUE_DATE_BEFORE_INVOICE_DATE',
      severity: 'warning',
      field: 'dueDate',
      message: `Due date (${data.dueDate}) is earlier than invoice date (${data.invoiceDate}).`,
    });
  }

  // 6. Numeric sanity checks for totals
  for (const field of ['subtotal', 'tax', 'totalAmount']) {
    const val = data[field];
    if (val !== null && val !== undefined) {
      if (!isFiniteNumber(val)) {
        const msg = `Field "${field}" must be a valid number.`;
        calculationErrors.push({
          code: 'INVALID_NUMBER',
          field,
          message: msg,
          expected: null,
          actual: val,
          difference: null,
        });
        warnings.push({
          code: 'INVALID_NUMBER',
          severity: 'error',
          field,
          message: msg,
        });
      } else if (val < 0) {
        warnings.push({
          code: 'NEGATIVE_AMOUNT',
          severity: 'warning',
          field,
          message: `Field "${field}" is negative (${val}). Confirm whether this document is a credit note.`,
        });
      }
    }
  }

  // 7. Line item math validation
  const lineItems = Array.isArray(data.lineItems) ? data.lineItems : [];
  let lineItemsSum = 0;
  let countWithAmount = 0;

  if (lineItems.length === 0) {
    warnings.push({
      code: 'NO_LINE_ITEMS',
      severity: 'warning',
      field: 'lineItems',
      message: 'No line items were extracted. Please verify against the original document.',
    });
  }

  lineItems.forEach((item, index) => {
    const rowLabel = `lineItems[${index}]`;
    if (!item || isBlank(item.description)) {
      warnings.push({
        code: 'MISSING_LINE_ITEM_DESCRIPTION',
        severity: 'warning',
        field: `${rowLabel}.description`,
        message: `Line item ${index + 1} is missing a description.`,
      });
    }

    const hasQty = isFiniteNumber(item?.quantity);
    const hasUnit = isFiniteNumber(item?.unitPrice);
    const hasAmt = isFiniteNumber(item?.amount);

    if (hasQty && hasUnit) {
      const expectedLineAmount = round2(item.quantity * item.unitPrice);

      if (hasAmt) {
        const actualLineAmount = round2(item.amount);
        const diff = round2(actualLineAmount - expectedLineAmount);
        if (Math.abs(diff) > tolerance) {
          const msg = `Line item ${index + 1} ("${
            item.description || 'Unnamed'
          }") amount mismatch: ${item.quantity} x ${item.unitPrice} = ${expectedLineAmount}, but invoice shows ${actualLineAmount} (diff: ${diff}).`;
          calculationErrors.push({
            code: 'LINE_ITEM_MATH_MISMATCH',
            field: `${rowLabel}.amount`,
            expected: expectedLineAmount,
            actual: actualLineAmount,
            difference: diff,
            message: msg,
          });
          warnings.push({
            code: 'LINE_ITEM_MATH_MISMATCH',
            severity: 'error',
            field: `${rowLabel}.amount`,
            message: msg,
          });
        }
        lineItemsSum += actualLineAmount;
        countWithAmount += 1;
      } else {
        // Compute line amount from quantity * unitPrice when omitted on document
        lineItemsSum += expectedLineAmount;
        countWithAmount += 1;
        warnings.push({
          code: 'LINE_ITEM_AMOUNT_INFERRED',
          severity: 'info',
          field: `${rowLabel}.amount`,
          message: `Line item ${index + 1} has no explicit line total; inferred ${expectedLineAmount} from quantity x unitPrice.`,
        });
      }
    } else if (hasAmt) {
      lineItemsSum += round2(item.amount);
      countWithAmount += 1;
    } else {
      warnings.push({
        code: 'INCOMPLETE_LINE_ITEM',
        severity: 'warning',
        field: rowLabel,
        message: `Line item ${index + 1} is missing numeric quantity, unitPrice, or amount.`,
      });
    }
  });

  // 8. Subtotal vs sum(lineItems)
  if (countWithAmount > 0 && isFiniteNumber(data.subtotal)) {
    const roundedLineSum = round2(lineItemsSum);
    const roundedSubtotal = round2(data.subtotal);
    const diff = round2(roundedSubtotal - roundedLineSum);

    if (Math.abs(diff) > tolerance) {
      const msg = `Subtotal mismatch: sum of line items is ${roundedLineSum}, but subtotal is ${roundedSubtotal} (diff: ${diff}).`;
      calculationErrors.push({
        code: 'SUBTOTAL_MISMATCH',
        field: 'subtotal',
        expected: roundedLineSum,
        actual: roundedSubtotal,
        difference: diff,
        message: msg,
      });
      warnings.push({
        code: 'SUBTOTAL_MISMATCH',
        severity: 'error',
        field: 'subtotal',
        message: msg,
      });
    }
  }

  // 9. Grand total vs (subtotal + tax)
  if (isFiniteNumber(data.subtotal) && isFiniteNumber(data.totalAmount)) {
    const effectiveTax = isFiniteNumber(data.tax) ? round2(data.tax) : 0;
    const expectedTotal = round2(round2(data.subtotal) + effectiveTax);
    const actualTotal = round2(data.totalAmount);
    const diff = round2(actualTotal - expectedTotal);

    if (Math.abs(diff) > tolerance) {
      const msg = isFiniteNumber(data.tax)
        ? `Grand total mismatch: subtotal (${round2(
            data.subtotal
          )}) + tax (${effectiveTax}) = ${expectedTotal}, but totalAmount is ${actualTotal} (diff: ${diff}).`
        : `Grand total mismatch: subtotal (${round2(
            data.subtotal
          )}) differs from totalAmount (${actualTotal}) by ${diff} and tax is missing.`;

      calculationErrors.push({
        code: 'TOTAL_MISMATCH',
        field: 'totalAmount',
        expected: expectedTotal,
        actual: actualTotal,
        difference: diff,
        message: msg,
      });
      warnings.push({
        code: 'TOTAL_MISMATCH',
        severity: 'error',
        field: 'totalAmount',
        message: msg,
      });
    }
  } else if (
    countWithAmount > 0 &&
    !isFiniteNumber(data.subtotal) &&
    isFiniteNumber(data.totalAmount)
  ) {
    // Fallback check when subtotal is omitted on simple invoices
    const effectiveTax = isFiniteNumber(data.tax) ? round2(data.tax) : 0;
    const expectedTotal = round2(round2(lineItemsSum) + effectiveTax);
    const actualTotal = round2(data.totalAmount);
    const diff = round2(actualTotal - expectedTotal);

    if (Math.abs(diff) > tolerance) {
      const msg = `Grand total mismatch: line items (${round2(
        lineItemsSum
      )}) + tax (${effectiveTax}) = ${expectedTotal}, but totalAmount is ${actualTotal} (diff: ${diff}).`;
      calculationErrors.push({
        code: 'TOTAL_MISMATCH',
        field: 'totalAmount',
        expected: expectedTotal,
        actual: actualTotal,
        difference: diff,
        message: msg,
      });
      warnings.push({
        code: 'TOTAL_MISMATCH',
        severity: 'error',
        field: 'totalAmount',
        message: msg,
      });
    }
  }

  const uncertainFields = Array.from(uncertainFieldsSet);
  const hasMissingFields = missingFields.length > 0;
  const hasCalculationMismatch = calculationErrors.length > 0;
  const hasUncertainFields = uncertainFields.length > 0;
  const hasInvalidRequiredDate = warnings.some(
    (w) => w.code === 'INVALID_DATE_FORMAT' && w.field === 'invoiceDate'
  );
  const isValid =
    !hasMissingFields && !hasCalculationMismatch && !hasInvalidRequiredDate;

  let summary = 'All automated checks passed. Awaiting human verification.';
  if (!isValid) {
    const parts = [];
    if (hasMissingFields) parts.push(`${missingFields.length} missing required field(s)`);
    if (hasCalculationMismatch)
      parts.push(`${calculationErrors.length} calculation mismatch(es)`);
    if (hasInvalidRequiredDate) parts.push('invalid invoiceDate format');
    summary = `Validation failed: ${parts.join(', ')}. Clerk correction required.`;
  } else if (hasUncertainFields) {
    summary = `Automated math checks passed, but ${uncertainFields.length} uncertain field(s) need clerk review.`;
  }

  return {
    isValid,
    hasMissingFields,
    hasCalculationMismatch,
    hasUncertainFields,
    missingFields,
    uncertainFields,
    calculationErrors,
    warnings,
    computedLineItemsSum: countWithAmount > 0 ? round2(lineItemsSum) : null,
    checkedAt: new Date(),
    summary,
  };
}

module.exports = {
  REQUIRED_FIELDS,
  OPTIONAL_REVIEW_FIELDS,
  validateInvoiceData,
  round2,
  parseIsoDate,
};

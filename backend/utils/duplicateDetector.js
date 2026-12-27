/**
 * Duplicate Invoice Detection Utility
 *
 * Uses normalized vendor names, normalized invoice numbers, Levenshtein edit
 * distance, and token Jaccard similarity to catch:
 *   1. Exact duplicates (same normalized vendor + invoice number)
 *   2. Possible duplicates with minor vendor spelling/OCR differences
 *      (e.g. "Acme Supplies Ltd" vs "Acne Supply Limited")
 *   3. Possible duplicates with OCR invoice number typos or leading-zero differences
 *      (e.g. "INV-2026-0042" vs "INV-2026-42" or "INV-2026-00O2")
 *   4. Same vendor + same invoice date + same total amount fallback
 */

const LEGAL_SUFFIXES = new Set([
  'ltd',
  'limited',
  'inc',
  'incorporated',
  'llc',
  'llp',
  'lp',
  'corp',
  'corporation',
  'co',
  'company',
  'plc',
  'pty',
  'pvt',
  'private',
  'gmbh',
  'sarl',
  'sa',
  'bv',
  'nv',
  'the',
  'and',
]);

/**
 * Normalizes a vendor name for identity matching:
 * - removes diacritics/accents
 * - lowercases and removes punctuation
 * - strips common legal entity suffixes (Ltd, Inc, LLC, etc.)
 * - collapses extra whitespace
 */
function normalizeVendorName(vendorName) {
  if (!vendorName || typeof vendorName !== 'string') return '';

  const cleaned = vendorName
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '';

  const tokens = cleaned
    .split(' ')
    .filter((token) => token.length > 0 && !LEGAL_SUFFIXES.has(token));

  // If stripping suffixes removed everything (e.g. vendor literally named "The Co"),
  // fall back to the punctuation-stripped string.
  return tokens.length > 0 ? tokens.join(' ') : cleaned;
}

/**
 * Normalizes an invoice number by keeping only uppercase alphanumeric characters
 * (ignoring spaces, hyphens, slashes, underscores, and dots).
 */
function normalizeInvoiceNumber(invoiceNumber) {
  if (!invoiceNumber || typeof invoiceNumber !== 'string') return '';
  return invoiceNumber
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Produces a secondary canonical form that collapses leading zeros inside
 * numeric segments BEFORE stripping separators (e.g. "INV-2026-0042" -> "INV202642")
 * so zero-padding differences like "INV-2026-0042" vs "INV 2026 / 42" match.
 */
function canonicalizeInvoiceNumber(invoiceNumber) {
  if (!invoiceNumber || typeof invoiceNumber !== 'string') return '';
  const strippedLeadingZeros = invoiceNumber
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\d+/g, (digits) => digits.replace(/^0+(?=\d)/, ''));
  return strippedLeadingZeros.replace(/[^A-Z0-9]/g, '');
}

/**
 * Normalizes visually confusable OCR characters (O->0, I/L->1, S->5, B->8)
 * to catch scanned invoice number misreads like "INV-2026-00O1" vs "INV-2026-0001".
 */
function ocrSkeletonInvoiceNumber(invoiceNumber) {
  const norm = normalizeInvoiceNumber(invoiceNumber);
  if (!norm) return '';
  return norm
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/S/g, '5')
    .replace(/B/g, '8');
}

/**
 * Computes standard Levenshtein edit distance between two strings.
 */
function levenshteinDistance(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);

  for (let j = 0; j <= b.length; j += 1) {
    prev[j] = j;
  }

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        curr[j - 1] + 1, // insertion
        prev[j] + 1, // deletion
        prev[j - 1] + cost // substitution
      );
    }
    for (let j = 0; j <= b.length; j += 1) {
      prev[j] = curr[j];
    }
  }

  return prev[b.length];
}

/**
 * Returns edit-distance similarity in [0, 1].
 */
function editSimilarity(a, b) {
  if (!a && !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 0;
  return Number((1 - levenshteinDistance(a, b) / maxLen).toFixed(4));
}

/**
 * Returns token Jaccard similarity in [0, 1] (handles word reordering such as
 * "Council City Services" vs "City Council Services").
 */
function tokenJaccardSimilarity(a, b) {
  if (!a || !b) return 0;
  const setA = new Set(a.split(' ').filter(Boolean));
  const setB = new Set(b.split(' ').filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = new Set([...setA, ...setB]).size;
  return Number((intersection / union).toFixed(4));
}

/**
 * Combined vendor similarity taking the best signal across normalized edit
 * similarity and token Jaccard similarity, with a small safeguard against
 * very short unrelated names matching accidentally.
 */
function computeVendorSimilarity(normVendorA, normVendorB) {
  if (!normVendorA || !normVendorB) return 0;
  if (normVendorA === normVendorB) return 1;

  const lev = editSimilarity(normVendorA, normVendorB);
  const jaccard = tokenJaccardSimilarity(normVendorA, normVendorB);

  // Also compare with spaces stripped (catches "CityWater" vs "City Water")
  const compactA = normVendorA.replace(/\s+/g, '');
  const compactB = normVendorB.replace(/\s+/g, '');
  const compactLev = editSimilarity(compactA, compactB);

  return Number(Math.max(lev, compactLev, jaccard).toFixed(4));
}

/**
 * Evaluates a candidate invoice against a single existing invoice record.
 * Returns a match descriptor object or null if unrelated.
 */
function evaluateDuplicateCandidate(target, existing, options = {}) {
  const vendorThreshold =
    Number(options.vendorThreshold) ||
    Number(process.env.FUZZY_VENDOR_THRESHOLD) ||
    0.72;
  const strongVendorThreshold = 0.85;
  const invoiceFuzzyThreshold = 0.82;
  const amountTolerance =
    Number(options.amountTolerance) ||
    Number(process.env.AMOUNT_TOLERANCE) ||
    0.01;

  const targetVendorNorm = normalizeVendorName(target.vendorName);
  const existingVendorNorm =
    existing.normalized?.vendorName || normalizeVendorName(existing.vendorName);

  const targetInvNorm = normalizeInvoiceNumber(target.invoiceNumber);
  const existingInvNorm =
    existing.normalized?.invoiceNumber ||
    normalizeInvoiceNumber(existing.invoiceNumber);

  const targetInvCanon = canonicalizeInvoiceNumber(target.invoiceNumber);
  const existingInvCanon =
    existing.normalized?.canonicalInvoiceNumber ||
    canonicalizeInvoiceNumber(existing.invoiceNumber);

  const targetInvOcr = ocrSkeletonInvoiceNumber(target.invoiceNumber);
  const existingInvOcr = ocrSkeletonInvoiceNumber(existing.invoiceNumber);
  const ocrInvMatch = Boolean(
    targetInvOcr &&
      existingInvOcr &&
      targetInvOcr.length >= 4 &&
      targetInvOcr === existingInvOcr
  );

  const vendorSimilarity = computeVendorSimilarity(
    targetVendorNorm,
    existingVendorNorm
  );
  const invoiceNumberSimilarity = editSimilarity(targetInvNorm, existingInvNorm);

  const exactInvMatch = Boolean(targetInvNorm && existingInvNorm && targetInvNorm === existingInvNorm);
  const canonicalInvMatch = Boolean(
    targetInvCanon && existingInvCanon && targetInvCanon === existingInvCanon
  );
  const exactVendorMatch = Boolean(
    targetVendorNorm && existingVendorNorm && targetVendorNorm === existingVendorNorm
  );

  const sameDate =
    Boolean(target.invoiceDate && existing.invoiceDate) &&
    target.invoiceDate === existing.invoiceDate;
  const sameTotal =
    typeof target.totalAmount === 'number' &&
    typeof existing.totalAmount === 'number' &&
    Math.abs(target.totalAmount - existing.totalAmount) <= amountTolerance;

  const reasons = [];
  let matchType = null;

  // 1. Exact duplicate: exact normalized vendor AND exact/leading-zero-equivalent invoice number
  if (exactVendorMatch && (exactInvMatch || canonicalInvMatch)) {
    matchType = 'exact_duplicate';
    reasons.push(
      exactInvMatch
        ? 'Normalized vendor name and invoice number match exactly.'
        : 'Normalized vendor name matches exactly and invoice number matches ignoring leading zeros/punctuation.'
    );
  }
  // 2. Possible duplicate: same invoice number, minor vendor spelling variation
  else if ((exactInvMatch || canonicalInvMatch) && vendorSimilarity >= vendorThreshold) {
    matchType = 'possible_duplicate';
    reasons.push(
      `Invoice number matches (${existing.invoiceNumber}) with similar vendor name (${Math.round(
        vendorSimilarity * 100
      )}% similarity: "${existing.vendorName}").`
    );
  }
  // 3. Possible duplicate: OCR character confusion in invoice number (e.g. "0" vs "O", "1" vs "I")
  else if (vendorSimilarity >= vendorThreshold && ocrInvMatch) {
    matchType = 'possible_duplicate';
    reasons.push(
      `Vendor name matches closely (${Math.round(
        vendorSimilarity * 100
      )}%) and invoice number matches ignoring OCR-confusable characters (e.g., 0/O, 1/I/L: "${existing.invoiceNumber}").`
    );
  }
  // 4. Possible duplicate: strong vendor match + very similar invoice number + same date or total
  //    (requiring date or total prevents false positives on sequential invoices like INV-0011 vs INV-0012)
  else if (
    vendorSimilarity >= strongVendorThreshold &&
    targetInvNorm.length >= 4 &&
    existingInvNorm.length >= 4 &&
    invoiceNumberSimilarity >= invoiceFuzzyThreshold &&
    (sameDate || sameTotal)
  ) {
    matchType = 'possible_duplicate';
    reasons.push(
      `Vendor name closely matches (${Math.round(
        vendorSimilarity * 100
      )}%), invoice number is very similar (${Math.round(
        invoiceNumberSimilarity * 100
      )}%: "${existing.invoiceNumber}"), and ${
        sameDate && sameTotal
          ? 'both invoice date and total amount match.'
          : sameDate
            ? `invoice date matches (${existing.invoiceDate}).`
            : `total amount matches (${existing.totalAmount}).`
      }`
    );
  }
  // 5. Possible duplicate: strong vendor match + identical date + identical total
  else if (vendorSimilarity >= strongVendorThreshold && sameDate && sameTotal) {
    matchType = 'possible_duplicate';
    reasons.push(
      `Similar vendor name (${Math.round(
        vendorSimilarity * 100
      )}%) with identical invoice date (${existing.invoiceDate}) and total amount (${existing.totalAmount}).`
    );
  }

  if (!matchType) return null;

  return {
    invoiceId: existing.id,
    vendorName: existing.vendorName || null,
    invoiceNumber: existing.invoiceNumber || null,
    invoiceDate: existing.invoiceDate || null,
    totalAmount:
      typeof existing.totalAmount === 'number' ? existing.totalAmount : null,
    currency: existing.currency || null,
    existingStatus: existing.status || null,
    matchType,
    vendorSimilarity,
    invoiceNumberSimilarity,
    reasons,
  };
}

/**
 * Checks an invoice against existing SQLite records and returns structured
 * duplicate detection results.
 *
 * @param {object} targetData - Effective invoice fields (vendorName, invoiceNumber, etc.)
 * @param {Array<object>} existingInvoices - Existing invoice snapshots (excluding self)
 * @param {object} options - Optional thresholds
 */
function detectDuplicates(targetData, existingInvoices = [], options = {}) {
  const matches = [];

  for (const existing of existingInvoices) {
    const match = evaluateDuplicateCandidate(targetData, existing, options);
    if (match) {
      matches.push(match);
    }
  }

  // Sort exact duplicates first, then by highest combined similarity
  matches.sort((a, b) => {
    if (a.matchType !== b.matchType) {
      return a.matchType === 'exact_duplicate' ? -1 : 1;
    }
    const scoreA = a.vendorSimilarity + a.invoiceNumberSimilarity;
    const scoreB = b.vendorSimilarity + b.invoiceNumberSimilarity;
    return scoreB - scoreA;
  });

  const hasExactDuplicate = matches.some(
    (m) => m.matchType === 'exact_duplicate'
  );
  const hasPossibleDuplicates = matches.some(
    (m) => m.matchType === 'possible_duplicate'
  );

  let status = 'clear';
  if (hasExactDuplicate) status = 'exact_duplicate';
  else if (hasPossibleDuplicates) status = 'possible_duplicate';

  return {
    isDuplicate: hasExactDuplicate,
    hasPossibleDuplicates,
    status,
    matchCount: matches.length,
    checkedAt: new Date(),
    matches,
  };
}

module.exports = {
  normalizeVendorName,
  normalizeInvoiceNumber,
  canonicalizeInvoiceNumber,
  levenshteinDistance,
  editSimilarity,
  tokenJaccardSimilarity,
  computeVendorSimilarity,
  evaluateDuplicateCandidate,
  detectDuplicates,
};

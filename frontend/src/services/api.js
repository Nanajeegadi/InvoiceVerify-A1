import axios from 'axios';

const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '') ||
  'http://localhost:5000';

/**
 * Centralized Axios client pointing to the AI Invoice Verification backend.
 * Reads base URL from VITE_API_BASE_URL. No AI secrets are stored on the frontend.
 */
const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 60000,
  headers: {
    Accept: 'application/json',
  },
});

/**
 * Extracts a clean human-readable error message from Axios error responses.
 */
export function getApiErrorMessage(err, fallback = 'Request failed. Please try again.') {
  if (!err) return fallback;
  const data = err.response?.data;
  if (data?.error) return data.error;
  if (data?.message) return data.message;
  if (err.code === 'ERR_NETWORK') {
    return `Unable to reach backend at ${API_BASE_URL}. Confirm the backend server is running.`;
  }
  return err.message || fallback;
}

/**
 * GET /api/health
 */
export async function checkHealth() {
  const { data } = await api.get('/api/health');
  return data;
}

/**
 * POST /api/invoices/upload
 * Sends multipart/form-data with field name "file" (backend accepts "file" or "invoice").
 */
export async function uploadInvoice(
  file,
  { uploadedBy = 'accounts-clerk', skipExtraction = false, onUploadProgress } = {}
) {
  const formData = new FormData();
  formData.append('file', file);
  if (uploadedBy) {
    formData.append('uploadedBy', uploadedBy);
  }

  const { data } = await api.post('/api/invoices/upload', formData, {
    params: skipExtraction ? { skipExtraction: 'true' } : undefined,
    onUploadProgress: (evt) => {
      if (onUploadProgress && evt.total) {
        const pct = Math.min(100, Math.round((evt.loaded * 100) / evt.total));
        onUploadProgress(pct);
      }
    },
  });
  return data;
}

/**
 * POST /api/invoices/extract
 * Supports passing an existing { invoiceId } or uploading a file directly.
 */
export async function extractInvoice({ invoiceId, file, requestedBy = 'accounts-clerk' } = {}) {
  if (file) {
    const formData = new FormData();
    formData.append('file', file);
    if (requestedBy) formData.append('requestedBy', requestedBy);
    const { data } = await api.post('/api/invoices/extract', formData);
    return data;
  }

  const { data } = await api.post('/api/invoices/extract', {
    invoiceId,
    requestedBy,
  });
  return data;
}

/**
 * GET /api/invoices
 * Supports page, limit, status, vendor, search, isDuplicate, hasWarnings, sortBy, sortOrder.
 */
export async function listInvoices(params = {}) {
  const cleanParams = {};
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') {
      cleanParams[k] = v;
    }
  }
  const { data } = await api.get('/api/invoices', { params: cleanParams });
  return data;
}

/**
 * Fetches all invoices (iterating pages of 100) for accurate live dashboard metrics.
 */
export async function fetchAllInvoicesForStats() {
  const first = await listInvoices({ page: 1, limit: 100, sortBy: 'createdAt', sortOrder: 'desc' });
  const items = [...(first.data || [])];
  const totalPages = first.pagination?.totalPages || 1;

  for (let p = 2; p <= totalPages; p += 1) {
    const next = await listInvoices({ page: p, limit: 100, sortBy: 'createdAt', sortOrder: 'desc' });
    items.push(...(next.data || []));
  }

  return {
    items,
    total: first.pagination?.total ?? items.length,
  };
}

/**
 * GET /api/invoices/:id
 */
export async function getInvoiceById(id) {
  const { data } = await api.get(`/api/invoices/${id}`);
  return data;
}

/**
 * PUT /api/invoices/:id
 * Saves clerk corrections (originalExtracted remains preserved on backend).
 */
export async function updateInvoice(id, payload) {
  const { data } = await api.put(`/api/invoices/${id}`, payload);
  return data;
}

/**
 * POST /api/invoices/:id/approve
 */
export async function approveInvoice(id, payload) {
  const { data } = await api.post(`/api/invoices/${id}/approve`, payload);
  return data;
}

/**
 * POST /api/invoices/:id/reject
 */
export async function rejectInvoice(id, payload) {
  const { data } = await api.post(`/api/invoices/${id}/reject`, payload);
  return data;
}

export { API_BASE_URL };
export default api;

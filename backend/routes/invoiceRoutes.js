const express = require('express');
const {
  uploadInvoiceFile,
  requireUploadedFile,
} = require('../middleware/upload');
const {
  uploadInvoice,
  extractInvoice,
  listInvoices,
  getInvoiceById,
  updateInvoice,
  approveInvoice,
  rejectInvoice,
} = require('../controllers/invoiceController');

const router = express.Router();

// Upload & process a PDF/JPG/JPEG/PNG invoice
router.post('/upload', requireUploadedFile, uploadInvoice);

// Extract structured invoice fields with Gemini AI (supports file upload OR { invoiceId })
router.post('/extract', uploadInvoiceFile, extractInvoice);

// Invoice history & single invoice inspection
router.get('/', listInvoices);
router.get('/:id', getInvoiceById);

// Clerk corrections (preserves originalExtracted separately)
router.put('/:id', updateInvoice);

// Human-gated approval and rejection workflows
router.post('/:id/approve', approveInvoice);
router.post('/:id/reject', rejectInvoice);

module.exports = router;

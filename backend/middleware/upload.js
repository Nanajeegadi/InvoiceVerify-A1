const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');

const UPLOAD_DIR = path.resolve(
  __dirname,
  '..',
  process.env.UPLOAD_DIR || 'uploads'
);

// Ensure upload directory exists at startup
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

const MAX_FILE_SIZE_MB = Number(process.env.MAX_FILE_SIZE_MB) || 10;
const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
]);

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.jpg', '.jpeg', '.png']);

/**
 * File signature (magic bytes) checks to prevent disguised file uploads
 * (e.g., an executable renamed to invoice.pdf).
 */
function hasValidMagicBytes(filePath, ext) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(8);
    const bytesRead = fs.readSync(fd, header, 0, 8, 0);
    if (bytesRead < 4) return false;

    if (ext === '.pdf') {
      // "%PDF" -> 25 50 44 46
      return (
        header[0] === 0x25 &&
        header[1] === 0x50 &&
        header[2] === 0x44 &&
        header[3] === 0x46
      );
    }

    if (ext === '.jpg' || ext === '.jpeg') {
      // JPEG SOI -> FF D8 FF
      return header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
    }

    if (ext === '.png') {
      // PNG signature -> 89 50 4E 47 0D 0A 1A 0A
      return (
        bytesRead >= 8 &&
        header[0] === 0x89 &&
        header[1] === 0x50 &&
        header[2] === 0x4e &&
        header[3] === 0x47 &&
        header[4] === 0x0d &&
        header[5] === 0x0a &&
        header[6] === 0x1a &&
        header[7] === 0x0a
      );
    }

    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
}

/**
 * Deletes a temporary/rejected uploaded file safely without throwing.
 */
function safeDeleteFile(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (err) {
    console.warn(`[Upload] Failed to clean up file ${filePath}:`, err.message);
  }
}

/**
 * Normalizes MIME type so image/jpg is handled consistently as image/jpeg.
 */
function normalizeMimeType(mimeType, ext) {
  if (mimeType === 'image/jpg' || ext === '.jpg' || ext === '.jpeg') {
    return 'image/jpeg';
  }
  if (ext === '.png') return 'image/png';
  if (ext === '.pdf') return 'application/pdf';
  return mimeType;
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    if (!fs.existsSync(UPLOAD_DIR)) {
      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    }
    cb(null, UPLOAD_DIR);
  },
  filename: (_req, file, cb) => {
    // Generate unpredictable server-side filename to prevent path traversal
    // and collisions between supplier invoices sharing generic names like "invoice.pdf".
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : '';
    const uniqueId = `${Date.now()}-${crypto.randomUUID()}`;
    cb(null, `invoice-${uniqueId}${safeExt}`);
  },
});

const fileFilter = (_req, file, cb) => {
  const ext = path.extname(file.originalname || '').toLowerCase();
  const mime = (file.mimetype || '').toLowerCase();

  if (!ALLOWED_EXTENSIONS.has(ext)) {
    const err = new Error(
      `Unsupported file extension "${ext || 'none'}". Allowed types: PDF, JPG, JPEG, PNG.`
    );
    err.statusCode = 400;
    err.code = 'INVALID_FILE_TYPE';
    return cb(err, false);
  }

  if (!ALLOWED_MIME_TYPES.has(mime)) {
    const err = new Error(
      `Unsupported MIME type "${mime || 'unknown'}". Allowed types: application/pdf, image/jpeg, image/png.`
    );
    err.statusCode = 400;
    err.code = 'INVALID_MIME_TYPE';
    return cb(err, false);
  }

  return cb(null, true);
};

const multerInstance = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 1,
  },
});

/**
 * Accepts a single uploaded file under either the "invoice" or "file" form-data field.
 * Validates Multer errors and verifies file magic bytes after disk write.
 */
function uploadInvoiceFile(req, res, next) {
  const handler = multerInstance.fields([
    { name: 'invoice', maxCount: 1 },
    { name: 'file', maxCount: 1 },
  ]);

  handler(req, res, (err) => {
    if (err) {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(400).json({
            success: false,
            error: `File exceeds the maximum allowed size of ${MAX_FILE_SIZE_MB} MB.`,
            code: 'FILE_TOO_LARGE',
          });
        }
        if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
          return res.status(400).json({
            success: false,
            error:
              'Upload exactly one file using the form-data field name "file" or "invoice".',
            code: 'INVALID_UPLOAD_FIELD',
          });
        }
        return res.status(400).json({
          success: false,
          error: err.message,
          code: err.code,
        });
      }

      return res.status(err.statusCode || 400).json({
        success: false,
        error: err.message,
        code: err.code || 'UPLOAD_ERROR',
      });
    }

    const uploadedFiles = [
      ...(req.files?.invoice || []),
      ...(req.files?.file || []),
    ];

    if (uploadedFiles.length > 1) {
      uploadedFiles.forEach((f) => safeDeleteFile(f.path));
      return res.status(400).json({
        success: false,
        error: 'Please upload only one invoice file per request.',
        code: 'MULTIPLE_FILES_NOT_ALLOWED',
      });
    }

    if (uploadedFiles.length === 1) {
      const file = uploadedFiles[0];
      const ext = path.extname(file.originalname || '').toLowerCase();

      if (!hasValidMagicBytes(file.path, ext)) {
        safeDeleteFile(file.path);
        return res.status(400).json({
          success: false,
          error:
            'File content does not match its declared type. Please upload a valid PDF, JPG, JPEG, or PNG invoice.',
          code: 'INVALID_FILE_SIGNATURE',
        });
      }

      file.normalizedMimeType = normalizeMimeType(file.mimetype, ext);
      req.file = file;
    }

    next();
  });
}

/**
 * Same as uploadInvoiceFile, but rejects requests when no file is provided.
 */
function requireUploadedFile(req, res, next) {
  uploadInvoiceFile(req, res, () => {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        error:
          'No invoice file uploaded. Send a multipart/form-data request with key "file" or "invoice".',
        code: 'FILE_REQUIRED',
      });
    }
    next();
  });
}

module.exports = {
  uploadInvoiceFile,
  requireUploadedFile,
  safeDeleteFile,
  UPLOAD_DIR,
  MAX_FILE_SIZE_MB,
};

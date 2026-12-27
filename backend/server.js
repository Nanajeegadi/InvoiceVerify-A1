const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '.env') });

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');

const { connectDB, disconnectDB, getDBStatus } = require('./config/db');
const { isAiConfigured, getGeminiModel } = require('./services/aiService');
const invoiceRoutes = require('./routes/invoiceRoutes');

const app = express();
const isProduction = process.env.NODE_ENV === 'production';

// Trust reverse proxy headers (e.g., Render) in production
if (isProduction) {
  app.set('trust proxy', 1);
}

// Security HTTP headers
app.use(helmet());

// Configure CORS from environment variable (comma-separated origins)
const DEFAULT_DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:3000',
];

function normalizeOrigin(origin) {
  return String(origin || '').trim().replace(/\/+$/, '');
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compileOriginMatcher(pattern) {
  const normalized = normalizeOrigin(pattern);
  if (!normalized) return null;
  if (normalized === '*') {
    return () => true;
  }
  if (normalized.includes('*')) {
    const regex = new RegExp(`^${normalized.split('*').map(escapeRegex).join('.*')}$`);
    return (origin) => regex.test(origin);
  }
  return (origin) => origin === normalized;
}

const rawCorsOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map(normalizeOrigin).filter(Boolean)
  : [];
const allowedOrigins = rawCorsOrigins.length > 0 ? rawCorsOrigins : DEFAULT_DEV_ORIGINS;
const originMatchers = allowedOrigins.map(compileOriginMatcher).filter(Boolean);

const corsOptions = {
  origin: (origin, callback) => {
    // Allow requests with no origin (e.g., Postman, curl, health checks, server-to-server)
    if (!origin) {
      return callback(null, true);
    }
    const normalizedRequestOrigin = normalizeOrigin(origin);
    if (originMatchers.some((match) => match(normalizedRequestOrigin))) {
      return callback(null, true);
    }
    const corsError = new Error(`Origin ${origin} is not allowed by CORS policy.`);
    corsError.statusCode = 403;
    corsError.code = 'CORS_ORIGIN_DENIED';
    return callback(corsError);
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'Accept'],
  credentials: true,
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

// Request logging (disabled in test mode; structured combined logs in production)
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan(isProduction ? 'combined' : 'dev'));
}

// Body parsers with sensible limits
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Root endpoint
app.get('/', (_req, res) => {
  return res.status(200).json({
    success: true,
    message: 'AI Invoice Verification System API is running',
    health: '/api/health',
    endpoints: {
      health: 'GET /api/health',
      upload: 'POST /api/invoices/upload',
      extract: 'POST /api/invoices/extract',
      list: 'GET /api/invoices',
      getById: 'GET /api/invoices/:id',
      update: 'PUT /api/invoices/:id',
      approve: 'POST /api/invoices/:id/approve',
      reject: 'POST /api/invoices/:id/reject',
    },
  });
});

// Health check endpoint
app.get('/api/health', (_req, res) => {
  const db = getDBStatus();
  const aiConfigured = isAiConfigured();
  const isHealthy = db.connected;

  return res.status(isHealthy ? 200 : 503).json({
    success: isHealthy,
    status: isHealthy ? 'ok' : 'degraded',
    service: 'AI Invoice Verification System API',
    environment: process.env.NODE_ENV || 'development',
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
    database: db,
    ai: {
      provider: 'Google Gemini (@google/genai)',
      model: getGeminiModel(),
      configured: aiConfigured,
    },
  });
});

// Core Invoice Verification API routes
app.use('/api/invoices', invoiceRoutes);

// 404 handler for unknown routes
app.use((req, res) => {
  return res.status(404).json({
    success: false,
    error: `Route not found: ${req.method} ${req.originalUrl}`,
    code: 'NOT_FOUND',
  });
});

// Global error handler — never leak stack traces in production
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  // Handle malformed JSON request bodies cleanly
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({
      success: false,
      error: 'Invalid JSON syntax in request body.',
      code: 'INVALID_JSON',
    });
  }

  // Handle SQLite constraint errors cleanly
  if (err.code && String(err.code).startsWith('SQLITE_CONSTRAINT')) {
    return res.status(409).json({
      success: false,
      error: 'Database constraint violation.',
      code: err.code,
    });
  }

  const statusCode = err.statusCode || 500;
  if (process.env.NODE_ENV !== 'test') {
    console.error(`[Error ${statusCode}]`, err.message);
  }

  return res.status(statusCode).json({
    success: false,
    error:
      statusCode >= 500 && process.env.NODE_ENV === 'production'
        ? 'An unexpected internal server error occurred.'
        : err.message || 'Internal server error.',
    code: err.code || 'INTERNAL_ERROR',
  });
});

const PORT = Number(process.env.PORT) || 5000;
const HOST = process.env.HOST || '0.0.0.0';

/**
 * Starts the HTTP server after initializing the SQLite database.
 */
function startServer() {
  try {
    connectDB();

    if (isProduction) {
      if (rawCorsOrigins.length === 0) {
        console.warn(
          '[CORS Warning] CORS_ORIGIN is not set in production; falling back to localhost dev origins. Set CORS_ORIGIN to your deployed frontend URL.'
        );
      } else if (allowedOrigins.includes('*')) {
        console.warn(
          '[CORS Warning] CORS_ORIGIN is set to "*" with credentials enabled. Restrict CORS_ORIGIN to your exact Vercel domain(s) in production.'
        );
      }

      const dbPath = process.env.SQLITE_DB_PATH || 'data/invoices.db';
      if (dbPath !== ':memory:' && !path.isAbsolute(dbPath)) {
        console.warn(
          `[Storage Warning] SQLITE_DB_PATH ("${dbPath}") is relative. On hosts with ephemeral filesystems (like Render), set an absolute path on a mounted persistent disk (e.g. /var/data/invoices.db).`
        );
      }

      const uploadDir = process.env.UPLOAD_DIR || 'uploads';
      if (!path.isAbsolute(uploadDir)) {
        console.warn(
          `[Storage Warning] UPLOAD_DIR ("${uploadDir}") is relative. On hosts with ephemeral filesystems (like Render), set an absolute path on a mounted persistent disk (e.g. /var/data/uploads).`
        );
      }
    }

    const server = app.listen(PORT, HOST, () => {
      const displayHost = HOST === '0.0.0.0' ? 'localhost' : HOST;
      console.log(
        `[Server] AI Invoice Verification Backend listening on http://${displayHost}:${PORT} (bound to ${HOST})`
      );
      console.log(
        `[AI] Gemini configured: ${isAiConfigured() ? 'YES' : 'NO (set GEMINI_API_KEY in server environment)'} | Model: ${getGeminiModel()}`
      );
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(
          `[Startup Error] Port ${PORT} is already in use. Stop the existing process on port ${PORT} or change PORT in backend/.env.`
        );
      } else {
        console.error('[Server Error]', err.message);
      }
      disconnectDB();
      process.exit(1);
    });

    const gracefulShutdown = (signal) => {
      console.log(`\n[Server] Received ${signal}. Shutting down gracefully...`);
      server.close(() => {
        disconnectDB();
        process.exit(0);
      });
    };

    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  } catch (err) {
    console.error('[Startup Error] Failed to start server:', err.message);
    process.exit(1);
  }
}

// Allow importing { app } in tests without auto-listening
if (require.main === module) {
  startServer();
}

module.exports = { app, startServer };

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

// Security HTTP headers
app.use(helmet());

// Configure CORS from environment variable (comma-separated origins)
const DEFAULT_DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:3000',
];
const allowedOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean)
  : DEFAULT_DEV_ORIGINS;

const corsOptions = {
  origin: (origin, callback) => {
    // Allow requests with no origin (e.g., Postman, curl, server-to-server)
    if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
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

// Request logging (disabled in test mode)
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('dev'));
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

/**
 * Starts the HTTP server after initializing the SQLite database.
 */
function startServer() {
  try {
    connectDB();

    const server = app.listen(PORT, () => {
      console.log(
        `[Server] AI Invoice Verification Backend listening on http://localhost:${PORT}`
      );
      console.log(
        `[AI] Gemini configured: ${isAiConfigured() ? 'YES' : 'NO (set GEMINI_API_KEY in .env)'} | Model: ${getGeminiModel()}`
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

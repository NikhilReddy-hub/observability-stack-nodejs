/**
 * app.js
 *
 * Express HTTP server with three routes:
 *
 *   GET /         → 200 healthy response
 *   GET /fail     → 500 intentional error (for testing alerts)
 *   GET /metrics  → Prometheus metrics in text exposition format
 *
 * Every response is:
 *   - Counted in the http_requests_total Prometheus counter
 *   - Logged as structured JSON via Winston
 */

'use strict';

// ─── Load instrumentation FIRST ────────────────────────────────────────────
// This must happen before anything else so metrics and logger are ready.
const { logger, register, httpRequestsTotal } = require('./instrumentation');

const express = require('express');
const app     = express();
const PORT    = process.env.PORT || 3000;

// ─────────────────────────────────────────────
//  MIDDLEWARE — Request Logger + Metrics
// ─────────────────────────────────────────────

/**
 * After each response is sent, this middleware:
 *  1. Increments http_requests_total with the route and status code
 *  2. Writes a structured JSON log entry with timestamp, level, message,
 *     route, and statusCode — matching the required log schema.
 *
 * We use res.on('finish') to capture the final status code AFTER the
 * response headers have been written.
 */
app.use((req, res, next) => {
  res.on('finish', () => {
    // Normalise the route: use the matched Express route or fall back to the raw URL.
    // This prevents high-cardinality labels (e.g. /user/123, /user/456 → "/user/:id")
    const route  = req.route ? req.route.path : req.path;
    const status = String(res.statusCode);

    // ── Prometheus counter ──
    httpRequestsTotal.inc({ route, status });

    // ── Winston structured log ──
    const logPayload = {
      message : `${req.method} ${route} ${status}`,
      route,
      statusCode: res.statusCode,
      method    : req.method,
    };

    // Choose log level based on status code:
    //   5xx → error  (surfaces in alert dashboards)
    //   4xx → warn
    //   else → info
    if (res.statusCode >= 500) {
      logger.error(logPayload);
    } else if (res.statusCode >= 400) {
      logger.warn(logPayload);
    } else {
      logger.info(logPayload);
    }
  });

  next();
});

// ─────────────────────────────────────────────
//  ROUTES
// ─────────────────────────────────────────────

/**
 * GET /
 * Health-check endpoint.
 * Returns a 200 JSON response confirming the service is alive.
 */
app.get('/', (req, res) => {
  res.status(200).json({
    status : 'healthy',
    message: 'Observability stack is running!',
    uptime : `${Math.floor(process.uptime())}s`,
  });
});

/**
 * GET /fail
 * Intentional failure endpoint used for:
 *  - Testing the HighErrorRate Prometheus alert
 *  - Verifying error logs appear in the logs/ directory
 *  - Demonstrating dashboard error percentage panels
 *
 * Generates an HTTP 500 response and logs an error-level event.
 */
app.get('/fail', (req, res) => {
  // Log the simulated failure BEFORE sending the response so the error
  // context is available immediately in the log file.
  logger.error({
    message   : 'Simulated failure triggered',
    route     : '/fail',
    statusCode: 500,
    reason    : 'Intentional error for alert testing',
  });

  res.status(500).json({
    status : 'error',
    message: 'Intentional failure — use this endpoint to trigger the HighErrorRate alert.',
  });
});

/**
 * GET /metrics
 * Prometheus scrape endpoint.
 * Exposes all registered metrics (default process metrics + http_requests_total)
 * in the Prometheus text exposition format (Content-Type: text/plain).
 *
 * Prometheus is configured to scrape this endpoint every 5 seconds
 * (see prometheus/prometheus.yml).
 */
app.get('/metrics', async (req, res) => {
  try {
    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());
  } catch (err) {
    logger.error({ message: 'Failed to collect metrics', error: err.message });
    res.status(500).end(err.message);
  }
});

// ─────────────────────────────────────────────
//  404 HANDLER — catch unmatched routes
// ─────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({
    status : 'not_found',
    message: `Route ${req.path} does not exist.`,
  });
});

// ─────────────────────────────────────────────
//  START SERVER
// ─────────────────────────────────────────────
app.listen(PORT, () => {
  logger.info({
    message: `Server started`,
    port   : PORT,
    routes : ['GET /', 'GET /fail', 'GET /metrics'],
  });
  console.log(`\n🚀  App listening on http://localhost:${PORT}`);
  console.log(`📊  Metrics exposed at http://localhost:${PORT}/metrics\n`);
});

module.exports = app; // export for testing

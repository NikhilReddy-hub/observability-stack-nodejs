/**
 * instrumentation.js
 *
 * Central place for all observability setup:
 *  1. Winston — structured JSON logger
 *  2. prom-client — Prometheus metrics (default process metrics + custom counter)
 *
 * Import this ONCE at the top of app.js so everything is initialised
 * before any routes are registered.
 */

'use strict';

const { createLogger, format, transports } = require('winston');
const { combine, timestamp, json, errors } = format;
const client = require('prom-client');
const path   = require('path');
const fs     = require('fs');

// ─────────────────────────────────────────────
//  1. WINSTON LOGGER
// ─────────────────────────────────────────────

// Ensure the logs directory exists at startup (Docker volume may not pre-create it)
const logsDir = path.join(__dirname, 'logs');
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

const logger = createLogger({
  // Minimum log level to capture; 'info' includes info, warn, error
  level: 'info',

  format: combine(
    // Capture stack traces on Error objects
    errors({ stack: true }),
    // Add ISO-8601 timestamp to every log entry
    timestamp({ format: 'YYYY-MM-DDTHH:mm:ss.sssZ' }),
    // Serialize everything as JSON — machine-parseable by log aggregators
    json()
  ),

  defaultMeta: {
    // Tag every log with the service name for easy filtering
    service: 'observability-stack',
  },

  transports: [
    // Write all logs to a persistent JSON file inside the logs/ directory
    new transports.File({
      filename: path.join(logsDir, 'app.log'),
      // Rotate if file exceeds 10 MB
      maxsize: 10 * 1024 * 1024,
      // Keep a maximum of 5 rotated files
      maxFiles: 5,
      // Produce one JSON object per line (NDJSON format)
      format: combine(timestamp({ format: 'YYYY-MM-DDTHH:mm:ss.sssZ' }), json()),
    }),

    // Also print to stdout so Docker can capture logs via `docker logs`
    new transports.Console({
      format: combine(timestamp({ format: 'YYYY-MM-DDTHH:mm:ss.sssZ' }), json()),
    }),
  ],
});

// ─────────────────────────────────────────────
//  2. PROMETHEUS METRICS
// ─────────────────────────────────────────────

// Collect default Node.js process metrics:
//   process_cpu_seconds_total, process_resident_memory_bytes,
//   process_uptime_seconds, nodejs_heap_size_used_bytes, etc.
// collectDefaultMetrics() must be called once — calling it multiple times
// would register duplicate metrics and throw an error.
const Registry = client.Registry;
const register  = new Registry();
client.collectDefaultMetrics({ register });

/**
 * http_requests_total — Counter
 *
 * Incremented once per HTTP response.
 *
 * Labels:
 *   route  — the matched Express route path (e.g. "/", "/fail", "/metrics")
 *   status — the HTTP status code as a string (e.g. "200", "500")
 *
 * Why labels?
 *   Labels allow Prometheus to slice the counter by route AND status,
 *   enabling queries like "error rate on /fail" or "total throughput on /".
 */
const httpRequestsTotal = new client.Counter({
  name: 'http_requests_total',
  help: 'Total number of HTTP requests received, labelled by route and status code.',
  labelNames: ['route', 'status'],
  registers: [register],
});

// ─────────────────────────────────────────────
//  EXPORTS
// ─────────────────────────────────────────────
module.exports = {
  logger,
  register,
  httpRequestsTotal,
};

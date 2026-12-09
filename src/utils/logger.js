import { AsyncLocalStorage } from 'node:async_hooks';

export const requestContext = new AsyncLocalStorage();

const SEVERITY_LEVELS = {
  DEBUG: 10,
  INFO: 20,
  WARNING: 30,
  ERROR: 40,
  CRITICAL: 50
};

const minLevel = process.env.LOG_LEVEL ? (SEVERITY_LEVELS[process.env.LOG_LEVEL.toUpperCase()] ?? 20) : 20;

/**
 * Emit a structured JSON log line compatible with Google Cloud Logging.
 * Includes `severity`, `message`, `timestamp`, and `requestId` when inside an HTTP request.
 */
export function log(severity, message, meta = {}) {
  const normalized = severity.toUpperCase();
  if ((SEVERITY_LEVELS[normalized] ?? 20) < minLevel) return;

  const store = requestContext.getStore();
  const entry = {
    severity: normalized,
    message,
    timestamp: new Date().toISOString(),
    ...(store?.requestId ? { requestId: store.requestId } : {}),
    ...meta
  };

  const line = JSON.stringify(entry);
  if (normalized === 'ERROR' || normalized === 'CRITICAL') {
    console.error(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  debug: (msg, meta) => log('DEBUG', msg, meta),
  info: (msg, meta) => log('INFO', msg, meta),
  warn: (msg, meta) => log('WARNING', msg, meta),
  error: (msg, meta) => log('ERROR', msg, meta)
};

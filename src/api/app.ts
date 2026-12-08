import express, { type Express } from 'express';
import type pg from 'pg';
import { createAuditLogger, type AuditLogger } from '../audit/auditLogger.js';
import { requireApiKey } from '../auth/authMiddleware.js';

/**
 * Build the Express app. The database pool is passed in so tests can use their own.
 * Only the health routes exist so far; /ask is added in a later phase.
 */
export function createApp(pool: pg.Pool, audit: AuditLogger = createAuditLogger(pool)): Express {
  const app = express();
  app.disable('x-powered-by');

  // Public: used by Docker health checks. Reveals nothing.
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Protected: proves the auth middleware works. Returns the caller's own team only.
  app.get(
    '/health/secure',
    requireApiKey(pool, { audit, channel: 'rest', tool: 'auth' }),
    (req, res) => {
      res.json({ status: 'ok', team: req.auth?.team });
    },
  );

  return app;
}

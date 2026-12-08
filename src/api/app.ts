import express, { type Express } from 'express';
import type pg from 'pg';
import { requireApiKey } from '../auth/authMiddleware.js';

/**
 * Build the Express app. The database pool is passed in so tests can use their own.
 * Phase 3 only has the health routes; /ask is added in a later phase.
 */
export function createApp(pool: pg.Pool): Express {
  const app = express();
  app.disable('x-powered-by');

  // Public: used by Docker health checks. Reveals nothing.
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Protected: proves the auth middleware works. Returns the caller's own team only.
  app.get('/health/secure', requireApiKey(pool), (req, res) => {
    res.json({ status: 'ok', team: req.auth?.team });
  });

  return app;
}

import express, { type Express } from 'express';
import type pg from 'pg';
import { createAuditLogger, type AuditLogger } from '../audit/auditLogger.js';
import { requireApiKey } from '../auth/authMiddleware.js';
import { createMcpRouter } from '../mcp/httpTransport.js';
import type { KnowledgeService } from '../services/knowledgeService.js';

export interface AppOptions {
  audit?: AuditLogger;
  /** Knowledge service for the MCP endpoint (already wrapped with audit, channel "mcp"). */
  mcpService?: KnowledgeService;
}

/**
 * Build the Express app. The database pool is passed in so tests can use their own.
 * Routes so far: /health, /health/secure and /mcp. /ask is added in a later phase.
 */
export function createApp(pool: pg.Pool, options: AppOptions = {}): Express {
  const audit = options.audit ?? createAuditLogger(pool);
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
      res.json({ status: 'ok', team: req.caller?.team });
    },
  );

  if (options.mcpService) {
    app.use('/mcp', createMcpRouter({ pool, audit, service: options.mcpService }));
  }

  return app;
}

import express, { type Express } from 'express';
import type pg from 'pg';
import type { Agent } from '../agent/agent.js';
import { createAuditLogger, type AuditLogger } from '../audit/auditLogger.js';
import { requireApiKey } from '../auth/authMiddleware.js';
import { createMcpRouter } from '../mcp/httpTransport.js';
import { getEnv } from '../config/env.js';
import type { KnowledgeService } from '../services/knowledgeService.js';
import { errorHandler, notFoundHandler } from './errorHandler.js';
import { createAskRouter } from './routes/ask.js';

export interface AppOptions {
  audit?: AuditLogger;
  /** Knowledge service for the MCP endpoint (already wrapped with audit, channel "mcp"). */
  mcpService?: KnowledgeService;
  /** The agent behind POST /ask. */
  agent?: Agent;
  /** Overrides for tests. Default to the values from the environment. */
  maxQuestionLength?: number;
  rateLimitPerMinute?: number;
}

/**
 * Build the Express app. The database pool is passed in so tests can use their own.
 * Routes: /health, /health/secure, POST /ask (when an agent is given) and /mcp (when an MCP
 * service is given).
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

  if (options.agent) {
    const env = getEnv();
    app.use(
      '/ask',
      createAskRouter({
        pool,
        audit,
        agent: options.agent,
        maxQuestionLength: options.maxQuestionLength ?? env.MAX_QUESTION_LENGTH,
        rateLimitPerMinute: options.rateLimitPerMinute ?? env.RATE_LIMIT_PER_MINUTE,
      }),
    );
  }

  if (options.mcpService) {
    app.use('/mcp', createMcpRouter({ pool, audit, service: options.mcpService }));
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

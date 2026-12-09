import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express, { Router, type Request, type Response } from 'express';
import type pg from 'pg';
import type { AuditLogger } from '../audit/auditLogger.js';
import { requireApiKey } from '../auth/authMiddleware.js';
import type { KnowledgeService } from '../services/knowledgeService.js';
import { logger } from '../shared/logger.js';
import { createMcpServer } from './server.js';

export interface McpRouterDeps {
  pool: pg.Pool;
  audit: AuditLogger;
  /** Should already be wrapped with the audit logger (channel "mcp"). */
  service: KnowledgeService;
}

/**
 * MCP over Streamable HTTP, mounted at /mcp.
 *
 * Authentication runs first for every method, so a missing or bad key is a plain 401 before
 * any MCP processing. The server is stateless: each request gets its own server and
 * transport, bound to the team of the key that made the request.
 */
export function createMcpRouter(deps: McpRouterDeps): Router {
  const router = Router();

  router.use(requireApiKey(deps.pool, { audit: deps.audit, channel: 'mcp', tool: 'auth' }));

  router.post('/', express.json({ limit: '256kb' }), async (req: Request, res: Response) => {
    const auth = req.caller;
    if (!auth) {
      res.status(401).end();
      return;
    }

    const server = createMcpServer(deps.service, auth);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      logger.error(
        { err: error instanceof Error ? error.message : 'unknown' },
        'MCP request failed',
      );
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error' },
          id: null,
        });
      }
    }
  });

  // Stateless server: no sessions or server-initiated streams.
  const methodNotAllowed = (_req: Request, res: Response) => {
    res
      .status(405)
      .set('Allow', 'POST')
      .json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
  };
  router.get('/', methodNotAllowed);
  router.delete('/', methodNotAllowed);

  return router;
}

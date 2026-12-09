import { getAgent } from './agent/agent.js';
import { createApp } from './api/app.js';
import { createAuditLogger } from './audit/auditLogger.js';
import { createAuditedKnowledgeService } from './audit/withAudit.js';
import { getEnv } from './config/env.js';
import { closePool, getPool } from './db/pool.js';
import { getKnowledgeService } from './services/knowledgeService.js';
import { logger } from './shared/logger.js';

/** HTTP entrypoint: serves /health, POST /ask and the MCP endpoint (/mcp). */
async function main(): Promise<void> {
  const env = getEnv();
  const pool = getPool();
  const audit = createAuditLogger(pool);
  const knowledge = await getKnowledgeService();

  const app = createApp(pool, {
    audit,
    agent: await getAgent(),
    mcpService: createAuditedKnowledgeService(knowledge, audit, 'mcp'),
  });

  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT }, 'Secure Knowledge Assistant is listening');
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'Shutting down');
    server.close(() => {
      void closePool().finally(() => process.exit(0));
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((error) => {
  logger.error({ err: error instanceof Error ? error.message : 'unknown' }, 'Startup failed');
  process.exit(1);
});

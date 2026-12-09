/**
 * MCP over stdio, for Claude Desktop and other local MCP clients.
 *
 * The caller identifies itself with its own API key in KNOWLEDGE_API_KEY. The key is verified
 * once at startup against the database (same check as HTTP), and the team comes from that
 * key. stdout carries the protocol, so everything else goes to stderr.
 */
process.env.LOG_DESTINATION = 'stderr';

// Imported after the line above so the logger sees LOG_DESTINATION.
const [
  { StdioServerTransport },
  { createAuditLogger },
  { createAuditedKnowledgeService },
  { verifyApiKey },
  { getEnv },
  { closePool, getPool },
  { createMcpServer },
  { getKnowledgeService },
] = await Promise.all([
  import('@modelcontextprotocol/sdk/server/stdio.js'),
  import('../audit/auditLogger.js'),
  import('../audit/withAudit.js'),
  import('../auth/apiKeys.js'),
  import('../config/env.js'),
  import('../db/pool.js'),
  import('./server.js'),
  import('../services/knowledgeService.js'),
]);

try {
  const env = getEnv();
  const pool = getPool();
  const auth = await verifyApiKey(pool, env.KNOWLEDGE_API_KEY);
  if (!auth) {
    console.error('Invalid or missing KNOWLEDGE_API_KEY. Set it to a valid API key and restart.');
    await closePool();
    process.exit(1);
  }

  const audit = createAuditLogger(pool);
  const service = createAuditedKnowledgeService(await getKnowledgeService(), audit, 'mcp');
  const server = createMcpServer(service, auth);
  await server.connect(new StdioServerTransport());
  console.error(`Secure Knowledge Assistant MCP server ready (team: ${auth.team}).`);

  process.on('SIGINT', () => void closePool().finally(() => process.exit(0)));
  process.on('SIGTERM', () => void closePool().finally(() => process.exit(0)));
} catch (error) {
  console.error(
    'MCP stdio server failed to start:',
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
}

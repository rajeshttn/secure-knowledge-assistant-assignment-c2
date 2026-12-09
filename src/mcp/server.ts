import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { KnowledgeService } from '../services/knowledgeService.js';
import type { AuthContext } from '../shared/types.js';
import { registerKnowledgeTools } from './tools.js';

/**
 * Build an MCP server for ONE authenticated caller. The HTTP transport creates one per
 * request (stateless); stdio creates one for the whole process. Either way, the identity
 * is fixed here, outside anything the model or user can influence.
 */
export function createMcpServer(service: KnowledgeService, auth: AuthContext): McpServer {
  const server = new McpServer(
    { name: 'secure-knowledge-assistant', version: '1.0.0' },
    {
      instructions:
        'Search and read company documents. Always cite the document title and section for ' +
        'any fact you use. If a tool returns "Not found.", say you do not know.',
    },
  );
  registerKnowledgeTools(server, service, auth);
  return server;
}

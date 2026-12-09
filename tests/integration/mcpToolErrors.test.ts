import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, describe, expect, it } from 'vitest';
import { createMcpServer } from '../../src/mcp/server.js';
import type { KnowledgeService } from '../../src/services/knowledgeService.js';
import { asTeam } from '../helpers/knowledge.js';

const boom = () => Promise.reject(new Error('relation "chunks" does not exist (internal detail)'));
const failingService: KnowledgeService = {
  retrieveChunks: boom,
  searchKnowledge: boom,
  getDocumentSection: boom,
  listSources: boom,
};

describe('MCP tool failures', () => {
  const clients: Client[] = [];
  afterAll(async () => {
    await Promise.all(clients.map((client) => client.close()));
  });

  it('return one fixed message and never the underlying error text', async () => {
    const server = createMcpServer(failingService, asTeam('hr'));
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    clients.push(client);

    const calls: [string, Record<string, unknown>][] = [
      ['search_knowledge', { query: 'leave' }],
      ['get_document_section', { doc_id: 'a', section_id: 'b' }],
      ['list_sources', {}],
    ];
    for (const [name, args] of calls) {
      const result = await client.callTool({ name, arguments: args });
      const text = (result.content as { text: string }[])[0]!.text;
      expect(result.isError).toBe(true);
      expect(text).toBe('Internal error.');
    }
  });
});

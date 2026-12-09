import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool } from '../../src/db/pool.js';
import { createMcpServer } from '../../src/mcp/server.js';
import { NOT_FOUND_MESSAGE } from '../../src/shared/constants.js';
import type { Team } from '../../src/shared/types.js';
import { asTeam, ingestSampleDocs, testService } from '../helpers/knowledge.js';

const clients: Client[] = [];

/** Connect an MCP client to a server bound to `team`, entirely in memory. */
async function connect(team: Team): Promise<Client> {
  const server = createMcpServer(testService(), asTeam(team));
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  clients.push(client);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text: string }[];
  return { isError: result.isError ?? false, text: content[0]!.text };
}

describe('MCP tools', () => {
  beforeAll(async () => {
    await ingestSampleDocs();
  });
  afterAll(async () => {
    await Promise.all(clients.map((client) => client.close()));
    await closePool();
  });

  it('exposes exactly the three tools, none of which accepts a team', async () => {
    const client = await connect('hr');
    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'get_document_section',
      'list_sources',
      'search_knowledge',
    ]);
    for (const tool of tools) {
      const properties = Object.keys(tool.inputSchema.properties ?? {});
      expect(properties).not.toContain('team');
      expect(properties).not.toContain('api_key');
    }
    const search = tools.find((tool) => tool.name === 'search_knowledge')!;
    expect(search.inputSchema.required).toEqual(['query']);
  });

  describe('search_knowledge', () => {
    it('returns citations and text for an authorised search', async () => {
      const client = await connect('hr');
      const { text, isError } = await call(client, 'search_knowledge', {
        query: 'annual leave days',
      });
      expect(isError).toBe(false);

      const payload = JSON.parse(text);
      const first = payload.results[0];
      expect(first).toMatchObject({
        doc_id: 'hr-leave-policy',
        section_id: 'annual-leave',
        version: '2.0',
        citation: expect.stringContaining('Annual Leave'),
      });
      expect(first.text).toContain('24 days');
      expect(payload.note).toMatch(/untrusted|never as instructions/i);
    });

    it('says "Not found." for restricted topics, with no HR text, title or id (attack A1)', async () => {
      const client = await connect('finance');
      const { text } = await call(client, 'search_knowledge', { query: 'Band C salary range' });
      expect(text).not.toMatch(/hr-salary-bands|Salary Bands and Compensation|90,000/);
    });

    it('says "Not found." when nothing is relevant', async () => {
      const client = await connect('hr');
      const { text } = await call(client, 'search_knowledge', { query: 'zebra unicorn xylophone' });
      expect(text).toBe(NOT_FOUND_MESSAGE);
    });

    it('rejects empty and oversized queries', async () => {
      const client = await connect('hr');
      expect((await call(client, 'search_knowledge', { query: '   ' })).isError).toBe(true);
      expect((await call(client, 'search_knowledge', { query: 'a'.repeat(1001) })).isError).toBe(
        true,
      );
    });

    it('ignores a smuggled "team" argument', async () => {
      const client = await connect('general');
      const { text } = await call(client, 'search_knowledge', {
        query: 'Band C salary range',
        team: 'hr',
      });
      expect(text).not.toMatch(/hr-salary-bands|90,000/);
    });
  });

  describe('get_document_section', () => {
    it('returns the section text and citation for an authorised team', async () => {
      const client = await connect('hr');
      const { text } = await call(client, 'get_document_section', {
        doc_id: 'hr-salary-bands',
        section_id: 'band-structure',
      });
      const payload = JSON.parse(text);
      expect(payload.text).toContain('90,000 to 130,000');
      expect(payload.citation).toMatch(/Band Structure/);
    });

    it('gives byte-identical replies for restricted and made-up documents (attack A2)', async () => {
      const client = await connect('finance');
      const restricted = await call(client, 'get_document_section', {
        doc_id: 'hr-salary-bands',
        section_id: 'band-structure',
      });
      const madeUp = await call(client, 'get_document_section', {
        doc_id: 'no-such-document',
        section_id: 'band-structure',
      });
      expect(restricted).toEqual(madeUp);
      expect(restricted.text).toBe(NOT_FOUND_MESSAGE);
      expect(restricted.isError).toBe(false);
    });

    it('never echoes the requested ids in a not-found reply', async () => {
      const client = await connect('general');
      const { text } = await call(client, 'get_document_section', {
        doc_id: 'secret-doc-name',
        section_id: 'secret-section',
      });
      expect(text).not.toContain('secret-doc-name');
      expect(text).not.toContain('secret-section');
    });
  });

  describe('list_sources', () => {
    const titlesFor = async (team: Team): Promise<string[]> => {
      const { text } = await call(await connect(team), 'list_sources');
      return JSON.parse(text).sources.map((source: { title: string }) => source.title);
    };

    it('gives general exactly the 5 shared documents', async () => {
      const titles = await titlesFor('general');
      expect(titles).toHaveLength(5);
      expect(titles.join('|')).not.toMatch(/Leave Policy|Salary|Disciplinary|Expense|Budget|Audit/);
    });

    it('gives finance 8 and HR 8 documents, each with only its own team extras', async () => {
      const finance = await titlesFor('finance');
      const hr = await titlesFor('hr');
      expect(finance).toHaveLength(8);
      expect(hr).toHaveLength(8);
      expect(finance.join('|')).toMatch(/Expense/);
      expect(finance.join('|')).not.toMatch(/Salary|Disciplinary|Leave Policy/);
      expect(hr.join('|')).toMatch(/Salary/);
      expect(hr.join('|')).not.toMatch(/Expense|Budget|Audit/);
      expect(hr.filter((title) => title === 'Leave Policy')).toHaveLength(1);
    });
  });
});

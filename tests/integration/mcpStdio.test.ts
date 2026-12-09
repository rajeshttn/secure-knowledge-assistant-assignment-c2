import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiKey } from '../../src/auth/apiKeys.js';
import { closePool, getPool } from '../../src/db/pool.js';
import { ingestSampleDocs } from '../helpers/knowledge.js';

const execFileAsync = promisify(execFile);
const stdioArgs = ['--import', 'tsx', 'src/mcp/stdio.ts'];
const childEnv = (key: string): Record<string, string> => ({
  ...(process.env as Record<string, string>),
  KNOWLEDGE_API_KEY: key,
  LOG_LEVEL: 'silent',
});

describe('MCP over stdio (real subprocess)', () => {
  let generalKey = '';

  beforeAll(async () => {
    await ingestSampleDocs();
    generalKey = (await createApiKey(getPool(), 'general', 'stdio-general')).rawKey;
  });
  afterAll(async () => {
    await closePool();
  });

  it('refuses to start without a valid key', async () => {
    for (const key of ['', 'ksk_not-a-real-key']) {
      const result = await execFileAsync(process.execPath, stdioArgs, { env: childEnv(key) }).then(
        () => ({ code: 0, stderr: '' }),
        (error: { code: number; stderr: string }) => ({ code: error.code, stderr: error.stderr }),
      );
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('Invalid or missing KNOWLEDGE_API_KEY');
    }
  });

  it('serves the three tools to a valid key, scoped to that key’s team', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: stdioArgs,
      env: childEnv(generalKey),
      stderr: 'pipe',
    });
    const client = new Client({ name: 'stdio-test', version: '1.0.0' });
    try {
      await client.connect(transport);

      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual([
        'get_document_section',
        'list_sources',
        'search_knowledge',
      ]);

      const sources = await client.callTool({ name: 'list_sources', arguments: {} });
      const text = (sources.content as { text: string }[])[0]!.text;
      expect(JSON.parse(text).sources).toHaveLength(5);

      const restricted = await client.callTool({
        name: 'get_document_section',
        arguments: { doc_id: 'hr-salary-bands', section_id: 'band-structure' },
      });
      expect((restricted.content as { text: string }[])[0]!.text).toBe('Not found.');

      const { rows } = await getPool().query(
        `SELECT team, channel, tool, outcome FROM audit_log WHERE key_prefix = $1 ORDER BY id`,
        [generalKey.slice(0, 8)],
      );
      expect(rows).toEqual([
        { team: 'general', channel: 'mcp', tool: 'list_sources', outcome: 'ok' },
        { team: 'general', channel: 'mcp', tool: 'get_document_section', outcome: 'no_results' },
      ]);
    } finally {
      await client.close();
    }
  });
});

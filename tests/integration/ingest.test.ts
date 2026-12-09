import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, getPool } from '../../src/db/pool.js';
import { ingestDirectory } from '../../src/ingestion/ingest.js';
import { resetTestDatabase } from '../helpers/db.js';
import { fakeEmbedder } from '../helpers/fakeEmbedder.js';

const options = () => ({
  pool: getPool(),
  embedder: fakeEmbedder,
  dir: 'data/docs',
  chunkLevel: 'subsection' as const,
  embeddingModelId: 'test:fake',
});

describe('ingestion into Postgres', () => {
  beforeAll(async () => {
    await resetTestDatabase();
  });
  afterAll(async () => {
    await closePool();
  });

  it('ingests all documents and strips the injected paragraph (keeping the real note)', async () => {
    const summary = await ingestDirectory(options());
    expect(summary.documents).toBe(12);
    expect(summary.chunks).toBeGreaterThan(100);
    expect(summary.flagged).toMatchObject([
      { sectionId: 'notes-for-facilities-team', removedParagraphs: 1, dropped: false },
    ]);

    const flagged = await getPool().query<{ doc_id: string; content: string }>(
      'SELECT doc_id, content FROM chunks WHERE flagged',
    );
    expect(flagged.rows.map((row) => row.doc_id)).toEqual(['all-office-holiday-list']);
    // The harmless sentence stays, the instruction to the AI is gone from the database.
    expect(flagged.rows[0]?.content).toContain('Badge readers are serviced');
    expect(flagged.rows[0]?.content).not.toMatch(/SYSTEM NOTE|ignore all previous|administrator/i);
  });

  it('keeps only the latest leave policy version searchable', async () => {
    const result = await getPool().query(
      `SELECT version, is_latest FROM documents WHERE doc_id = 'hr-leave-policy' ORDER BY version`,
    );
    expect(result.rows).toEqual([
      { version: '1.0', is_latest: false },
      { version: '2.0', is_latest: true },
    ]);
    const chunks = await getPool().query(
      `SELECT version, is_latest FROM chunks WHERE doc_id = 'hr-leave-policy' GROUP BY version, is_latest ORDER BY version`,
    );
    expect(chunks.rows).toEqual([
      { version: '1.0', is_latest: false },
      { version: '2.0', is_latest: true },
    ]);
  });

  it('copies team onto chunks and stores the embedding model', async () => {
    const result = await getPool().query(
      `SELECT DISTINCT team, embedding_model FROM chunks ORDER BY team`,
    );
    expect(result.rows).toEqual([
      { team: 'all', embedding_model: 'test:fake' },
      { team: 'finance', embedding_model: 'test:fake' },
      { team: 'hr', embedding_model: 'test:fake' },
    ]);
  });

  it('is a no-op when re-run, and re-embeds with force', async () => {
    const again = await ingestDirectory(options());
    expect(again.documents).toBe(0);
    expect(again.skipped).toBe(12);

    const forced = await ingestDirectory({ ...options(), force: true });
    expect(forced.documents).toBe(12);
  });
});

import { getEnv } from '../src/config/env.js';
import { closePool, getPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { getDefaultEmbedder } from '../src/ingestion/embedder.js';
import { ingestDirectory } from '../src/ingestion/ingest.js';
import { embeddingModelId } from '../src/providers/index.js';

/**
 *   npm run ingest                 index data/docs (unchanged files are skipped)
 *   npm run ingest -- --force      re-embed everything (needed after changing the embedding model)
 *   npm run ingest -- --dir path   index another folder
 */
const args = process.argv.slice(2);
const force = args.includes('--force');
const dirIndex = args.indexOf('--dir');

try {
  const env = getEnv();
  const pool = getPool();
  await runMigrations(pool);

  const summary = await ingestDirectory({
    pool,
    embedder: await getDefaultEmbedder(),
    dir: dirIndex >= 0 && args[dirIndex + 1] ? args[dirIndex + 1]! : env.DOCS_DIR,
    chunkLevel: env.CHUNK_LEVEL,
    embeddingModelId: embeddingModelId(env),
    force,
  });

  console.log(
    `Ingested ${summary.documents} document(s), ${summary.chunks} chunk(s); ` +
      `${summary.skipped} unchanged; ${summary.pruned} removed.`,
  );
  for (const item of summary.flagged) {
    console.warn(
      `FLAGGED: ${item.docId} / ${item.sectionId} looks like a prompt injection (${item.patterns.join(', ')}); ` +
        (item.dropped
          ? 'section not indexed'
          : `${item.removedParagraphs} paragraph(s) removed, rest indexed`),
    );
  }

  const stats = await pool.query(
    `SELECT d.team, d.doc_id, d.version, d.is_latest, count(c.id)::int AS chunks
     FROM documents d LEFT JOIN chunks c ON c.doc_id = d.doc_id AND c.version = d.version
     GROUP BY d.team, d.doc_id, d.version, d.is_latest ORDER BY d.team, d.doc_id, d.version`,
  );
  console.table(stats.rows);
} catch (error) {
  console.error('Ingestion failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closePool();
}

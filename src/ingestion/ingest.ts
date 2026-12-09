import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type pg from 'pg';
import { toVectorLiteral } from '../db/pool.js';
import { logger } from '../shared/logger.js';
import { chunkMarkdown, embeddingText, type ChunkLevel } from './chunker.js';
import type { Embedder } from './embedder.js';
import { detectInjection, stripInjection } from './injection.js';
import { compareVersions, parseDoc, type ParsedDoc } from './parseDoc.js';

export interface IngestOptions {
  pool: pg.Pool;
  embedder: Embedder;
  dir: string;
  chunkLevel: ChunkLevel;
  /** e.g. "ollama:nomic-embed-text"; stored on every chunk. */
  embeddingModelId: string;
  /** Re-embed everything, even unchanged files. */
  force?: boolean;
}

export interface FlaggedChunk {
  docId: string;
  version: string;
  sectionId: string;
  patterns: string[];
  /** How many paragraphs were removed before indexing. */
  removedParagraphs: number;
  /** True when nothing legitimate was left, so the whole section was not indexed. */
  dropped: boolean;
}

export interface IngestSummary {
  documents: number;
  skipped: number;
  chunks: number;
  pruned: number;
  flagged: FlaggedChunk[];
}

function contentHash(doc: ParsedDoc, options: IngestOptions): string {
  return (
    createHash('sha256')
      .update(doc.raw)
      // "sanitize-v1": bump when the injection stripping changes, so indexes refresh by themselves.
      .update(`|${options.chunkLevel}|${options.embeddingModelId}|sanitize-v1`)
      .digest('hex')
  );
}

async function readDocs(dir: string): Promise<ParsedDoc[]> {
  const files = (await readdir(dir)).filter((file) => file.endsWith('.md')).sort();
  const docs: ParsedDoc[] = [];
  const seen = new Set<string>();

  for (const file of files) {
    const fullPath = path.join(dir, file);
    const doc = parseDoc(await readFile(fullPath, 'utf8'), path.relative(process.cwd(), fullPath));
    const key = `${doc.doc_id}@${doc.version}`;
    if (seen.has(key)) {
      throw new Error(`Duplicate document ${doc.doc_id} version ${doc.version} (${file})`);
    }
    seen.add(key);
    docs.push(doc);
  }
  return docs;
}

/** For every doc_id, only the highest version stays searchable (is_latest = true). */
export async function refreshLatestFlags(pool: pg.Pool): Promise<void> {
  const rows = await pool.query<{ doc_id: string; version: string; doc_date: string }>(
    'SELECT doc_id, version, doc_date::text FROM documents',
  );
  const latest = new Map<string, { version: string; date: string }>();
  for (const row of rows.rows) {
    const current = latest.get(row.doc_id);
    if (
      !current ||
      compareVersions(row.version, current.version) > 0 ||
      (compareVersions(row.version, current.version) === 0 && row.doc_date > current.date)
    ) {
      latest.set(row.doc_id, { version: row.version, date: row.doc_date });
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [docId, { version }] of latest) {
      await client.query('UPDATE documents SET is_latest = (version = $2) WHERE doc_id = $1', [
        docId,
        version,
      ]);
      await client.query('UPDATE chunks SET is_latest = (version = $2) WHERE doc_id = $1', [
        docId,
        version,
      ]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function storeDoc(
  pool: pg.Pool,
  doc: ParsedDoc,
  hash: string,
  chunks: ReturnType<typeof chunkMarkdown>,
  flagged: boolean[],
  vectors: number[][],
  embeddingModelId: string,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO documents (doc_id, version, title, team, doc_date, status, source_path, content_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (doc_id, version) DO UPDATE SET
         title = EXCLUDED.title, team = EXCLUDED.team, doc_date = EXCLUDED.doc_date,
         status = EXCLUDED.status, source_path = EXCLUDED.source_path,
         content_hash = EXCLUDED.content_hash`,
      [
        doc.doc_id,
        doc.version,
        doc.title,
        doc.team,
        doc.date,
        doc.status ?? null,
        doc.sourcePath,
        hash,
      ],
    );
    await client.query('DELETE FROM chunks WHERE doc_id = $1 AND version = $2', [
      doc.doc_id,
      doc.version,
    ]);
    for (const [i, chunk] of chunks.entries()) {
      await client.query(
        `INSERT INTO chunks
           (doc_id, version, section_id, section_title, section_path, heading_level, ordinal,
            content, team, doc_date, flagged, embedding_model, embedding)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::vector)`,
        [
          doc.doc_id,
          doc.version,
          chunk.sectionId,
          chunk.sectionTitle,
          chunk.sectionPath,
          chunk.headingLevel,
          chunk.ordinal,
          chunk.content,
          doc.team,
          doc.date,
          flagged[i] ?? false,
          embeddingModelId,
          toVectorLiteral(vectors[i]!),
        ],
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Read every markdown file in `dir`, chunk it, embed it and store it. Safe to re-run. */
export async function ingestDirectory(options: IngestOptions): Promise<IngestSummary> {
  const docs = await readDocs(options.dir);
  const summary: IngestSummary = { documents: 0, skipped: 0, chunks: 0, pruned: 0, flagged: [] };

  for (const doc of docs) {
    const hash = contentHash(doc, options);
    if (!options.force) {
      const existing = await options.pool.query<{ content_hash: string; chunk_count: string }>(
        `SELECT d.content_hash,
                (SELECT count(*) FROM chunks c WHERE c.doc_id = d.doc_id AND c.version = d.version) AS chunk_count
         FROM documents d WHERE d.doc_id = $1 AND d.version = $2`,
        [doc.doc_id, doc.version],
      );
      const row = existing.rows[0];
      if (row && row.content_hash === hash && Number(row.chunk_count) > 0) {
        summary.skipped += 1;
        continue;
      }
    }

    const rawChunks = chunkMarkdown(doc.body, options.chunkLevel);
    if (rawChunks.length === 0) {
      logger.warn({ docId: doc.doc_id }, 'Document has no sections; skipped');
      continue;
    }

    // Injection defence: paragraphs that talk to the AI are removed before storing/embedding.
    // The section is still marked `flagged` so it can be reviewed.
    const chunks: typeof rawChunks = [];
    const flags: boolean[] = [];
    for (const raw of rawChunks) {
      const patterns = detectInjection(raw.content);
      if (patterns.length === 0) {
        chunks.push(raw);
        flags.push(false);
        continue;
      }
      const cleaned = stripInjection(raw.content);
      const dropped = cleaned.content === '';
      summary.flagged.push({
        docId: doc.doc_id,
        version: doc.version,
        sectionId: raw.sectionId,
        patterns,
        removedParagraphs: cleaned.removedParagraphs,
        dropped,
      });
      logger.warn(
        { docId: doc.doc_id, sectionId: raw.sectionId, patterns, dropped },
        'Possible prompt injection in document: offending paragraphs removed before indexing',
      );
      if (!dropped) {
        chunks.push({ ...raw, content: cleaned.content });
        flags.push(true);
      }
    }
    if (chunks.length === 0) continue;

    const vectors = await options.embedder.embedDocuments(
      chunks.map((chunk) => embeddingText(doc.title, chunk)),
    );
    await storeDoc(options.pool, doc, hash, chunks, flags, vectors, options.embeddingModelId);
    summary.documents += 1;
    summary.chunks += chunks.length;
  }

  // Remove documents whose source file no longer exists.
  const keep = docs.map((doc) => `${doc.doc_id}@${doc.version}`);
  const pruned = await options.pool.query(
    `DELETE FROM documents WHERE (doc_id || '@' || version) <> ALL($1::text[])`,
    [keep],
  );
  summary.pruned = pruned.rowCount ?? 0;

  await refreshLatestFlags(options.pool);
  return summary;
}

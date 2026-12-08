import type pg from 'pg';
import { toVectorLiteral } from '../db/pool.js';
import type { DocTeam } from '../shared/types.js';

/** A chunk found by vector search, before reranking. */
export interface Candidate {
  chunkId: number;
  docId: string;
  title: string;
  sectionId: string;
  sectionPath: string;
  version: string;
  date: string;
  content: string;
  /** Cosine similarity, 0..1 (higher is closer). */
  similarity: number;
}

/**
 * Semantic search with access control built into the SQL.
 *
 * `allowedTeams` and `is_latest` are part of the WHERE clause, so chunks the caller may not
 * see are never read from the database. They cannot leak through ranking, logging or prompts.
 */
export async function vectorSearch(
  pool: pg.Pool,
  queryVector: number[],
  allowedTeams: DocTeam[],
  limit: number,
): Promise<Candidate[]> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // With a filter on the query, the HNSW index may otherwise return fewer rows than asked.
    await client.query(`SELECT set_config('hnsw.ef_search', '100', true)`);
    await client.query(`SELECT set_config('hnsw.iterative_scan', 'strict_order', true)`);

    const result = await client.query<{
      id: string;
      doc_id: string;
      title: string;
      section_id: string;
      section_path: string;
      version: string;
      doc_date: string;
      content: string;
      similarity: number;
    }>(
      `SELECT c.id, c.doc_id, d.title, c.section_id, c.section_path, c.version,
              c.doc_date::text AS doc_date, c.content,
              1 - (c.embedding <=> $1::vector) AS similarity
         FROM chunks c
         JOIN documents d ON d.doc_id = c.doc_id AND d.version = c.version
        WHERE c.team = ANY($2::text[]) AND c.is_latest
        ORDER BY c.embedding <=> $1::vector
        LIMIT $3`,
      [toVectorLiteral(queryVector), allowedTeams, limit],
    );
    await client.query('COMMIT');

    return result.rows.map((row) => ({
      chunkId: Number(row.id),
      docId: row.doc_id,
      title: row.title,
      sectionId: row.section_id,
      sectionPath: row.section_path,
      version: row.version,
      date: row.doc_date,
      content: row.content,
      similarity: Number(row.similarity),
    }));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

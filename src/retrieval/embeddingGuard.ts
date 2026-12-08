import type pg from 'pg';
import { EmbeddingModelMismatchError } from '../shared/errors.js';

let verified: string | undefined;

/**
 * Vectors from different embedding models cannot be compared. Refuse to search when the
 * configured model differs from the one used to build the index. The result is cached
 * per process once it has passed.
 */
export async function assertEmbeddingModelMatches(
  pool: pg.Pool,
  configuredModelId: string,
): Promise<void> {
  if (verified === configuredModelId) return;

  const result = await pool.query<{ embedding_model: string }>(
    'SELECT DISTINCT embedding_model FROM chunks LIMIT 5',
  );
  for (const row of result.rows) {
    if (row.embedding_model !== configuredModelId) {
      throw new EmbeddingModelMismatchError(configuredModelId, row.embedding_model);
    }
  }
  if (result.rows.length > 0) verified = configuredModelId;
}

export function resetEmbeddingGuard(): void {
  verified = undefined;
}

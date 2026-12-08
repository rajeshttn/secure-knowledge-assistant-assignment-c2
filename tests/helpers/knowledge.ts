import { getPool } from '../../src/db/pool.js';
import { ingestDirectory } from '../../src/ingestion/ingest.js';
import { resetEmbeddingGuard } from '../../src/retrieval/embeddingGuard.js';
import type { Reranker } from '../../src/retrieval/reranker.js';
import {
  createKnowledgeService,
  type KnowledgeService,
} from '../../src/services/knowledgeService.js';
import type { AuthContext, Team } from '../../src/shared/types.js';
import { resetTestDatabase } from './db.js';
import { fakeEmbedder } from './fakeEmbedder.js';
import { fakeReranker } from './fakeReranker.js';

export const TEST_MODEL_ID = 'test:fake';

export const asTeam = (team: Team): AuthContext => ({ team, keyId: 0, keyPrefix: 'test' });

/** Reset the test DB and index the sample docs with the fake embedder. */
export async function ingestSampleDocs(): Promise<void> {
  await resetTestDatabase();
  resetEmbeddingGuard();
  await ingestDirectory({
    pool: getPool(),
    embedder: fakeEmbedder,
    dir: 'data/docs',
    chunkLevel: 'subsection',
    embeddingModelId: TEST_MODEL_ID,
  });
}

export function testService(
  overrides: { reranker?: Reranker; minRelevance?: number; embeddingModelId?: string } = {},
): KnowledgeService {
  return createKnowledgeService({
    pool: getPool(),
    embedder: fakeEmbedder,
    reranker: overrides.reranker ?? fakeReranker,
    settings: {
      candidates: 20,
      topK: 5,
      minRelevance: overrides.minRelevance ?? 0.3,
      embeddingModelId: overrides.embeddingModelId ?? TEST_MODEL_ID,
    },
  });
}

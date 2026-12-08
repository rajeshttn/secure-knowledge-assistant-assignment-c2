import type pg from 'pg';
import { embeddingText } from '../ingestion/chunker.js';
import type { Embedder } from '../ingestion/embedder.js';
import type { DocTeam } from '../shared/types.js';
import { assertEmbeddingModelMatches } from './embeddingGuard.js';
import type { Reranker } from './reranker.js';
import { vectorSearch, type Candidate } from './vectorSearch.js';

export interface RetrievalDeps {
  pool: pg.Pool;
  embedder: Embedder;
  reranker: Reranker;
}

export interface RetrievalSettings {
  /** How many chunks vector search fetches before reranking. */
  candidates: number;
  /** How many chunks are kept after reranking. */
  topK: number;
  /** If even the best reranked chunk scores below this, nothing is returned ("I don't know"). */
  minRelevance: number;
  embeddingModelId: string;
}

/** A chunk after reranking. `score` is the reranker's relevance (0..1). */
export interface RetrievedChunk extends Candidate {
  score: number;
}

/**
 * Search wide with vectors (access-filtered in SQL), rerank with a cross-encoder,
 * keep the best few, and return nothing at all when the best one is not relevant enough.
 */
export async function retrieve(
  deps: RetrievalDeps,
  settings: RetrievalSettings,
  allowedTeams: DocTeam[],
  query: string,
): Promise<RetrievedChunk[]> {
  await assertEmbeddingModelMatches(deps.pool, settings.embeddingModelId);

  const queryVector = await deps.embedder.embedQuery(query);
  const candidates = await vectorSearch(deps.pool, queryVector, allowedTeams, settings.candidates);
  if (candidates.length === 0) return [];

  const scores = await deps.reranker.score(
    query,
    candidates.map((candidate) => embeddingText(candidate.title, { ...candidate })),
  );

  const ranked = candidates
    .map((candidate, index) => ({ ...candidate, score: scores[index] ?? 0 }))
    .sort((a, b) => b.score - a.score)
    .slice(0, settings.topK);

  const best = ranked[0];
  if (!best || best.score < settings.minRelevance) return [];
  return ranked;
}

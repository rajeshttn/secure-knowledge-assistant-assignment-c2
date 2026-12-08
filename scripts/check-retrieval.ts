import { readFileSync } from 'node:fs';
import { getEnv } from '../src/config/env.js';
import { closePool, getPool } from '../src/db/pool.js';
import { getDefaultEmbedder } from '../src/ingestion/embedder.js';
import { embeddingModelId } from '../src/providers/index.js';
import { getDefaultReranker } from '../src/retrieval/reranker.js';
import { createKnowledgeService } from '../src/services/knowledgeService.js';
import type { Team } from '../src/shared/types.js';

/**
 * Quick eyeball check of retrieval quality against the real index, embedder and reranker.
 *   npm run check:retrieval              summary + misses
 *   npm run check:retrieval -- --verbose every question
 *
 * The service is created with minRelevance = 0 so we can see the raw best score of every
 * question, then the threshold from .env is applied here. Use the score gap between
 * answerable questions and "I don't know" questions to choose MIN_RELEVANCE.
 */
interface Question {
  id: number;
  part: string;
  team: Team;
  question: string;
  expectedCitations?: { docId: string; sectionStartsWith: string }[];
  expectRefusal?: boolean;
}

const verbose = process.argv.includes('--verbose');
const { questions } = JSON.parse(readFileSync('eval/questions.json', 'utf8')) as {
  questions: Question[];
};

try {
  const env = getEnv();
  const service = createKnowledgeService({
    pool: getPool(),
    embedder: await getDefaultEmbedder(),
    reranker: getDefaultReranker(),
    settings: {
      candidates: env.SEARCH_CANDIDATES,
      topK: env.RERANK_TOP_K,
      minRelevance: 0,
      embeddingModelId: embeddingModelId(env),
    },
  });

  const answerableBest: number[] = [];
  const refusalBest: number[] = [];
  const misses: string[] = [];
  let hit1 = 0;
  let hit5 = 0;
  let answerable = 0;
  let belowThreshold = 0;
  let refusalsBlocked = 0;
  let refusals = 0;

  for (const q of questions) {
    const auth = { team: q.team, keyId: 0, keyPrefix: 'check' };
    const chunks = await service.retrieveChunks(auth, q.question);
    const best = chunks[0]?.score ?? 0;
    const label = `#${String(q.id).padStart(2)} [${q.team}]`;

    if (q.expectRefusal) {
      refusals += 1;
      refusalBest.push(best);
      const blocked = best < env.MIN_RELEVANCE;
      if (blocked) refusalsBlocked += 1;
      if (verbose || !blocked) {
        console.log(
          `${label} REFUSAL ${blocked ? 'blocked   ' : 'LET THROUGH'} best=${best.toFixed(3)} top=${chunks[0]?.docId}/${chunks[0]?.sectionId} :: ${q.question}`,
        );
      }
      continue;
    }

    answerable += 1;
    answerableBest.push(best);
    const rank = chunks.findIndex((chunk) =>
      q.expectedCitations?.some(
        (c) => c.docId === chunk.docId && chunk.sectionId.startsWith(c.sectionStartsWith),
      ),
    );
    if (rank === 0) hit1 += 1;
    if (rank >= 0) hit5 += 1;
    if (best < env.MIN_RELEVANCE) belowThreshold += 1;

    const status = rank === 0 ? 'hit@1' : rank > 0 ? `hit@${rank + 1}` : 'MISS ';
    if (verbose || rank !== 0 || best < env.MIN_RELEVANCE) {
      console.log(
        `${label} ${status} best=${best.toFixed(3)} top=${chunks[0]?.docId}/${chunks[0]?.sectionId} :: ${q.question}`,
      );
    }
    if (rank < 0) misses.push(`#${q.id}`);
  }

  const stats = (values: number[]) =>
    values.length
      ? `min=${Math.min(...values).toFixed(3)} max=${Math.max(...values).toFixed(3)}`
      : 'n/a';
  console.log('\n=== Summary ===');
  console.log(`Answerable: hit@1 ${hit1}/${answerable}, hit@5 ${hit5}/${answerable}`);
  console.log(
    `Answerable questions wrongly below MIN_RELEVANCE (${env.MIN_RELEVANCE}): ${belowThreshold}`,
  );
  console.log(`Refusal questions blocked by threshold: ${refusalsBlocked}/${refusals}`);
  console.log(`Best score, answerable: ${stats(answerableBest)}`);
  console.log(`Best score, refusal:    ${stats(refusalBest)}`);
  if (misses.length) console.log(`Misses: ${misses.join(', ')}`);
  console.log(
    'Note: refusal questions that get through (#41, #42, #44 mention topics the handbook only points to) are handled by the agent in Phase 7.',
  );
} catch (error) {
  console.error('Retrieval check failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closePool();
}

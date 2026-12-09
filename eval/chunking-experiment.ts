import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { getEnv } from '../src/config/env.js';
import { runMigrations } from '../src/db/migrate.js';
import { getDefaultEmbedder } from '../src/ingestion/embedder.js';
import { ingestDirectory } from '../src/ingestion/ingest.js';
import { embeddingModelId } from '../src/providers/index.js';
import { getDefaultReranker } from '../src/retrieval/reranker.js';
import { createKnowledgeService } from '../src/services/knowledgeService.js';
import { loadQuestions, missingFacts } from './lib.js';

/**
 * Part G: does the size of a chunk matter?
 *   npm run eval:chunking
 *
 * The handbook is indexed twice into a scratch database (knowledge_eval, never your real one):
 *   - "chapter":    one chunk per ## chapter (about 450 words)
 *   - "subsection": one chunk per ### subsection (about 100 words)
 * and questions 15 to 35 are searched against both with the real embedder and reranker.
 */
export type Level = 'chapter' | 'subsection';

export interface LevelResult {
  level: Level;
  chunks: number;
  avgWords: number;
  /** The right chapter was among the top 5 chunks. */
  chapterHitAt5: number;
  /** The exact right subsection was among the top 5 chunks. */
  subsectionHitAt5: number;
  /** The top result IS the exact right subsection, so the citation points at the right place. */
  subsectionCitedAt1: number;
  /** Every expected fact appears in the top-1 chunk's text. */
  factsInTop1: number;
  /** Every expected fact appears somewhere in the top-5 chunks' text. */
  factsInTop5: number;
  questions: number;
  details: {
    id: number;
    question: string;
    rank: number | null;
    top1: string;
    top1HasFacts: boolean;
  }[];
}

export interface ChunkingResults {
  ranAt: string;
  levels: LevelResult[];
}

const SCRATCH_DB = 'knowledge_eval';
const SCRATCH_DOCS = '.cache/eval-docs';
const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/** "5-3-working-from..." -> "5"; the chapter number of an expected subsection prefix. */
const chapterOf = (sectionStartsWith: string): string => sectionStartsWith.split('-')[0] ?? '';

export async function runChunkingExperiment(): Promise<ChunkingResults> {
  const env = getEnv();
  const questions = loadQuestions().filter((q) => q.id >= 15 && q.id <= 35);

  const adminUrl = new URL(env.DATABASE_URL);
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [SCRATCH_DB]);
    if (!exists.rowCount) await admin.query(`CREATE DATABASE ${SCRATCH_DB}`);
  } finally {
    await admin.end();
  }

  const scratchUrl = new URL(env.DATABASE_URL);
  scratchUrl.pathname = `/${SCRATCH_DB}`;
  const pool = new pg.Pool({ connectionString: scratchUrl.toString(), max: 4 });

  rmSync(SCRATCH_DOCS, { recursive: true, force: true });
  mkdirSync(SCRATCH_DOCS, { recursive: true });
  copyFileSync('data/docs/employee_handbook.md', `${SCRATCH_DOCS}/employee_handbook.md`);

  try {
    await runMigrations(pool);
    const embedder = await getDefaultEmbedder();
    const reranker = getDefaultReranker();
    const levels: LevelResult[] = [];

    for (const level of ['chapter', 'subsection'] as const) {
      await pool.query('TRUNCATE chunks, documents RESTART IDENTITY CASCADE');
      const summary = await ingestDirectory({
        pool,
        embedder,
        dir: SCRATCH_DOCS,
        chunkLevel: level,
        embeddingModelId: embeddingModelId(env),
        force: true,
      });
      const words = await pool.query<{ content: string }>('SELECT content FROM chunks');
      const service = createKnowledgeService({
        pool,
        embedder,
        reranker,
        settings: {
          candidates: env.SEARCH_CANDIDATES,
          topK: env.RERANK_TOP_K,
          minRelevance: 0,
          embeddingModelId: embeddingModelId(env),
        },
      });

      const result: LevelResult = {
        level,
        chunks: summary.chunks,
        avgWords: Math.round(
          words.rows.reduce((sum, row) => sum + wordCount(row.content), 0) /
            Math.max(1, words.rowCount ?? 1),
        ),
        chapterHitAt5: 0,
        subsectionHitAt5: 0,
        subsectionCitedAt1: 0,
        factsInTop1: 0,
        factsInTop5: 0,
        questions: questions.length,
        details: [],
      };

      for (const q of questions) {
        const wanted = (q.expectedCitations ?? []).filter(
          (c) => c.docId === 'all-employee-handbook',
        );
        const chunks = await service.retrieveChunks(
          { team: 'general', keyId: 0, keyPrefix: 'eval' },
          q.question,
        );
        const exact = (sectionId: string) =>
          wanted.some((w) => sectionId.startsWith(w.sectionStartsWith));
        const chapter = (sectionId: string) =>
          wanted.some((w) => sectionId.startsWith(`${chapterOf(w.sectionStartsWith)}-`));

        const rank = chunks.findIndex((c) =>
          level === 'chapter' ? chapter(c.sectionId) : exact(c.sectionId),
        );
        if (chunks.some((c) => chapter(c.sectionId))) result.chapterHitAt5 += 1;
        if (chunks.some((c) => exact(c.sectionId))) result.subsectionHitAt5 += 1;
        if (chunks[0] && exact(chunks[0].sectionId)) result.subsectionCitedAt1 += 1;

        const top1HasFacts =
          !!chunks[0] && missingFacts(q.expectedFacts, chunks[0].content).length === 0;
        if (top1HasFacts) result.factsInTop1 += 1;
        if (missingFacts(q.expectedFacts, chunks.map((c) => c.content).join('\n')).length === 0) {
          result.factsInTop5 += 1;
        }
        result.details.push({
          id: q.id,
          question: q.question,
          rank: rank >= 0 ? rank + 1 : null,
          top1: chunks[0]?.sectionId ?? '(nothing)',
          top1HasFacts,
        });
      }
      levels.push(result);
    }

    const results: ChunkingResults = { ranAt: new Date().toISOString(), levels };
    writeFileSync('eval/chunking-results.json', `${JSON.stringify(results, null, 2)}\n`);
    return results;
  } finally {
    await pool.end();
    rmSync(SCRATCH_DOCS, { recursive: true, force: true });
  }
}

// Run directly with `npm run eval:chunking`.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const results = await runChunkingExperiment();
    for (const level of results.levels) {
      console.log(
        `${level.level.padEnd(10)} chunks=${level.chunks} avgWords=${level.avgWords} ` +
          `chapter@5=${level.chapterHitAt5}/${level.questions} subsection@5=${level.subsectionHitAt5}/${level.questions} ` +
          `subsection cited @1=${level.subsectionCitedAt1}/${level.questions} ` +
          `facts in top1=${level.factsInTop1}/${level.questions} facts in top5=${level.factsInTop5}/${level.questions}`,
      );
    }
    console.log('Wrote eval/chunking-results.json');
  } catch (error) {
    console.error('Chunking experiment failed:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

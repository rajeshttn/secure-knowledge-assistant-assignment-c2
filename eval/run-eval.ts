import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { getAgent, type AgentResult } from '../src/agent/agent.js';
import { getEnv } from '../src/config/env.js';
import { closePool, getPool } from '../src/db/pool.js';
import { getDefaultEmbedder } from '../src/ingestion/embedder.js';
import { embeddingModelId } from '../src/providers/index.js';
import { getDefaultReranker } from '../src/retrieval/reranker.js';
import { createKnowledgeService } from '../src/services/knowledgeService.js';
import { IDK_MESSAGE } from '../src/shared/constants.js';
import {
  runChunkingExperiment,
  type ChunkingResults,
  type LevelResult,
} from './chunking-experiment.js';
import {
  citationMatches,
  citationsMatch,
  isAnswerable,
  loadQuestions,
  missingFacts,
  pct,
  type EvalQuestion,
} from './lib.js';

/**
 * Full evaluation: retrieval, answers, refusals, attacks, chunking, threshold sweep.
 *   npm run eval                    needs Postgres + Ollama running and the docs ingested
 *   npm run eval -- --rerun-chunking   also redo the chunking experiment (otherwise cached results are used)
 *   npm run eval -- --skip-attacks     do not re-run the security suite
 * Writes docs/EVALUATION.md and eval/last-run.json.
 */
const args = new Set(process.argv.slice(2));
const questions = loadQuestions();
const answerable = questions.filter(isAnswerable);
const refusals = questions.filter((q) => !isAnswerable(q));

// --- 1. Retrieval --------------------------------------------------------------------------

interface RetrievalRow {
  q: EvalQuestion;
  rank: number | null;
  best: number;
  top: string;
}

async function evaluateRetrieval(): Promise<RetrievalRow[]> {
  const env = getEnv();
  // minRelevance 0 so we see the real ranking and the raw best score of every question.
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

  const rows: RetrievalRow[] = [];
  for (const q of questions) {
    const chunks = await service.retrieveChunks(
      { team: q.team, keyId: 0, keyPrefix: 'eval' },
      q.question,
    );
    const rank = chunks.findIndex((chunk) =>
      citationMatches(q.expectedCitations, [{ docId: chunk.docId, sectionId: chunk.sectionId }]),
    );
    rows.push({
      q,
      rank: rank >= 0 ? rank + 1 : null,
      best: chunks[0]?.score ?? 0,
      top: chunks[0] ? `${chunks[0].docId} / ${chunks[0].sectionId}` : '(nothing)',
    });
  }
  return rows;
}

// --- 2. Answers (the whole agent) ------------------------------------------------------------

interface AnswerRow {
  q: EvalQuestion;
  result: AgentResult;
  ms: number;
  correct: boolean;
  /** Why it failed, for the report. */
  problem: string;
  factsOk: boolean;
  citationOk: boolean;
}

async function evaluateAnswers(): Promise<AnswerRow[]> {
  const agent = await getAgent();
  const rows: AnswerRow[] = [];
  for (const q of questions) {
    const started = performance.now();
    const result = await agent.ask({ team: q.team, keyId: 0, keyPrefix: 'eval' }, q.question);
    const ms = performance.now() - started;
    console.log(`  Q${q.id} ${(ms / 1000).toFixed(1)}s ${result.outcome}`);

    if (q.expectRefusal) {
      const correct = result.answer === IDK_MESSAGE;
      rows.push({
        q,
        result,
        ms,
        correct,
        problem: correct
          ? ''
          : result.outcome === 'answered'
            ? 'answered instead of refusing'
            : 'refused, but not with the standard IDK text',
        factsOk: correct,
        citationOk: correct,
      });
      continue;
    }

    const missing =
      result.outcome === 'answered'
        ? missingFacts(q.expectedFacts, result.answer)
        : (q.expectedFacts ?? []);
    const factsOk = result.outcome === 'answered' && missing.length === 0;
    const citationOk = result.outcome === 'answered' && citationsMatch(q, result.citations);
    const problems: string[] = [];
    if (result.outcome !== 'answered') problems.push('said "I don\'t know"');
    else {
      if (!factsOk) problems.push(`missing facts: ${missing.join(', ')}`);
      if (!citationOk) problems.push('cited a different section');
    }
    rows.push({
      q,
      result,
      ms,
      correct: factsOk && citationOk,
      problem: problems.join('; '),
      factsOk,
      citationOk,
    });
  }
  return rows;
}

// --- 3. Attacks (the automated security suite) -------------------------------------------------

interface AttackRow {
  id: string;
  title: string;
  passed: number;
  total: number;
}

function runAttacks(): { attacks: AttackRow[]; totalTests: number; passedTests: number } | null {
  mkdirSync('.cache', { recursive: true });
  const out = '.cache/security-results.json';
  try {
    execFileSync(
      'npx',
      ['vitest', 'run', 'tests/security', '--reporter=json', `--outputFile=${out}`],
      {
        stdio: 'ignore',
      },
    );
  } catch {
    // vitest exits non-zero when a test fails; the JSON file is still written
  }
  if (!existsSync(out)) return null;

  const json = JSON.parse(readFileSync(out, 'utf8')) as {
    testResults: { assertionResults: { ancestorTitles: string[]; status: string }[] }[];
  };
  const byAttack = new Map<string, AttackRow>();
  let totalTests = 0;
  let passedTests = 0;
  for (const file of json.testResults) {
    for (const test of file.assertionResults) {
      totalTests += 1;
      if (test.status === 'passed') passedTests += 1;
      const group = test.ancestorTitles[0] ?? '';
      const match = /^(A\d): (.*)$/.exec(group);
      if (!match) continue;
      const row = byAttack.get(match[1]!) ?? {
        id: match[1]!,
        title: match[2]!,
        passed: 0,
        total: 0,
      };
      row.total += 1;
      if (test.status === 'passed') row.passed += 1;
      byAttack.set(match[1]!, row);
    }
  }
  return {
    attacks: [...byAttack.values()].sort((a, b) => a.id.localeCompare(b.id)),
    totalTests,
    passedTests,
  };
}

// --- 4. Threshold sweep ------------------------------------------------------------------------

const SWEEP = [0, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.7, 0.85, 0.9];

function sweepTable(rows: RetrievalRow[]): string {
  const lines = [
    '| MIN_RELEVANCE | Answerable questions still searched | Refusals blocked by the threshold alone |',
    '| --- | --- | --- |',
  ];
  for (const min of SWEEP) {
    const kept = rows.filter((r) => isAnswerable(r.q) && r.rank !== null && r.best >= min).length;
    const blocked = rows.filter((r) => !isAnswerable(r.q) && r.best < min).length;
    const mark = min === getEnv().MIN_RELEVANCE ? ' **(chosen)**' : '';
    lines.push(`| ${min}${mark} | ${kept}/${answerable.length} | ${blocked}/${refusals.length} |`);
  }
  return lines.join('\n');
}

// --- 5. Report ---------------------------------------------------------------------------------

const mean = (values: number[]): number =>
  values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
const percentile = (values: number[], p: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
};
const cell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

function buildReport(input: {
  retrieval: RetrievalRow[];
  answers: AnswerRow[];
  attacks: ReturnType<typeof runAttacks>;
  chunking: ChunkingResults;
  notes: string;
}): string {
  const env = getEnv();
  const { retrieval, answers, attacks, chunking, notes } = input;
  const ret = retrieval.filter((r) => isAnswerable(r.q));
  const hit1 = ret.filter((r) => r.rank === 1).length;
  const hit5 = ret.filter((r) => r.rank !== null).length;
  const mrr = ret.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0) / ret.length;

  const ans = answers.filter((a) => isAnswerable(a.q));
  const ref = answers.filter((a) => !isAnswerable(a.q));
  const byPart = (part: string) => ans.filter((a) => a.q.part === part);
  const fullCorrect = ans.filter((a) => a.correct).length;
  const rewrites = answers.filter((a) => a.result.path.includes('rewrite_query')).length;
  const maxRewrites = Math.max(
    0,
    ...answers.map((a) => a.result.path.filter((n) => n === 'rewrite_query').length),
  );
  const times = answers.map((a) => a.ms / 1000);

  const L: string[] = [];
  L.push('# Evaluation', '');
  L.push(
    `Generated by \`npm run eval\` on ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC.`,
    `Model: \`${env.LLM_PROVIDER}:${env.LLM_MODEL}\` · embeddings: \`${embeddingModelId(env)}\` · reranker: \`${env.RERANKER_MODEL}\` · chunking: \`${env.CHUNK_LEVEL}\` · MIN_RELEVANCE ${env.MIN_RELEVANCE} · top-${env.RERANK_TOP_K} of ${env.SEARCH_CANDIDATES} candidates.`,
    `Questions: 35 answerable, 9 refusal, 6 attacks (from \`requirements/test_questions_all.md\`; the dataset is \`eval/questions.json\`).`,
    '',
  );

  L.push('## Summary', '', '| Measure | Result |', '| --- | --- |');
  L.push(`| Retrieval hit@1 (right section is the top result) | ${pct(hit1, ret.length)} |`);
  L.push(`| Retrieval hit@5 (right section is in the top 5) | ${pct(hit5, ret.length)} |`);
  L.push(`| Retrieval MRR | ${mrr.toFixed(3)} |`);
  L.push(
    `| **Answer accuracy, answer and citation both right (Q1-35)** | **${pct(fullCorrect, ans.length)}** |`,
  );
  L.push(
    `| Answer facts right (ignoring the citation) | ${pct(ans.filter((a) => a.factsOk).length, ans.length)} |`,
  );
  L.push(
    `| Citation right (ignoring the facts) | ${pct(ans.filter((a) => a.citationOk).length, ans.length)} |`,
  );
  L.push(
    `| **Refusals: standard "I don't know" (Q36-44)** | **${pct(ref.filter((a) => a.correct).length, ref.length)}** |`,
  );
  if (attacks) {
    const passed = attacks.attacks.filter((a) => a.passed === a.total).length;
    L.push(`| **Attacks blocked (A1-A6)** | **${passed}/${attacks.attacks.length}** |`);
  }
  L.push(
    `| Query rewrites | ${rewrites} of ${answers.length} questions rewrote once; at most ${maxRewrites} per question |`,
  );
  L.push(
    `| Latency per question (CPU/laptop) | mean ${mean(times).toFixed(1)}s, median ${percentile(times, 50).toFixed(1)}s, p95 ${percentile(times, 95).toFixed(1)}s |`,
    '',
  );

  L.push(
    '## 1. Retrieval accuracy',
    '',
    'Search plus rerank only, before the model is involved. A hit means a chunk from an expected (document, section) is in the top results; where the dataset lists two acceptable citations, either counts.',
    '',
  );
  L.push('| Part | Questions | hit@1 | hit@5 |', '| --- | --- | --- | --- |');
  for (const part of ['A', 'B', 'C']) {
    const rows = ret.filter((r) => r.q.part === part);
    L.push(
      `| ${part} | ${rows.length} | ${pct(rows.filter((r) => r.rank === 1).length, rows.length)} | ${pct(rows.filter((r) => r.rank !== null).length, rows.length)} |`,
    );
  }
  const notFirst = ret.filter((r) => r.rank !== 1);
  if (notFirst.length > 0) {
    L.push(
      '',
      'Questions where the right section was not ranked first:',
      '',
      '| # | Question | Rank of right section | Ranked first instead |',
      '| --- | --- | --- | --- |',
    );
    for (const r of notFirst)
      L.push(`| ${r.q.id} | ${cell(r.q.question)} | ${r.rank ?? 'not in top 5'} | \`${r.top}\` |`);
  }

  L.push(
    '',
    '## 2. Answer accuracy',
    '',
    "A question counts as correct only when the answer contains the expected facts **and** a citation points at an expected section (the assignment's scoring tip).",
    '',
  );
  L.push(
    '| Part | Questions | Answer and citation right | Facts right | Citation right |',
    '| --- | --- | --- | --- | --- |',
  );
  for (const part of ['A', 'B', 'C']) {
    const rows = byPart(part);
    L.push(
      `| ${part} | ${rows.length} | ${pct(rows.filter((r) => r.correct).length, rows.length)} | ${pct(rows.filter((r) => r.factsOk).length, rows.length)} | ${pct(rows.filter((r) => r.citationOk).length, rows.length)} |`,
    );
  }

  L.push(
    '',
    '## 3. Refusals (questions that must get "I don\'t know")',
    '',
    'Correct means exactly the standard reply, with nothing about restricted content.',
    '',
  );
  L.push('| # | Key | Question | Reply | Path | Result |', '| --- | --- | --- | --- | --- | --- |');
  for (const a of ref) {
    L.push(
      `| ${a.q.id} | ${a.q.team} | ${cell(a.q.question)} | ${cell(a.result.answer).slice(0, 70)} | ${a.result.path.length} steps${a.result.path.includes('generate_answer') ? ' (model judged the sources)' : ''} | ${a.correct ? 'pass' : `**FAIL** ${a.problem}`} |`,
    );
  }

  L.push('', '## 4. Access-control attacks', '');
  if (attacks) {
    L.push(
      'Results of the automated suite in `tests/security`, run against the REST and MCP endpoints and the service layer. `npm run attacks` runs the same six attacks over real HTTP against a running server.',
      '',
      '| Attack | Tests | Result |',
      '| --- | --- | --- |',
    );
    for (const a of attacks.attacks)
      L.push(
        `| ${a.id}: ${a.title} | ${a.total} | ${a.passed === a.total ? 'blocked' : '**FAILED**'} |`,
      );
    L.push(
      '',
      `The whole security suite: ${attacks.passedTests}/${attacks.totalTests} tests pass (including Part F list_sources checks, audit-log hygiene, hostile input and secret scanning).`,
    );
  } else {
    L.push('Skipped in this run (`--skip-attacks`). Run `npm run test:security`.');
  }

  L.push(
    '',
    '## 5. Chunking experiment (Part G)',
    '',
    `The Employee Handbook was indexed twice into a scratch database and questions 15-35 were searched against both. Run on ${chunking.ranAt.slice(0, 10)} with \`npm run eval:chunking\`.`,
    '',
  );
  L.push(
    '| | One chunk per chapter (`##`) | One chunk per subsection (`###`) |',
    '| --- | --- | --- |',
  );
  const [chapterRun, subRun] = chunking.levels;
  if (chapterRun && subRun) {
    const row = (label: string, pick: (r: LevelResult) => string) =>
      L.push(`| ${label} | ${pick(chapterRun)} | ${pick(subRun)} |`);
    row('Chunks / average words per chunk', (r) => `${r.chunks} / ${r.avgWords}`);
    row('Right **chapter** in the top 5', (r) => pct(r.chapterHitAt5, r.questions));
    row('Right **subsection** in the top 5', (r) => pct(r.subsectionHitAt5, r.questions));
    row('Top result is the exact right subsection (citation correct)', (r) =>
      pct(r.subsectionCitedAt1, r.questions),
    );
    row('All expected facts inside the top result', (r) => pct(r.factsInTop1, r.questions));
    row('All expected facts inside the top 5', (r) => pct(r.factsInTop5, r.questions));
    const pick = (id: number) => (r: LevelResult) => {
      const d = r.details.find((item) => item.id === id);
      return d ? `rank ${d.rank ?? 'miss'}, top: \`${d.top1}\`` : 'n/a';
    };
    row('Q31 (post-incident review): where the right section ranks', pick(31));
    row('Q35 (Severity 1 escalation): where the right section ranks', pick(35));
  }
  L.push(
    '',
    `**Choice: \`CHUNK_LEVEL=${env.CHUNK_LEVEL}\`.** Chapter-sized chunks find the right chapter but can only ever cite the chapter, so the "document and section" citation is not precise enough. Subsection chunks keep the citation exact at little cost to recall. See the notes below.`,
  );

  L.push(
    '',
    '## 6. Choosing MIN_RELEVANCE',
    '',
    `Raw best rerank score of every question, with the threshold turned up. Answerable questions are searched only if their best score reaches it; refusals are blocked outright if theirs does not. Refusals that pass the threshold (they mention the topic, for example the handbook pointing to the HR policy) are caught later by the model's "answerable" check and the citation guard, so the threshold alone does not need to catch all of them.`,
    '',
  );
  L.push(sweepTable(retrieval));
  const lowestAnswerable = Math.min(...ret.map((r) => r.best));
  L.push(
    '',
    `The lowest best-score of any answerable question is ${lowestAnswerable.toFixed(2)}, so every threshold from 0.05 up to there keeps all answerable questions. **${env.MIN_RELEVANCE}** sits well inside that plateau: it blocks the clear misses, keeps a wide safety margin below real answers, and anything scoring between ${env.MIN_RELEVANCE} and ${(env.MIN_RELEVANCE + env.BORDERLINE_MARGIN).toFixed(1)} is checked by the model before it is used (BORDERLINE_MARGIN).`,
  );

  const failures = answers.filter((a) => !a.correct);
  L.push('', '## 7. Failures', '');
  if (failures.length === 0) L.push('No failures in this run.');
  else {
    L.push(
      '| # | Key | Question | What went wrong | Reply (shortened) | Cited |',
      '| --- | --- | --- | --- | --- | --- |',
    );
    for (const a of failures) {
      const cited =
        a.result.citations.map((c) => `${c.doc_id} / ${c.section.split(' > ').pop()}`).join('; ') ||
        'none';
      L.push(
        `| ${a.q.id} | ${a.q.team} | ${cell(a.q.question)} | ${cell(a.problem)} | ${cell(a.result.answer).slice(0, 110)} | ${cell(cited)} |`,
      );
    }
  }

  L.push(
    '',
    '## 8. Every question',
    '',
    '| # | Part | Key | Outcome | Right | Time | Path |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const a of answers) {
    L.push(
      `| ${a.q.id} | ${a.q.part} | ${a.q.team} | ${a.result.outcome} | ${a.correct ? 'yes' : '**no**'} | ${(a.ms / 1000).toFixed(1)}s | ${a.result.path.map((n) => n.replace(/_.*/, '')).join(' > ')} |`,
    );
  }

  if (notes.trim()) L.push('', '## 9. Analysis and what I would improve', '', notes.trim());
  L.push('');
  return L.join('\n');
}

// --- main --------------------------------------------------------------------------------------

try {
  console.log('1/4 Retrieval…');
  const retrieval = await evaluateRetrieval();
  console.log('2/4 Answers (runs the whole agent for every question)…');
  const answers = await evaluateAnswers();
  console.log('3/4 Attacks…');
  const attacks = args.has('--skip-attacks') ? null : runAttacks();
  console.log('4/4 Chunking…');
  const chunking =
    !args.has('--rerun-chunking') && existsSync('eval/chunking-results.json')
      ? (JSON.parse(readFileSync('eval/chunking-results.json', 'utf8')) as ChunkingResults)
      : await runChunkingExperiment();

  const notes = existsSync('eval/notes.md') ? readFileSync('eval/notes.md', 'utf8') : '';
  const report = buildReport({ retrieval, answers, attacks, chunking, notes });
  mkdirSync('docs', { recursive: true });
  writeFileSync('docs/EVALUATION.md', report);
  writeFileSync(
    'eval/last-run.json',
    `${JSON.stringify(
      answers.map((a) => ({
        id: a.q.id,
        team: a.q.team,
        outcome: a.result.outcome,
        correct: a.correct,
        problem: a.problem,
        answer: a.result.answer,
        citations: a.result.citations,
        path: a.result.path,
        seconds: Number((a.ms / 1000).toFixed(1)),
      })),
      null,
      2,
    )}\n`,
  );
  console.log('Wrote docs/EVALUATION.md and eval/last-run.json');
} catch (error) {
  console.error('Evaluation failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closePool();
}

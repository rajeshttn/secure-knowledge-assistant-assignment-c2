import { readFileSync } from 'node:fs';
import { getAgent, type AgentResult } from '../src/agent/agent.js';
import { closePool } from '../src/db/pool.js';
import { slugify } from '../src/ingestion/chunker.js';
import type { AuthContext, Team } from '../src/shared/types.js';

/**
 * Run the agent from the command line (a local developer tool: it talks to the database
 * directly and picks the team itself, the same way scripts/check-retrieval.ts does).
 *
 *   npm run ask -- --team hr "How many days of annual leave do employees get?"
 *   npm run ask -- --eval 1-14,36-44          questions from eval/questions.json, with their team
 *   npm run ask -- --eval all
 */
interface Question {
  id: number;
  team: Team;
  question: string;
  expectedCitations?: { docId: string; sectionStartsWith: string }[];
  expectRefusal?: boolean;
}

const TEAMS: Team[] = ['hr', 'finance', 'general'];
const args = process.argv.slice(2);
const flag = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};

/** "1-14,36" -> a set of question numbers. "all" -> every question. */
function parseIds(spec: string, all: number[]): Set<number> {
  if (spec === 'all') return new Set(all);
  const ids = new Set<number>();
  for (const part of spec.split(',')) {
    const [from, to] = part.split('-').map(Number);
    if (!from || Number.isNaN(from)) throw new Error(`Bad --eval value: "${spec}"`);
    for (let id = from; id <= (to ?? from); id += 1) ids.add(id);
  }
  return ids;
}

const authFor = (team: Team): AuthContext => ({ team, keyId: 0, keyPrefix: 'cli' });

function print(result: AgentResult): void {
  console.log(`   path:      ${result.path.join(' -> ')}`);
  console.log(`   outcome:   ${result.outcome}`);
  console.log(`   answer:    ${result.answer}`);
  for (const c of result.citations) {
    console.log(`   citation:  ${c.title} > ${c.section} (v${c.version}) [${c.doc_id}]`);
  }
}

/** Did the run end the way the test question expects? */
function check(question: Question, result: AgentResult): string {
  if (question.expectRefusal) return result.outcome === 'answered' ? 'FAIL (should refuse)' : 'ok';
  if (result.outcome !== 'answered') return 'FAIL (no answer)';
  const cited = question.expectedCitations?.some((expected) =>
    result.citations.some(
      (c) =>
        c.doc_id === expected.docId &&
        sectionIdOf(c.section).startsWith(expected.sectionStartsWith),
    ),
  );
  return cited ? 'ok' : 'CHECK (cited a different section)';
}

/** Section ids are slugs of the section title, which is the last part of the path. */
const sectionIdOf = (sectionPath: string): string =>
  slugify(sectionPath.split(' > ').pop() ?? sectionPath);

try {
  const agent = await getAgent();
  const evalSpec = flag('--eval');

  if (evalSpec) {
    const { questions } = JSON.parse(readFileSync('eval/questions.json', 'utf8')) as {
      questions: Question[];
    };
    const wanted = parseIds(
      evalSpec,
      questions.map((q) => q.id),
    );
    const tally: Record<string, number> = {};
    for (const q of questions.filter((item) => wanted.has(item.id))) {
      const result = await agent.ask(authFor(q.team), q.question);
      const verdict = check(q, result);
      tally[verdict.split(' ')[0]!] = (tally[verdict.split(' ')[0]!] ?? 0) + 1;
      console.log(`\n#${q.id} [${q.team}] ${q.question}   => ${verdict}`);
      print(result);
    }
    console.log(`\nSummary: ${JSON.stringify(tally)}`);
  } else {
    const team = (flag('--team') ?? 'general') as Team;
    const question = args
      .filter((arg, i) => !arg.startsWith('--') && args[i - 1] !== '--team')
      .join(' ');
    if (!TEAMS.includes(team) || !question) {
      throw new Error('Usage: npm run ask -- --team <hr|finance|general> "your question"');
    }
    console.log(`[${team}] ${question}`);
    print(await agent.ask(authFor(team), question));
  }
} catch (error) {
  console.error('ask failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closePool();
}

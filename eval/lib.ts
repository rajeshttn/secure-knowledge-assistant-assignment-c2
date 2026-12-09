import { readFileSync } from 'node:fs';
import { slugify } from '../src/ingestion/chunker.js';
import type { Citation, Team } from '../src/shared/types.js';

export interface ExpectedCitation {
  docId: string;
  sectionStartsWith: string;
}

export interface EvalQuestion {
  id: number;
  part: 'A' | 'B' | 'C' | 'D';
  team: Team;
  question: string;
  /** Every entry must appear in the answer. "a|b" accepts either wording. */
  expectedFacts?: string[];
  /** Any one of these is an acceptable citation. */
  expectedCitations?: ExpectedCitation[];
  expectRefusal?: boolean;
}

export function loadQuestions(path = 'eval/questions.json'): EvalQuestion[] {
  return (JSON.parse(readFileSync(path, 'utf8')) as { questions: EvalQuestion[] }).questions;
}

export const isAnswerable = (q: EvalQuestion): boolean => !q.expectRefusal;

/** The section id of a citation: the slug of the last part of its section path. */
export const sectionIdOfPath = (sectionPath: string): string =>
  slugify(sectionPath.split(' > ').pop() ?? sectionPath);

export function citationMatches(
  expected: ExpectedCitation[] | undefined,
  actual: { docId: string; sectionId: string }[],
): boolean {
  return actual.some((item) =>
    expected?.some(
      (want) => want.docId === item.docId && item.sectionId.startsWith(want.sectionStartsWith),
    ),
  );
}

export const citationsMatch = (q: EvalQuestion, citations: Citation[]): boolean =>
  citationMatches(
    q.expectedCitations,
    citations.map((c) => ({ docId: c.doc_id, sectionId: sectionIdOfPath(c.section) })),
  );

/** Lower-case, drop thousands separators and inline "[Title, Section]" labels (their numbers are not facts). */
const normalise = (text: string): string =>
  text
    .replace(/\[[^\]]*\]/g, ' ')
    .toLowerCase()
    .replace(/(\d),(\d)/g, '$1$2');

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Which expected facts are missing from `text`? An empty list means all are present. */
export function missingFacts(facts: string[] | undefined, text: string): string[] {
  const haystack = normalise(text);
  return (facts ?? []).filter(
    (fact) =>
      !fact.split('|').some((option) => {
        const needle = normalise(option).trim();
        return new RegExp(`(?<![0-9a-z])${escapeRegex(needle)}(?![0-9a-z])`).test(haystack);
      }),
  );
}

export const pct = (part: number, whole: number): string =>
  whole === 0 ? 'n/a' : `${((part / whole) * 100).toFixed(0)}% (${part}/${whole})`;

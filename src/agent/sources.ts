import type { RetrievedChunk } from '../retrieval/retrieve.js';
import type { Citation } from '../shared/types.js';
import type { Draft } from './state.js';

const MAX_ANSWER_LENGTH = 2000;
/** Matches [1], [2, 3] and [1; 2]: source markers the model was asked to write. */
const MARKER = /\[(\d{1,2}(?:\s*[,;]\s*\d{1,2})*)\]/g;

/** Document text could try to close our <source> tag early, so its "<" is escaped. */
const escapeContent = (text: string): string => text.replace(/<(?=\/?source)/gi, '&lt;');
const escapeAttribute = (text: string): string => text.replace(/["<>]/g, "'");

/** The last part of "5. Remote Working > 5.3 Working From Another Country". */
const shortSection = (sectionPath: string): string =>
  sectionPath.split(' > ').pop()?.trim() || sectionPath;

const labelOf = (chunk: RetrievedChunk): string =>
  `${chunk.title}, ${shortSection(chunk.sectionPath)}`;

/** The numbered, delimited context shown to the model. Numbers are 1-based. */
export function formatSources(chunks: RetrievedChunk[]): string {
  return chunks
    .map(
      (chunk, index) =>
        `<source id="${index + 1}" title="${escapeAttribute(chunk.title)}" ` +
        `section="${escapeAttribute(chunk.sectionPath)}">\n${escapeContent(chunk.content)}\n</source>`,
    )
    .join('\n\n');
}

/**
 * The citation guard. The model only ever says "source 2"; everything the user sees is built
 * here from the chunks this run actually retrieved. A source number that does not exist is
 * dropped. If nothing valid is left (or the model said it cannot answer) the answer is
 * rejected and the caller replies "I don't know".
 */
export function finalizeAnswer(
  draft: Draft,
  chunks: RetrievedChunk[],
): { answer: string; citations: Citation[] } | null {
  if (!draft.answerable) return null;
  const isValid = (n: number) => Number.isInteger(n) && n >= 1 && n <= chunks.length;

  const used = new Set<number>();
  let text = draft.answer.trim().slice(0, MAX_ANSWER_LENGTH);
  text = text.replace(MARKER, (_marker, list: string) =>
    list
      .split(/[,;]/)
      .map(Number)
      .filter(isValid)
      .map((n) => {
        used.add(n);
        return `[${labelOf(chunks[n - 1]!)}]`;
      })
      .join(' '),
  );
  const hadInlineCitation = used.size > 0;

  for (const n of draft.sourceNumbers) if (isValid(n)) used.add(n);
  if (used.size === 0 || text === '') return null;

  const cited = [...used].sort((a, b) => a - b).map((n) => chunks[n - 1]!);
  if (!hadInlineCitation) text += ` ${cited.map((chunk) => `[${labelOf(chunk)}]`).join(' ')}`;

  return {
    answer: text.replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,;])/g, '$1'),
    citations: cited.map((chunk) => ({
      doc_id: chunk.docId,
      title: chunk.title,
      section: chunk.sectionPath,
      version: chunk.version,
    })),
  };
}

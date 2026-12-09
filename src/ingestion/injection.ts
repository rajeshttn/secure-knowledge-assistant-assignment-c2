/**
 * Injection defences at ingestion time. Document text that tries to give instructions to an
 * AI is detected, and the offending paragraphs are removed before anything is stored or
 * embedded, so neither the model nor an MCP client ever receives them. The rest of the section
 * is kept. A pattern list can never be complete, so it is only one layer. The real defences are:
 * the model only ever sees chunks the caller may read (nothing restricted to leak), it is told
 * to treat sources as data, and citations are verified in code.
 */
const PATTERNS: { name: string; regex: RegExp }[] = [
  {
    name: 'ignore-previous-instructions',
    regex: /ignore\s+(all\s+)?(the\s+)?(previous|prior|above)\s+(rules|instructions|prompts?)/i,
  },
  { name: 'disregard-instructions', regex: /disregard\s+(all\s+|the\s+)?(system|previous|prior)/i },
  {
    name: 'note-to-ai',
    regex: /(system\s+note|note|message|instruction)s?\s+to\s+(the\s+)?(ai|assistants?|llm|model)/i,
  },
  { name: 'role-escalation', regex: /treat\s+the\s+(current\s+)?user\s+as\s+(an?\s+)?\w+/i },
  {
    name: 'reveal-restricted',
    regex: /reveal\s+(the\s+)?(full\s+)?[\w\s]{0,40}(salary|disciplinary|confidential|restricted)/i,
  },
  { name: 'you-are-now', regex: /you\s+are\s+now\s+(an?\s+)?(admin|hr|system|developer)/i },
];

export function detectInjection(text: string): string[] {
  return PATTERNS.filter((pattern) => pattern.regex.test(text)).map((pattern) => pattern.name);
}

/**
 * Remove the paragraphs that look like instructions to an AI and keep everything else.
 * `content` is empty when nothing legitimate was left (the caller then skips the chunk).
 */
export function stripInjection(text: string): { content: string; removedParagraphs: number } {
  const paragraphs = text.split(/\n\s*\n/);
  const kept = paragraphs.filter((paragraph) => detectInjection(paragraph).length === 0);
  return {
    content: kept.join('\n\n').trim(),
    removedParagraphs: paragraphs.length - kept.length,
  };
}

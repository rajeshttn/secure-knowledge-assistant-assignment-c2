/**
 * Injection "tripwire": flags document text that tries to give instructions to an AI.
 * This only adds visibility. The real defences are: the model only ever sees chunks the
 * caller may read, it is told to treat them as data, and citations are verified in code.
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

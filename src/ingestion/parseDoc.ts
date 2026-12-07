import matter from 'gray-matter';
import { z } from 'zod';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const frontMatterSchema = z.object({
  title: z.string().min(1),
  doc_id: z
    .string()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'doc_id must be lowercase words joined by "-"'),
  team: z.enum(['hr', 'finance', 'all']),
  date: z.string().regex(DATE_PATTERN, 'date must be YYYY-MM-DD'),
  version: z.string().min(1),
  status: z.string().optional(),
});

export type DocFrontMatter = z.infer<typeof frontMatterSchema>;

export interface ParsedDoc extends DocFrontMatter {
  /** Markdown body without the front matter block. */
  body: string;
  sourcePath: string;
  raw: string;
}

/**
 * Front matter is simple "key: value" lines. We parse them as plain strings on purpose:
 * a YAML parser would turn "version: 1.0" into the number 1 and "date: 2026-01-15" into a Date.
 */
function parseKeyValueLines(source: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const separator = trimmed.indexOf(':');
    if (separator === -1) continue;
    const key = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

/** Parse one markdown document. Throws a readable error for missing or invalid metadata. */
export function parseDoc(raw: string, sourcePath: string): ParsedDoc {
  const file = matter(raw, {
    engines: { yaml: { parse: (input: string) => parseKeyValueLines(input) } },
  });

  const parsed = frontMatterSchema.safeParse(file.data);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid front matter in ${sourcePath}: ${problems}`);
  }

  return { ...parsed.data, body: file.content, sourcePath, raw };
}

/** Compare dotted numeric versions ("2.0" > "1.0", "10.1" > "9.9"). */
export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const right = b.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

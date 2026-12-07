export type ChunkLevel = 'subsection' | 'chapter';

export interface Chunk {
  /** URL-friendly id, e.g. "band-structure" or "5-3-working-from-another-country". */
  sectionId: string;
  /** Heading of this chunk, e.g. "5.3 Working From Another Country". */
  sectionTitle: string;
  /** Full path used in citations, e.g. "5. Remote and Hybrid Working > 5.3 Working From Another Country". */
  sectionPath: string;
  headingLevel: 2 | 3;
  ordinal: number;
  content: string;
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

interface RawSection {
  level: 2 | 3;
  title: string;
  lines: string[];
}

/** Split a markdown body into "##" and "###" sections. Headings inside code fences are ignored. */
function splitIntoSections(body: string): RawSection[] {
  const sections: RawSection[] = [];
  let current: RawSection | null = null;
  let inFence = false;

  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
    }
    const heading = inFence ? null : /^(#{2,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      current = { level: heading[1]!.length as 2 | 3, title: heading[2]!.trim(), lines: [] };
      sections.push(current);
    } else if (current) {
      current.lines.push(line);
    }
    // Lines before the first "##" (the "#" document title) are intentionally dropped.
  }
  return sections;
}

function uniqueId(base: string, used: Set<string>): string {
  const root = base || 'section';
  let candidate = root;
  let counter = 2;
  while (used.has(candidate)) {
    candidate = `${root}-${counter}`;
    counter += 1;
  }
  used.add(candidate);
  return candidate;
}

const clean = (lines: string[]): string => lines.join('\n').trim();

/**
 * Split a document body into citation-sized chunks.
 *  - "subsection": every "###" becomes its own chunk (plus the chapter intro, if any);
 *    documents without "###" get one chunk per "##".
 *  - "chapter": every "##" becomes one chunk including its "###" subsections.
 */
export function chunkMarkdown(body: string, level: ChunkLevel = 'subsection'): Chunk[] {
  const sections = splitIntoSections(body);
  const used = new Set<string>();
  const chunks: Chunk[] = [];

  const push = (chunk: Omit<Chunk, 'ordinal' | 'sectionId'>) => {
    if (!chunk.content) return;
    chunks.push({
      ...chunk,
      sectionId: uniqueId(slugify(chunk.sectionTitle), used),
      ordinal: chunks.length,
    });
  };

  let index = 0;
  while (index < sections.length) {
    const chapter = sections[index]!;
    if (chapter.level !== 2) {
      // A stray "###" before any "##": treat it as its own top-level section.
      push({
        sectionTitle: chapter.title,
        sectionPath: chapter.title,
        headingLevel: 3,
        content: clean(chapter.lines),
      });
      index += 1;
      continue;
    }

    const children: RawSection[] = [];
    let next = index + 1;
    while (next < sections.length && sections[next]!.level === 3) {
      children.push(sections[next]!);
      next += 1;
    }

    if (level === 'chapter' || children.length === 0) {
      const parts = [clean(chapter.lines)];
      if (level === 'chapter') {
        for (const child of children) {
          parts.push(`### ${child.title}\n${clean(child.lines)}`);
        }
      }
      push({
        sectionTitle: chapter.title,
        sectionPath: chapter.title,
        headingLevel: 2,
        content: parts.filter(Boolean).join('\n\n'),
      });
    } else {
      push({
        sectionTitle: chapter.title,
        sectionPath: chapter.title,
        headingLevel: 2,
        content: clean(chapter.lines),
      });
      for (const child of children) {
        push({
          sectionTitle: child.title,
          sectionPath: `${chapter.title} > ${child.title}`,
          headingLevel: 3,
          content: clean(child.lines),
        });
      }
    }
    index = next;
  }
  return chunks;
}

/** The text that is embedded: heading context helps the model match short sections. */
export function embeddingText(
  docTitle: string,
  chunk: Pick<Chunk, 'sectionPath' | 'content'>,
): string {
  return `${docTitle} > ${chunk.sectionPath}\n${chunk.content}`;
}

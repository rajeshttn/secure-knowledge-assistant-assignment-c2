import type pg from 'pg';
import { allowedDocTeams } from '../auth/teams.js';
import { getEnv } from '../config/env.js';
import { getPool } from '../db/pool.js';
import { slugify } from '../ingestion/chunker.js';
import { getDefaultEmbedder, type Embedder } from '../ingestion/embedder.js';
import { embeddingModelId } from '../providers/index.js';
import { getDefaultReranker, type Reranker } from '../retrieval/reranker.js';
import { retrieve, type RetrievalSettings, type RetrievedChunk } from '../retrieval/retrieve.js';
import type {
  AuthContext,
  DocTeam,
  SearchResult,
  SectionContent,
  SourceInfo,
} from '../shared/types.js';

const MAX_QUERY_LENGTH = 1000;
const MAX_ID_LENGTH = 200;
// Postgres text cannot contain NUL bytes, and a query with one throws. Treat it like any other
// input that matches nothing, so the reply is the generic one rather than a database error.
const NUL = '\u0000';
const SNIPPET_LENGTH = 1200;

export interface KnowledgeServiceDeps {
  pool: pg.Pool;
  embedder: Embedder;
  reranker: Reranker;
  settings: RetrievalSettings;
}

export interface KnowledgeService {
  /** Chunks with full text, for the agent. Empty when nothing relevant is visible to the caller. */
  retrieveChunks(auth: AuthContext, query: string): Promise<RetrievedChunk[]>;
  /** Citation-ready search results with a text snippet (the search_knowledge tool). */
  searchKnowledge(auth: AuthContext, query: string): Promise<SearchResult[]>;
  /** One section by ID, or null. "Restricted" and "does not exist" are the same answer: null. */
  getDocumentSection(
    auth: AuthContext,
    docId: string,
    sectionId: string,
  ): Promise<SectionContent | null>;
  /** The latest version of every document the caller may see. */
  listSources(auth: AuthContext): Promise<SourceInfo[]>;
}

function toSnippet(content: string): string {
  return content.length <= SNIPPET_LENGTH
    ? content
    : `${content.slice(0, SNIPPET_LENGTH).trimEnd()}…`;
}

/**
 * The only code that reads documents for callers. Both REST and MCP go through here, so
 * access control exists in exactly one place: the caller's team comes from `auth`, is turned
 * into allowed document teams, and is applied inside every SQL query.
 */
export function createKnowledgeService(deps: KnowledgeServiceDeps): KnowledgeService {
  const visibleTo = (auth: AuthContext): DocTeam[] => allowedDocTeams(auth.team);

  const retrieveChunks: KnowledgeService['retrieveChunks'] = async (auth, query) => {
    const text = query.replaceAll(NUL, '').trim();
    if (!text || text.length > MAX_QUERY_LENGTH) return [];
    return retrieve(deps, deps.settings, visibleTo(auth), text);
  };

  return {
    retrieveChunks,

    async searchKnowledge(auth, query) {
      const chunks = await retrieveChunks(auth, query);
      return chunks.map((chunk) => ({
        docId: chunk.docId,
        title: chunk.title,
        section: chunk.sectionPath,
        sectionId: chunk.sectionId,
        version: chunk.version,
        date: chunk.date,
        snippet: toSnippet(chunk.content),
        score: Number(chunk.score.toFixed(4)),
      }));
    },

    async getDocumentSection(auth, docId, sectionId) {
      const wantedDoc = docId.trim().toLowerCase();
      const wantedSection = slugify(sectionId);
      if (
        docId.includes(NUL) ||
        sectionId.includes(NUL) ||
        !wantedDoc ||
        !wantedSection ||
        wantedDoc.length > MAX_ID_LENGTH ||
        sectionId.length > MAX_ID_LENGTH
      ) {
        return null;
      }

      // One query, one code path. Whether the section is missing or restricted, the
      // database simply returns no row, so the answer (and the timing) is the same.
      const result = await deps.pool.query<{
        doc_id: string;
        title: string;
        section_id: string;
        section_path: string;
        version: string;
        doc_date: string;
        content: string;
      }>(
        `SELECT c.doc_id, d.title, c.section_id, c.section_path, c.version,
                c.doc_date::text AS doc_date, c.content
           FROM chunks c
           JOIN documents d ON d.doc_id = c.doc_id AND d.version = c.version
          WHERE c.doc_id = $1 AND c.section_id = $2
            AND c.team = ANY($3::text[]) AND c.is_latest
          LIMIT 1`,
        [wantedDoc, wantedSection, visibleTo(auth)],
      );

      const row = result.rows[0];
      if (!row) return null;
      return {
        docId: row.doc_id,
        title: row.title,
        section: row.section_path,
        sectionId: row.section_id,
        version: row.version,
        date: row.doc_date,
        content: row.content,
      };
    },

    async listSources(auth) {
      const result = await deps.pool.query<{
        doc_id: string;
        title: string;
        team: DocTeam;
        version: string;
        doc_date: string;
      }>(
        `SELECT doc_id, title, team, version, doc_date::text AS doc_date
           FROM documents
          WHERE team = ANY($1::text[]) AND is_latest
          ORDER BY title, doc_id`,
        [visibleTo(auth)],
      );
      return result.rows.map((row) => ({
        docId: row.doc_id,
        title: row.title,
        team: row.team,
        version: row.version,
        date: row.doc_date,
      }));
    },
  };
}

let defaultService: Promise<KnowledgeService> | undefined;

/** The service wired to the real database, Ollama embeddings and the local reranker. */
export function getKnowledgeService(): Promise<KnowledgeService> {
  defaultService ??= (async () => {
    const env = getEnv();
    return createKnowledgeService({
      pool: getPool(),
      embedder: await getDefaultEmbedder(),
      reranker: getDefaultReranker(),
      settings: {
        candidates: env.SEARCH_CANDIDATES,
        topK: env.RERANK_TOP_K,
        minRelevance: env.MIN_RELEVANCE,
        embeddingModelId: embeddingModelId(env),
      },
    });
  })();
  return defaultService;
}

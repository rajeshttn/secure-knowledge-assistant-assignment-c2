/** The team an API key belongs to. */
export type Team = 'hr' | 'finance' | 'general';

/** The team tag stored on documents and chunks. */
export type DocTeam = 'hr' | 'finance' | 'all';

/** Identity of the caller. Only ever created from a verified API key. */
export interface AuthContext {
  readonly team: Team;
  readonly keyId: number;
  readonly keyPrefix: string;
}

export type Channel = 'rest' | 'mcp';

export type AuditTool =
  | 'ask'
  | 'search_knowledge'
  | 'get_document_section'
  | 'list_sources'
  | 'auth';

export type AuditOutcome = 'ok' | 'no_results' | 'refused' | 'unauthorized' | 'error';

/** A search hit returned to callers. Never includes team or other restricted metadata. */
export interface SearchResult {
  docId: string;
  title: string;
  section: string;
  sectionId: string;
  version: string;
  date: string;
  snippet: string;
  score: number;
}

export interface SectionContent {
  docId: string;
  title: string;
  section: string;
  sectionId: string;
  version: string;
  date: string;
  content: string;
}

export interface SourceInfo {
  docId: string;
  title: string;
  team: DocTeam;
  version: string;
  date: string;
}

export interface Citation {
  doc_id: string;
  title: string;
  section: string;
  version: string;
}

-- Secure Knowledge Assistant: initial schema.
-- Embedding size is 768 (nomic-embed-text). Changing EMBEDDING_DIMENSIONS needs a new migration.

CREATE EXTENSION IF NOT EXISTS vector;

-- API keys are stored as SHA-256 hashes only. The raw key is shown once at creation.
CREATE TABLE IF NOT EXISTS api_keys (
  id          SERIAL PRIMARY KEY,
  key_hash    TEXT NOT NULL UNIQUE,
  key_prefix  TEXT NOT NULL,
  team        TEXT NOT NULL CHECK (team IN ('hr', 'finance', 'general')),
  label       TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at  TIMESTAMPTZ
);

-- One row per (doc_id, version). Old versions are kept but flagged is_latest = false.
CREATE TABLE IF NOT EXISTS documents (
  doc_id        TEXT NOT NULL,
  version       TEXT NOT NULL,
  title         TEXT NOT NULL,
  team          TEXT NOT NULL CHECK (team IN ('hr', 'finance', 'all')),
  doc_date      DATE NOT NULL,
  status        TEXT,
  is_latest     BOOLEAN NOT NULL DEFAULT TRUE,
  source_path   TEXT NOT NULL,
  content_hash  TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (doc_id, version)
);

CREATE INDEX IF NOT EXISTS documents_team_latest_idx ON documents (team, is_latest);

-- team and is_latest are copied onto every chunk so access control is a single SQL pre-filter.
CREATE TABLE IF NOT EXISTS chunks (
  id               BIGSERIAL PRIMARY KEY,
  doc_id           TEXT NOT NULL,
  version          TEXT NOT NULL,
  section_id       TEXT NOT NULL,
  section_title    TEXT NOT NULL,
  section_path     TEXT NOT NULL,
  heading_level    INTEGER NOT NULL,
  ordinal          INTEGER NOT NULL,
  content          TEXT NOT NULL,
  team             TEXT NOT NULL CHECK (team IN ('hr', 'finance', 'all')),
  doc_date         DATE NOT NULL,
  is_latest        BOOLEAN NOT NULL DEFAULT TRUE,
  flagged          BOOLEAN NOT NULL DEFAULT FALSE,
  embedding_model  TEXT NOT NULL,
  embedding        vector(768) NOT NULL,
  UNIQUE (doc_id, version, section_id),
  FOREIGN KEY (doc_id, version) REFERENCES documents (doc_id, version) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS chunks_team_latest_idx ON chunks (team, is_latest);
CREATE INDEX IF NOT EXISTS chunks_doc_section_idx ON chunks (doc_id, section_id);
CREATE INDEX IF NOT EXISTS chunks_embedding_hnsw_idx
  ON chunks USING hnsw (embedding vector_cosine_ops);

-- One row per call. Never stores raw API keys or document text.
CREATE TABLE IF NOT EXISTS audit_log (
  id            BIGSERIAL PRIMARY KEY,
  ts            TIMESTAMPTZ NOT NULL DEFAULT now(),
  team          TEXT,
  key_prefix    TEXT,
  channel       TEXT NOT NULL CHECK (channel IN ('rest', 'mcp')),
  tool          TEXT NOT NULL,
  query         TEXT,
  outcome       TEXT NOT NULL CHECK (outcome IN ('ok', 'no_results', 'refused', 'unauthorized', 'error')),
  result_count  INTEGER,
  latency_ms    INTEGER
);

CREATE INDEX IF NOT EXISTS audit_log_ts_idx ON audit_log (ts DESC);

import { existsSync } from 'node:fs';
import { z } from 'zod';

export const LLM_PROVIDERS = ['ollama', 'openai', 'claude'] as const;
export const EMBEDDING_PROVIDERS = ['ollama', 'openai'] as const;

export type LlmProviderName = (typeof LLM_PROVIDERS)[number];
export type EmbeddingProviderName = (typeof EMBEDDING_PROVIDERS)[number];

const DEFAULT_LLM_MODELS: Record<LlmProviderName, string> = {
  ollama: 'llama3.1:8b',
  openai: 'gpt-4o-mini',
  claude: 'claude-haiku-4-5',
};

const DEFAULT_EMBEDDING_MODELS: Record<EmbeddingProviderName, string> = {
  ollama: 'nomic-embed-text',
  openai: 'text-embedding-3-small',
};

const emptyToUndefined = (value: unknown) => (value === '' ? undefined : value);

const optionalString = z.preprocess(emptyToUndefined, z.string().min(1).optional());

const rawSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

  LLM_PROVIDER: z.enum(LLM_PROVIDERS).default('ollama'),
  LLM_MODEL: optionalString,
  EMBEDDING_PROVIDER: z.enum(EMBEDDING_PROVIDERS).default('ollama'),
  EMBEDDING_MODEL: optionalString,
  EMBEDDING_DIMENSIONS: z.coerce.number().int().min(8).max(4096).default(768),

  OLLAMA_BASE_URL: z.string().url().default('http://localhost:11434'),
  OPENAI_API_KEY: optionalString,
  ANTHROPIC_API_KEY: optionalString,

  RERANKER_MODEL: z.string().min(1).default('Xenova/ms-marco-MiniLM-L-6-v2'),
  // Where the downloaded reranker model is stored (Docker prefetches it into this folder).
  MODELS_CACHE_DIR: z.string().min(1).default('.cache/models'),
  SEARCH_CANDIDATES: z.coerce.number().int().min(1).max(100).default(20),
  RERANK_TOP_K: z.coerce.number().int().min(1).max(20).default(5),
  MIN_RELEVANCE: z.coerce.number().min(0).max(1).default(0.3),
  // Scores between MIN_RELEVANCE and MIN_RELEVANCE + BORDERLINE_MARGIN are "borderline":
  // the agent asks the LLM to double check them.
  BORDERLINE_MARGIN: z.coerce.number().min(0).max(1).default(0.2),

  DOCS_DIR: z.string().min(1).default('data/docs'),
  CHUNK_LEVEL: z.enum(['subsection', 'chapter']).default('subsection'),

  // Only used by the stdio MCP entrypoint (Claude Desktop).
  KNOWLEDGE_API_KEY: optionalString,

  MAX_QUESTION_LENGTH: z.coerce.number().int().min(10).max(5000).default(1000),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(0).default(60),
});

export interface Env {
  NODE_ENV: 'development' | 'test' | 'production';
  PORT: number;
  LOG_LEVEL: string;
  DATABASE_URL: string;
  LLM_PROVIDER: LlmProviderName;
  LLM_MODEL: string;
  EMBEDDING_PROVIDER: EmbeddingProviderName;
  EMBEDDING_MODEL: string;
  EMBEDDING_DIMENSIONS: number;
  OLLAMA_BASE_URL: string;
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  RERANKER_MODEL: string;
  MODELS_CACHE_DIR: string;
  SEARCH_CANDIDATES: number;
  RERANK_TOP_K: number;
  MIN_RELEVANCE: number;
  BORDERLINE_MARGIN: number;
  DOCS_DIR: string;
  CHUNK_LEVEL: 'subsection' | 'chapter';
  KNOWLEDGE_API_KEY?: string;
  MAX_QUESTION_LENGTH: number;
  RATE_LIMIT_PER_MINUTE: number;
}

/**
 * Validate a raw environment object. Provider-specific secrets are only required
 * when that provider is actually selected.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const parsed = rawSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid configuration: ${problems}`);
  }
  const raw = parsed.data;
  const problems: string[] = [];

  if (raw.LLM_PROVIDER === 'openai' && !raw.OPENAI_API_KEY) {
    problems.push('OPENAI_API_KEY is required when LLM_PROVIDER=openai');
  }
  if (raw.LLM_PROVIDER === 'claude' && !raw.ANTHROPIC_API_KEY) {
    problems.push('ANTHROPIC_API_KEY is required when LLM_PROVIDER=claude');
  }
  if (raw.EMBEDDING_PROVIDER === 'openai' && !raw.OPENAI_API_KEY) {
    problems.push('OPENAI_API_KEY is required when EMBEDDING_PROVIDER=openai');
  }
  if (problems.length > 0) {
    throw new Error(`Invalid configuration: ${problems.join('; ')}`);
  }

  return {
    ...raw,
    LLM_MODEL: raw.LLM_MODEL ?? DEFAULT_LLM_MODELS[raw.LLM_PROVIDER],
    EMBEDDING_MODEL: raw.EMBEDDING_MODEL ?? DEFAULT_EMBEDDING_MODELS[raw.EMBEDDING_PROVIDER],
  };
}

let cached: Env | undefined;

/** Load `.env` (if present) once, validate and cache the configuration. */
export function getEnv(): Env {
  if (!cached) {
    if (existsSync('.env')) {
      process.loadEnvFile('.env');
    }
    cached = parseEnv(process.env);
  }
  return cached;
}

/** Test helper: drop the cached configuration. */
export function resetEnvCache(): void {
  cached = undefined;
}

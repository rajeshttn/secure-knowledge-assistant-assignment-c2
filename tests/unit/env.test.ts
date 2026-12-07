import { describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';

const base = { DATABASE_URL: 'postgres://u:p@localhost:5433/db' };

describe('parseEnv', () => {
  it('defaults to ollama for chat and embeddings', () => {
    const env = parseEnv(base);
    expect(env.LLM_PROVIDER).toBe('ollama');
    expect(env.EMBEDDING_PROVIDER).toBe('ollama');
    expect(env.LLM_MODEL).toBe('llama3.1:8b');
    expect(env.EMBEDDING_MODEL).toBe('nomic-embed-text');
    expect(env.EMBEDDING_DIMENSIONS).toBe(768);
  });

  it('fails fast when DATABASE_URL is missing', () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/);
  });

  it('requires OPENAI_API_KEY only when openai is selected', () => {
    expect(() => parseEnv({ ...base, LLM_PROVIDER: 'openai' })).toThrow(/OPENAI_API_KEY/);
    const env = parseEnv({ ...base, LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'test-value' });
    expect(env.LLM_MODEL).toBe('gpt-4o-mini');
  });

  it('requires ANTHROPIC_API_KEY when claude is selected', () => {
    expect(() => parseEnv({ ...base, LLM_PROVIDER: 'claude' })).toThrow(/ANTHROPIC_API_KEY/);
  });

  it('rejects claude as an embedding provider with a clear error', () => {
    expect(() =>
      parseEnv({
        ...base,
        LLM_PROVIDER: 'claude',
        ANTHROPIC_API_KEY: 'x',
        EMBEDDING_PROVIDER: 'claude',
      }),
    ).toThrow(/EMBEDDING_PROVIDER/);
  });

  it('treats empty strings as unset', () => {
    const env = parseEnv({ ...base, LLM_MODEL: '', OPENAI_API_KEY: '' });
    expect(env.LLM_MODEL).toBe('llama3.1:8b');
    expect(env.OPENAI_API_KEY).toBeUndefined();
  });
});

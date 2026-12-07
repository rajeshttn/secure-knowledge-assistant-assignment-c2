import { describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';
import { loadProvider } from '../../src/providers/index.js';
import { ProviderCapabilityError } from '../../src/shared/errors.js';

const base = { DATABASE_URL: 'postgres://u:p@localhost:5433/db' };

describe('provider factory', () => {
  it('returns the Ollama adapter by default', async () => {
    const env = parseEnv(base);
    const provider = await loadProvider(env.LLM_PROVIDER, env);
    expect(provider.name).toBe('ollama');
    expect(provider.getChatModel().constructor.name).toBe('ChatOllama');
    expect(provider.getEmbeddings().constructor.name).toBe('OllamaEmbeddings');
  });

  it('switches to OpenAI by config', async () => {
    const env = parseEnv({ ...base, LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'test-value' });
    const provider = await loadProvider(env.LLM_PROVIDER, env);
    expect(provider.name).toBe('openai');
    expect(provider.getChatModel().constructor.name).toBe('ChatOpenAI');
  });

  it('switches to Claude by config, and Claude has no embeddings', async () => {
    const env = parseEnv({ ...base, LLM_PROVIDER: 'claude', ANTHROPIC_API_KEY: 'test-value' });
    const provider = await loadProvider(env.LLM_PROVIDER, env);
    expect(provider.name).toBe('claude');
    expect(provider.getChatModel().constructor.name).toBe('ChatAnthropic');
    expect(() => provider.getEmbeddings()).toThrow(ProviderCapabilityError);
  });

  it('rejects an unknown provider', async () => {
    const env = parseEnv(base);
    await expect(loadProvider('mystery', env)).rejects.toThrow(/Unknown provider/);
  });
});

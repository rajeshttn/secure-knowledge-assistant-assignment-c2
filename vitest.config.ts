import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

// Integration and security tests use a separate database so they never touch real data.
const baseUrl = new URL(
  process.env.DATABASE_URL ?? 'postgres://knowledge:unused@localhost:5433/knowledge',
);
baseUrl.pathname = '/knowledge_test';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    globalSetup: ['tests/globalSetup.ts'],
    // Integration/security tests share one database, so run files one at a time.
    fileParallelism: false,
    env: {
      DATABASE_URL: baseUrl.toString(),
      LOG_LEVEL: 'silent',
      NODE_ENV: 'test',
      LLM_PROVIDER: 'ollama',
      EMBEDDING_PROVIDER: 'ollama',
      LLM_MODEL: '',
      EMBEDDING_MODEL: '',
      OPENAI_API_KEY: '',
      ANTHROPIC_API_KEY: '',
      KNOWLEDGE_API_KEY: '',
    },
  },
});

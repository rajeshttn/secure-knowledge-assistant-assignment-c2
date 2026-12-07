import { existsSync } from 'node:fs';
import pg from 'pg';

/**
 * Create the throw-away test database (knowledge_test) if the dev database server is reachable.
 * Unit tests do not need it; integration and security tests do.
 */
export default async function setup(): Promise<void> {
  if (existsSync('.env')) {
    process.loadEnvFile('.env');
  }
  const adminUrl = process.env.DATABASE_URL;
  if (!adminUrl) return;

  const client = new pg.Client({ connectionString: adminUrl });
  try {
    await client.connect();
    const exists = await client.query(`SELECT 1 FROM pg_database WHERE datname = 'knowledge_test'`);
    if (!exists.rowCount) {
      await client.query('CREATE DATABASE knowledge_test');
    }
  } catch (error) {
    console.warn(
      `[tests] Could not prepare knowledge_test database (${error instanceof Error ? error.message : error}). ` +
        'Integration tests will fail; run "docker compose up -d db" first.',
    );
  } finally {
    await client.end().catch(() => undefined);
  }
}

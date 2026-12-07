import pg from 'pg';
import { getEnv } from '../config/env.js';

let pool: pg.Pool | undefined;

export function getPool(): pg.Pool {
  if (!pool) {
    pool = new pg.Pool({ connectionString: getEnv().DATABASE_URL, max: 10 });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    const current = pool;
    pool = undefined;
    await current.end();
  }
}

/** pgvector accepts vectors as text like "[0.1,0.2]". */
export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(',')}]`;
}

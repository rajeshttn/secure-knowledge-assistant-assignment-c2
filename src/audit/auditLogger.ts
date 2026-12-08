import type pg from 'pg';
import { logger } from '../shared/logger.js';
import type { AuditOutcome, AuditTool, Channel, Team } from '../shared/types.js';
import { redactQuery } from './redact.js';

export interface AuditEntry {
  /** null when the caller could not be identified (failed authentication). */
  team: Team | null;
  /** First characters of the key only. Never the key. */
  keyPrefix: string | null;
  channel: Channel;
  tool: AuditTool;
  /** The user's query or ids. It is redacted and truncated before it is stored. */
  query?: string | null;
  outcome: AuditOutcome;
  resultCount?: number | null;
  latencyMs?: number | null;
}

export interface AuditLogger {
  log(entry: AuditEntry): Promise<void>;
}

/**
 * Writes one row per call to `audit_log`: time, team, tool, query and outcome.
 * It never receives raw API keys or document text, and redacts the query as a second guard.
 *
 * A failed audit write is reported to the application log (without content) but does not
 * break the user's request.
 */
export function createAuditLogger(pool: pg.Pool): AuditLogger {
  return {
    async log(entry) {
      try {
        await pool.query(
          `INSERT INTO audit_log
             (team, key_prefix, channel, tool, query, outcome, result_count, latency_ms)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            entry.team,
            entry.keyPrefix,
            entry.channel,
            entry.tool,
            redactQuery(entry.query),
            entry.outcome,
            entry.resultCount ?? null,
            entry.latencyMs === undefined || entry.latencyMs === null
              ? null
              : Math.round(entry.latencyMs),
          ],
        );
      } catch (error) {
        logger.error(
          { err: error instanceof Error ? error.message : 'unknown', tool: entry.tool },
          'Failed to write audit log entry',
        );
      }
    },
  };
}

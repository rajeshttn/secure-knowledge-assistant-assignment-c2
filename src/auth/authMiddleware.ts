import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type pg from 'pg';
import { UNAUTHORIZED_BODY } from '../shared/constants.js';
import type { AuditLogger } from '../audit/auditLogger.js';
import type { AuditTool, AuthContext, Channel } from '../shared/types.js';
import { verifyApiKey } from './apiKeys.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by requireApiKey. The only trusted source of the caller's team. */
      caller?: AuthContext;
    }
  }
}

/**
 * Read the API key from the request headers.
 *  1. "Authorization: Bearer <key>" (preferred)
 *  2. "x-api-key: <key>"
 * Returns undefined when no usable key is present.
 */
export function extractApiKey(headers: Request['headers']): string | undefined {
  const authorization = headers.authorization;
  if (typeof authorization === 'string') {
    const match = /^Bearer\s+(\S+)\s*$/i.exec(authorization);
    if (match) return match[1];
  }

  const headerKey = headers['x-api-key'];
  if (typeof headerKey === 'string' && headerKey.trim() !== '') {
    return headerKey.trim();
  }
  return undefined;
}

/** The one and only 401 response. Same status, headers and body for every failure reason. */
export function sendUnauthorized(res: Response): void {
  res.status(401).set('WWW-Authenticate', 'Bearer').json(UNAUTHORIZED_BODY);
}

export interface RequireApiKeyOptions {
  /** When set, every rejected request is written to the audit log (team and key stay null). */
  audit?: AuditLogger;
  channel?: Channel;
  /** Which tool the route belongs to, for the audit row. */
  tool?: AuditTool;
}

/**
 * Express middleware: rejects the request with 401 unless it carries a valid, non-revoked key.
 * Missing, malformed, unknown and revoked keys are deliberately indistinguishable.
 */
export function requireApiKey(pool: pg.Pool, options: RequireApiKeyOptions = {}): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = await verifyApiKey(pool, extractApiKey(req.headers));
      if (!auth) {
        // Log the route only (no query string, no key material), then send the generic 401.
        await options.audit?.log({
          team: null,
          keyPrefix: null,
          channel: options.channel ?? 'rest',
          tool: options.tool ?? 'auth',
          query: `${req.method} ${req.originalUrl.split('?')[0]}`,
          outcome: 'unauthorized',
        });
        sendUnauthorized(res);
        return;
      }
      req.caller = auth;
      next();
    } catch (error) {
      next(error);
    }
  };
}

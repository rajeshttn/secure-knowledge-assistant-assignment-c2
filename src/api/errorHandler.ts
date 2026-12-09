import type { ErrorRequestHandler, RequestHandler } from 'express';
import { logger } from '../shared/logger.js';

/** Unknown routes. Same body whatever was asked for. */
export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({ error: 'not_found' });
};

/**
 * The one place errors become responses. Callers only ever get a short fixed message:
 * no stack traces, no database or model error text, and nothing from the request.
 */
export const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  // body-parser errors carry a `type`; they are the caller's mistake, not ours.
  const type = (error as { type?: string } | null)?.type;
  if (type === 'entity.parse.failed') {
    res.status(400).json({ error: 'invalid_json' });
    return;
  }
  if (type === 'entity.too.large') {
    res.status(413).json({ error: 'payload_too_large' });
    return;
  }

  // Log the message only (never the request, headers or key) and answer generically.
  logger.error(
    { err: error instanceof Error ? error.message : 'unknown' },
    'Unhandled request error',
  );
  res.status(500).json({ error: 'internal_error' });
};

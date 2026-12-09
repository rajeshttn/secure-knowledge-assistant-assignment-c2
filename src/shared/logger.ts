import pino from 'pino';

// stdout carries the protocol itself for MCP over stdio, so logs must go to stderr there.
const destination = process.env.LOG_DESTINATION === 'stderr' ? pino.destination(2) : undefined;

// Application logger. Secrets are redacted defensively; code should still never log them.
export const logger = pino(
  {
    level: process.env.LOG_LEVEL ?? 'info',
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers["x-api-key"]',
        'headers.authorization',
        'headers["x-api-key"]',
        'apiKey',
        'OPENAI_API_KEY',
        'ANTHROPIC_API_KEY',
      ],
      censor: '[REDACTED]',
    },
  },
  destination,
);

import pino from 'pino';

// Application logger. Secrets are redacted defensively; code should still never log them.
export const logger = pino({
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
});

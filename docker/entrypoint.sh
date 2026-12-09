#!/bin/sh
# Container start: migrate, create demo API keys on the first start, index documents, serve.
# Every step is safe to repeat: migrations are recorded, keys are only created if none exist,
# and unchanged documents are skipped during ingestion.
set -eu

echo "[entrypoint] applying database migrations"
node dist/scripts/migrate.js

if [ "${SEED_DEMO_KEYS:-true}" = "true" ]; then
  echo "[entrypoint] checking demo API keys"
  node dist/scripts/seed-keys.js --print
fi

if [ "${INGEST_ON_START:-true}" = "true" ]; then
  node dist/scripts/wait-for-ollama.js
  echo "[entrypoint] indexing documents (first start takes a few minutes)"
  node dist/scripts/ingest.js
fi

echo "[entrypoint] starting server"
exec node dist/src/server.js

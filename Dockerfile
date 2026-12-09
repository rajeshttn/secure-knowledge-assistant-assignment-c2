# syntax=docker/dockerfile:1

# ---- build: compile TypeScript (src + scripts) ----
FROM node:22.22.0-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build

# ---- deps: production dependencies only ----
FROM node:22.22.0-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# ---- runtime ----
FROM node:22.22.0-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    MODELS_CACHE_DIR=/app/.cache/models \
    KEYS_FILE=/app/state/keys.local
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY db ./db
COPY data/docs ./data/docs
COPY docker/entrypoint.sh ./docker/entrypoint.sh

# state/ holds the first-start API keys (a named volume in docker-compose.yml).
RUN mkdir -p /app/.cache/models /app/state \
    && chmod +x docker/entrypoint.sh \
    && chown -R node:node /app/.cache /app/state

USER node

# Download the reranker model now so the first question does not need internet access.
RUN node dist/scripts/prefetch-models.js

EXPOSE 3000
ENTRYPOINT ["./docker/entrypoint.sh"]

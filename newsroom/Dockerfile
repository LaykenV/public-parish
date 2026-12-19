# syntax=docker/dockerfile:1.7

FROM node:22-slim AS builder

WORKDIR /app

RUN npm install --no-save --no-audit --no-fund typescript@6.0.3 @types/node@22.20.1

COPY package.json tsconfig.json tsconfig.build.json ./
COPY src ./src

RUN ./node_modules/.bin/tsc -p tsconfig.build.json

FROM node:22-slim AS runtime

# Optional frontier CLI installation args.
# Pass `--build-arg INSTALL_CLAUDE_CLI=true` and/or `--build-arg INSTALL_CODEX_CLI=true`
# when building with bundled frontier CLIs, OR bind-mount pre-authenticated CLI shims
# read-only into /usr/local/bin at runtime. Startup runs `verifyRuntimeReady()` and
# fails fast with an explicit readiness message if a configured frontier CLI is missing.
ARG INSTALL_CLAUDE_CLI=false
ARG INSTALL_CODEX_CLI=false
ARG CLAUDE_CLI_PACKAGE=@anthropic-ai/claude-code
ARG CODEX_CLI_PACKAGE=@openai/codex

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && if [ "$INSTALL_CLAUDE_CLI" = "true" ]; then npm install -g --no-audit --no-fund "$CLAUDE_CLI_PACKAGE"; fi \
  && if [ "$INSTALL_CODEX_CLI" = "true" ]; then npm install -g --no-audit --no-fund "$CODEX_CLI_PACKAGE"; fi \
  && groupadd --gid 10001 --system newsroom \
  && useradd --uid 10001 --gid 10001 --system --home-dir /home/newsroom --create-home --shell /usr/sbin/nologin newsroom \
  && mkdir -p /app /var/cache/newsroom \
  && chown -R newsroom:newsroom /app /var/cache/newsroom

WORKDIR /app

COPY --from=builder --chown=newsroom:newsroom /app/package.json ./package.json
COPY --from=builder --chown=newsroom:newsroom /app/dist ./dist

ENV NODE_ENV=production \
    NEWSROOM_CACHE_DIR=/var/cache/newsroom \
    HARNESS_VERSION=v3.0.0

USER newsroom

ENTRYPOINT ["node", "dist/cli.js"]
CMD ["start"]

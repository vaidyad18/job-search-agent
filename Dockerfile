# Backend container (R1.3): Express API + SQLite on a persistent volume. The frontend is deployed separately (Vercel).
# Build:  docker build -t job-search-agent-api .
# Data:   everything persistent lives in DATA_DIR (/data), which must be a mounted volume. Nothing else is kept.

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/package.json
COPY client/package.json client/package.json
# No install scripts and no compiler: better-sqlite3 ships prebuilt binaries for linux-x64/arm64 (glibc and musl), loaded
# at runtime; the only declared install script in the lockfile is macOS-only (fsevents). The final stage checks the
# native module actually loads.
RUN npm ci --omit=dev --workspace server --ignore-scripts --no-audit --no-fund
COPY server/src server/src

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    DATA_DIR=/data \
    AI_PROVIDER=none \
    AI_FALLBACK=none \
    BROWSER_RENDERING=off \
    LOG_LEVEL=info
WORKDIR /app
# Application files belong to root and are read-only for the app user.
COPY --from=build /app /app
COPY deploy/docker-entrypoint.sh /usr/local/bin/jsa-entrypoint.sh
RUN chmod 0755 /usr/local/bin/jsa-entrypoint.sh && mkdir -p /data && chown node:node /data && chmod 0700 /data \
 && node -e "new (require('better-sqlite3'))(':memory:').pragma('journal_mode')" \
 && command -v setpriv
EXPOSE 8080
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/local/bin/jsa-entrypoint.sh"]
CMD ["node", "server/src/index.js"]

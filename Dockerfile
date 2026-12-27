# better-sqlite3 ships prebuilt binaries for linux x64/arm64 — no build tools needed.
# Base image pinned by digest (multi-arch manifest list) for reproducible builds;
# bump via Dependabot's docker ecosystem when node:22-bookworm-slim is rebuilt.
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
ENV NODE_ENV=production
WORKDIR /app
# gosu drops privileges cleanly (no TTY/signal quirks of su/sudo); the entrypoint
# uses it to hand off from root to the `node` user after fixing volume ownership.
# The runtime invokes node directly. Keep npm and its bundled dependencies in the build stage only.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
  && apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends \
  && apt-get install -y --no-install-recommends gosu \
  && rm -rf /var/lib/apt/lists/* \
  && gosu nobody true
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY drizzle ./drizzle
COPY package.json ./
# The OG-card font (vendored in dist/og/font-data.js) is Inter under OFL-1.1,
# which requires the license to travel with the font in every distribution.
COPY docs/licenses ./docs/licenses
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh && mkdir -p /app/data && chown -R node:node /app
# NOTE: no `USER node` here. The container starts as root so the entrypoint can
# chown a root-owned mounted volume (Railway, k8s hostPath, …); it then drops to
# the unprivileged `node` user via gosu before exec'ing the app, so the process
# never runs as root. This replaces the RAILWAY_RUN_UID=0 workaround.
VOLUME /app/data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://localhost:3000/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "dist/index.js"]

FROM node:22-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.base.json tsconfig.json vite.config.ts ./
COPY shared ./shared
COPY server ./server
COPY client ./client

RUN npm run build && npm prune --omit=dev

FROM node:22-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production \
    PORT=3001 \
    MERIDIAN_HOST=0.0.0.0 \
    MERIDIAN_DB_PATH=/data/meridian.sqlite \
    MERIDIAN_KEY_PATH=/data/.meridian-key \
    MERIDIAN_AUTH_MODE=cloud

COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY scripts/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN chmod +x /usr/local/bin/docker-entrypoint.sh \
 && mkdir -p /app/data /data \
 && chown -R node:node /app /data

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "--env-file-if-exists=.env", "dist/server/index.mjs"]

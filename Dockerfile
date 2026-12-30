FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS web
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY apps/web/ apps/web/
COPY packages/codex-adapter/diagnostics.mjs packages/codex-adapter/diagnostics.mjs
COPY packages/manual-muse/bridge.mjs packages/manual-muse/bridge.mjs
RUN npm run build

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
WORKDIR /app
RUN install -d -m 0700 -o node -g node /app/data/hub && touch /etc/yoriai-container
COPY apps/hub/ ./apps/hub/
COPY packages/router/ ./packages/router/
COPY packages/manual-muse/bridge.mjs ./packages/manual-muse/bridge.mjs
COPY packages/codex-adapter/ ./packages/codex-adapter/
COPY --from=web /build/dist/web/ ./dist/web/
USER node
EXPOSE 4318
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD ["node","-e","fetch('http://127.0.0.1:4318/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","apps/hub/main.mjs"]

FROM node:24-bookworm-slim
WORKDIR /app
RUN install -d -m 0700 -o node -g node /app/data/hub
COPY apps/hub/ ./apps/hub/
COPY packages/router/ ./packages/router/
USER node
EXPOSE 4318
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD ["node","-e","fetch('http://127.0.0.1:4318/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","apps/hub/main.mjs"]

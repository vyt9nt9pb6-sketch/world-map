FROM node:20-alpine

# 纯静态前端 + Node 零依赖后端（server.mjs 只用 node 内置模块，不需要 npm install）
WORKDIR /app

COPY world-map-app.tar.gz /tmp/app.tar.gz
RUN mkdir -p /app && tar -xzf /tmp/app.tar.gz -C /app && rm /tmp/app.tar.gz

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/api/config').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/server.mjs"]

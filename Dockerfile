FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --include=dev
COPY . .
RUN npm run build && npm run build:server && npm prune --omit=dev --ignore-scripts --no-audit

FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    PAI_DATA_DIR=/var/lib/pai
COPY package.json package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
RUN mkdir -p /var/lib/pai && chown node:node /var/lib/pai
COPY --from=build /app/build-server/server ./server
COPY --from=build /app/build-server/shared ./shared
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "const q=require('node:http').get('http://127.0.0.1:3000/api/health',{headers:{host:new URL(process.env.PAI_PUBLIC_ORIGIN).host}},r=>{r.resume();process.exit(r.statusCode===200?0:1)});q.setTimeout(3000,()=>q.destroy(new Error('Health check timed out')));q.on('error',e=>{console.error(e.message);process.exit(1)})"
CMD ["node", "server/index.js", "--production"]

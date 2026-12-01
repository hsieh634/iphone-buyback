# syntax=docker/dockerfile:1
# iPhone 回收報價後端：API + 管理後台 + App 流程預覽

# ---- 安裝正式環境相依套件 ----
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# ---- 執行映像 ----
FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    PORT=3000 \
    DB_FILE=/data/buyback.db
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY public ./public

COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/

# SQLite 資料放在 /data（請掛載 volume / 持久化磁碟）
# 由 entrypoint 修正磁碟權限後降權為 node 使用者執行，應用程式不以 root 身分運行
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# entrypoint 以 exec 交棒，node 為 PID 1（不經 npm），才能收到 SIGTERM 安全關機
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "--no-warnings=ExperimentalWarning", "src/server.js"]

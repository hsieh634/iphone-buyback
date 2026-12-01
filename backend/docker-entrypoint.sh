#!/bin/sh
# 雲端平台（Fly.io / Render 等）掛載的磁碟擁有者常是 root：
# 以 root 啟動時先修正資料目錄權限，再降權為 node 使用者執行（exec 讓 node 成為 PID 1，可收到 SIGTERM）
set -e
DATA_DIR="$(dirname "${DB_FILE:-/data/buyback.db}")"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  chown -R node:node "$DATA_DIR"
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"

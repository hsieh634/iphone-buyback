# 部署指南

後端是單一 Docker 映像（API + 管理後台 + App 流程預覽），資料存在 SQLite `/data/buyback.db`，**只需要一個持久化磁碟**。

| 方案 | 適合 | 月費約 | 設定檔 |
|---|---|---|---|
| A. VPS + docker compose | 想自己掌控、最便宜（Linode / DigitalOcean / Vultr / GCP e2-micro） | US$5–6 | `docker-compose.yml`、`deploy/Caddyfile` |
| B. Fly.io | 不想管主機，東京機房離台灣近 | US$3–5 | `backend/fly.toml` |
| C. Render | 最少操作，連 GitHub 自動部署 | US$7+（磁碟需付費方案） | `render.yaml` |

> SQLite 只能單機寫入，三種方案都固定 **1 台**機器。若日後需要多台水平擴充，再換 PostgreSQL（見 ARCHITECTURE.md）。

## 環境變數

| 變數 | 必填 | 說明 |
|---|---|---|
| `ADMIN_PASSWORD` | 首次啟動必填（正式環境） | 至少 10 字元。未設定時正式環境會**拒絕啟動**，避免用預設密碼上線。資料庫已建立後就不再使用 |
| `ADMIN_USER` | 否 | 首位管理員帳號，預設 `admin` |
| `DB_FILE` | 否 | 預設 `/data/buyback.db` |
| `PORT` | 否 | 預設 `3000` |
| `DOMAIN` | 方案 A 必填 | API 網域，Caddy 會自動申請 HTTPS 憑證 |

## A. VPS + docker compose（含自動 HTTPS）

1. 準備一台 Ubuntu 主機，安裝 Docker：`curl -fsSL https://get.docker.com | sh`
2. DNS 新增 A 紀錄：`api.你的網域` → 主機 IP；防火牆開 80、443
3. 部署：

```bash
git clone https://github.com/hsieh634/iphone-buyback.git && cd iphone-buyback
cp .env.example .env    # 編輯 DOMAIN、ADMIN_PASSWORD
docker compose up -d --build
```

4. 開啟 `https://api.你的網域/admin/` 登入

更新版本：`git pull && docker compose up -d --build`（停機約數秒，服務會先安全關閉再重啟）

## B. Fly.io

```bash
cd backend
fly launch --no-deploy --copy-config --name 你的app名稱
fly volumes create buyback_data --region nrt --size 1
fly secrets set ADMIN_PASSWORD='至少10字元的密碼'
fly deploy
```

網址為 `https://你的app名稱.fly.dev`，自訂網域：`fly certs add api.你的網域`

## C. Render

Render 後台 → **New → Blueprint** → 選這個 repo → 輸入 `ADMIN_PASSWORD` → 建立。之後每次 push 到 main 自動部署。

## 部署後檢查清單

- [ ] `https://<網域>/healthz` 回傳 `{"ok":true}`
- [ ] 後台以自訂密碼登入成功，`admin1234` 無法登入
- [ ] 在後台把示意價格換成實際收購價（「CSV 匯入／匯出」可整批更新）
- [ ] iOS `project.yml` 的 Release `API_BASE_URL` 改成 `https://<網域>` 後再打包送審
- [ ] 設定每日備份（見下方）

## 維運

**備份**（服務運行中也可執行，會做完整性檢查）：

```bash
# VPS
docker compose exec app node src/cli/backup.js
docker compose cp app:/data/backups ./backups      # 複製到主機
# Fly.io
fly ssh console -C "node /app/src/cli/backup.js"
```

建議用 crontab 每日執行並把備份同步到外部儲存（例如 S3 / Google Drive）；平台的磁碟快照（Fly volume snapshots、Render disk snapshots）也請開啟。

**還原**：停止服務 → 將備份檔覆蓋為 `/data/buyback.db`（並刪除 `buyback.db-wal`、`buyback.db-shm`）→ 啟動。

**忘記密碼 / 新增後台帳號**（重設後該帳號所有登入會被登出）：

```bash
docker compose exec app node src/cli/set-password.js admin '新的密碼至少10字元'
docker compose exec app node src/cli/set-password.js staff1 '員工密碼至少10字' editor
```

`editor` 可改價格與扣價規則，但不能改系統設定。

## CI / CD（GitHub Actions）

`.github/workflows/ci.yml` 在每次 push / PR 時：

1. 後端：單元、API 整合、Playwright E2E 測試
2. iOS：`BuybackKit` 在 Linux 上的 Swift 測試
3. 測試全過後建置 Docker 映像；push 到 main 時推送到 `ghcr.io/hsieh634/iphone-buyback:latest`

VPS 也可以直接用 GHCR 映像，不必在主機上建置：把 `docker-compose.yml` 的 `image:` 改成 `ghcr.io/hsieh634/iphone-buyback:latest` 並移除 `build:`。

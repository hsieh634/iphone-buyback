# iPhone 回收報價系統 MVP

架構分析與評估見 [ARCHITECTURE.md](ARCHITECTURE.md)；部署方式見 [DEPLOY.md](DEPLOY.md)。

```
backend/   Node.js API + 估價引擎 + 管理後台(/admin) + 消費者流程網頁預覽(/app)
ios/       BuybackKit Swift Package（型別、API Client、估價流程）+ SwiftUI App（App/）
```

## 啟動後端（Node.js 22.13 以上）

```bash
cd backend && npm install && npm start
```

- 管理後台：http://localhost:3000/admin/ （預設 admin / admin1234，正式環境請設定 `ADMIN_PASSWORD`）
- App 流程預覽：http://localhost:3000/app/
- API：http://localhost:3000/api/v1/catalog

環境變數：`PORT`、`DB_FILE`（預設 buyback.db）、`ADMIN_USER`、`ADMIN_PASSWORD`。

或用 Docker（需先建立 `.env`，見 `.env.example`）：

```bash
docker compose up -d --build
```

維運指令：`npm run backup`（線上備份）、`npm run set-password -- <帳號> <密碼> [admin|editor]`。

## 測試

```bash
cd backend && npm test                      # 單元 + API 整合 + 伺服器行程 + Playwright E2E（41 項）
cd ios && swift test                        # Swift 單元測試
BUYBACK_API_URL=http://127.0.0.1:3000 swift test   # 加上對真實後端的契約測試
```

## iOS App（需 Mac + Xcode 15+）

```bash
cd ios && brew install xcodegen && xcodegen && open BuybackApp.xcodeproj
```

上架前：修改 `project.yml` 的 `bundleIdPrefix` 與 Release 的 `API_BASE_URL`、加入 App Icon、準備隱私權政策網址。

## API 摘要

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | /api/v1/catalog | 機型、容量、最高價、機況問卷（ETag） |
| POST | /api/v1/quotes | 估價 `{variant_id, answers:{key:option_id}}` |
| GET | /api/v1/quotes/:id | 估價快照 |
| POST | /api/v1/leads | 預約回收 |
| POST | /api/admin/login | 後台登入（Bearer token） |
| GET/POST/PATCH | /api/admin/models, /variants/:id | 機型與價格 |
| POST | /api/admin/prices/bulk-adjust | 批次調價（支援 dry_run） |
| GET/POST | /api/admin/prices/export.csv, /prices/import | CSV 匯出／匯入 |
| GET/PATCH/POST | /api/admin/questions, /options/:id | 機況扣價規則 |
| GET/PUT | /api/admin/settings | 最低價、捨去單位、區間幅度 |
| POST | /api/admin/preview-quote | 試算（不存檔） |
| GET/PATCH | /api/admin/leads, /quotes, /audit, /stats | 名單、紀錄、異動、統計 |

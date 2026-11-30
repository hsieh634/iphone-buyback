# iPhone 回收報價 iOS 系統：需求分析與架構評估

案件：TK26113017KQQX14｜預算 NT$387,000｜可遠端｜接受 AI 協作

---

## 1. 需求拆解

| 需求原文 | 實際要做的事 | 備註 |
|---|---|---|
| 上架 iOS App，供消費者查詢 iPhone 回收報價 | iOS App（SwiftUI）：選機型 → 選容量 → 回答機況問題 → 顯示估價 | 不需登入，降低使用門檻 |
| 建置調整回收報價的管理後台 | Web 後台：機型／容量價格、扣價規則、批次調價、CSV 匯入匯出、異動紀錄 | 內部人員用，桌機瀏覽器即可 |
| 將 App 上架至 iOS 平台 | Apple Developer 帳號、App Store 審核、隱私權政策、截圖文案 | 帳號建議由業主申請（公司名義） |
| 查價需選擇的手機資訊、報價設定方式可依專家經驗提出建議 | 需由我方提出**估價模型** | 見第 3 節，是本案的核心價值 |

**隱含需求（業主沒寫但一定會要）：**
1. 報價調整要能「批次」做：新機發表、匯率／二手行情變動時，不可能一筆一筆改。
2. 報價要可追溯：客人拿截圖來說「App 上寫 8,000」，要能查到當時的價格版本。
3. 估價後要有轉換出口（留資料／預約），否則 App 只是計算機，對業主沒有商業價值，也有 **App Store 4.2 最低功能性**被退件的風險。

## 2. 系統架構

```
┌────────────────────┐        HTTPS/JSON         ┌───────────────────────────────┐
│ iOS App (SwiftUI)  │ ───────────────────────▶ │  API Server (Node.js)         │
│  BuybackKit (核心)  │   GET  /api/v1/catalog    │  ├─ 公開 API（查價、留資料）     │
│  - 型別 / API Client │   POST /api/v1/quotes     │  ├─ 管理 API（Token 驗證）      │
│  - 估價流程狀態機     │   POST /api/v1/leads      │  ├─ 估價引擎 pricing.js         │
└────────────────────┘                           │  └─ 靜態檔：/admin 管理後台      │
                                                 └──────────────┬────────────────┘
┌────────────────────┐   /api/admin/*                          │
│ 管理後台 (Web SPA)  │ ─────────────────────────────────────────┘
└────────────────────┘                              SQLite (MVP) → PostgreSQL (正式)
```

**技術選型理由**

| 層 | MVP | 正式環境建議 | 理由 |
|---|---|---|---|
| iOS | SwiftUI, iOS 16+, 零第三方套件 | 同左 | 原生體驗、審核風險最低；核心邏輯抽成 Swift Package 可單獨測試 |
| 後端 | Node.js 22 + Express | 同左 + Docker | 生態成熟、後台與 API 同一服務，維運成本低 |
| DB | SQLite（node:sqlite，零原生依賴） | PostgreSQL（Cloud SQL / RDS / Supabase） | 讀多寫少，資料量小（數百筆價格），SQLite 足以做 MVP |
| 後台 | 原生 HTML/JS SPA | 可換 React / Vue | MVP 不需建置流程；API 已分離，換框架不影響 |
| 部署 | — | Render / Fly.io / GCP Cloud Run | 月費約 NT$300–1,500 |

**為什麼 App 不直接存價格？** 價格要能即時調整，所以 App 只存 UI，所有型號、價格、問卷都由 `/catalog` 下發。新機上市只要後台新增，**不必重新送審 App**。

## 3. 估價模型（專家建議）

### 3.1 消費者要選的資訊（依實務回收業者流程）

1. **機型**（iPhone 11 ~ 17 系列，含 Pro / Pro Max / Plus / Air / SE）
2. **容量**（每機型各自的容量選項，例：128 / 256 / 512 / 1TB）
3. **機況問卷**（每題單選，順序可由後台調整）
   - 能否正常開機
   - 是否已登出 Apple ID／尋找我的 iPhone（**未登出＝不收購**）
   - 螢幕狀況（完美／細微刮痕／明顯刮痕／破裂或顯示異常）
   - 外觀機身（完美／輕微使用痕跡／明顯刮傷掉漆／凹陷彎曲）
   - 電池健康度（≥90% / 85–89% / 80–84% / <80% 或顯示維修）
   - 功能異常（Face ID、相機、喇叭、按鍵…）
   - 維修紀錄（無／原廠維修／非原廠維修或零件未知）
   - 配件（盒裝配件齊全／僅主機）

> 顏色不影響回收價（二手市場顏色價差通常 <2%），刻意**不問**，減少一步流程。

### 3.2 計價公式

```
基準價    = 機型×容量 的「完美機」收購價（後台設定）
百分比扣價 = Σ 各題選項的 % 扣價（上限 90%）
固定扣價   = Σ 各題選項的固定金額扣價（例：非原廠維修 -NT$500）
估價      = 基準價 × (1 − 百分比扣價) − 固定扣價
估價      = max(最低收購價, 無條件捨去至 NT$100)
顯示區間   = [估價 × (1 − 區間幅度), 估價]     ← 「預估 NT$7,600 ~ 8,000，實際以門市檢測為準」
任一選項標記「不收購」→ 直接回覆不收購並顯示原因
```

**為什麼用「% 為主、固定金額為輔」？** 螢幕破裂對 Pro Max 與 SE 的損失比例相近，但金額差很多，用 % 可以一套規則套全機型；而像「非原廠維修」這類檢測成本是固定的，用固定金額比較合理。後台兩者都可設定。

### 3.3 調價方式

| 情境 | 後台功能 |
|---|---|
| 單一機型行情變動 | 直接改該容量價格 |
| 新機發表，舊機全面下修 | **批次調價**：選系列／全部，輸入 −5% 或 −NT$300 |
| 從 Excel 比價表更新 | **CSV 匯出 → 改 → 匯入** |
| 調整扣價嚴格度 | 改問卷選項的扣價值 |
| 追溯／稽核 | 所有價格異動寫入異動紀錄（誰、何時、舊值、新值）；每筆估價存「快照」 |

## 4. 資料模型

```
models(id, name, series, release_year, sort_order, active)
variants(id, model_id, storage_gb, base_price, active)         -- 機型×容量 = 基準價
questions(id, key, title, help, sort_order, active)
options(id, question_id, label, deduct_type['percent'|'fixed'], deduct_value, reject, reject_reason, sort_order)
settings(key, value)                                             -- min_price, rounding, range_spread
quotes(id, variant_id, answers_json, breakdown_json, price_low, price_high, accepted, created_at)  -- 估價快照
leads(id, quote_id, name, phone, contact_time, note, status, created_at)
admin_users(id, username, password_hash, role)
sessions(token_hash, user_id, expires_at)
audit_log(id, user, action, entity, entity_id, before_json, after_json, created_at)
```

## 5. 上架風險評估

| 風險 | 等級 | 對策 |
|---|---|---|
| 4.2 最低功能性（App 太陽春、像網頁包殼） | 高 | 原生 UI + 估價後「預約回收」功能 + 估價紀錄 |
| 4.1/5.2 商標：名稱不可冒用 Apple | 中 | App 名稱用「XX 回收估價」，副標可寫「for iPhone」，不使用 Apple logo |
| 5.1.1 隱私：收集姓名電話 | 中 | 隱私權政策 URL、App Privacy 問卷、只在使用者主動預約時收集 |
| 審核期間後端需可連線、需提供測試說明 | 低 | 送審前部署正式 API |
| 不需登入 → 不需 Sign in with Apple／帳號刪除功能 | — | MVP 刻意不做會員 |

## 6. 時程與預算評估（NT$387,000）

| 階段 | 內容 | 工時估計 |
|---|---|---|
| 1. 需求確認、估價模型與 UI 設計 | 問卷題目與扣價表與業主確認、Figma 畫面 | 1 週 |
| 2. 後端 + 管理後台 | API、估價引擎、後台、CSV、權限、異動紀錄 | 2 週 |
| 3. iOS App | 查價流程、結果頁、預約、錯誤處理、無障礙、深色模式 | 2–3 週 |
| 4. 測試與上架 | TestFlight、審核、正式部署、監控 | 1–2 週 |
| **合計** | | **約 6–8 週** |

預算評估：以台灣接案行情（iOS 原生 + 後端 + 後台 + 上架），NT$387,000 屬**合理偏寬裕**區間；本 MVP 已完成約 60–70% 的技術骨架，剩餘主要是 UI 打磨、業主實際價格資料、部署與送審。

**建議報價包含**：上架後 1–3 個月保固、伺服器建置；**不含**：Apple 開發者年費 US$99、主機月費、價格資料蒐集。

## 7. MVP 範圍（本次交付）

- [x] 估價引擎（含單元測試）
- [x] 公開 API：catalog / quotes / leads（整合測試）
- [x] 管理 API：登入、機型/容量/價格 CRUD、批次調價、問卷扣價、CSV 匯入匯出、估價與預約查詢、異動紀錄（整合測試）
- [x] 管理後台 Web UI（Playwright E2E 測試）
- [x] iOS：`BuybackKit` Swift Package（型別、API Client、估價流程狀態機，Linux 上 `swift test` 對真實後端做契約測試）+ SwiftUI 畫面
- [x] 消費者流程網頁預覽（與 iOS 同流程，方便沒有 Mac 時展示）
- [x] 端對端：後台改價 → App 查價立即反映

**不在 MVP**：會員、推播、門市地圖、線上付款、多語系。

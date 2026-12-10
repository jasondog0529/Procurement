# 臺北市政府消防局救災救護指揮中心（電信股）— 政府採購全生命週期專案管理系統

本系統專為公部門採購承辦、股長審核與主計預算控管實務打造，完整串接 **「年度預算管理」➔「政府採購 5 大階段 22 法定節點（以 Google Drive 歸檔為基準）」➔「履約定期計價與 15 日核銷撥付」➔「視覺化儀表板暨 D3 甘特圖」**，並整合 **Firebase Firestore（對齊 Google Sheet 關聯分頁架構）**、**Google Workspace (Drive / Sheets / Calendar / Docs / Forms)** 及 **Google Apps Script (LINE / Telegram 預警推播)**。

本文件完整收錄**系統功能架構、資料庫關聯設計、從早期原型到正式雲端協作版的完整更新演進歷程，以及重新建置（Rebuild）新 App 時的標準步驟與避坑指南**。

---

## 一、完整更新與演進歷程（Update & Evolution History）

若要從零重建同架構之新版 App，以下五個階段的演進紀錄了每一項關鍵架構轉折與實務除錯經驗：

### Phase 1｜核心三合一業務引擎建置（單機 / PWA 基礎版）
- **5 大階段 × 22 個法定節點看板**：依《政府採購法》定義 `stage_1_prep`（準備/需求）至 `stage_5_acceptance`（驗收結案）共 22 個可獨立開關之法定節點，支援不訂底價（跳過 `1-4`）、初驗開關（`5-2`）與舊版 15 節點自動升級。
- **三層連動財務彙算**：
  - **採購動支佔用率**：未決標計「預算金額」，決標後改計「決標金額」並即時釋放「發包標餘款」。
  - **履約分期與 15 日法定撥付期限**：支援一次、按月（12 期）、按季（4 期）、每半年（2 期）與里程碑自動拆期；登記廠商請款憑證送達日後，自動依《採購法》第 73 條之 1 推算 15 日法定付款截止日。
  - **預算實支核銷率**：任一期別登記核銷金額與傳票號後，回寫案件累計核銷額與年度預算執行率。
- **跨年度預算管理與匯入**：支援區分「經常門 / 資本門」、歲出預算書 PDF 後端拆解（`/api/budget/parse-pdf`）、Excel 貼上解析、CSV Upsert 匯入，以及去年度經常性項目一鍵結轉（保留 `lastYearApproved` / `lastYearExecuted`）。
- **視覺化分析與法規試算**：整合 D3.js 互動式甘特圖、三級期限預警雷達（逾期／7 日內到期／即將預警）及 6 大分頁採購暨預算法規試算器（含《預算法》第 62、63 條科目流用 20% 上限與經常/資本門互用檢核）。

### Phase 2｜Google Workspace 深度自動化與 6 工作表總控庫
- **Google Drive 標準檔案樹與真實完成檢核**：
  - 自動建立 `採購管理總目錄 / {民國年度}年度採購案 / {案號}_{案名} / 01_需求簽辦 ~ 05_驗收結案`。
  - **強制驗證原則**：22 節點完成狀態強制比對對應階段子資料夾是否已有實體檢核檔案（例如 `1-1需求簽辦與預算`），而非僅由前端手動勾選。
- **Google Sheets 6 大分頁總控庫**：
  1. `Visual_Dashboard`（公式即時連動統計與圖表）
  2. `Case_Master`（案件主檔暨預算科目與承辦人）
  3. `Case_Timeline`（全案 22 節點明細與 Drive 查核連結）
  4. `Budget_Master`（年度預算核定、調整、動支、標餘款與執行率）
  5. `Payment_Reimbursement`（履約分期與 15 日撥付明細）
  6. `Case_History`（案件新增、變更、刪除與 Drive 清理稽核歷程）
- **延伸辦公工具與部署**：整合 Google Calendar 到期提醒、Google Docs 公文草稿自動歸檔、Google Forms 廠商履約回報表單、GAS Telegram/LINE 推播腳本產生器，以及 Google Sites 協作平台內嵌與自架伺服器（Express + PostgreSQL + Capacitor）匯出範本。

### Phase 3｜多人協作 RBAC 權限與 Google Drive 目錄治理
- **RBAC 四大角色與 8 項細部權限開關**：建立 `admin`（股長／系統管理員）、`handler`（採購承辦人員）、`accountant`（經費核銷／審核人員）、`viewer`（唯讀檢視人員），與預設初始管理員引導機制。
- **修正多人建檔產生重複年度資料夾問題**：
  - 於團隊中繼設定（`sharedYearFolderIds`）鎖定管理員共用總目錄下之「**唯一正本年度資料夾 ID**」（例如統一共用同一個 `116年度採購案`）。
  - 實作系統啟動自動執行「**一鍵啟用／同步全體成員共用 ＋ 整理／整併各年度 Drive 資料夾**」，自動搬移重複年度資料夾內的案件、清理空夾並將系統檔案收納至 `📁 00_系統資料庫與歷程`。
- **修正 Drive 還原案件無法回到看板與承辦人歸屬錯誤**：
  - 整併後自動掃描 Drive 與總控 Sheet，將遺漏案件補回「5 大階段看板」（同時比對 `Case_History` 自動排除已刪除案件）。
  - 還原與回填時優先保留 Google Sheet / Drive 檔案擁有者所對應的**原建立者／指派承辦人員**（`createdByEmail` / `assignedToEmail`），不再全部誤設為系統管理員。
- **新增「變更存儲」與關閉前防呆**：頂部工具列與彈窗加入顯著「變更存儲」立即寫入按鈕，視窗關閉或重整前若偵測到未同步變更將彈出提醒。

### Phase 4｜Firestore 資料庫正規化架構移植（對齊 Google Sheet 6 分頁）
- **全面移植至 Sheet 分頁對齊架構**：將早期平坦的 `cases` / `budgets` / `meta` / `members` / `caseHistory` 集合升級為與 Google Sheet 完全同名的正規化集合架構：
  - `Workspace_Meta`、`Permission_Management`、`Visual_Dashboard`、`Budget_Master`、`Case_Master`、`Case_Timeline`、`Payment_Reimbursement`、`Case_History`、`presence`（支援舊版集合無痛自動遷移）。
- **嚴格上下層關聯與安全規則驗證**：
  - Firestore 規則透過 `existsAfter` / `getAfter` 強制確認子集合（`Case_Timeline`、`Payment_Reimbursement`）所屬之母案 `Case_Master` 存在且操作者具寫入權限。
  - 引入 `@firebase/eslint-plugin-security-rules` 進行靜態規則掃描，強制執行型別驗證、字串長度限制、不可變主鍵（`id`、`workspaceId`、`createdByUid`、`createdByEmail`）與 `affectedKeys().hasOnly(...)` 差量欄位白名單。
  - 採「**分層隔離寫入**」批次順序（1. Meta/Member/Budget ➔ 2. Case_Master ➔ 3. Case_Timeline/Payment_Reimbursement ➔ 4. Delete 子/母檔 ➔ 5. Rollup/Visual_Dashboard/Case_History），確保單批不超過規則讀取上限且單筆異常不影響其餘資料。

### Phase 5｜雲端同步腦裂（Split-Brain）與權限錯誤終極修正
針對「Google Sheet 與 Drive 寫入成功，但 Firestore `Case_Master` 為空、承辦人登入看不到自己案件，且持續出現 `Missing or insufficient permissions`」之實測問題完成徹底根治：
1. **同步模式預設與快取遷移**：修正原本預設為 `manual_commit`（導致變更僅寫入 Google Sheet、未觸發 Firestore 寫入，造成管理員有見但承辦人看到 `0/0 件` 腦裂）的問題，預設恢復為 `auto_bidirectional`（並一次遷移舊瀏覽器快取設定），同時保留切換手動與「變更存儲」立即強迫上傳能力。
2. **空白雲端庫首次自動水合與上傳**：修正 `Workspace_Meta/workspace` 已存在但 `Case_Master` 尚無文件（`0` 件）時，會誤觸 `SyncConsentModal` 阻擋上傳並將本機看板覆寫為空的缺陷，改為雲端無主檔時自動放行上傳；同時為尚未完成管理員初始化前即登入的非管理員掛載等待監聽器，管理員一初始化即自動完成水合。
3. **跨角色權限規則與差量酬載對齊**：
   - 安全規則對 `canCreateCase`、`canEditOwnCases`、`canManageBilling` 全面相容 `createdByUid`、`createdByEmail`（不分大小寫）與 `assignedToEmail`（含子集合 `Case_Timeline` / `Payment_Reimbursement` 與舊版 `cases`）。
   - `buildTeamCaseUpdatePayload` 新增僅具 `canCreateCase` 或僅具 `canManageBudgets` 權限時之專屬精簡更新欄位白名單，完全對齊 `firestore.rules` 之 `affectedKeys().hasOnly(...)` 檢查。
4. **代傳歸屬保留與錯誤隔離**：管理員代為上傳從 Drive／Sheet 還原之他人案件時，保留原承辦人與建案人歸屬不被覆蓋為管理員；若母案寫入失敗則自動跳過其子節點避免 22 筆級聯報錯，並將 `Case_History` 設為 `nonCritical` 避免稽核紀錄阻斷主流程。
5. **完成 `firestore.rules` ESLint 驗證與正式部署**。

---

## 二、核心業務與資料庫關聯架構

### 1. 三層業務資料流
```text
[Budget_Master 年度預算主檔]
   │ 1 對 多 (透過 budgetItemId / budgetCode 關聯)
   ▼
[Case_Master 採購案件主檔] ──▶ [Case_History 增刪改稽核歷程]
   ├──▶ 1 對 22：[Case_Timeline 法定節點明細] (以 Drive 檔案檢核為準)
   └──▶ 1 對 N ：[Payment_Reimbursement 履約分期與 15 日核銷明細]
   │
   ▼ 即時彙算指標
[Visual_Dashboard/summary 總庫視覺化儀表板]
```

### 2. Firestore 集合設計（`/workspaces/{workspaceId}/...`，預設 `tfd_telecom_main`）

| 集合名稱（對齊 Sheet 分頁） | 主鍵規則 | 權責與關聯說明 |
| :--- | :--- | :--- |
| `Workspace_Meta` | 固定 `workspace` | 工作區初始化狀態、`schemaVersion: 2`、綁定試算表 URL、共用 Drive 總目錄 ID 與標準 `sharedYearFolderIds` 年度對照表。 |
| `Permission_Management` | `emailToMemberDocId(email)` | 成員白名單、角色（`admin`/`handler`/`accountant`/`viewer`）、狀態（`active`/`disabled`）與 8 項細部權限旗標。 |
| `Budget_Master` | `sanitizeDocId(budgetId)` | 年度核定與調整預算額、去年度實支對照，及自動彙算之 `committedAmount`、`contractSavings`、`reimbursedAmount`、`executionRate`。 |
| `Case_Master` | `sanitizeDocId(caseId)` | 採購主檔、招決標方式、得標廠商、關聯 `budgetItemId`、建立者（`createdByUid`/`createdByEmail`）與承辦人（`assignedToEmail`）。 |
| `Case_Timeline` | `${caseId}__${nodeCode}` | 每案 22 筆獨立節點文件；寫入時透過 `existsAfter`/`getAfter` 驗證母案權限並紀錄 Drive 檢核符合檔名與網址。 |
| `Payment_Reimbursement` | `${caseId}__${installmentId}` | 履約分期應付、憑證送達日、15 日法定付款截止日與實支核銷金額。 |
| `Visual_Dashboard` | 固定 `summary` | 全股總案件數、總預算、動支與核銷總額、階段／類別分佈與經常／資本門執行率彙總。 |
| `Case_History` | `sanitizeDocId(historyId)` | 不可修改（`allow update: if false`）之 `created` / `updated` / `deleted` 稽核歷程。 |
| `presence` | `request.auth.uid` | 即時協作上線狀態、目前瀏覽分頁與正在編輯案件指示。 |

---

## 三、RBAC 權限矩陣

| 角色代碼 | 中文名稱 | `canCreateCase` | `canEditOwnCases` | `canEditAllCases` | `canDeleteCase` | `canManageBudgets` | `canManageBilling` | `canExportWorkspace` | `canManagePermissions` |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `admin` | 系統管理員／股長 | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `handler` | 採購承辦人員 | ✅ | ✅ | ❌ | ❌ | ❌ | ✅（限本人/被指派案件） | ❌ | ❌ |
| `accountant` | 經費核銷／審核人員 | ❌ | ❌ | ❌ | ❌ | ✅ | ✅（全案核銷） | ✅ | ❌ |
| `viewer` | 唯讀檢視人員 | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |

> 安全規則關鍵設計：
> - 所有文件讀寫皆要求 Google 帳號已登入且 `email_verified == true`。
> - 成員身份由 `Permission_Management/{currentMemberKey()}` 驗證（`jasondog83@gmail.com` 為系統預設 Bootstrap Admin）。
> - 非管理員更新 `Case_Master` 時，依權限嚴格限制可修改之欄位集合（例如 `canEditOwnCases` 不可擅自改派 `assignedToEmail`；`accountant` 僅能改動分期與核銷相關欄位）。

---

## 四、技術棧與專案目錄結構

- **前端框架**：React 19 + TypeScript + Vite 8 + Tailwind CSS v4 + Lucide React + Motion
- **資料視覺化**：D3.js v7（互動式甘特圖）
- **雲端與認證**：Firebase v13（Google Auth Popup + Firestore Client SDK）
- **後端與 PWA**：Express + Vite Middleware (`server.ts`)、`vite-plugin-pwa`
- **規則驗證**：ESLint 10 + `@firebase/eslint-plugin-security-rules`

```text
├── firestore.rules                   # Firestore 八大防禦規則（對應 Sheet 正規化集合與向下相容舊集合）
├── firebase-blueprint.json           # 資料庫實體與集合 JSON Schema 藍圖
├── firebase-applet-config.json       # Firebase 連線組態（含具名 firestoreDatabaseId）
├── eslint.config.js                  # Security Rules ESLint Flat Config
├── server.ts                         # Express + Vite 開發／生產整合伺服器（含 PDF 預算書解析 API）
└── src/
    ├── App.tsx                       # 主控台、OAuth 權杖與雲端自動雙向同步排程、Drive 啟動整併流程
    ├── types/procurement.ts          # 全系統資料結構型別定義
    ├── hooks/
    │   ├── useProcurementStore.ts    # 採購主檔、22 節點與分期狀態 Hook
    │   ├── useBudgetStore.ts         # 年度預算與跨年度結轉狀態 Hook
    │   ├── usePWAInstall.ts          # 跨平台 PWA 安裝偵測
    │   └── useOnlineStatus.ts        # 網路連線狀態監測
    ├── services/
    │   ├── permissions.ts            # RBAC 預設權限矩陣、集合命名常數與歸屬判斷
    │   ├── firestoreSerializers.ts   # Firestore 序列化、差量酬載建置、指紋計算與雙向組裝器
    │   ├── firestoreSync.ts          # 分層批次同步、衝突調解、即時監聽與錯誤隔離引擎
    │   ├── firebaseAuth.ts           # Google Sign-In Popup 與 Drive/Sheets/Docs/Calendar/Forms Scopes
    │   ├── procurementDefaults.ts    # 5 階段 22 節點定義與狀態重算引擎
    │   ├── budgetDefaults.ts         # 三層彙算、15 日法定撥付試算、CSV/Excel 解析與預算法條
    │   ├── googleDriveService.ts     # Drive 目錄樹建立、一鍵共用授權、年度資料夾整併與案件還原
    │   ├── googleSheetsService.ts    # 6 工作表總控試算表建立與原地同步更新
    │   ├── googleDocsService.ts / googleCalendarService.ts / googleFormsService.ts
    │   └── repository/DataRepository.ts # LocalStorage / Remote API 儲存抽象層與未同步追蹤
    └── components/                   # 看板、甘特圖、預算核銷、22 節點、權限管理等 25 個模組元件
```

---

## 五、重建新 App 標準檢核清單（Rebuild Checklist）

當您使用此設計重建全新專案時，請依下列順序檢查以避免常見問題：

1. **Firebase 初始化與具名資料庫**：
   - 僅啟用 **Google 登入**（避免 iFrame 環境 `signInWithRedirect` 被阻擋，統一使用 `signInWithPopup`）。
   - 初始化 Firestore 時必須傳入具名資料庫 ID：`getFirestore(app, firebaseConfig.firestoreDatabaseId)`，否則會連向空的 `(default)` 資料庫導致讀寫無效。
2. **先驗證並部署 `firestore.rules`**：
   - 任何新集合或欄位異動，必須同步更新 `firebase-blueprint.json`、`firestore.rules` 與 `firestoreSerializers.ts` 白名單。
   - 修改規則後務必執行 `npx eslint firestore.rules` 通過安全掃描再行部署，避免未部署造成寫入回傳 `Missing or insufficient permissions`。
3. **Google Workspace OAuth Scopes 設定**：
   - 前端於登入取得 Access Token，並僅於記憶體暫存（約 1 小時效期，過期或缺少 Scope 須引導重新授權 `forceConsent: true`）。
   - 必備 Scopes：`drive`、`spreadsheets`、`calendar.events`、`documents`、`forms.body`。
4. **避免 Google Sheet 與 Firestore 雙向腦裂**：
   - 新建、編輯、核銷與 Drive 還原動作必須統一經過同一資料儲存狀態變更管線，讓自動雙向同步（`auto_bidirectional`）即時寫入 `Case_Master` 與子集合。
   - **重要**：管理員代為初始化或從 Drive/Sheet 還原案件時，切勿覆寫原有的 `createdByEmail` 與 `assignedToEmail`，方能確保每位承辦人登入皆可正確存取各自案件。
5. **Vite iFrame 開發環境注意事項**：
   - 開發伺服器須固定於連接埠 `3000` 並停用 HMR（於 preview iFrame 中出現 `@vite/client` WebSocket 未開啟屬預期行為，不影響系統運行）。

---

## 六、常用開發與驗證指令

```bash
# 安裝相依套件
npm install

# 啟動開發伺服器（Express + Vite Middleware，port 3000）
npm run dev

# 檢查 TypeScript 型別與編譯
npm run lint
npm run build

# 驗證 Firestore 安全規則語法與資安漏洞掃描
npx eslint firestore.rules
```

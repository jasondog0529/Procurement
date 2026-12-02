# 臺北市政府消防局救災救護指揮中心（電信股）— 政府採購、預算額度與履約核銷整合管理系統

本系統專為公部門採購承辦與主計預算控管實務打造，將 **「年度預算管理」➔「政府採購全生命週期 (22 關鍵節點)」➔「履約定期計價與核銷撥付」** 三大業務層面完整串接，並整合 **Google Workspace (Drive / Sheets / Calendar / Docs / Forms)** 及 **Google Apps Script (LINE / Telegram 定時推播)**。

---

## 一、三大業務層面串接架構

```text
┌───────────────────────────┐
│  1. 年度預算管理 (Budget)  │  • 區分「經常門 / 資本門」與用途別科目
│  • 115年度 / 114年度對照   │  • 支援 Excel 複製貼上、CSV Upsert 匯入、去年度一鍵結轉
└─────────────┬─────────────┘
              │ 綁定 budgetItemId（動支佔用額度 & 檢核可用餘額）
              ▼
┌───────────────────────────┐
│  2. 採購生命週期 (22 節點) │  • 5 大階段看板（含推進檢核 / Drive 檔案查核 / 退回上一階）
│  • D3.js 互動甘特圖        │  • 22 個可開關法定節點（含評選前簽核、公開閱覽、釋疑、異議控管）
└─────────────┬─────────────┘
              │ 決標金額釋放標餘款 & 依付款週期拆解履約分期計價
              ▼
┌───────────────────────────┐
│  3. 履約分期與核銷 (Billing)│  • 支援一次 / 按月(12期) / 按季(4期) / 每半年(2期) / 里程碑
│  • 同步回算預算使用率       │  • 登記憑證送達日自動推算《採購法》第73條之1「15日法定撥付期限」
└───────────────────────────┘
```

### 核心實務邏輯說明
1. **採購佔用率（發包動支率）**：採購案綁定預算科目後，尚未決標前以「採購預算金額」計入佔用額；決標後自動改以「決標金額」計入佔用額，並自動計算與顯示「**發包標餘款**」。
2. **預算實支使用率（核銷執行率）**：當履約管理中的各期款項（如電信專線按月付款、系統維護按季付款）登記「實支核銷金額」與「已核銷撥付」狀態時，系統即時回算該採購案與所屬預算科目的 **實支使用率 (%)** 與 **應付未付餘額**。
3. **跨年度預算參照與流暢匯入評估**：
   - 網頁端採用 **「Excel / 主計系統報表複製貼上解析 + UTF-8 CSV 範本 Upsert 匯入 + 去年度經常性項目一鍵結轉」** 三軌機制。
   - 開年度編列或匯入時，可將 114 年度既有經常性項目（如無線電中繼台、119 光纖電路月租）一鍵複製至 115 年度，並自動保留「去年度核定額」與「去年度實支率」供比較增減幅度。
4. **預算法與核銷法規連動**：內建《預算法》第 62、63 條 **科目流用 20% 上限與經常/資本門互用禁令** 互動試算器，以及第 72 條跨年度保留、採購法第 73 條之 1 公款 15 日付款、15 萬元以下小額採購核銷等法規速查。

---

## 二、專案檔案結構與主要功能說明

### 根目錄設定與入口檔案
| 檔案路徑 | 主要功能說明 |
| :--- | :--- |
| `index.html` | 應用程式 HTML 入口檔，設定頁面標題、語系與 Meta 中繼資訊。 |
| `metadata.json` | 應用程式名稱、簡介及平台執行能力設定檔。 |
| `package.json` | 專案相依套件清單（React 19、Tailwind CSS v4、D3.js、Firebase SDK、Express、`@google/genai` 等）與開發／建置腳本。 |
| `server.ts` | Express + Vite 中介層整合後端：提供 `/api/budget/parse-pdf` 於伺服器端解析上傳之歲出預算書 PDF 拆分階層細目，以及 `/api/health` 健康檢查端點。 |
| `tsconfig.json` | TypeScript 編譯選項與路徑別名（`@/*`）設定。 |
| `vite.config.ts` | Vite 開發伺服器與建置工具設定（含停用 HMR 及排除 `/api/` 離線攔截）。 |
| `firebase-applet-config.json` | Firebase 專案與 Google OAuth 用戶端連線組態檔。 |
| `src/main.tsx` | 前端進入點，掛載 React 根元件並載入全域樣式。 |
| `src/index.css` | 全域 Tailwind CSS v4 引入設定。 |
| `src/App.tsx` | 系統主控元件，管理採購案件與預算項目持久化、八大功能分頁切換、Google OAuth 狀態、Drive 節點完成檢核及「預算－採購－核銷」即時連動回寫。 |

---

### 資料型別定義 (`src/types/`)
| 檔案路徑 | 主要功能說明 |
| :--- | :--- |
| `src/types/procurement.ts` | 定義全系統核心 TypeScript 型別：五大採購階段（`StageDefinition`）、22 節點結構（`TimelineNode`，含 Drive 檔案檢核資訊）、採購主檔（`ProcurementCase`）、預算項目（`BudgetItem`）、履約分期計價明細（`PerformancePaymentInstallment`）、付款週期（`PaymentFrequency`）及三層彙算結構（`BudgetAllocationSummary`）。 |

---

### 核心業務邏輯與 Google Workspace 服務層 (`src/services/`)
| 檔案路徑 | 主要功能說明 |
| :--- | :--- |
| `src/services/procurementDefaults.ts` | 政府採購生命週期核心引擎：定義 5 大階段與 22 個標準檢核節點、12 項採購法規與時效規則、節點狀態自動計算、舊版 15 節點自動升級轉換器（`migrateCaseToLatestNodes`），以及臺北市消防局電信股寫實採購範例案件（含按季、按月付款範例）。 |
| `src/services/budgetDefaults.ts` | 預算管理與履約分期引擎：提供 116 / 115 / 114 年度消防局電信股預算範本、三層連動彙算函數（`computeBudgetSummary`、`computeAnnualBudgetTotals`）、按月／季／半年／里程碑自動排程生成器（`generateInstallmentSchedule`）、Excel TSV/CSV 貼上解析器與標準 CSV 匯入匯出工具，以及《預算法》與核銷法規清單。 |
| `src/services/firebaseAuth.ts` | 透過 Firebase Auth Popup 處理 Google OAuth 2.0 登入驗證，於記憶體中管理涵蓋 Drive、Sheets、Calendar、Docs、Forms 的存取權杖。 |
| `src/services/googleDriveService.ts` | 呼叫 Google Drive API v3 自動建立「採購管理總目錄 / 年度 / 案號_案名 / 01~05 五階段子資料夾」目錄結構，支援單一與全案 22 節點實體檔案檢核（相容 `01_需求簽核` / `01_需求簽辦`）、雲端 JSON 團隊同步，以及刪除採購案時將對應資料夾移至 Drive 垃圾桶。 |
| `src/services/googleSheetsService.ts` | 呼叫 Google Sheets API v4 建立五工作表總控試算表：`Case_Master`（案件主檔）、`Case_Timeline`（22 節點）、`Budget_Master`（年度預算執行率總表）、`Payment_Reimbursement`（履約分期與 15 日撥付明細）與 `Case_History`（刪除與異動稽核歷程），刪除案件時即時追加寫入歷程並標記主表狀態。 |
| `src/services/googleCalendarService.ts` | 呼叫 Google Calendar API v3 將進行中的法定節點期限寫入 Google 行事曆，並設定事前彈出與 Email 提醒。 |
| `src/services/googleDocsService.ts` | 呼叫 Google Docs API 產製需求核定簽陳、底價核定單、正式驗收紀錄及結算驗收證明書草稿，並自動歸檔至對應的階段子資料夾（若該資料夾已有同名檔案則直接開啟不重複建檔）。 |
| `src/services/googleFormsService.ts` | 呼叫 Google Forms API 建立廠商履約里程碑提報表單，並自動搬移至該案件之 `04_契約履約` 雲端資料夾。 |
| `src/services/gasGenerator.ts` | 產生可直接貼入 Google Sheet Apps Script 編輯器的自動化程式碼，定時掃描試算表逾期/到期節點並透過 Telegram Bot 或 LINE Messaging API 發送預警通知。 |
| `src/services/googleSitesDeployGenerator.ts` | Google Sites 協作平台部署代碼生成器，負責推算公開發布網址（`?embed=sites`）、生成響應式 iframe 嵌入碼、Google Apps Script Web App (`Code.gs` + `SitesPanel.html`) 及本機 JSON 備份還原。 |
| `src/services/repository/DataRepository.ts` | 資料存取抽象層（Repository Pattern）：定義 `IDataRepository` 介面與 `LocalStorageRepository`（PWA 離線模式）／`RemoteApiRepository`（自架伺服器 REST API 模式），讓前端業務模組與儲存引擎徹底解耦。 |
| `src/services/serverMigrationGenerator.ts` | 自架後端與跨平台 App 封裝代碼生成器，產出 Express + JSON/PostgreSQL 啟動範本（`server.mjs`）、SQL 建表結構（`schema.sql`）與 Capacitor iOS/Android 封裝設定。 |

---

### 獨立業務領域 Hooks (`src/hooks/`)
| 檔案路徑 | 主要功能說明 |
| :--- | :--- |
| `src/hooks/useProcurementStore.ts` | 採購生命週期業務模組 Hook：封裝採購主檔 CRUD、22 節點狀態重算、階段推進/退回及履約分期計價，自動透過 `IDataRepository` 持久化。 |
| `src/hooks/useBudgetStore.ts` | 年度預算管理業務模組 Hook：封裝跨年度預算狀態、單筆編輯、批次 Upsert 匯入與刪除連動。 |
| `src/hooks/usePWAInstall.ts` | 跨平台 iOS / Android PWA 安裝狀態偵測 Hook（處理 `beforeinstallprompt`、Safari iOS 偵測與 Standalone 模式判定）。 |
| `src/hooks/useOnlineStatus.ts` | 瀏覽器即時網路連線狀態 Hook，支援 PWA 離線橫幅與遠端 API 緩衝提示。 |

---

### 使用者介面元件 (`src/components/`)
| 檔案路徑 | 主要功能說明 |
| :--- | :--- |
| `src/components/Navbar.tsx` | 頂部導覽列，呈現機關識別、Google Workspace 登入狀態、PWA 安裝按鈕、模組與伺服器中心入口、Google Sites 部署入口、新增採購案按鈕及八大功能分頁切換。 |
| `src/components/MobileBottomNav.tsx` | 手機版（iOS / Android App）底部安全區快捷導覽列，支援單手拇指快速切換看板、預算核銷、22 節點、期限雷達與模組設定。 |
| `src/components/PWAInstallButton.tsx` | 跨平台 App 安裝按鈕，支援 Android/Chrome 一鍵安裝與 iOS Safari「分享 ➔ 加入主畫面」步驟引導彈窗。 |
| `src/components/OfflineIndicator.tsx` | 離線運作提示元件，當手機或電腦斷網時顯示本機快取運作提示。 |
| `src/components/KanbanView.tsx` | 五大採購階段看板視圖，卡片呈現案號、預算科目代碼、核銷百分比、下一截止節點剩餘天數，並提供「退回上一階」與「推進階段」操作。 |
| `src/components/StageTransitionModal.tsx` | 階段推進與退回防呆檢核視窗，可即時檢視該階段內部節點完成狀態，並連線查詢 Google Drive 對應階段子目錄與逐一比對節點歸檔檔案；推進時僅針對已查獲 Drive 檔案的節點標記完成。 |
| `src/components/GanttChartView.tsx` | 使用 D3.js 繪製互動式甘特圖，支援「單案 22 節點預定與實際進度對比」及「全年度跨案關鍵里程碑總覽」，並可縮放時間軸與匯出 SVG 圖檔。 |
| `src/components/TimelineView.tsx` | 單一採購案 22 個關鍵法定節點檢核清單，強制檢核 Google Drive 子資料夾是否已有對應檔案（如 `1-1需求簽辦與預算`）方可標記完成，並支援整案雲端同步核對與產製 Google Docs 公文。 |
| `src/components/BudgetManagementView.tsx` | 預算與核銷總控主頁面：提供會計年度切換（含去年度比較）、五大財務 KPI（預算總額、發包佔用率、實支使用率、可用餘額、15日撥付預警）、預算科目執行總表、跨案分期核銷流水帳（支援一鍵核銷撥付）及《預算法》流用 20% 上限互動試算器。 |
| `src/components/BudgetItemFormModal.tsx` | 新增與編輯單筆年度預算項目之表單視窗，支援設定經常門／資本門、階層支應路徑、流用調整數、去年度核定與實支對照數及經常性註記。 |
| `src/components/BudgetImportModal.tsx` | 預算 PDF 上傳自動拆解與跨年度結轉精靈：支援上傳歲出預算書 PDF 拆解階層細目與金額、Excel 複製貼上解析、CSV 上傳／範本下載，以及參照去年度經常性項目一鍵結轉至新年度。 |
| `src/components/MasterTableView.tsx` | 採購案件總庫清單表（對應 `Case_Master`），支援案號／廠商關鍵字搜尋、類別／階段篩選、顯示綁定預算科目與核銷執行率，並支援一鍵匯出 CSV 或同步 Google Sheets。 |
| `src/components/CaseDetailModal.tsx` | 採購案件詳情與「履約分期計價暨預算核銷」雙分頁視窗，可直接設定付款週期（一次／按月／按季／每半年／里程碑）、自動產生請款排程、登錄憑證送達日並即時同步預算使用率。 |
| `src/components/NewCaseModal.tsx` | 新增與編輯採購案表單，支援綁定會計年度與預算項目（即時檢查可用餘額是否超額）、設定付款週期與契約起迄日，並可自由開關 22 個關鍵節點。 |
| `src/components/AlertRadarView.tsx` | 法定期限預警雷達，依逾期、7天內到期、即將預警三級彙總所有案件待辦節點，協助承辦優先處置緊急期程。 |
| `src/components/StatutoryCalculatorModal.tsx` | 採購與預算法規試算器（6 大分頁）：涵蓋採購級距與監辦、等標期與釋疑日、驗收核對與結算、決標／異議／15日付款時效試算、12 項採購法規速查，以及 6 項預算法與核銷規範。 |
| `src/components/GasGeneratorModal.tsx` | Telegram / LINE 推播機器人設定與 GAS 程式碼產生器視窗，支援一鍵複製腳本代碼。 |
| `src/components/GoogleWorkspaceModal.tsx` | Google Workspace 自動化整合中心面板，提供單案 Drive 目錄、Sheets 四表總控庫、Calendar 行事曆、Docs 公文及 Forms 表單的一站式觸發操作。 |
| `src/components/GoogleSitesDeployModal.tsx` | Google Sites 協作平台部署精靈：提供新版 Google Sites 透過網址／內嵌 HTML 代碼複製、Google Drive 團隊雲端 JSON 同步與本機備份還原，以及 GAS 內網 Web App 託管代碼。 |
| `src/components/ServerMigrationModal.tsx` | 模組化架構總覽與自架伺服器移植中心：展示六大解耦模組、切換儲存引擎（LocalStorage PWA ⇄ 自架 REST API）及提供 Express/SQL 範本與 Capacitor iOS/Android 原生打包指引。 |
| `src/components/ConfirmActionModal.tsx` | 共用高風險確認對話框，確保刪除資料或寫入雲端 API 前皆取得使用者明確確認。 |


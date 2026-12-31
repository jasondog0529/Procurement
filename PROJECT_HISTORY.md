# 專案完整演進與除錯紀錄（含提問、問題診斷與修正時間軸）

> **專案名稱**：臺北市政府消防局救災救護指揮中心（電信股）— 政府採購全生命週期專案管理系統  
> **文件整理時間**：2026-12-14  
> **雲端資料庫**：Firebase Project `gen-lang-client-0943620063` ／ Firestore 具名資料庫 `ai-studio-1c9ce724-1609-4c03-b109-692140b0ef1d`

本文件完整回顧本專案從初期架構建立到近期穩定化期間的每一次**使用者提問與指令、系統（含我的判斷與實作）出現的問題與盲點、根因分析以及對應修正**，並依實際演進階段與日期時間軸整理如下。

---

## 時間軸總覽（由早到近）

| 階段／時間 | 核心主題 | 關鍵轉折與成果 |
| :--- | :--- | :--- |
| **Phase 1 ～ 4**<br>（初期原型至雲端架構建立） | 三合一採購業務引擎、Google Workspace 自動化、RBAC 權限與 Firestore 6 分頁正規化 | 建立 5 階段 22 節點、預算三層彙算、Drive 目錄樹、6 分頁總控 Sheet 及 Firestore 正規化集合架構 |
| **Phase 5**<br>（雙帳號測試與同步除錯期） | Firestore `Case_Master` 聯動、雙 Google 帳號權限與資料夾同步修復 | 排查管理員/承辦人資料不一致、移除無痕範例案件、分離個人與團隊目錄、修補雙案重複建立 |
| **2026-12-10** | `pro-gov-case-master-fix.patch` 根因修復 | 發現舊版 `firestore.rules` 展開最多 215 次文件查閱超限，重寫為單次查閱 `memberData()` 並改逐筆提交 |
| **2026-12-10 20:23** | 診斷補丁 v1（`pro-gov-diag-patch.patch`） | 於 `Case_Master` 寫入前印出成員文件與酬載結構，確認寫入受阻原因 |
| **2026-12-10 21:43** | 診斷補丁 v2（`pro-gov-diag-patch-v2.patch`） | 展開全部 36 欄位與 18 項必填欄位檢查日誌以定位規則卡關點（後續定版已移除診斷碼） |
| **2026-12-13 20:22** | 修復 Firebase Auth 彈窗競態崩潰 | 解決 `INTERNAL ASSERTION FAILED: Pending promise was never set`，加入 single-flight 鎖並升級 `firebase` 至 `13.5.0` |
| **2026-12-14 00:03** | 登入憑證留存優化 ＋ 歲出預算書 PDF 智慧匯入 | Token 改存 `sessionStorage`（重整免重跳 2FA）、清理 `[DIAG]` 診斷碼、新增純前端 `pdfjs-dist` 歲出明細 PDF 解析匯入 |

---

## 詳細演進歷程（提問 × 問題 × 修正）

### 一、初期建置階段：Phase 1 ～ Phase 4（基礎架構奠基）

> 註：此階段為專案早期連續建置紀錄（彙整自 `README.md`，未逐筆保留個別對話時間點）。

1. **Phase 1｜核心三合一業務引擎（單機／PWA 版）**
   - **建置內容**：實作《政府採購法》5 大階段 × 22 個法定節點看板、三層連動財務彙算（採購動支／發包標餘款／15 日法定撥付期限／實支核銷率）、跨年度預算結轉、D3.js 互動式甘特圖、期限預警雷達及採購法規試算器。
2. **Phase 2｜Google Workspace 自動化與 6 工作表總控庫**
   - **建置內容**：串接 Google Drive 建立 `採購管理總目錄 / {年度}年度採購案 / {案號}_{案名} / 01~05`；強制以實體檔案存在與否判定 22 節點完成度；建立含 `Visual_Dashboard`、`Case_Master`、`Case_Timeline`、`Budget_Master`、`Payment_Reimbursement`、`Case_History` 之 6 分頁 Google Sheet 總控庫，並整合 Docs、Calendar、Forms 與 GAS LINE/Telegram 推播產生器。
3. **Phase 3｜多人協作 RBAC 權限與 Drive 目錄治理**
   - **演進背景**：多人建檔時曾出現各自建立重複年度資料夾、Drive 還原案件未回填看板、還原案件承辦人全被誤設為管理員等問題。
   - **修正內容**：建立 4 大角色（`admin`、`handler`、`accountant`、`viewer`）與 8 項權限開關；鎖定 `sharedYearFolderIds` 唯一正本年度資料夾並實作啟動自動整併搬移（系統檔案收進 `00_系統資料庫與歷程`）；還原時保留原建立者與指派承辦人歸屬；加入「變更存儲」與關閉前防呆提醒。
4. **Phase 4｜Firestore 正規化集合架構（對齊 Google Sheet 6 分頁）**
   - **建置內容**：將早期平坦的 `cases`／`budgets` 升級為對齊 Sheet 分頁名稱的 `Workspace_Meta`、`Permission_Management`、`Visual_Dashboard`、`Budget_Master`、`Case_Master`、`Case_Timeline`、`Payment_Reimbursement`、`Case_History`、`presence`；引進 `@firebase/eslint-plugin-security-rules` 進行安全規則靜態驗證。

---

### 二、雙帳號實測與雲端同步除錯期（Phase 5 對話實錄）

#### 步驟 1｜Firestore 新增 `Case_Master` 並與 Google Drive 總控 Sheet 聯動
- **您的提問**：要求於 Firebase Firestore `tfd_telecom_main` 啟動集合新增 `Case_Master`，並與 Google Drive「採購管理總目錄 → `00_系統資料庫與歷程` → `📊 消防局電信股_採購預算核銷總控庫`」的 `Case_Master` 分頁同步聯動。
- **系統問題**：早期資料存在 Google Sheet 與 Firestore 各自寫入、未嚴格雙向對齊的問題。
- **我的修正**：打通 Firestore `Case_Master` 與總控 Sheet `Case_Master` 分頁之雙向同步與結構對應。

#### 步驟 2｜盤點專案資料存取流程圖
- **您的提問**：要求先提供完整的「專案資料存取流程圖」，釐清本機、Firestore 與 Google Drive/Sheets 之間的流向。
- **輸出成果**：整理並交付三層資料流與讀取／寫入順序對照，作為後續排查權限與時序問題的基準。

#### 步驟 3｜雙 Google 帳號（管理人 Black J × 無痕承辦人可可）資料不一致與存取異常
- **您的提問與回報**：
  - 同時開啟兩個帳號實測（管理人 Black J、無痕視窗承辦人可可），發現管理人畫面的 `116年度採購案` 實際有 3 件卻只顯示 2 件；
  - 承辦人剛登入無法讀取管理人的最新案件，變更後也無法穩定存檔同步回團隊與個人 Google Drive。
  - 後續並追問確認前一輪指令是否已完成落實。
- **當時系統與我的問題（根因診斷）**：
  1. **同步模式預設腦裂**：舊版曾預設 `manual_commit`，導致變更停留在 Google Sheet 未寫入 Firestore，造成管理人看得到但承辦人登入看到空白。
  2. **空白雲端庫判定失誤**：`Workspace_Meta/workspace` 存在但 `Case_Master` 尚為 `0` 件時，錯誤觸發衝突覆寫彈窗把本機洗空。
  3. **代傳歸屬覆寫**：管理員從 Drive/Sheet 還原他人案件上傳時，誤把 `createdByEmail` / `assignedToEmail` 覆寫成管理員，導致承辦人無權存取。
- **修正內容**：預設改回 `auto_bidirectional`（並遷移舊快取）、雲端空主檔放行上傳、未初始化完成時替非管理員掛載等待監聽器自動水合、嚴格保留原承辦與建案歸屬，並於追問後逐項確認補齊。

#### 步驟 4｜個人 Drive 與團隊共用資料夾混淆 ＋ 無痕登入誤載範例案件
- **您的提問與截圖回報**：
  - 指出承辦人資料夾內明明有案件，登入同步後卻完全沒有資料；
  - 建議以「個人備份用 `2026年度採購案`、共同資料夾用 `116年度採購案`」區分；
  - 要求無痕首次登入 Google 時**不要再帶入範例案件**，並全面檢視遺漏處。
- **我的問題與漏網之魚**：
  1. 新帳號或無痕模式啟動時，預設初始化邏輯會自動塞入範例案件，混亂真實團隊資料。
  2. 個人備份目錄與團隊共用總目錄的資料夾名稱／查找邏輯未徹底切分，造成承辦人端掃描錯置。
- **修正內容**：移除自動帶入範例案件的邏輯；明確區隔團隊共用總目錄（民國年度 `116年度採購案`）與個人備份總目錄（西元年度 `2026年度採購案`）之目錄建立與同步判定，並清查關聯呼叫路徑。

#### 步驟 5｜`Missing or insufficient permissions` 提示與 `final-test` 重複建立雙案
- **您的提問與截圖回報**：
  1. Replublish 後兩端 Drive 存取成功，但畫面跳出黃色警告：`團隊雲端同步發生異常... Missing or insufficient permissions（路徑：workspaces/tfd_telecom_main/Case_Master/case-116-test-...）`；
  2. 建立 `final-test` 案件後，看板出現兩個案號相近但不完全相同的採購案（`116-08-01` 與 `0116-08-01`）。
- **我的問題**：
  1. **去重與案號正規化漏洞**：案號前導零正規化不一致及建立與同步時序重疊，導致同一案件被視為兩筆不同 ID 建檔。
  2. **當時尚未發現規則讀寫上限的深層根因**：當時僅懷疑是權限欄位白名單或子集合時序問題，做了前端防禦與錯誤隔離，尚未計算出 `firestore.rules` 內部函式展開次數超限的真正原因。
- **修正內容**：統一案號比對與重複案件檢查機制避免產生雙案；調整子集合時序與寫入隔離。

#### 步驟 6｜承辦人新增 `test2` 後，個人 Drive 子目錄錯落至根目錄
- **您的提問與截圖回報**：承辦人新增 `test2` 採購案時，子目錄未放進 `📁 個人採購備份總目錄 → 📁 2026年度採購案`，而是直接散落在 Google Drive 根目錄。
- **我的問題**：個人備份建立子資料夾時，若父資料夾 ID 尚未解析完成或快取未命中，程式錯誤退回預設根目錄（`root`）建夾。
- **修正內容**：強制先確保建立／鎖定 `📁 個人採購備份總目錄` 與底下 `📁 2026年度採購案` 資料夾 ID 後，才建立案件子目錄，不再落入根目錄。

#### 步驟 7｜偶發權限錯誤回報與「首次登入讀取權威來源／共用優先寫入」架構檢討
- **您的提問**：回報大都正常但仍偶發 `變更存儲寫入雲端失敗：Missing or insufficient permissions` 及 `Firestore 同步錯誤（write）：Missing or insufficient permissions`，並詢問剛登入時應讀取哪個檔案、以及如何避免「承辦人變更後個人資料夾有更新但共用資料夾沒有」。
- **問題排查與架構建議**：
  - 調整寫入順序為「**先驗證並寫入共用資源／Firestore 權威來源，再同步寫入個人 Drive 備份**」，避免個人成功但團隊失敗的半調子狀態；
  - 明確建議剛登入系統應以 Firestore `Workspace_Meta` + `Case_Master` 為唯一權威狀態，再搭配共用 Sheet 與 Drive 總目錄 ID 查核。

---

### 三、2026-12-10 ～ 2026-12-11｜根因徹底定位與 Patch 套用期

#### 2026-12-10｜套用 `pro-gov-case-master-fix.patch`（6 個檔案核心修復）
- **您的指令**：上傳 `pro-gov-case-master-fix.pdf`，指示「套用這個 patch 的全部修改，不要改其他東西」，套完按 Publish。
- **徹底揭曉的真正根因（過去多次「權限不足」卻找不出原因的主因）**：
  - 舊版 `firestore.rules` 在 `Case_Master` 的 `create`／`update` 同一個運算式內，重複呼叫 `hasTeamPerm()`／`isWorkspaceAdmin()`／`isActiveHandler()` 多次，每次都重複執行 `get()`／`exists()` 查閱同一份 `Permission_Management` 文件。
  - **展開後單筆案件新建最多達 66 次、更新最多達 215 次文件查閱**（`Case_Timeline` 68 次、`Payment_Reimbursement` 88 次），遠超 Firestore **單操作最多 10 次、單批最多 20 次**的安全規則讀取上限，因此遭到全面封鎖並統統回報籠統的 `Missing or insufficient permissions`！
  - 此外，啟動時對無開放規則的 `test/connection` 發起讀取，導致每次開站都先噴一次權限錯誤噪音；而序列化欄位檢查只用 `console.warn` 且照樣送寫，也導致無法定位究竟哪個欄位不符規則。
- **修正內容（完整套用 6 檔案）**：
  1. `firestore.rules`：新增 `memberData()` 與 `parentCaseDataAfter()`，每個 `allow` 只查一次成員與母案文件，其餘全部改在記憶體內比對（降至每次 4～6 次查閱），完整保留原本 RBAC 權限語意。
  2. `src/services/firestoreSync.ts`：寫入 `tiers` 改為案件與子集合逐筆提交（`chunkSize: 1`），並於 `Case_Master` schema 檢查失敗時直接 `throw Error` 指出具體違規欄位。
  3. `src/services/firebaseAuth.ts`：移除啟動時對 `test/connection` 的無效讀取。
  4. `src/services/firestoreSerializers.ts`：將 schema 檢查改為 `console.error`。
  5. 新增 `firebase.json` 與 `FIRESTORE_RULES_DEPLOY.md`（說明具名資料庫 `ai-studio-1c9ce724-1609-4c03-b109-692140b0ef1d` 之規則發布方式）。
- **套用過程中的小失誤與即時修正**：我在套用 `firestore.rules` 時一度在 `caseUpdateAllowed` 的 `canCreateCase` 分支誤殘留一處 `existing().assignedToEmail`，立即於提交 ESLint 與部署前修正為 `old.assignedToEmail`，確認總行數 `1464` 行並通過 `npx eslint firestore.rules` 與 `DeployRules` RPC。

#### 2026-12-10 20:23｜套用診斷補丁 v1（`pro-gov-diag-patch.patch`）
- **您的指令**：上傳 `pro-gov-diag-patch.pdf`，要求只修改 `src/services/firestoreSync.ts`（+69 行），於 `Case_Master` 寫入前印出 `[DIAG member doc]` 與 `[DIAG Case_Master create]`，確認建置通過後按 Publish。
- **背景問題**：測試證明預算已寫得進 Firestore，但案件仍被擋，需觀察線上實際送出的 payload 內容。
- **執行結果**：精確新增 69 行診斷日誌並通過建置與 TypeScript 檢查。

#### 2026-12-10 21:43｜套用診斷補丁 v2（`pro-gov-diag-patch-v2.patch`）
- **您的指令**：上傳 `pro-gov-diag-patch-v2.pdf`，在 v1 之上替換診斷內容，不更動其他邏輯。
- **背景問題**：v1 證實成員文件、時間戳記與建立者皆正常，但寫入仍受阻，需進一步印出 18 個必填欄位缺漏清單、型別與字串長度。
- **執行結果**：順利替換為 v2 診斷碼並通過建置與 TypeScript 檢查。（註：該段 `[DIAG]` 除錯碼已於 2026-12-14 定版時完整移除。）

---

### 四、2026-12-13 ～ 2026-12-14｜登入穩定化與新功能擴充

#### 2026-12-13 20:22｜修復 Firebase Auth 彈窗競態崩潰（`Fix the errors in the app`）
- **您的提問／觸發**：透過錯誤修復觸發回報以下執行期錯誤：
  - `@firebase/auth: Auth (13.3.0): INTERNAL ASSERTION FAILED: Pending promise was never set`（`PopupOperation.onAuthEvent` → `PopupOperation.reject`）
  - `[vite] Error: WebSocket closed without opened.`
- **問題根因**：
  1. `firebaseAuth.ts` 的 `googleSignIn` 與 `App.tsx` 的 `executeGoogleSignIn` 缺乏同步單一飛行鎖（single-flight），快速連點或多個 `requireToken()` 併發呼叫時會觸發第二次 `signInWithPopup`，使 Firebase SDK 的 `PopupOperation.cancel()` 清空 `pendingPromise`，與進行中的 `onAuthEvent` 相撞崩潰。
  2. `Promise.race` 因取消或逾時提前結束時，底層 `popupPromise` 未接住 rejection 導致未捕獲錯誤；且 45 秒逾時偏短。
  3. Vite WebSocket 錯誤則是因 AI Studio 預覽環境停用 HMR 所致（屬環境預期行為）。
- **我的修正與過程中遇到的小錯誤**：
  - 於 `firebaseAuth.ts` 與 `App.tsx` 加入單一飛行鎖（`activeSignInPromise`／`activeExecuteSignInRef`）、接住底層 `popupPromise.catch(() => undefined)`、預先執行 `auth.authStateReady()`、友善對應 `INTERNAL ASSERTION FAILED` 錯誤訊息，並將 `firebase` 升級至 `13.5.0`。
  - **修正過程中的小問題**：第一版 `firebaseAuth.ts` 寫法觸發 TypeScript `TS2454`（`runPromise` 在指派前於 `finally` 被參照），立即改為先宣告 `let runPromise` 後通過 `tsc --noEmit` 與編譯並重啟開發伺服器。

#### 2026-12-14｜登入憑證快取優化、清理診斷碼 ＋ 歲出預算書 PDF 智慧匯入（最新快照更新）
- **登入體驗優化（`src/services/firebaseAuth.ts`）**：
  - 原本 Access Token 僅存記憶體，重新整理網頁即遺失憑證被迫重新跳 Google 登入與手機兩步驟確認；改為「記憶體 ＋ `sessionStorage`」分頁級快取（效期內重整免重跳，關閉分頁自動清除），並將單一飛行鎖簡化封裝為 `inFlightSignIn` + `doGoogleSignIn`。
- **除錯收尾（`src/services/firestoreSync.ts`）**：
  - 正式移除診斷補丁 v1/v2 留下的 `[DIAG]` 暫時性日誌，保持同步管線整潔。
- **新功能上線（`src/services/budgetPdfImport.ts`、`src/components/BudgetImportModal.tsx`、`package.json`）**：
  - 安裝 `pdfjs-dist@^6.5.438`，實作純前端 PDF 解析器（免外部 API），可直接上傳解析臺北市政府消防局「歲出計畫說明提要與各項費用明細表」PDF，依文字座標還原分支計畫、一／二級用途別、數量單價與預算數，並以二級小計驗證明細加總及提示跨頁截斷警告。

### 五、2026-12-14｜瘦身與 NAS 遷移前置整理（repo → GitHub → Studio pull 流程）

> 背景：評估將系統遷移至自有 NAS 前，先瘦身重複功能；瘦身前先將現行可用版保存為「google版」（GitHub 分支 `google版`），所有後續修改改走 repo 修改 → 推 GitHub → Studio pull（衝突選 GitHub 版）→ Publish，不再於 Studio 直接改程式，避免雙邊分岔互相覆蓋。

- **D1｜Firestore 為正本，Sheet 改單向匯出**：團隊確認無人直接編輯 Google Sheet（只讀），自動同步移除寫前讀回比對，Sheet 僅作單向匯出（GAS 提醒讀取不受影響）；Drive 快照維持手動匯出備份，雙向救援工具暫保留。
- **D3／D6｜重複邏輯抽共用**：分期付款 patch 邏輯與非管理員共用資料夾探索（sharedWithMe 搜尋、候選過濾、排序）各抽為共用函數，行為不變。
- **D10／D11｜自架契約補齊與文件修正**：自架範本補 `/api/history`；移除 README 不存在的 `/api/budget/parse-pdf` 宣稱（PDF 匯入後以純前端 pdf.js 實作，見前節）。
- **開啟案件自動檢核（不耗 Drive API 為主）**：開啟案件詳情先以 1 次呼叫比對資料夾變更指紋，有變更才重掃 01～05 節點；手動檢核按鈕保留。
- **114 年度預算刪除回復修復**：刪除僅刪 `Budget_Master`、未刪 Phase 4 前的 legacy `budgets` 集合，「變更存儲」重新載入時 legacy 合併把已刪項目帶回。修正：刪除一併刪 legacy 文件、legacy 合併跳過待刪除清單、orphan 待刪除改發刪除操作。
- **案件資料夾尋找嚴格共用優先**：自動檢核上線後發現，管理員模式案件資料夾尋找的「全雲端搜尋」備援會比中個人備份鏡像夾（名稱相同）並改寫案件綁定，違反 Shared-First。修正：已知共用總目錄 ID 時只在共用目錄內尋找、不再以名稱搜尋同名目錄、不退全雲端搜尋；已綁定資料夾驗證父層確實位於共用目錄下，誤綁個人鏡像時自動更正；自動檢核僅於共用目錄解析成功時執行。
- **待辦**：D2 儀表板三重計算、D7 表單共用元件（需視覺驗證）、中長期 D9／D12 拆分；瘦身完成後再評估 NAS 遷移（前端先行、保留 Firebase，之後再評估自架 API 與資料庫收斂）。

---

## 回顧與反思：過程中我（AI 引擎）曾出現的問題與學到的教訓

1. **規則讀取展開次數未於早期精算**：早期只專注於補齊白名單欄位與子集合 `existsAfter` 語法，未察覺在單一表達式內多次呼叫 `hasTeamPerm()` 會指數級展開 `get()` 次數（66 ～ 215 次），導致持續出現表面相同、實則無法穿透的 `Missing or insufficient permissions`。
2. **早期錯誤訊息過度沉默**：序列化與 schema 檢查僅使用 `console.warn` 仍送出寫入，讓前端只收到 Firestore 籠統的權限拒絕；直到改為直接拋出具體不符欄位，除錯效率才大幅提升。
3. **非同步狀態與外部 SDK 競態**：依賴 React 非同步 state（`isLoggingIn`）擋重複登入存在時間窗空隙，必須搭配模組層級／`useRef` 同步單一飛行鎖，並為 `Promise.race` 落敗方加上 `.catch()` 接住異常。
4. **雙向同步的單一真實來源（SSOT）紀律**：混用 Drive、Sheet 與 Firestore 時，若無明確寫入順序與「保留原建案人／承辦人歸屬」原則，極易發生個人端與團隊端腦裂或權限錯置。

---

### 六、2026-12-15｜Drive 共用資料夾不可見事件（Google 靜默隱藏舊 ID）與版本還原

> 用途：可直接附進 pro-gov 的 `PROJECT_HISTORY.md`，供日後重建、交接或再次遇到同類問題時查閱。

## 結論

承辦帳號 `blackjason0529@gmail.com` 看不到共用子資料夾，**不是 pro-gov 程式、Firestore 規則或權限設定錯誤**。實測顯示：Google 對該帳號靜默隱藏了一批舊的資料夾 ID 與舊的檔案 ID；權限清單上他仍是 writer，通知信也可能正常，但畫面上就是看不到。

有效解法只有一條：**用全新資料夾重建整棵樹，檔案用「複製」產生新檔案 ID**。搬移舊資料夾、搬移舊檔案、逐層補直接共用、移除後重新共用、改名避開 emoji，全部無效。

## 判別證據（依序）

1. 新建的空測試資料夾共用給承辦：看得到、通知信收得到 → 帳號與共用接收正常。
2. 舊總目錄／新總目錄共用給承辦：看不到；手動共用與 API 共用結果相同 → 不是共用方式問題。
3. 新建空資料夾「採購管理總目錄2」先共用給承辦、再共用給其他 3 位成員：都看得到。
4. 把既有的「116年度採購案」「00_系統資料庫與歷程」搬進總目錄2：承辦只看得到自己擁有的空夾，管理人擁有的舊年度／舊系統資料夾全部不顯示。
5. 逐層補直接共用（年度、系統、3 件案件、15 個 01～05 子目錄，`inherited=false` 已驗證）：仍不顯示。
6. 在總目錄2 內新建「測試_新年度」（含空白 Google 文件）與「測試_含JSON」（含 test.json）：承辦都看得到、打得開 → 不是內容或 JSON 觸發過濾。
7. 新建年度／案件／01 資料夾，把舊 PDF（1-1、1-4）**搬移**進去：承辦看不到 → 舊檔案 ID 也被隱藏。
8. 同樣兩份 PDF **複製**一份（新檔案 ID）放進新 01 資料夾：承辦看得到 → 解法確定。

已排除：程式版本（備份版同樣發生）、登錯帳號、垃圾信／促銷分類、資料夾名稱 emoji、限制存取（`inheritedPermissionsDisabled=false`）、成員文件與角色權限。

## 已執行的修復（2026-12-15 下午）

- 在「採購管理總目錄2」下重建新樹：新「📁 116年度採購案」＋ 3 件案件 × 01～05 子目錄全部新建，檔案全部複製：
  - 交換機案：1-1、1-4、2-3
  - 無線電案：1-1
  - 錄音機案：1-1、2-1、2-3、3-1、3-3
- 新「📁 00_系統資料庫與歷程」：總控 Sheet 與同步 JSON 已複製。**注意：複製後的總控 Sheet 是新 ID，系統／GAS 需確認已改綁新 Sheet。**
- 系統綁定已由 Ko 在「權限管理」貼上新總目錄連結同步完成（一次性，之後登入自動套用，不需每次貼）。
- 正式總目錄已改名回「📁 採購管理總目錄」，與程式碼的名稱比對一致；資料夾 ID 不變：`1T4U-uvw9L7jf0nyz3AQtrt54l5n8k37y`。
- 舊樹保留未刪，封存在「舊樹封存-20261215」作為備份；確認新樹穩定一段時間後再決定是否刪除。
- 測試資料夾與舊空總目錄已移入垃圾桶（30 天內可還原）。
- Ko 已確認：承辦能開啟目錄並看到全部資料。

## 衍生事件：同日傍晚的 Firestore 權限錯誤

承辦新建測試案「116-最終測試_買個東西真難」時出現 `Missing or insufficient permissions`（路徑 `workspaces/tfd_telecom_main/Case_Master/...`），與 12/11 的規則運算式上限問題**無關**，只是錯誤文字相同。

查證結果：成員文件正常（role=handler、status=active、canCreateCase=true），以承辦身分模擬寫入規則放行。真正原因是**承辦帳號登入授權已失效**，過期身分寫入被規則擋下。測試案的 Drive 資料夾已建在共用年度目錄中，但案件尚未存入雲端、也尚未綁定該資料夾。

教訓：出現此錯誤時，先確認登入是否失效，再查權限與規則；本機未送出的變更不要刪、不要用雲端資料覆蓋本機暫存。

## 尚待確認

- [ ] 承辦重新登入後，把測試案的本機變更存入雲端，並綁定既有 Drive 資料夾（用名稱對應，避免重建一個新資料夾）。
- [ ] 管理人對交換機案跑一次整案檢核，確認先前被洗掉的節點（1-1、1-4、2-3）補回完成。
- [ ] 檢核保護版（檢核只新增完成、不清除已完成節點）是否已 Studio pull ＋ Publish。
- [ ] 總控 Sheet 新 ID 是否已在系統／GAS 改綁完成。
- [ ] 通知團隊只用新目錄，避免新舊兩棵樹分岔；舊樹封存的保留期限。

## 日後遇到「共用看不到」的檢查順序

1. 先確認該帳號登入未失效、頭像信箱正確。
2. 新建一個空資料夾只共用給該帳號：看不到 → 帳號／共用接收問題；看得到 → 繼續。
3. 在新資料夾內新建子資料夾＋新檔案：看得到、但舊資料夾／舊檔案看不到 → 舊 ID 被靜默隱藏，直接走「新資料夾＋複製檔案」重建，不要再反覆調整權限。
4. 重建後：系統改綁新總目錄、總目錄名稱與程式碼比對一致、舊樹封存保留、通知團隊切換。

---

## 2026-12-30｜採購決策表規則引擎核心（批次 A）

- 背景：Ko 評估外部「地方政府採購方式智慧小幫手」後，決定把決策表概念併入第一版設計，先寫規則規格，再開始批次 A。
- 新增 `src/services/procurementDecisionEngine.ts`：純函數規則引擎，不寫 Firestore、Sheet、日曆，也不呼叫 AI。輸入為結構化事實，輸出採購性質、採購金額組成與級距、招標候選、決標原則、評選模式、底價需求、等標期下限、監辦／核准義務、驗證分級、待確認事實與法源。
- 規則重點：混合性質依採購法第7條以預算占比最高者認定、並列攔阻；採購金額依施行細則第6條分列本期／選購／後續擴充、分批、複數決標、單價、租期不確定等模式；等標期依招標期限標準第2至5條、第4條之1、第8條、第9條硬性驗證下限；限制性招標、共契、身心障礙優先、原住民地區、條約協定未備齊事實時以 blocker 攔阻正式簽呈。
- 新增 `src/services/procurementDecisionEngine.test.ts`，覆蓋金額邊界、性質並列、後續擴充跨級距、複數決標、預算不足、電子領投標與公開閱覽下限、緊急與流標重行、限制性招標事實、共契附加採購、優先採購、適用／準用／參考最有利標、監辦義務與方式級距不相容。
- 尚未接 UI、簽呈產生、日期核准或舊法規試算；批次 B 再做 1-1 事實表與簽呈草稿，並讓舊法規試算改用同一規則引擎。
- 臺北市小額採購依據仍待管理員確認；引擎先以15萬元為預設並在結果中標示待確認。

---

## 2026-12-31｜決策表接 1-1 事實表與簽呈草稿（批次 B）

- 案件詳情新增「決策表與 1-1 簽呈」分頁：採購性質占比、本期／選購／後續擴充金額、預算狀態、招標方式、決標原則、評選模式、擬訂等標期與電子領投標縮短即時連動批次 A 規則引擎。
- 新增 `src/services/procurementMemo.ts` 與 `src/components/ProcurementDecisionPanel.tsx`：承辦填需求緣起、採購範圍、既有系統或契約關係、特殊條款、附件對照、會辦單位與擬辦；缺事實或有 blocker 時只能產【草稿／待確認】，不預設附件已檢陳、預算勻支或底價比例。
- 簽呈可預覽、複製、下載 txt，並可產生 Google Doc 歸檔至共用 `01_需求簽核`；每次建立新版本，不覆蓋既有簽呈，草稿與正式版在確認視窗與標題分流。
- 決策表草稿目前存瀏覽器本機（localStorage，依案件 ID），尚未寫入 Firestore；原因是 Case_Master 已達 50 鍵上限附近，新增欄位須另行設計子集合或規則版本，避免承辦存檔被規則擋下。產出的 Google Doc 為團隊共用成果。
- 舊法規試算改用同一規則引擎：金額級距與監辦義務由引擎輸出；等標期電子領標改扣3日、電子投標改扣2日並守法定下限，修正舊版各扣1日錯誤。
- 新增 `procurementMemo.test.ts`；全部 service 測試、lint、build 通過後推送 GitHub，待 Ko Studio pull／Publish 後以測試案驗證分頁、草稿攔阻與 Google Doc 歸檔。

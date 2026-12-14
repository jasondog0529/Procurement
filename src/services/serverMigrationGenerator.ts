/**
 * @file src/services/serverMigrationGenerator.ts
 * @description 自架伺服器移植與 iOS / Android 原生封裝範本生成器。
 * 提供：
 * 1. 標準化 Node.js + Express 後端 API 伺服器啟動範本 (對應 RemoteApiRepository 的 6 個 REST 端點)
 * 2. PostgreSQL / SQLite 相容之資料表結構 (schema.sql)
 * 3. Capacitor 跨平台封裝設定檔 (capacitor.config.ts) 與 iOS / Android 建置指令
 */

export function generateSelfHostedExpressServerCode(): string {
  return `/**
 * 自架後端 API 伺服器範本 (Node.js + Express + JSON/PostgreSQL 擴充接口)
 * 對接前端 RemoteApiRepository，無須修改任何前端 React UI 程式碼即可無痛移植！
 *
 * 執行步驟：
 * 1. npm init -y && npm install express cors dotenv
 * 2. 將前端 npm run build 產出的 dist/ 資料夾放於同目錄
 * 3. node server.mjs
 */
import express from 'express';
import cors from 'cors';
import fs from 'node:fs/promises';
import path from 'node:path';

const app = express();
const PORT = process.env.PORT || 3000;
const DB_FILE = path.resolve('./data/procurement-db.json');

app.use(cors());
app.use(express.json({ limit: '10mb' }));

async function readDb() {
  try {
    const raw = await fs.readFile(DB_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return { cases: [], budgets: [], caseHistory: [], sheetUrl: '', lastDriveSyncAt: '' };
  }
}

async function writeDb(data) {
  await fs.mkdir(path.dirname(DB_FILE), { recursive: true });
  await fs.writeFile(DB_FILE, JSON.stringify(data, null, 2), 'utf-8');
}

// 1. 健康檢查（供前端「測試連線」使用）
app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'taipei-fire-tele-procurement', timestamp: new Date().toISOString() });
});

// 2. 系統啟動初始化載入全部案件、預算與設定
app.get('/api/bootstrap', async (req, res) => {
  const db = await readDb();
  res.json(db);
});

// 3. 儲存採購案件主檔（可改寫為 SQL INSERT/UPSERT）
app.put('/api/cases', async (req, res) => {
  const db = await readDb();
  db.cases = Array.isArray(req.body?.cases) ? req.body.cases : [];
  await writeDb(db);
  res.json({ ok: true, count: db.cases.length });
});

// 4. 儲存年度預算科目（可改寫為 SQL INSERT/UPSERT）
app.put('/api/budgets', async (req, res) => {
  const db = await readDb();
  db.budgets = Array.isArray(req.body?.budgets) ? req.body.budgets : [];
  await writeDb(db);
  res.json({ ok: true, count: db.budgets.length });
});

// 5. 儲存採購異動歷程（前端 saveCaseHistory 對應端點，缺了歷程只會留在本機）
app.put('/api/history', async (req, res) => {
  const db = await readDb();
  db.caseHistory = Array.isArray(req.body?.caseHistory) ? req.body.caseHistory : [];
  await writeDb(db);
  res.json({ ok: true, count: db.caseHistory.length });
});

// 6. 儲存試算表與同步中繼資訊
app.put('/api/meta', async (req, res) => {
  const db = await readDb();
  if (typeof req.body?.sheetUrl === 'string') db.sheetUrl = req.body.sheetUrl;
  if (typeof req.body?.lastDriveSyncAt === 'string') db.lastDriveSyncAt = req.body.lastDriveSyncAt;
  await writeDb(db);
  res.json({ ok: true });
});

// 託管編譯後的前端 PWA 靜態檔案
app.use(express.static(path.resolve('./dist')));
app.get('*', (req, res) => {
  res.sendFile(path.resolve('./dist/index.html'));
});

app.listen(PORT, () => {
  console.log(\`採購預算伺服器已啟動：http://localhost:\${PORT}\`);
});
`;
}

export function generateSqlSchemaCode(): string {
  return `-- 臺北市消防局指揮中心電信股｜自架關聯式資料庫建表參考 (PostgreSQL / SQLite)
-- 若未來從 JSON 儲存升級至關聯式資料庫，可對應拆分以下 4 張核心資料表：

CREATE TABLE IF NOT EXISTS budget_items (
  id VARCHAR(64) PRIMARY KEY,
  fiscal_year INT NOT NULL,
  budget_code VARCHAR(32) NOT NULL,
  subject_name VARCHAR(255) NOT NULL,
  account_type VARCHAR(16) NOT NULL, -- '經常門' | '資本門'
  category VARCHAR(16) NOT NULL,     -- '勞務' | '財物' | '工程'
  approved_amount BIGINT NOT NULL DEFAULT 0,
  adjusted_amount BIGINT NOT NULL DEFAULT 0,
  last_year_approved BIGINT DEFAULT 0,
  last_year_spent BIGINT DEFAULT 0,
  is_recurring BOOLEAN DEFAULT FALSE,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS procurement_cases (
  id VARCHAR(64) PRIMARY KEY,
  fiscal_year INT NOT NULL,
  budget_item_id VARCHAR(64) REFERENCES budget_items(id) ON DELETE SET NULL,
  case_number VARCHAR(32) UNIQUE NOT NULL,
  case_name VARCHAR(255) NOT NULL,
  category VARCHAR(16) NOT NULL,
  procurement_method VARCHAR(64) NOT NULL,
  budget_amount BIGINT NOT NULL DEFAULT 0,
  award_amount BIGINT DEFAULT 0,
  vendor_name VARCHAR(255),
  current_stage_id VARCHAR(32) NOT NULL,
  payment_frequency VARCHAR(16) DEFAULT 'once',
  contract_start_date DATE,
  contract_end_date DATE,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS procurement_nodes (
  id SERIAL PRIMARY KEY,
  case_id VARCHAR(64) REFERENCES procurement_cases(id) ON DELETE CASCADE,
  node_code VARCHAR(16) NOT NULL,
  node_name VARCHAR(255) NOT NULL,
  stage_id VARCHAR(32) NOT NULL,
  is_enabled BOOLEAN DEFAULT TRUE,
  target_date DATE,
  actual_date DATE,
  status VARCHAR(16) NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_installments (
  id VARCHAR(64) PRIMARY KEY,
  case_id VARCHAR(64) REFERENCES procurement_cases(id) ON DELETE CASCADE,
  period_no INT NOT NULL,
  period_label VARCHAR(128) NOT NULL,
  planned_amount BIGINT NOT NULL DEFAULT 0,
  actual_paid_amount BIGINT DEFAULT 0,
  invoice_received_date DATE,
  statutory_pay_deadline DATE,
  paid_date DATE,
  status VARCHAR(24) NOT NULL -- '待請款' | '審核核銷中' | '已核銷撥付'
);
`;
}

export function generateCapacitorConfigCode(): string {
  return `// capacitor.config.ts —— 使用 Capacitor 將本系統打包為 iOS (.ipa) 與 Android (.apk) 原生 App
import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'tw.gov.taipei.tfd.procurement',
  appName: '電信採購通',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    // 若採自架伺服器動態載入或混合離線，可設定 allowNavigation
    cleartext: false
  },
  ios: {
    contentInset: 'automatic'
  }
};

export default config;

/* ----------------------------------------------------------
 * 打包 iOS / Android 原生 App 指令流程：
 * 1. npm run build
 * 2. npm install @capacitor/core @capacitor/cli @capacitor/ios @capacitor/android
 * 3. npx cap init "電信採購通" "tw.gov.taipei.tfd.procurement" --web-dir=dist
 * 4. npx cap add android && npx cap add ios
 * 5. npx cap sync
 * 6. npx cap open android  (Android Studio 產生 APK / AAB)
 *    npx cap open ios      (macOS Xcode 產生 IPA 上架或企業發佈)
 * ---------------------------------------------------------- */
`;
}

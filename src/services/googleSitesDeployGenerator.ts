/**
 * @file src/services/googleSitesDeployGenerator.ts
 * @description Google Sites 協作平台部署與內嵌代碼生成器。
 * 提供：
 * 1. 偵測正式公開網址（Shared App URL）與 Google Sites 精簡嵌入參數 (?embed=sites)
 * 2. 產生可直接貼入新版 Google Sites「內嵌程式碼」之響應式 HTML iframe 代碼
 * 3. 產生可於機關 Google 帳號內獨立託管並嵌入 Google Sites 的 Google Apps Script Web App (Code.gs + SitesPanel.html)
 * 4. 本機 JSON 完整備份匯出與還原解析工具
 */

import { BudgetItem, ProcurementCase } from '../types/procurement';

/**
 * 依據目前執行網址推算適合嵌入 Google Sites 的公開共用網址。
 * 若目前位於開發預覽環境 (ais-dev-...)，自動提示轉換為正式共用發布網址 (ais-pre-...)。
 */
export function resolveDefaultSitesEmbedUrl(): {
  currentOrigin: string;
  suggestedSharedUrl: string;
  isDevPreview: boolean;
} {
  if (typeof window === 'undefined') {
    return {
      currentOrigin: '',
      suggestedSharedUrl: '',
      isDevPreview: false
    };
  }

  const origin = window.location.origin;
  const isDevPreview = origin.includes('ais-dev-');
  const suggestedSharedUrl = isDevPreview
    ? origin.replace('ais-dev-', 'ais-pre-')
    : origin;

  return {
    currentOrigin: origin,
    suggestedSharedUrl,
    isDevPreview
  };
}

/**
 * 組合附帶 Google Sites 精簡嵌入旗標的網址 (?embed=sites)
 */
export function buildSitesUrlWithParam(baseUrl: string, useCompactEmbed: boolean = true): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (!useCompactEmbed) return trimmed;
  return trimmed.includes('?') ? `${trimmed}&embed=sites` : `${trimmed}?embed=sites`;
}

/**
 * 產生新版 Google Sites「插入 ➔ 嵌入 ➔ 內嵌程式碼」專用響應式 HTML 代碼。
 */
export function generateGoogleSitesIframeCode(
  embedUrl: string,
  heightPx: number = 900,
  title: string = '臺北市政府消防局救災救護指揮中心電信股 - 政府採購與預算核銷管理系統'
): string {
  const safeUrl = embedUrl.trim() || 'https://YOUR_PUBLISHED_APP_URL/?embed=sites';
  const safeHeight = Math.max(520, Math.min(2400, Number(heightPx) || 900));

  return `<!-- 貼入 Google Sites：插入 ➔ 嵌入 ➔ 內嵌程式碼（需先部署為允許 iframe 之獨立網址，如 Firebase Hosting / 自架 NAS） -->
<div style="width:100%;max-width:100%;margin:0 auto;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;background:#f8fafc;">
  <iframe
    src="${safeUrl}"
    title="${title}"
    style="width:100%;height:${safeHeight}px;border:0;display:block;"
    loading="lazy"
    allow="clipboard-write; clipboard-read"
    referrerpolicy="strict-origin-when-cross-origin"
  ></iframe>
</div>`;
}

/**
 * 產生 Google Sites「獨立系統啟動卡片」HTML 代碼。
 * 當系統網址仍在 AI Studio 託管網域 (ais-dev / ais-pre) 時，因 Google 安全策略禁止 iframe 嵌入 (會顯示 aistudio.google.com 拒絕連線)，
 * 使用獨立按鈕開啟分頁即可 100% 正常開啟網頁版並順暢執行 Google 登入與同步。
 */
export function generateGoogleSitesLauncherCardCode(
  launchUrl: string,
  title: string = '臺北市政府消防局救災救護指揮中心電信股｜政府採購與預算核銷管理系統'
): string {
  const safeUrl = (launchUrl.trim() || 'https://YOUR_PUBLISHED_APP_URL').replace(/[?&]embed=sites/g, '');
  return `<!-- 貼入 Google Sites：插入 ➔ 嵌入 ➔ 內嵌程式碼（系統啟動入口卡片，免受 iframe 拒絕連線限制） -->
<div style="font-family:'Noto Sans TC','Microsoft JhengHei',sans-serif;background:linear-gradient(135deg,#0f172a 0%,#1e1b4b 100%);color:#fff;border-radius:16px;padding:24px 28px;border:1px solid #334155;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:16px;">
  <div style="min-width:220px;flex:1;">
    <div style="font-size:12px;color:#93c5fd;font-weight:700;letter-spacing:0.5px;">臺北市政府消防局 ‧ 救災救護指揮中心電信股</div>
    <div style="font-size:18px;font-weight:800;margin-top:4px;">${title}</div>
    <div style="font-size:12px;color:#cbd5e1;margin-top:6px;">支援 5 大採購階段看板、22 節點法定檢核、預算核銷三層連動及 Cloud Firestore 即時同步（請於瀏覽器以獲授權之 Google 帳號登入）</div>
  </div>
  <a
    href="${safeUrl}"
    target="_blank"
    rel="noopener noreferrer"
    style="display:inline-flex;align-items:center;gap:8px;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:12px;box-shadow:0 4px 12px rgba(79,70,229,0.35);white-space:nowrap;"
  >開啟採購與預算管理系統 ↗</a>
</div>`;
}

/**
 * 產生可作為 Google Sites 內嵌 Web App 的 Google Apps Script 後端程式 (Code.gs)。
 * 透過 XFrameOptionsMode.ALLOWALL 允許嵌入 Google Sites，並直接讀取 4 工作表 Google Sheet 總控庫。
 */
export function generateGasWebAppCode(spreadsheetId: string = ''): string {
  const safeSheetId = spreadsheetId.trim() || 'YOUR_SPREADSHEET_ID_HERE';

  return `/**
 * Google Sites 專屬內嵌儀表板 Web App 後端 (Code.gs)
 * 機關單位：臺北市政府消防局救災救護指揮中心 電信股
 * 功能：讀取「採購與預算四表總控 Google Sheet」並提供允許嵌入 Google Sites 的 Web App
 */

const SHEET_ID = '${safeSheetId}';

function doGet() {
  return HtmlService.createTemplateFromFile('SitesPanel')
    .evaluate()
    .setTitle('臺北市消防局電信股｜採購預算與核銷總控')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * 供前端 SitesPanel.html 呼叫：一次讀取採購主檔、預算總表與分期核銷明細
 */
function getDashboardSnapshot() {
  if (!SHEET_ID || SHEET_ID === 'YOUR_SPREADSHEET_ID_HERE') {
    throw new Error('請先於 Code.gs 填入總控 Google Sheet ID');
  }

  const ss = SpreadsheetApp.openById(SHEET_ID);
  const readSheet = (name) => {
    const sh = ss.getSheetByName(name);
    if (!sh) return [];
    const values = sh.getDataRange().getDisplayValues();
    if (values.length <= 1) return [];
    const headers = values[0];
    return values.slice(1).map((row) => {
      const obj = {};
      headers.forEach((h, idx) => {
        obj[h] = row[idx] || '';
      });
      return obj;
    });
  };

  return {
    updatedAt: Utilities.formatDate(new Date(), 'GMT+8', 'yyyy/MM/dd HH:mm'),
    sheetUrl: ss.getUrl(),
    cases: readSheet('Case_Master'),
    budgets: readSheet('Budget_Master'),
    payments: readSheet('Payment_Reimbursement')
  };
}
`;
}

/**
 * 產生搭配 Code.gs 使用的 Google Apps Script 前端網頁模板 (SitesPanel.html)。
 */
export function generateGasWebAppHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    * { box-sizing: border-box; font-family: "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif; }
    body { margin: 0; padding: 16px; background: #f8fafc; color: #0f172a; font-size: 13px; }
    .header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 14px 18px; margin-bottom: 14px; }
    .title { font-size: 16px; font-weight: 800; color: #0f172a; }
    .sub { font-size: 12px; color: #64748b; margin-top: 2px; }
    .btn { display: inline-flex; align-items: center; gap: 6px; padding: 8px 14px; border-radius: 10px; border: 1px solid #cbd5e1; background: #ffffff; color: #1e293b; font-weight: 700; font-size: 12px; text-decoration: none; cursor: pointer; }
    .btn-primary { background: #4f46e5; border-color: #4f46e5; color: #ffffff; }
    .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-bottom: 14px; }
    .card { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 14px; }
    .kpi-label { font-size: 11px; color: #64748b; font-weight: 600; }
    .kpi-val { font-size: 20px; font-weight: 800; margin-top: 4px; font-variant-numeric: tabular-nums; }
    .section-title { font-size: 14px; font-weight: 800; margin: 0 0 10px; color: #0f172a; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { padding: 8px 10px; border-bottom: 1px solid #e2e8f0; text-align: left; }
    th { background: #f8fafc; color: #475569; font-weight: 700; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 6px; font-size: 11px; font-weight: 700; background: #eef2ff; color: #4338ca; }
    .loading { padding: 36px; text-align: center; color: #64748b; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div class="title">臺北市政府消防局指揮中心電信股｜採購預算與核銷即時看板</div>
      <div class="sub" id="meta">正在連線 Google Sheet 總控庫...</div>
    </div>
    <div style="display:flex;gap:8px;">
      <button class="btn" onclick="loadData()">重新整理</button>
      <a class="btn btn-primary" id="sheetLink" href="#" target="_blank" rel="noopener noreferrer" style="display:none;">開啟 Google Sheet 原檔</a>
    </div>
  </div>

  <div id="content" class="loading">資料讀取中，請稍候...</div>

  <script>
    function loadData() {
      document.getElementById('content').innerHTML = '<div class="loading">正在同步 Google Sheet 最新數據...</div>';
      google.script.run
        .withSuccessHandler(render)
        .withFailureHandler(function(err) {
          document.getElementById('content').innerHTML =
            '<div class="card" style="color:#be123c;font-weight:700;">讀取失敗：' + (err.message || err) + '</div>';
        })
        .getDashboardSnapshot();
    }

    function render(data) {
      document.getElementById('meta').textContent =
        '資料來源：Google Sheets 四表總控庫 ‧ 最後同步時間：' + data.updatedAt;
      var link = document.getElementById('sheetLink');
      if (data.sheetUrl) {
        link.href = data.sheetUrl;
        link.style.display = 'inline-flex';
      }

      var totalCases = data.cases.length;
      var totalBudgets = data.budgets.length;
      var pendingPay = data.payments.filter(function(p) {
        return (p['狀態'] || '') !== '已核銷撥付';
      }).length;

      var html = '<div class="kpi-grid">' +
        '<div class="card"><div class="kpi-label">列管採購案數</div><div class="kpi-val">' + totalCases + ' 件</div></div>' +
        '<div class="card"><div class="kpi-label">列管預算科目數</div><div class="kpi-val">' + totalBudgets + ' 筆</div></div>' +
        '<div class="card"><div class="kpi-label">待核銷／請款分期</div><div class="kpi-val" style="color:#d97706;">' + pendingPay + ' 期</div></div>' +
      '</div>';

      html += '<div class="card" style="margin-bottom:14px;overflow-x:auto;">' +
        '<div class="section-title">年度預算執行率總表</div>' +
        '<table><thead><tr><th>年度</th><th>科目代碼</th><th>科目名稱</th><th class="num">調整後預算</th><th class="num">實支使用率</th><th class="num">可用餘額</th></tr></thead><tbody>';

      data.budgets.forEach(function(b) {
        html += '<tr>' +
          '<td>' + (b['會計年度'] || '') + '</td>' +
          '<td><span class="badge">' + (b['預算科目代碼'] || '') + '</span></td>' +
          '<td>' + (b['預算科目名稱'] || '') + '</td>' +
          '<td class="num">' + (b['調整後預算'] || '') + '</td>' +
          '<td class="num"><strong>' + (b['實支使用率(%)'] || '') + '</strong></td>' +
          '<td class="num">' + (b['預算可用餘額'] || '') + '</td>' +
        '</tr>';
      });
      html += '</tbody></table></div>';

      html += '<div class="card" style="overflow-x:auto;">' +
        '<div class="section-title">採購案件進度總覽</div>' +
        '<table><thead><tr><th>案號</th><th>採購案名稱</th><th>目前階段</th><th>下一節點</th><th class="num">剩餘天數</th><th class="num">累計核銷率</th></tr></thead><tbody>';

      data.cases.forEach(function(c) {
        html += '<tr>' +
          '<td><span class="badge">' + (c['採購案號'] || '') + '</span></td>' +
          '<td>' + (c['採購案名稱'] || '') + '</td>' +
          '<td>' + (c['目前所在階段'] || '') + '</td>' +
          '<td>' + (c['下一待辦節點'] || '') + '</td>' +
          '<td class="num">' + (c['剩餘天數'] || '') + '</td>' +
          '<td class="num"><strong>' + (c['累計核銷率(%)'] || '') + '</strong></td>' +
        '</tr>';
      });
      html += '</tbody></table></div>';

      document.getElementById('content').innerHTML = html;
    }

    loadData();
  </script>
</body>
</html>`;
}

/**
 * 序列化完整系統資料為本機 JSON 備份字串（供 Google Sites 嵌入端與單機版互換資料）。
 */
export function createBackupJsonString(cases: ProcurementCase[], budgets: BudgetItem[]): string {
  return JSON.stringify(
    {
      app: 'taipei-fire-tele-procurement-budget',
      version: '2.0',
      exportedAt: new Date().toISOString(),
      cases,
      budgets
    },
    null,
    2
  );
}

/**
 * 解析匯入的 JSON 備份檔內容。
 */
export function parseBackupJsonString(rawText: string): {
  cases: ProcurementCase[];
  budgets: BudgetItem[];
} {
  const parsed = JSON.parse(rawText);
  if (!parsed || !Array.isArray(parsed.cases) || !Array.isArray(parsed.budgets)) {
    throw new Error('JSON 備份檔格式無效：必須包含 cases 與 budgets 陣列。');
  }
  return {
    cases: parsed.cases,
    budgets: parsed.budgets
  };
}

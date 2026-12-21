/**
 * @file src/services/googleSheetsService.ts
 * @description Google Sheets API v4 雙向整合總控庫寫入服務。
 * 建立「視覺化儀表板 → 採購 → 預算 → 核銷 → 異動歷程」六工作表總控進度試算表：
 * 1. Visual_Dashboard（公式即時彙總與原生視覺化圖表：階段分佈、類別結構、經常/資本門執行對比）
 * 2. Case_Master（採購案件主檔與綁定預算科目）
 * 3. Case_Timeline（22 個法定關鍵節點時程細節）
 * 4. Budget_Master（各年度預算額度、去年度對照、動支率與實支使用率）
 * 5. Payment_Reimbursement（履約定期分期計價與15日撥付控管明細）
 * 6. Case_History（採購案件刪除與異動稽核歷程）
 */
import {
  BudgetItem,
  CaseHistoryEntry,
  ProcurementCase,
  ProcurementCategory,
  StageId
} from '../types/procurement';
import { computeBudgetSummary, computeCaseReimbursementStats } from './budgetDefaults';
import {
  extractFiscalYearFromCaseNumber,
  generateDefaultNodes,
  recalculateCase,
  STAGES
} from './procurementDefaults';
import { normalizeEmail } from './permissions';
import {
  collectDeletedBudgetTombstoneKeys,
  collectDeletedCaseTombstoneKeys,
  isBudgetTombstoned
} from './deletionTombstones';
import { assertListShrinkAllowed } from './syncGuards';
import {
  normalizeRecoveryDateOnly,
  recoveryBaseDateMemoNote,
  resolveRecoveryBaseDate
} from './recoveryBaseDate';
import {
  isDuplicateHistoryEntry,
  mergeCaseHistoryEntries
} from './historyDedupe';

export interface SheetCreationResult {
  spreadsheetId: string;
  spreadsheetUrl: string;
}

export interface SheetSyncResult {
  spreadsheetId: string;
  spreadsheetUrl: string;
  syncedTabs: string[];
  updatedAt: string;
}

export interface SheetCaseMasterRow {
  fiscalYear?: number;
  budgetCode?: string;
  caseNumber: string;
  caseName: string;
  category: ProcurementCategory;
  budgetAmount?: number;
  awardAmount?: number;
  contractorName?: string;
  contractorContact?: string;
  driveRootFolderUrl?: string;
  driveRootFolderId?: string;
  currentStageName?: string;
  tenderMethod?: string;
  awardMethod?: string;
  assignedToName?: string;
  assignedToEmail?: string;
  /** Case_Master「案件建立日期」欄（YYYY-MM-DD）；舊表無此欄時為 undefined */
  createdAt?: string;
}

export interface SheetMasterSnapshot {
  spreadsheetId: string;
  spreadsheetUrl: string;
  caseMasterRows: SheetCaseMasterRow[];
  budgets: BudgetItem[];
  deletedCaseNumbers: Set<string>;
  explicitDeletedCaseNumbers?: Set<string>;
  createdMissingTabs: string[];
}

function buildSheetsApiError(status: number, apiMessage: string): Error {
  const lower = apiMessage.toLowerCase();
  if (
    status === 401 ||
    lower.includes('invalid authentication credentials') ||
    lower.includes('expected oauth 2 access token') ||
    lower.includes('unauthenticated')
  ) {
    return new Error(
      'GOOGLE_AUTH_EXPIRED: Google OAuth 授權憑證已過期或失效（單次登入約維持 1 小時），請重新授權 Google 帳號後再試。'
    );
  }
  if (
    status === 403 &&
    (lower.includes('insufficient authentication scopes') || lower.includes('insufficient'))
  ) {
    return new Error(
      'GOOGLE_SCOPE_MISSING: 目前授權缺少 Google Sheets 試算表權限，請重新登入並勾選全部 Google 授權項目。'
    );
  }
  if (
    status === 403 &&
    (lower.includes('has not been used in project') || lower.includes('is disabled'))
  ) {
    return new Error(
      'Google Cloud 專案尚未啟用 Google Sheets API，請至 Google Cloud Console 啟用 Sheets API 後再試。'
    );
  }
  return new Error(apiMessage);
}

/**
 * 產生 Visual_Dashboard 工作表之動態公式彙總表，即時連動 Case_Master 與 Budget_Master。
 */
export function buildVisualDashboardValues(): (string | number)[][] {
  const stageRows = STAGES.map((st, idx) => {
    const rowNum = 11 + idx;
    return [
      st.name,
      `=COUNTIF(Case_Master!M2:M150, A${rowNum})`,
      `=SUMIF(Case_Master!M2:M150, A${rowNum}, Case_Master!F2:F150)`,
      `=SUMIF(Case_Master!M2:M150, A${rowNum}, Case_Master!H2:H150)`
    ];
  });

  const categories = ['勞務', '財物', '工程'];
  const categoryRows = categories.map((cat, idx) => {
    const rowNum = 18 + idx;
    return [
      cat,
      `=COUNTIF(Case_Master!E2:E150, A${rowNum})`,
      `=SUMIF(Case_Master!E2:E150, A${rowNum}, Case_Master!F2:F150)`,
      `=SUMIF(Case_Master!E2:E150, A${rowNum}, Case_Master!H2:H150)`
    ];
  });

  return [
    ['臺北市政府消防局指揮中心電信股 — 採購與預算動態視覺化儀表板', '', '', '即時連動 Case_Master / Budget_Master'],
    ['核心管控指標', '即時數值 / 金額', '比例 / 狀態', '公式來源說明'],
    ['總採購案件數 (件)', '=COUNTA(Case_Master!C2:C150)', '涵蓋全年度進行中與結案案件', '自動計數 Case_Master!C'],
    ['全股可用預算總額 (NTD)', '=SUM(Budget_Master!H2:H150)', '含核定額與流用調整', '自動加總 Budget_Master!H'],
    ['採購案預算總額 (NTD)', '=SUM(Case_Master!F2:F150)', '=IFERROR(B5/B4, 0)', '案件預算佔可用預算動支比'],
    ['累計決標契約總額 (NTD)', '=SUM(Case_Master!G2:G150)', '=IFERROR(B6/B5, 0)', '決標額佔案件預算比'],
    ['累計實支核銷總額 (NTD)', '=SUM(Case_Master!H2:H150)', '=IFERROR(B7/B4, 0)', '全年度實支執行率'],
    ['平均案件流程進度 (%)', '=IFERROR(AVERAGE(Case_Master!Q2:Q150), 0)', '22 節點整體完成度', '自動平均 Case_Master!Q'],
    ['', '', '', ''],
    ['採購階段分佈', '案件數(件)', '預算金額(NTD)', '累計核銷(NTD)'],
    ...stageRows,
    ['', '', '', ''],
    ['採購類別分析', '案件數(件)', '預算金額(NTD)', '累計核銷(NTD)'],
    ...categoryRows,
    ['', '', '', ''],
    ['門別預算執行彙總', '可用預算(NTD)', '採購動支(NTD)', '實支核銷(NTD)'],
    ['經常門', '=SUMIF(Budget_Master!D2:D150, A23, Budget_Master!H2:H150)', '=SUMIF(Budget_Master!D2:D150, A23, Budget_Master!K2:K150)', '=SUMIF(Budget_Master!D2:D150, A23, Budget_Master!M2:M150)'],
    ['資本門', '=SUMIF(Budget_Master!D2:D150, A24, Budget_Master!H2:H150)', '=SUMIF(Budget_Master!D2:D150, A24, Budget_Master!K2:K150)', '=SUMIF(Budget_Master!D2:D150, A24, Budget_Master!M2:M150)']
  ];
}

// 2026-12-16：欄位重排，變更明細（note）放前面，一眼看出改了什麼。
// 整表匯出為覆寫寫入，新順序直接生效；刪除歷程 append 前會先重寫表頭。
const CASE_HISTORY_HEADERS = [
  '異動時間',
  '採購案號',
  '採購名稱',
  '作業類型',
  '變更明細',
  '操作人員',
  '所在階段',
  '預算科目代碼',
  '會計年度',
  '採購類別',
  '預算金額(NTD)',
  '決標金額(NTD)',
  '已核銷金額(NTD)',
  '得標廠商',
  'Google Drive 清理狀態'
];

function asSheetPlainText(value?: string): string {
  const clean = String(value ?? '').trim();
  if (!clean) return '';
  return clean.startsWith("'") ? clean : `'${clean}`;
}

/**
 * 將 Google Sheets USER_ENTERED 可能誤判為日期格式的民國案號（如 `0116-08-01`、`0116/08/01`、`116/8/1`）
 * 還原為標準純文字案號格式（`116-08-01`），並清除多餘的前導單引號與全形連字號。
 */
export function normalizeSheetCaseNumberText(raw: unknown): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/^'+/, '')
    .replace(/[－—–]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';

  const dateLike = cleaned.match(/^0?(\d{2,3})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (dateLike) {
    const yr = Number(dateLike[1]);
    const mm = Number(dateLike[2]);
    const dd = Number(dateLike[3]);
    if (yr >= 90 && yr <= 250 && mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      return `${yr}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
  }

  return cleaned;
}

function formatCaseHistoryRow(entry: CaseHistoryEntry): (string | number)[] {
  const actionLabel =
    entry.action === 'deleted' ? '刪除採購案' : entry.action === 'created' ? '新增採購案' : '異動採購案';
  const rawBudgetCode = entry.budgetCode || '未綁定';
  return [
    entry.rocDateTime,
    asSheetPlainText(entry.caseNumber),
    entry.caseName,
    actionLabel,
    entry.note || actionLabel,
    entry.operatorEmail || '本機承辦人',
    entry.lastStageName,
    rawBudgetCode === '未綁定' ? '未綁定' : asSheetPlainText(rawBudgetCode),
    entry.fiscalYear || 115,
    entry.category,
    entry.budgetAmount,
    entry.awardAmount ?? '未決標',
    entry.reimbursedAmount,
    entry.contractorName || '未確定',
    entry.driveCleanupStatus
  ];
}

/**
 * 從 Google Sheets 網址擷取 spreadsheetId
 */
export function extractSpreadsheetIdFromUrl(url?: string): string | null {
  if (!url) return null;
  const match = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return match ? match[1] : null;
}

export const CASE_MASTER_HEADERS = [
  '會計年度',
  '歸屬預算科目代碼',
  '採購案號',
  '採購名稱',
  '採購類別',
  '預算金額(NTD)',
  '決標金額(NTD)',
  '累計已核銷金額(NTD)',
  '核銷執行率(%)',
  '得標廠商',
  '廠商聯絡方式',
  '案件資料夾連結',
  '目前階段',
  '下一個截止節點',
  '預計截止日',
  '距離天數',
  '流程完成度(%)',
  '招標/決標方式',
  '跨年度/母案來源',
  '後續擴充(22-1-7)與期程',
  '承辦人員',
  '承辦人Email',
  '案件建立日期'
];

export const CASE_TIMELINE_HEADERS = [
  '關聯案號',
  '採購名稱',
  '流程階段代碼',
  '流程節點名稱',
  '所屬階段',
  '是否啟用',
  '法定/預定期限',
  '實際完成日',
  '警示提前天數',
  '進度狀態',
  '法定依據',
  '階段說明',
  '雲端目錄'
];

export const BUDGET_MASTER_HEADERS = [
  '會計年度',
  '預算科目代碼',
  '預算項目名稱',
  '門別',
  '用途別科目',
  '法定核定額(NTD)',
  '流用調整(NTD)',
  '可用預算總額(NTD)',
  '去年核定額(NTD)',
  '去年實支額(NTD)',
  '採購動支佔用(NTD)',
  '發包標餘款(NTD)',
  '實支核銷總額(NTD)',
  '尚可新動支餘額(NTD)',
  '發包動支率(%)',
  '預算實支使用率(%)',
  '關聯採購案數',
  '備註說明'
];

export const PAYMENT_REIMBURSEMENT_HEADERS = [
  '會計年度',
  '採購案號',
  '採購名稱',
  '歸屬預算代碼',
  '付款週期',
  '期別序號',
  '期別說明',
  '預定查驗日',
  '契約應付(NTD)',
  '憑證送達日',
  '15日法定付款限',
  '核銷撥付日',
  '實支核銷(NTD)',
  '傳票/憑證字號',
  '核銷狀態'
];

const REQUIRED_PROCUREMENT_TABS: Array<{
  title: string;
  rowCount: number;
  columnCount: number;
  frozenRowCount?: number;
}> = [
  { title: 'Visual_Dashboard', rowCount: 60, columnCount: 22 },
  { title: 'Case_Master', rowCount: 150, columnCount: 23, frozenRowCount: 1 },
  { title: 'Case_Timeline', rowCount: 500, columnCount: 15, frozenRowCount: 1 },
  { title: 'Budget_Master', rowCount: 150, columnCount: 18, frozenRowCount: 1 },
  { title: 'Payment_Reimbursement', rowCount: 500, columnCount: 15, frozenRowCount: 1 },
  { title: 'Case_History', rowCount: 300, columnCount: 15, frozenRowCount: 1 }
];

export function buildCaseMasterSheetValues(
  cases: ProcurementCase[],
  budgets: BudgetItem[] = []
): (string | number)[][] {
  const masterRows = cases.map((c) => {
    const linkedBudget = budgets.find((b) => b.id === c.budgetItemId);
    const billingStats = computeCaseReimbursementStats(c);
    const sourceLabel = c.isCarryover
      ? `跨年度轉入(原${c.sourceFiscalYear || ''}年${c.parentCaseNumber ? ` / ${c.parentCaseNumber}` : ''})`
      : c.parentCaseNumber
        ? `衍生自母案 ${c.parentCaseNumber}`
        : '本年度新案';
    const followOnStatusMap: Record<string, string> = {
      planned: '保留擴充規劃中',
      in_progress: '後續擴充履約中',
      completed: '後續擴充已結案',
      waived: '不予擴充'
    };
    const followOnLabel = c.followOnExpansion?.enabled
      ? `${followOnStatusMap[c.followOnExpansion.status] || '已規劃'}${
          c.followOnExpansion.expansionAmount
            ? ` / NT$${c.followOnExpansion.expansionAmount.toLocaleString()}`
            : ''
        }${
          c.followOnExpansion.expansionPeriodStart || c.followOnExpansion.expansionPeriodEnd
            ? ` (${c.followOnExpansion.expansionPeriodStart || ''}~${c.followOnExpansion.expansionPeriodEnd || ''})`
            : ''
        }`
      : '無';
    const resolvedBudgetCode = linkedBudget?.budgetCode || c.budgetCode || '未綁定';
    return [
      c.fiscalYear || 116,
      resolvedBudgetCode === '未綁定' ? '未綁定' : asSheetPlainText(resolvedBudgetCode),
      asSheetPlainText(c.caseNumber),
      c.caseName,
      c.category,
      c.budgetAmount,
      c.awardAmount || '待決標',
      billingStats.totalReimbursed,
      `${billingStats.reimbursementRate}%`,
      c.contractorName || '未確定',
      c.contractorContact || '',
      c.driveRootFolderUrl || '',
      c.currentStageName,
      c.nextDeadlineNode || '',
      c.nextDeadlineDate || '',
      c.daysRemaining !== undefined ? c.daysRemaining : '',
      `${c.progressPercentage}%`,
      `${c.tenderMethod} / ${c.awardMethod}`,
      sourceLabel,
      followOnLabel,
      c.assignedToName || c.createdByName || '',
      c.assignedToEmail || c.createdByEmail || '',
      // 還原路徑節點基準日來源：匯出建立日，補回時不必用登入當天推估
      normalizeRecoveryDateOnly(c.createdAt) || ''
    ];
  });
  return [CASE_MASTER_HEADERS, ...masterRows];
}

export function buildCaseTimelineSheetValues(cases: ProcurementCase[]): (string | number)[][] {
  const timelineRows: (string | number)[][] = [];
  cases.forEach((c) => {
    (c.nodes || []).forEach((n) => {
      timelineRows.push([
        asSheetPlainText(c.caseNumber),
        c.caseName,
        n.code,
        n.name,
        n.stageName,
        n.isEnabled ? '是' : '否(略過)',
        n.targetDate,
        n.actualDate || '',
        n.alertDaysAhead,
        n.status === 'completed'
          ? '已完成'
          : n.status === 'skipped'
          ? '已略過'
          : n.status === 'overdue'
          ? '已逾期'
          : n.status === 'upcoming'
          ? '即將到期'
          : '進行中',
        n.legalReference,
        n.description,
        n.driveSubfolderName || ''
      ]);
    });
  });
  return [CASE_TIMELINE_HEADERS, ...timelineRows];
}

export function buildBudgetMasterSheetValues(
  budgets: BudgetItem[] = [],
  cases: ProcurementCase[] = []
): (string | number)[][] {
  const budgetRows = budgets.map((b) => {
    const s = computeBudgetSummary(b, cases);
    return [
      b.fiscalYear,
      asSheetPlainText(b.budgetCode),
      b.subjectName,
      b.accountType,
      b.budgetSource,
      b.approvedAmount,
      b.adjustedAmount,
      s.totalBudget,
      b.lastYearApproved || 0,
      b.lastYearExecuted || 0,
      s.committedAmount,
      s.contractSavings,
      s.reimbursedAmount,
      s.remainingAvailable,
      `${s.commitRate}%`,
      `${s.executionRate}%`,
      s.linkedCases.length,
      b.notes || ''
    ];
  });
  return [BUDGET_MASTER_HEADERS, ...budgetRows];
}

export function buildPaymentReimbursementSheetValues(
  cases: ProcurementCase[],
  budgets: BudgetItem[] = []
): (string | number)[][] {
  const paymentRows: (string | number)[][] = [];
  cases.forEach((c) => {
    const linkedBudget = budgets.find((b) => b.id === c.budgetItemId);
    (c.installments || []).forEach((inst) => {
      const payBudgetCode = linkedBudget?.budgetCode || c.budgetCode || '未綁定';
      paymentRows.push([
        c.fiscalYear || 116,
        asSheetPlainText(c.caseNumber),
        c.caseName,
        payBudgetCode === '未綁定' ? '未綁定' : asSheetPlainText(payBudgetCode),
        c.paymentFrequency || 'once',
        inst.periodIndex,
        inst.periodLabel,
        inst.dueDate,
        inst.plannedAmount,
        inst.invoiceReceivedDate || '',
        inst.statutoryPayDeadline || '',
        inst.reimbursedDate || '',
        inst.reimbursedAmount,
        inst.voucherNo || '',
        inst.status === 'paid'
          ? '已核銷撥付'
          : inst.status === 'reimbursing'
          ? '審核撥付中'
          : inst.status === 'pending_review'
          ? '待查驗請款'
          : '尚未到期'
      ]);
    });
  });
  return [PAYMENT_REIMBURSEMENT_HEADERS, ...paymentRows];
}

export function buildCaseHistorySheetValues(
  caseHistory: CaseHistoryEntry[] = [],
  existingSheetValues: any[][] = []
): (string | number)[][] {
  // B-09 follow-up：完整匯出不能只相信匯出端本機 history。
  // 承辦權限或 stale 分頁可能讓本機清單不完整，Sheet 舊重複列
  // 若不先讀回來合併，就會被原樣保留或在覆寫時把歷程洗掉。
  // incoming 優先、既有 Sheet 列補齊，再全量語意去重；
  // 移除的是較新的重複列，不會讓 Telegram 重推舊事件。
  const existingEntries = parseCaseHistorySheetRows(existingSheetValues);
  const merged = mergeCaseHistoryEntries(caseHistory, existingEntries);
  return [CASE_HISTORY_HEADERS, ...merged.map(formatCaseHistoryRow)];
}

/** 將 Sheet Case_History 列還原為歷程條目（供直接 append 前去重比對）。 */
function parseCaseHistorySheetRows(values: any[][]): CaseHistoryEntry[] {
  if (!values || values.length === 0) return [];
  const header = (values[0] || []).map((v) => String(v ?? '').trim());
  const isCurrentLayout = header[0] === '異動時間' && header[1] === '採購案號';
  const start = isCurrentLayout || header.includes('異動時間') ? 1 : 0;
  const entries: CaseHistoryEntry[] = [];
  for (let i = start; i < values.length; i++) {
    const row = values[i] || [];
    if (!isCurrentLayout) continue;
    const actionLabel = String(row[3] ?? '').trim();
    const rocDateTime = String(row[0] ?? '').trim();
    if (!rocDateTime || !actionLabel) continue;
    const awardRaw = row[11];
    entries.push({
      id: `sheet-history-${i}`,
      timestamp: '',
      rocDateTime,
      action: actionLabel.includes('刪除')
        ? 'deleted'
        : actionLabel.includes('新增')
          ? 'created'
          : 'updated',
      fiscalYear: Number(row[8]) || 116,
      budgetCode: String(row[7] ?? '').trim().replace(/^'+/, ''),
      caseNumber: String(row[1] ?? '').trim().replace(/^'+/, ''),
      caseName: String(row[2] ?? '').trim(),
      category: String(row[9] ?? '').trim(),
      budgetAmount: Number(row[10]) || 0,
      awardAmount:
        awardRaw === undefined || awardRaw === null || String(awardRaw).includes('決標')
          ? undefined
          : Number(awardRaw) || 0,
      reimbursedAmount: Number(row[12]) || 0,
      lastStageName: String(row[6] ?? '').trim(),
      contractorName: String(row[13] ?? '').trim() || undefined,
      driveCleanupStatus: String(row[14] ?? '').trim(),
      operatorEmail: String(row[5] ?? '').trim() || undefined,
      note: String(row[4] ?? '').trim()
    });
  }
  return entries;
}

/**
 * 在使用者的 Google Drive 中建立完整 6 工作表（含 Visual_Dashboard 動態圖表）採購、預算與歷程總控試算表
 */
export async function createProcurementSpreadsheet(
  cases: ProcurementCase[],
  accessToken: string,
  parentFolderId?: string,
  budgets: BudgetItem[] = [],
  caseHistory: CaseHistoryEntry[] = []
): Promise<SheetCreationResult> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  const title = `📊 消防局電信股_採購預算核銷總控庫`;

  // 1. 建立試算表與 6 個標準工作表頁籤（Visual_Dashboard 置於首頁）
  const createRes = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      properties: { title },
      sheets: [
        {
          properties: {
            sheetId: 5,
            index: 0,
            title: 'Visual_Dashboard',
            gridProperties: { rowCount: 60, columnCount: 22 }
          }
        },
        {
          properties: {
            sheetId: 0,
            index: 1,
            title: 'Case_Master',
            gridProperties: { rowCount: 150, columnCount: 23, frozenRowCount: 1 }
          }
        },
        {
          properties: {
            sheetId: 1,
            index: 2,
            title: 'Case_Timeline',
            gridProperties: { rowCount: 500, columnCount: 15, frozenRowCount: 1 }
          }
        },
        {
          properties: {
            sheetId: 2,
            index: 3,
            title: 'Budget_Master',
            gridProperties: { rowCount: 150, columnCount: 18, frozenRowCount: 1 }
          }
        },
        {
          properties: {
            sheetId: 3,
            index: 4,
            title: 'Payment_Reimbursement',
            gridProperties: { rowCount: 500, columnCount: 15, frozenRowCount: 1 }
          }
        },
        {
          properties: {
            sheetId: 4,
            index: 5,
            title: 'Case_History',
            gridProperties: { rowCount: 300, columnCount: 15, frozenRowCount: 1 }
          }
        }
      ]
    })
  });

  if (!createRes.ok) {
    const err = await createRes.json().catch(() => ({}));
    throw buildSheetsApiError(
      createRes.status,
      err.error?.message || createRes.statusText || 'Sheets API 呼叫失敗'
    );
  }

  const sheetData = await createRes.json();
  const spreadsheetId = sheetData.spreadsheetId;
  const spreadsheetUrl = sheetData.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

  // 2. 準備六工作表資料並批次寫入
  const visualDashboardRows = buildVisualDashboardValues();
  const updateRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchUpdate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data: [
          {
            range: 'Visual_Dashboard!A1:D24',
            values: visualDashboardRows
          },
          {
            range: 'Case_Master!A1:W',
            values: buildCaseMasterSheetValues(cases, budgets)
          },
          {
            range: 'Case_Timeline!A1:M',
            values: buildCaseTimelineSheetValues(cases)
          },
          {
            range: 'Budget_Master!A1:R',
            values: buildBudgetMasterSheetValues(budgets, cases)
          },
          {
            range: 'Payment_Reimbursement!A1:O',
            values: buildPaymentReimbursementSheetValues(cases, budgets)
          },
          {
            range: 'Case_History!A1:O',
            values: buildCaseHistorySheetValues(caseHistory)
          }
        ]
      })
    }
  );

  if (!updateRes.ok) {
    console.warn('寫入表格資料出現非致命錯誤，但試算表已建立');
  }

  // 7-B. 為 Visual_Dashboard 加上原生動態視覺化圖表與排版格式（非致命）
  try {
    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          requests: [
            {
              updateDimensionProperties: {
                range: { sheetId: 5, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 },
                properties: { pixelSize: 230 },
                fields: 'pixelSize'
              }
            },
            {
              updateDimensionProperties: {
                range: { sheetId: 5, dimension: 'COLUMNS', startIndex: 1, endIndex: 4 },
                properties: { pixelSize: 155 },
                fields: 'pixelSize'
              }
            },
            {
              repeatCell: {
                range: { sheetId: 5, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 4 },
                cell: {
                  userEnteredFormat: {
                    backgroundColor: { red: 0.11, green: 0.16, blue: 0.29 },
                    textFormat: { bold: true, fontSize: 12, foregroundColor: { red: 1, green: 1, blue: 1 } }
                  }
                },
                fields: 'userEnteredFormat(backgroundColor,textFormat)'
              }
            },
            {
              repeatCell: {
                range: { sheetId: 5, startRowIndex: 4, endRowIndex: 7, startColumnIndex: 2, endColumnIndex: 3 },
                cell: {
                  userEnteredFormat: { numberFormat: { type: 'PERCENT', pattern: '0.0%' } }
                },
                fields: 'userEnteredFormat.numberFormat'
              }
            },
            {
              addChart: {
                chart: {
                  spec: {
                    title: '五大採購階段 預算 vs 累計核銷 (NTD)',
                    basicChart: {
                      chartType: 'COLUMN',
                      legendPosition: 'BOTTOM_LEGEND',
                      headerCount: 1,
                      domains: [
                        {
                          domain: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 9, endRowIndex: 15, startColumnIndex: 0, endColumnIndex: 1 }]
                            }
                          }
                        }
                      ],
                      series: [
                        {
                          series: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 9, endRowIndex: 15, startColumnIndex: 2, endColumnIndex: 3 }]
                            }
                          },
                          targetAxis: 'LEFT_AXIS'
                        },
                        {
                          series: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 9, endRowIndex: 15, startColumnIndex: 3, endColumnIndex: 4 }]
                            }
                          },
                          targetAxis: 'LEFT_AXIS'
                        }
                      ]
                    }
                  },
                  position: {
                    overlayPosition: {
                      anchorCell: { sheetId: 5, rowIndex: 1, columnIndex: 5 },
                      widthPixels: 540,
                      heightPixels: 310
                    }
                  }
                }
              }
            },
            {
              addChart: {
                chart: {
                  spec: {
                    title: '採購類別預算結構佔比',
                    pieChart: {
                      legendPosition: 'RIGHT_LEGEND',
                      pieHole: 0.45,
                      domain: {
                        sourceRange: {
                          sources: [{ sheetId: 5, startRowIndex: 16, endRowIndex: 20, startColumnIndex: 0, endColumnIndex: 1 }]
                        }
                      },
                      series: {
                        sourceRange: {
                          sources: [{ sheetId: 5, startRowIndex: 16, endRowIndex: 20, startColumnIndex: 2, endColumnIndex: 3 }]
                        }
                      }
                    }
                  },
                  position: {
                    overlayPosition: {
                      anchorCell: { sheetId: 5, rowIndex: 1, columnIndex: 12 },
                      widthPixels: 420,
                      heightPixels: 310
                    }
                  }
                }
              }
            },
            {
              addChart: {
                chart: {
                  spec: {
                    title: '經常門 vs 資本門 預算執行對比 (NTD)',
                    basicChart: {
                      chartType: 'COLUMN',
                      legendPosition: 'BOTTOM_LEGEND',
                      headerCount: 1,
                      domains: [
                        {
                          domain: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 21, endRowIndex: 24, startColumnIndex: 0, endColumnIndex: 1 }]
                            }
                          }
                        }
                      ],
                      series: [
                        {
                          series: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 21, endRowIndex: 24, startColumnIndex: 1, endColumnIndex: 2 }]
                            }
                          },
                          targetAxis: 'LEFT_AXIS'
                        },
                        {
                          series: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 21, endRowIndex: 24, startColumnIndex: 2, endColumnIndex: 3 }]
                            }
                          },
                          targetAxis: 'LEFT_AXIS'
                        },
                        {
                          series: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 21, endRowIndex: 24, startColumnIndex: 3, endColumnIndex: 4 }]
                            }
                          },
                          targetAxis: 'LEFT_AXIS'
                        }
                      ]
                    }
                  },
                  position: {
                    overlayPosition: {
                      anchorCell: { sheetId: 5, rowIndex: 18, columnIndex: 5 },
                      widthPixels: 540,
                      heightPixels: 300
                    }
                  }
                }
              }
            },
            {
              addChart: {
                chart: {
                  spec: {
                    title: '五大採購階段案件件數統計',
                    basicChart: {
                      chartType: 'BAR',
                      legendPosition: 'NONE',
                      headerCount: 1,
                      domains: [
                        {
                          domain: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 9, endRowIndex: 15, startColumnIndex: 0, endColumnIndex: 1 }]
                            }
                          }
                        }
                      ],
                      series: [
                        {
                          series: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 9, endRowIndex: 15, startColumnIndex: 1, endColumnIndex: 2 }]
                            }
                          },
                          targetAxis: 'BOTTOM_AXIS'
                        }
                      ]
                    }
                  },
                  position: {
                    overlayPosition: {
                      anchorCell: { sheetId: 5, rowIndex: 18, columnIndex: 12 },
                      widthPixels: 420,
                      heightPixels: 300
                    }
                  }
                }
              }
            }
          ]
        })
      }
    );
  } catch (e) {
    console.warn('建立 Visual_Dashboard 原生圖表時發生非致命錯誤:', e);
  }

  // 8. 若有指定父資料夾，查詢目前 parents 並確實搬移試算表至該 Google Drive 資料夾（確保不留於我的雲端硬碟根目錄）
  if (parentFolderId) {
    try {
      let currentParents: string[] = ['root'];
      const metaParentRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}?fields=parents&supportsAllDrives=true`,
        {
          headers: { Authorization: `Bearer ${accessToken}` }
        }
      );
      if (metaParentRes.ok) {
        const metaParentData = await metaParentRes.json();
        if (Array.isArray(metaParentData.parents) && metaParentData.parents.length > 0) {
          currentParents = metaParentData.parents;
        }
      }
      const removeList = currentParents.filter((p) => p && p !== parentFolderId);
      const queryParams = new URLSearchParams({
        addParents: parentFolderId,
        supportsAllDrives: 'true',
        fields: 'id,parents'
      });
      if (removeList.length > 0) {
        queryParams.set('removeParents', removeList.join(','));
      }
      const moveRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}?${queryParams.toString()}`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${accessToken}` }
        }
      );
      if (!moveRes.ok) {
        const err = await moveRes.json().catch(() => ({}));
        console.warn(
          '搬移 Google Sheet 至指定目錄失敗:',
          err.error?.message || moveRes.statusText
        );
      }
    } catch (e) {
      console.warn('搬移 Google Sheet 至指定目錄失敗:', e);
    }
  }

  return {
    spreadsheetId,
    spreadsheetUrl
  };
}

export interface RecordSheetHistoryResult {
  historyAppended: boolean;
  masterUpdated: boolean;
  spreadsheetUrl: string;
}

/**
 * 刪除採購案件時，即時於既有的 Google Sheet 總控試算表留下刪除歷程：
 * 1. 自動檢查試算表是否已存在「Case_History」工作表，若無（例如舊版 4 工作表試算表）則自動新增並建立表頭。
 * 2. 將本次刪除案件完整快照（案號、案名、金額、預算科目、Drive 清理結果、時間與操作人員）追加寫入「Case_History」。
 * 3. 若「Case_Master」中已有該案號資料列，將其階段欄位標註為「已刪除 (日期 見Case_History)」，確保主表與歷程完全一致。
 */
export async function recordCaseDeletionInSheet(
  spreadsheetId: string,
  entry: CaseHistoryEntry,
  accessToken: string
): Promise<RecordSheetHistoryResult> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');
  if (!spreadsheetId) throw new Error('缺少 Google Sheet 試算表識別碼');

  const spreadsheetUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

  // 1. 讀取現有試算表頁籤資訊
  const metaRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties(sheetId,title)`,
    {
      headers: { Authorization: `Bearer ${accessToken}` }
    }
  );

  if (!metaRes.ok) {
    const err = await metaRes.json().catch(() => ({}));
    throw buildSheetsApiError(
      metaRes.status,
      `讀取 Google Sheet 結構失敗: ${err.error?.message || metaRes.statusText}`
    );
  }

  const metaData = await metaRes.json();
  const sheetsList: Array<{ properties?: { title?: string } }> = metaData.sheets || [];
  const hasHistoryTab = sheetsList.some((s) => s.properties?.title === 'Case_History');
  const hasMasterTab = sheetsList.some((s) => s.properties?.title === 'Case_Master');

  // 2. 若舊版試算表尚未有 Case_History 頁籤，自動建立頁籤與表頭
  if (!hasHistoryTab) {
    const addTabRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          requests: [
            {
              addSheet: {
                properties: {
                  title: 'Case_History',
                  gridProperties: { rowCount: 300, columnCount: 15, frozenRowCount: 1 }
                }
              }
            }
          ]
        })
      }
    );

    if (!addTabRes.ok) {
      const err = await addTabRes.json().catch(() => ({}));
      throw new Error(`建立 Case_History 歷程頁籤失敗: ${err.error?.message || addTabRes.statusText}`);
    }

    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/Case_History!A1:O1?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          values: [CASE_HISTORY_HEADERS]
        })
      }
    );
  }

  // 2-B. 既有頁籤表頭可能是舊欄位順序，先重寫表頭再 append，
  // 避免新列欄位與表頭對不齊（舊列於下次整表同步覆寫時一併校正）。
  if (hasHistoryTab) {
    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/Case_History!A1:O1?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          values: [CASE_HISTORY_HEADERS]
        })
      }
    ).catch(() => undefined);
  }

  // 2-C. B-09：直接 append 前先讀既有歷程去重，避免第二分頁／第二帳號
  // 重複刪除同一案時 Sheet 先跳兩列、Telegram 跟著跳兩次。
  // 讀取失敗時維持原行為（照常 append），整表同步匯出仍有去重防線。
  if (hasHistoryTab) {
    try {
      const existingRes = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchGet?ranges=Case_Master!A1:W&ranges=Budget_Master!A1:R&ranges=Case_History!A1:O&majorDimension=ROWS`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (existingRes.ok) {
        const existingData = await existingRes.json();
        const existingEntries = parseCaseHistorySheetRows(existingData.values || []);
        if (isDuplicateHistoryEntry(existingEntries, entry)) {
          return { historyAppended: false, masterUpdated: false, spreadsheetUrl };
        }
      }
    } catch {
      // 非致命：讀不到既有歷程時照常 append，匯出端去重仍會擋下重複列。
    }
  }

  // 3. 追加寫入本筆刪除歷程至 Case_History
  const appendRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/Case_History!A:O:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        values: [formatCaseHistoryRow(entry)]
      })
    }
  );

  if (!appendRes.ok) {
    const err = await appendRes.json().catch(() => ({}));
    throw new Error(`寫入 Case_History 歷程失敗: ${err.error?.message || appendRes.statusText}`);
  }

  // 4. 在 Case_Master 標記該案為已刪除（保留主表稽核可追溯性，避免帳目憑空消失）
  let masterUpdated = false;
  if (hasMasterTab) {
    try {
      const masterRes = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/Case_Master!A2:T300`,
        {
          headers: { Authorization: `Bearer ${accessToken}` }
        }
      );
      if (masterRes.ok) {
        const masterData = await masterRes.json();
        const rows: any[][] = masterData.values || [];
        const dateOnly = entry.rocDateTime.split(' ')[0];

        const targetNumKey = normalizeSheetCaseKey(entry.caseNumber);
        for (let i = 0; i < rows.length; i++) {
          const rowCaseNumKey = normalizeSheetCaseKey(String(rows[i]?.[2] || ''));
          const currentStageCol = String(rows[i]?.[12] || '');
          if (rowCaseNumKey && rowCaseNumKey === targetNumKey && !currentStageCol.startsWith('已刪除')) {
            const rowNumber = i + 2;
            const patchRes = await fetch(
              `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/Case_Master!M${rowNumber}:N${rowNumber}?valueInputOption=USER_ENTERED`,
              {
                method: 'PUT',
                headers: {
                  Authorization: `Bearer ${accessToken}`,
                  'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                  values: [[`已刪除 (${dateOnly} 已留存歷程)`, '已移至 Case_History']]
                })
              }
            );
            if (patchRes.ok) {
              masterUpdated = true;
            }
          }
        }
      }
    } catch (e) {
      console.warn('標記 Case_Master 刪除狀態時發生非致命錯誤:', e);
    }
  }

  return {
    historyAppended: true,
    masterUpdated,
    spreadsheetUrl
  };
}

export async function ensureRequiredProcurementTabs(
  spreadsheetId: string,
  accessToken: string,
  options?: { seedHeadersOnNewTabs?: boolean }
): Promise<{ existingTitles: Set<string>; createdTabs: string[] }> {
  const encodedId = encodeURIComponent(spreadsheetId);
  const metaRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodedId}?fields=sheets.properties(sheetId,title)`,
    {
      headers: { Authorization: `Bearer ${accessToken}` }
    }
  );
  if (!metaRes.ok) {
    const err = await metaRes.json().catch(() => ({}));
    throw buildSheetsApiError(
      metaRes.status,
      `讀取總控試算表結構失敗: ${err.error?.message || metaRes.statusText}`
    );
  }

  const metaData = await metaRes.json();
  const existingTitles = new Set<string>(
    (metaData.sheets || [])
      .map((s: { properties?: { title?: string } }) => s.properties?.title || '')
      .filter(Boolean)
  );

  const missingTabs = REQUIRED_PROCUREMENT_TABS.filter((t) => !existingTitles.has(t.title));
  const createdTabs: string[] = [];
  if (missingTabs.length > 0) {
    const addRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodedId}:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          requests: missingTabs.map((tab) => ({
            addSheet: {
              properties: {
                title: tab.title,
                gridProperties: {
                  rowCount: tab.rowCount,
                  columnCount: tab.columnCount,
                  ...(tab.frozenRowCount ? { frozenRowCount: tab.frozenRowCount } : {})
                }
              }
            }
          }))
        })
      }
    );
    if (!addRes.ok) {
      const err = await addRes.json().catch(() => ({}));
      throw buildSheetsApiError(
        addRes.status,
        `補建 Google Sheet 分頁失敗: ${err.error?.message || addRes.statusText}`
      );
    }
    missingTabs.forEach((t) => {
      existingTitles.add(t.title);
      createdTabs.push(t.title);
    });

    if (options?.seedHeadersOnNewTabs) {
      const headerBatchData: Array<{ range: string; values: (string | number)[][] }> = [];
      if (createdTabs.includes('Case_Master')) {
        headerBatchData.push({ range: 'Case_Master!A1:W1', values: [CASE_MASTER_HEADERS] });
      }
      if (createdTabs.includes('Case_Timeline')) {
        headerBatchData.push({ range: 'Case_Timeline!A1:M1', values: [CASE_TIMELINE_HEADERS] });
      }
      if (createdTabs.includes('Budget_Master')) {
        headerBatchData.push({ range: 'Budget_Master!A1:R1', values: [BUDGET_MASTER_HEADERS] });
      }
      if (createdTabs.includes('Payment_Reimbursement')) {
        headerBatchData.push({
          range: 'Payment_Reimbursement!A1:O1',
          values: [PAYMENT_REIMBURSEMENT_HEADERS]
        });
      }
      if (createdTabs.includes('Case_History')) {
        headerBatchData.push({ range: 'Case_History!A1:O1', values: [CASE_HISTORY_HEADERS] });
      }
      if (headerBatchData.length > 0) {
        await fetch(
          `https://sheets.googleapis.com/v4/spreadsheets/${encodedId}/values:batchUpdate`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              valueInputOption: 'USER_ENTERED',
              data: headerBatchData
            })
          }
        ).catch(() => {});
      }
    }
  }

  return { existingTitles, createdTabs };
}

function parseNumericCell(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val !== 'string') return undefined;
  const cleaned = val.replace(/[,$\sNT元%]/gi, '').trim();
  if (!cleaned || !/^-?\d+(\.\d+)?$/.test(cleaned)) return undefined;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : undefined;
}

function normalizeSheetCaseKey(val?: string): string {
  return normalizeSheetCaseNumberText(val)
    .replace(/\s+/g, '')
    .toLowerCase();
}

function extractDriveFolderIdFromUrl(url?: string): string | undefined {
  if (!url) return undefined;
  const match = url.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (match) return match[1];
  const paramMatch = url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  return paramMatch ? paramMatch[1] : undefined;
}

function shortCaseHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function makeDeterministicSheetCaseId(caseNumber: string): string {
  const cleanNum = caseNumber
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  const hash = shortCaseHash(normalizeSheetCaseKey(caseNumber) || caseNumber);
  return `case-${cleanNum || 'sheet'}-${hash}`.slice(0, 128);
}

function resolveStageIdFromSheetName(stageName?: string): StageId | undefined {
  const clean = String(stageName || '').trim();
  if (!clean) return undefined;
  const exact = STAGES.find((s) => s.name === clean || s.id === clean);
  if (exact) return exact.id;
  if (clean.includes('準備') || clean.includes('需求') || clean.startsWith('1.')) return 'stage_1_prep';
  if (clean.includes('招標') || clean.startsWith('2.')) return 'stage_2_tender';
  if (clean.includes('評選') || clean.includes('決標') || clean.startsWith('3.')) return 'stage_3_award';
  if (clean.includes('履約') || clean.includes('計價') || clean.startsWith('4.')) return 'stage_4_execution';
  if (clean.includes('驗收') || clean.includes('結案') || clean.startsWith('5.')) return 'stage_5_acceptance';
  return undefined;
}

export function parseCaseMasterSheetRows(values: any[][]): {
  rows: SheetCaseMasterRow[];
  deletedCaseNumbers: Set<string>;
} {
  const rows: SheetCaseMasterRow[] = [];
  const deletedCaseNumbers = new Set<string>();
  const startIdx =
    values.length > 0 &&
    (String(values[0]?.[2] || '').trim() === '採購案號' ||
      String(values[0]?.[0] || '').trim() === '會計年度')
      ? 1
      : 0;

  for (let i = startIdx; i < values.length; i++) {
    const row = values[i];
    if (!Array.isArray(row)) continue;
    const caseNumber = normalizeSheetCaseNumberText(row?.[2]);
    const caseName = String(row?.[3] || '').trim();
    const stageCol = String(row?.[12] || '').trim();
    if (!caseNumber) continue;

    if (stageCol.startsWith('已刪除')) {
      deletedCaseNumbers.add(normalizeSheetCaseKey(caseNumber));
      continue;
    }

    const rawBudgetCode = String(row?.[1] || '').trim().replace(/^'+/, '');
    const budgetCode =
      rawBudgetCode && rawBudgetCode !== '未綁定' && rawBudgetCode !== '-' ? rawBudgetCode : undefined;
    const rawCat = String(row?.[4] || '').trim();
    const category: ProcurementCategory =
      rawCat === '財物' || rawCat === '工程' ? rawCat : '勞務';
    const rawContractor = String(row?.[9] || '').trim();
    const contractorName =
      rawContractor && rawContractor !== '未確定' ? rawContractor : undefined;
    const rawFolderUrl = String(row?.[11] || '').trim();
    const driveRootFolderUrl =
      rawFolderUrl.startsWith('http') ? rawFolderUrl : undefined;
    const driveRootFolderId = extractDriveFolderIdFromUrl(driveRootFolderUrl);

    const methodRaw = String(row?.[17] || '').trim();
    const [tenderPart, awardPart] = methodRaw.split('/').map((s) => s.trim());

    rows.push({
      fiscalYear: parseNumericCell(row?.[0]),
      budgetCode,
      caseNumber,
      caseName: caseName || caseNumber,
      category,
      budgetAmount: parseNumericCell(row?.[5]),
      awardAmount: parseNumericCell(row?.[6]),
      contractorName,
      contractorContact: String(row?.[10] || '').trim() || undefined,
      driveRootFolderUrl,
      driveRootFolderId,
      currentStageName: stageCol || undefined,
      tenderMethod: tenderPart || undefined,
      awardMethod: awardPart || undefined,
      assignedToName: String(row?.[20] || '').trim() || undefined,
      assignedToEmail: normalizeEmail(row?.[21]) || undefined,
      createdAt: normalizeRecoveryDateOnly(String(row?.[22] || '').trim())
    });
  }

  return { rows, deletedCaseNumbers };
}

export function parseBudgetMasterSheetRows(values: any[][]): BudgetItem[] {
  const items: BudgetItem[] = [];
  const startIdx =
    values.length > 0 &&
    (String(values[0]?.[1] || '').trim() === '預算科目代碼' ||
      String(values[0]?.[0] || '').trim() === '會計年度')
      ? 1
      : 0;
  const nowIso = new Date().toISOString();

  for (let i = startIdx; i < values.length; i++) {
    const row = values[i];
    if (!Array.isArray(row)) continue;
    const fiscalYear = parseNumericCell(row?.[0]);
    const budgetCode = String(row?.[1] || '').trim().replace(/^'+/, '');
    const subjectName = String(row?.[2] || '').trim();
    if (!budgetCode || !subjectName) continue;
    const accountType = String(row?.[3] || '').trim() === '資本門' ? '資本門' : '經常門';
    const secondaryCategory = String(row?.[4] || '').trim();
    const approvedAmount = Math.max(0, parseNumericCell(row?.[5]) ?? 0);
    const adjustedAmount = parseNumericCell(row?.[6]) ?? 0;
    const lastYearApproved = parseNumericCell(row?.[8]);
    const lastYearExecuted = parseNumericCell(row?.[9]);
    const notes = String(row?.[17] || '').trim() || undefined;
    const cleanId =
      `budget-${budgetCode}`
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 128) || `budget-${items.length + 1}`;
    items.push({
      id: cleanId,
      fiscalYear: fiscalYear || 116,
      budgetCode,
      subjectName,
      accountType,
      budgetSource: secondaryCategory ? `${secondaryCategory}-${subjectName}` : subjectName,
      secondaryCategory: secondaryCategory || undefined,
      approvedAmount,
      adjustedAmount,
      lastYearApproved,
      lastYearExecuted,
      targetUtilizationRate: 95,
      isRecurring: true,
      notes,
      updatedAt: nowIso
    });
  }

  return items;
}

/**
 * 讀取「📊 消防局電信股_採購預算核銷總控庫」中之 Case_Master / Budget_Master / Case_History 分頁完整資料，
 * 若試算表尚缺 Case_Master 等標準分頁會自動建立並寫入表頭。
 */
export async function readProcurementMasterSheetSnapshot(
  spreadsheetId: string,
  accessToken: string
): Promise<SheetMasterSnapshot> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');
  if (!spreadsheetId) throw new Error('缺少 Google Sheet 試算表識別碼');

  const encodedId = encodeURIComponent(spreadsheetId);
  const spreadsheetUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

  const { createdTabs } = await ensureRequiredProcurementTabs(spreadsheetId, accessToken, {
    seedHeadersOnNewTabs: true
  });

  const rangesParams = [
    'ranges=Case_Master!A1:W',
    'ranges=Budget_Master!A1:R',
    'ranges=Case_History!A1:O'
  ].join('&');

  const batchRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodedId}/values:batchGet?${rangesParams}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` }
    }
  );
  if (!batchRes.ok) {
    const err = await batchRes.json().catch(() => ({}));
    throw buildSheetsApiError(
      batchRes.status,
      `讀取總控試算表 Case_Master 失敗: ${err.error?.message || batchRes.statusText}`
    );
  }

  const batchData = await batchRes.json();
  const valueRanges: Array<{ range?: string; values?: any[][] }> = batchData.valueRanges || [];
  const masterValues: any[][] = valueRanges[0]?.values || [];
  const budgetValues: any[][] = valueRanges[1]?.values || [];
  const historyValues: any[][] = valueRanges[2]?.values || [];

  const parsedMaster = parseCaseMasterSheetRows(masterValues);
  const budgets = parseBudgetMasterSheetRows(budgetValues);

  // Merge chronological Case_History deletion markers from Sheet so deleted rows stay deleted unless re-created later
  const deletedCaseNumbers = new Set<string>(parsedMaster.deletedCaseNumbers);
  const historyStart =
    historyValues.length > 0 && String(historyValues[0]?.[4] || '').trim() === '採購案號' ? 1 : 0;
  const lastSheetActionByNum = new Map<string, string>();
  for (let i = historyStart; i < historyValues.length; i++) {
    const actionLabel = String(historyValues[i]?.[1] || '').trim();
    const caseNumKey = normalizeSheetCaseKey(String(historyValues[i]?.[4] || ''));
    if (caseNumKey && actionLabel) {
      lastSheetActionByNum.set(caseNumKey, actionLabel);
    }
  }
  for (const [k, actionLabel] of lastSheetActionByNum.entries()) {
    if (actionLabel.includes('刪除')) {
      deletedCaseNumbers.add(k);
    }
  }

  return {
    spreadsheetId,
    spreadsheetUrl,
    caseMasterRows: parsedMaster.rows,
    budgets,
    deletedCaseNumbers,
    explicitDeletedCaseNumbers: parsedMaster.deletedCaseNumbers,
    createdMissingTabs: createdTabs
  };
}

const STAGE_PROGRESSION_ORDER: StageId[] = [
  'stage_1_prep',
  'stage_2_tender',
  'stage_3_award',
  'stage_4_execution',
  'stage_5_acceptance'
];

function isAutoRecoveredPlaceholderMemo(memo?: string): boolean {
  const clean = String(memo || '').trim();
  return (
    clean.includes('自動掃描還原') ||
    clean.includes('從個人 Google Drive 案件資料夾匯入')
  );
}

function scoreCaseSurvivorPriority(c: ProcurementCase): number {
  let score = 0;
  const normalizedNum = normalizeSheetCaseNumberText(c.caseNumber);
  if (c.caseNumber.trim() === normalizedNum && !/^0\d{2,3}[-/]/.test(c.caseNumber.trim())) {
    score += 50;
  }
  if (!c.id.startsWith('case-0')) score += 100;
  if (!isAutoRecoveredPlaceholderMemo(c.memo)) score += 40;
  if (c.driveRootFolderId) score += 25;
  if ((c.budgetAmount || 0) > 0) score += 20;
  if (c.budgetItemId) score += 15;
  if ((c.awardAmount || 0) > 0) score += 10;
  const completedOrVerified = (c.nodes || []).filter(
    (n) => n.status === 'completed' || Boolean(n.driveVerifiedAt)
  ).length;
  score += completedOrVerified * 2;
  return score;
}

function mergeDuplicateCaseGroup(group: ProcurementCase[]): ProcurementCase {
  const sortedByPriority = [...group].sort(
    (a, b) => scoreCaseSurvivorPriority(b) - scoreCaseSurvivorPriority(a)
  );
  const base = sortedByPriority[0];
  const normalizedCaseNumber =
    normalizeSheetCaseNumberText(
      sortedByPriority.find((c) => !/^0\d{2,3}[-/]/.test(c.caseNumber.trim()))?.caseNumber ||
        base.caseNumber
    ) || base.caseNumber;

  // 身分欄位同源 base（2026-12-20 防誤刪批）：案名/金額不得跨案拼湊，
  // 只有 base 本身是 placeholder（案名空或等於案號）時才借用其他候選。
  const baseIsPlaceholderName =
    !base.caseName?.trim() ||
    normalizeSheetCaseKey(base.caseName) === normalizeSheetCaseKey(normalizedCaseNumber);
  const bestCaseName = baseIsPlaceholderName
    ? sortedByPriority
        .map((c) => c.caseName?.trim() || '')
        .filter((name) => Boolean(name) && normalizeSheetCaseKey(name) !== normalizeSheetCaseKey(normalizedCaseNumber))
        .sort((a, b) => b.length - a.length)[0] ||
      base.caseName ||
      normalizedCaseNumber
    : base.caseName;

  const budgetCandidate =
    (base.budgetAmount || 0) > 0
      ? base
      : sortedByPriority.find((c) => (c.budgetAmount || 0) > 0) || base;
  const linkedBudgetCandidate = sortedByPriority.find((c) => Boolean(c.budgetItemId));
  const budgetCodeCandidate = sortedByPriority.find((c) => Boolean(c.budgetCode?.trim()));
  const awardCandidate =
    typeof base.awardAmount === 'number'
      ? base
      : sortedByPriority.find((c) => typeof c.awardAmount === 'number');
  const folderCandidate = sortedByPriority.find((c) => Boolean(c.driveRootFolderId));
  const sheetCandidate = sortedByPriority.find((c) => Boolean(c.spreadsheetId));
  const contractorCandidate = sortedByPriority.find((c) => Boolean(c.contractorName?.trim()));
  const contactCandidate = sortedByPriority.find((c) => Boolean(c.contractorContact?.trim()));
  const contractorEmailCandidate = sortedByPriority.find((c) => Boolean(c.contractorEmail?.trim()));
  const installmentCandidate = sortedByPriority.find((c) => (c.installments?.length || 0) > 0);
  const followOnCandidate = sortedByPriority.find((c) => Boolean(c.followOnExpansion?.enabled));

  const nonPlaceholderEmailCandidate = sortedByPriority.find((c) => {
    const email = normalizeEmail(c.assignedToEmail);
    return Boolean(email) && email !== 'jasondog83@gmail.com';
  });
  const anyAssignedCandidate =
    nonPlaceholderEmailCandidate ||
    sortedByPriority.find((c) => Boolean(normalizeEmail(c.assignedToEmail))) ||
    base;
  const creatorCandidate =
    sortedByPriority.find((c) => Boolean(normalizeEmail(c.createdByEmail)) && normalizeEmail(c.createdByEmail) !== 'jasondog83@gmail.com') ||
    sortedByPriority.find((c) => Boolean(normalizeEmail(c.createdByEmail))) ||
    base;

  const meaningfulMemo = sortedByPriority
    .map((c) => c.memo?.trim() || '')
    .find((m) => Boolean(m) && !isAutoRecoveredPlaceholderMemo(m));
  const resolvedBudgetAmount = budgetCandidate.budgetAmount || 0;
  const resolvedMemo =
    meaningfulMemo ||
    (resolvedBudgetAmount > 0 ? undefined : base.memo);

  let highestStageIdx = Math.max(0, STAGE_PROGRESSION_ORDER.indexOf(base.currentStageId));
  for (const item of sortedByPriority) {
    const idx = STAGE_PROGRESSION_ORDER.indexOf(item.currentStageId);
    if (idx > highestStageIdx) highestStageIdx = idx;
  }
  const highestStageId = STAGE_PROGRESSION_ORDER[highestStageIdx] || base.currentStageId;
  const highestStageDef = STAGES.find((s) => s.id === highestStageId);

  const mergedNodes = (base.nodes || []).map((baseNode) => {
    let bestNode = baseNode;
    for (const candidate of sortedByPriority.slice(1)) {
      const peer = candidate.nodes?.find((n) => n.code === baseNode.code);
      if (!peer) continue;
      const peerBetter =
        (peer.status === 'completed' && bestNode.status !== 'completed') ||
        (Boolean(peer.driveVerifiedAt) && !bestNode.driveVerifiedAt) ||
        (Boolean(peer.actualDate) && !bestNode.actualDate) ||
        (Boolean(peer.driveMatchedFileName) && !bestNode.driveMatchedFileName);
      if (peerBetter) {
        bestNode = {
          ...bestNode,
          ...peer,
          notes: peer.notes || bestNode.notes
        };
      } else if (!bestNode.notes && peer.notes) {
        bestNode = { ...bestNode, notes: peer.notes };
      }
    }
    return bestNode;
  });

  const earliestCreatedAt =
    sortedByPriority
      .map((c) => c.createdAt)
      .filter(Boolean)
      .sort()[0] || base.createdAt;

  return recalculateCase({
    ...base,
    fiscalYear: base.fiscalYear,
    caseNumber: normalizedCaseNumber,
    caseName: bestCaseName,
    budgetAmount: resolvedBudgetAmount,
    budgetItemId: linkedBudgetCandidate?.budgetItemId || base.budgetItemId,
    budgetCode:
      linkedBudgetCandidate?.budgetCode ||
      budgetCodeCandidate?.budgetCode ||
      base.budgetCode,
    awardAmount: awardCandidate?.awardAmount,
    contractorName: contractorCandidate?.contractorName || base.contractorName,
    contractorContact: contactCandidate?.contractorContact || base.contractorContact,
    contractorEmail: contractorEmailCandidate?.contractorEmail || base.contractorEmail,
    driveRootFolderId: folderCandidate?.driveRootFolderId || base.driveRootFolderId,
    driveRootFolderUrl: folderCandidate?.driveRootFolderUrl || base.driveRootFolderUrl,
    spreadsheetId: sheetCandidate?.spreadsheetId || base.spreadsheetId,
    spreadsheetUrl: sheetCandidate?.spreadsheetUrl || base.spreadsheetUrl,
    installments: installmentCandidate?.installments || base.installments,
    paymentFrequency:
      sortedByPriority.find((c) => c.paymentFrequency && c.paymentFrequency !== 'once')
        ?.paymentFrequency || base.paymentFrequency,
    contractStartDate:
      sortedByPriority.find((c) => Boolean(c.contractStartDate))?.contractStartDate ||
      base.contractStartDate,
    contractEndDate:
      sortedByPriority.find((c) => Boolean(c.contractEndDate))?.contractEndDate ||
      base.contractEndDate,
    followOnExpansion: followOnCandidate?.followOnExpansion || base.followOnExpansion,
    hasFollowOnExpansion: Boolean(followOnCandidate || base.hasFollowOnExpansion),
    assignedToEmail: anyAssignedCandidate.assignedToEmail || base.assignedToEmail,
    assignedToName: anyAssignedCandidate.assignedToName || base.assignedToName,
    createdByUid: creatorCandidate.createdByUid || base.createdByUid,
    createdByEmail: creatorCandidate.createdByEmail || base.createdByEmail,
    createdByName: creatorCandidate.createdByName || base.createdByName,
    currentStageId: highestStageId,
    currentStageName: highestStageDef?.name || base.currentStageName,
    nodes: mergedNodes,
    memo: resolvedMemo,
    createdAt: earliestCreatedAt,
    updatedAt: new Date().toISOString()
  });
}

/**
 * 自動偵測並合併因 Google Sheets 日期自動轉型（如 `116-08-01` vs `0116-08-01`）
 * 或相同 Drive 資料夾連結而拆成兩張的重複採購案，保留預算綁定與雲端目錄關聯。
 */
export function deduplicateDateCoercedCases(cases: ProcurementCase[]): {
  cases: ProcurementCase[];
  mergedCount: number;
  removedDuplicateIds: string[];
  updatedSurvivingIds: string[];
  folderConflictWarnings: string[];
} {
  if (!cases || cases.length === 0) {
    return {
      cases: [],
      mergedCount: 0,
      removedDuplicateIds: [],
      updatedSurvivingIds: [],
      folderConflictWarnings: []
    };
  }

  const isPlaceholderCase = (c: ProcurementCase): boolean =>
    !c.caseName?.trim() ||
    normalizeSheetCaseKey(c.caseName) === normalizeSheetCaseKey(c.caseNumber) ||
    isAutoRecoveredPlaceholderMemo(c.memo);

  const groupIndexByKey = new Map<string, number>();
  const groupIndexByFolder = new Map<string, number>();
  const groups: ProcurementCase[][] = [];
  const folderConflictWarnings: string[] = [];

  for (const c of cases) {
    const key = normalizeSheetCaseKey(c.caseNumber);
    const folderId = c.driveRootFolderId?.trim() || '';
    let matchedIdx = key ? groupIndexByKey.get(key) : undefined;
    if (matchedIdx === undefined && folderId) {
      const folderIdx = groupIndexByFolder.get(folderId);
      if (folderIdx !== undefined) {
        // 防誤刪護欄：只靠 folderId 相同不得跨案號合併。
        // 僅在案號正規化相同（上方 key 已處理）或任一筆為 placeholder 時才合併；
        // 跨案號同 folderId 保留兩卡並警告，避免靜默吞案。
        const representative = groups[folderIdx][0];
        if (isPlaceholderCase(c) || isPlaceholderCase(representative)) {
          matchedIdx = folderIdx;
        } else {
          folderConflictWarnings.push(
            `案件 ${representative.caseNumber} 與 ${c.caseNumber} 綁定同一 Drive 資料夾（…${folderId.slice(-4)}），已保留兩案未合併，請確認資料夾綁定。`
          );
        }
      }
    }
    if (matchedIdx === undefined) {
      matchedIdx = groups.length;
      groups.push([c]);
    } else {
      groups[matchedIdx].push(c);
    }
    if (key && !groupIndexByKey.has(key)) groupIndexByKey.set(key, matchedIdx);
    if (folderId && !groupIndexByFolder.has(folderId)) groupIndexByFolder.set(folderId, matchedIdx);
  }

  const nextCases: ProcurementCase[] = [];
  const removedDuplicateIds: string[] = [];
  const updatedSurvivingIds: string[] = [];

  for (const group of groups) {
    if (group.length === 1) {
      const single = group[0];
      const canonicalNo = normalizeSheetCaseNumberText(single.caseNumber);
      if (canonicalNo && canonicalNo !== single.caseNumber) {
        const fixed = recalculateCase({
          ...single,
          caseNumber: canonicalNo,
          updatedAt: new Date().toISOString()
        });
        nextCases.push(fixed);
        updatedSurvivingIds.push(fixed.id);
      } else {
        nextCases.push(single);
      }
      continue;
    }

    const merged = mergeDuplicateCaseGroup(group);
    nextCases.push(merged);
    updatedSurvivingIds.push(merged.id);
    for (const item of group) {
      if (item.id !== merged.id) {
        removedDuplicateIds.push(item.id);
      }
    }
  }

  return {
    cases: nextCases,
    mergedCount: removedDuplicateIds.length,
    removedDuplicateIds,
    updatedSurvivingIds,
    folderConflictWarnings
  };
}

/**
 * 將 Google Sheet 總控庫的 Case_Master 與 Budget_Master 與系統現況做雙向合併，
 * 補齊 Firestore / App 尚缺之 Sheet 案件並更新非髒寫中的主檔欄位，保留 22 節點與核銷明細。
 */
export function reconcileSheetCaseMasterWithAppCases(params: {
  sheetSnapshot: SheetMasterSnapshot;
  currentCases: ProcurementCase[];
  currentBudgets: BudgetItem[];
  caseHistory: CaseHistoryEntry[];
  dirtyCaseIds?: Set<string>;
  deletedCaseIds?: Set<string>;
  deletedBudgetIds?: Set<string>;
  fallbackActor?: { uid?: string; email?: string; name?: string };
}): {
  mergedCases: ProcurementCase[];
  mergedBudgets: BudgetItem[];
  addedFromSheetCount: number;
  updatedFromSheetCount: number;
  addedBudgetsCount: number;
  modifiedCaseIds: string[];
  removedDuplicateIds: string[];
} {
  const {
    sheetSnapshot,
    currentCases,
    currentBudgets,
    caseHistory,
    dirtyCaseIds,
    deletedCaseIds,
    deletedBudgetIds,
    fallbackActor
  } = params;

  // 1. Merge Budget_Master rows first so Case_Master rows can resolve budgetItemId
  // B-05：已刪除預算不得由 Sheet 舊列復活。pending-delete marker 在刪除
  // 成功後會被清除，因此同時以 Case_History 預算刪除事件作長期 tombstone。
  const deletedBudgetTombstones = collectDeletedBudgetTombstoneKeys(caseHistory);
  const seenBudgetIds = new Set(currentBudgets.map((b) => b.id));
  const seenBudgetCodes = new Set(
    currentBudgets.map((b) => `${b.fiscalYear || ''}::${String(b.budgetCode || '').trim()}`)
  );
  const newBudgets: BudgetItem[] = [];
  for (const sb of sheetSnapshot.budgets) {
    if (deletedBudgetIds?.has(sb.id)) continue;
    if (isBudgetTombstoned(deletedBudgetTombstones, sb)) continue;
    const codeKey = `${sb.fiscalYear || ''}::${String(sb.budgetCode || '').trim()}`;
    if (seenBudgetIds.has(sb.id) || seenBudgetCodes.has(codeKey)) continue;
    seenBudgetIds.add(sb.id);
    seenBudgetCodes.add(codeKey);
    newBudgets.push(sb);
  }
  const mergedBudgets = newBudgets.length > 0 ? [...currentBudgets, ...newBudgets] : currentBudgets;

  const findMatchingBudget = (fiscalYear: number, budgetCode?: string): BudgetItem | undefined => {
    const cleanCode = String(budgetCode || '').trim();
    if (!cleanCode) return undefined;
    return (
      mergedBudgets.find(
        (b) => String(b.budgetCode || '').trim() === cleanCode && b.fiscalYear === fiscalYear
      ) || mergedBudgets.find((b) => String(b.budgetCode || '').trim() === cleanCode)
    );
  };

  // 2. 案件 tombstone（2026-12-20 誤刪事件）：比照預算 B-05，
  // Case_History 最後生命週期事件為 deleted 且其後無 created 者，
  // 不得由 Sheet 舊列加回。移除舊 activeMasterRowKeys 豁免——
  // 刪除剛發生、Sheet 尚未整表覆寫時舊列還在，正是草稿復活的入口。
  const explicitDeletedSet =
    sheetSnapshot.explicitDeletedCaseNumbers || sheetSnapshot.deletedCaseNumbers;
  const blockedDeletedKeys = new Set<string>(explicitDeletedSet);
  for (const key of collectDeletedCaseTombstoneKeys(caseHistory)) {
    blockedDeletedKeys.add(key);
  }

  const dedupedInitial = deduplicateDateCoercedCases(currentCases);
  const nextCases = [...dedupedInitial.cases];
  const caseIndexByNum = new Map<string, number>();
  nextCases.forEach((c, idx) => {
    const k = normalizeSheetCaseKey(c.caseNumber);
    if (k && !caseIndexByNum.has(k)) caseIndexByNum.set(k, idx);
  });

  const nowIso = new Date().toISOString();
  // 還原節點基準日來源之二：Case_History 最近一次 created 事件（目前生命週期起點）
  const latestCreatedByKey = new Map<string, string>();
  for (const entry of caseHistory) {
    if (entry.action !== 'created') continue;
    const entryKey = normalizeSheetCaseKey(entry.caseNumber);
    if (!entryKey) continue;
    const ts = entry.timestamp || entry.rocDateTime;
    const prev = latestCreatedByKey.get(entryKey);
    if (!prev || String(ts) > prev) latestCreatedByKey.set(entryKey, String(ts));
  }
  let addedFromSheetCount = 0;
  let updatedFromSheetCount = dedupedInitial.updatedSurvivingIds.length;
  const modifiedCaseIds: string[] = [...dedupedInitial.updatedSurvivingIds];
  const removedDuplicateIds: string[] = [...dedupedInitial.removedDuplicateIds];

  for (const row of sheetSnapshot.caseMasterRows) {
    const key = normalizeSheetCaseKey(row.caseNumber);
    if (!key) continue;

    const existingIdx = caseIndexByNum.get(key);
    const fiscalYear =
      row.fiscalYear || extractFiscalYearFromCaseNumber(row.caseNumber, 116);
    const matchedBudget = findMatchingBudget(fiscalYear, row.budgetCode);

    if (existingIdx !== undefined) {
      const existing = nextCases[existingIdx];
      if (deletedCaseIds?.has(existing.id)) continue;
      if (dirtyCaseIds?.has(existing.id)) continue;

      let changed = false;
      const updated: ProcurementCase = { ...existing };

      if (row.caseName && row.caseName !== existing.caseName) {
        updated.caseName = row.caseName;
        changed = true;
      }
      if (row.fiscalYear && row.fiscalYear !== existing.fiscalYear) {
        updated.fiscalYear = row.fiscalYear;
        changed = true;
      }
      if (row.category && row.category !== existing.category) {
        updated.category = row.category;
        changed = true;
      }
      if (
        typeof row.budgetAmount === 'number' &&
        row.budgetAmount >= 0 &&
        row.budgetAmount !== existing.budgetAmount
      ) {
        updated.budgetAmount = row.budgetAmount;
        changed = true;
      }
      if (
        typeof row.awardAmount === 'number' &&
        row.awardAmount !== existing.awardAmount
      ) {
        updated.awardAmount = row.awardAmount;
        changed = true;
      }
      if (row.contractorName && !existing.contractorName) {
        updated.contractorName = row.contractorName;
        changed = true;
      }
      if (row.contractorContact && !existing.contractorContact) {
        updated.contractorContact = row.contractorContact;
        changed = true;
      }
      if (row.driveRootFolderId && !existing.driveRootFolderId) {
        updated.driveRootFolderId = row.driveRootFolderId;
        updated.driveRootFolderUrl = row.driveRootFolderUrl;
        changed = true;
      }
      if (matchedBudget && existing.budgetItemId !== matchedBudget.id) {
        updated.budgetItemId = matchedBudget.id;
        updated.budgetCode = matchedBudget.budgetCode;
        changed = true;
      } else if (row.budgetCode && !existing.budgetCode) {
        updated.budgetCode = row.budgetCode;
        changed = true;
      }
      if (!existing.spreadsheetId) {
        updated.spreadsheetId = sheetSnapshot.spreadsheetId;
        updated.spreadsheetUrl = sheetSnapshot.spreadsheetUrl;
        changed = true;
      }
      if (row.assignedToEmail && !existing.assignedToEmail) {
        updated.assignedToEmail = row.assignedToEmail;
        changed = true;
      }
      if (row.assignedToName && !existing.assignedToName) {
        updated.assignedToName = row.assignedToName;
        changed = true;
      }
      if (row.tenderMethod && !existing.tenderMethod) {
        updated.tenderMethod = row.tenderMethod;
        changed = true;
      }
      if (row.awardMethod && !existing.awardMethod) {
        updated.awardMethod = row.awardMethod;
        changed = true;
      }
      const mappedStageId = resolveStageIdFromSheetName(row.currentStageName);
      const hasDriveVerifiedNodes = existing.nodes.some((n) => Boolean(n.driveVerifiedAt));
      if (mappedStageId && !hasDriveVerifiedNodes && mappedStageId !== existing.currentStageId) {
        updated.currentStageId = mappedStageId;
        const stObj = STAGES.find((s) => s.id === mappedStageId);
        if (stObj) updated.currentStageName = stObj.name;
        changed = true;
      }

      if (changed) {
        updated.updatedAt = nowIso;
        nextCases[existingIdx] = recalculateCase(updated);
        updatedFromSheetCount += 1;
        modifiedCaseIds.push(updated.id);
      }
      continue;
    }

    // 已刪除案件不得由 Sheet 舊列復活（tombstone，見上方說明）。
    if (blockedDeletedKeys.has(key)) continue;

    const newId = makeDeterministicSheetCaseId(row.caseNumber);
    // pending-delete 比對涵蓋 deterministic id 與原 id 形式（case-{案號}），
    // 原 id 對不上正是 2026-12-20 草稿復活的第二個洞。
    if (
      deletedCaseIds?.has(newId) ||
      deletedCaseIds?.has(`case-${row.caseNumber}`) ||
      deletedCaseIds?.has(`case-${key}`)
    ) {
      continue;
    }

    const stageId = resolveStageIdFromSheetName(row.currentStageName) || 'stage_1_prep';
    const stageName = STAGES.find((s) => s.id === stageId)?.name || '1. 準備/需求簽核';
    const tenderMethod = row.tenderMethod || '公開招標';
    const awardMethod = row.awardMethod || '最低標';
    // 節點基準日用案件建立日，不用登入/還原當天（2026-12-21 修復）：
    // Sheet 建立日期欄 > Case_History created 事件 > 退回今天並註明推估。
    const baseDate = resolveRecoveryBaseDate(
      [
        { source: 'sheet-created-at', label: '總控表案件建立日期', value: row.createdAt },
        {
          source: 'history-created',
          label: 'Case_History 建立事件',
          value: latestCreatedByKey.get(key)
        }
      ],
      nowIso.slice(0, 10)
    );
    const nodes = generateDefaultNodes(baseDate.date);

    const assignedEmail =
      normalizeEmail(row.assignedToEmail) || normalizeEmail(fallbackActor?.email) || undefined;
    const assignedName =
      row.assignedToName?.trim() ||
      fallbackActor?.name?.trim() ||
      (assignedEmail ? assignedEmail.split('@')[0] : undefined);
    const creatorEmail = normalizeEmail(fallbackActor?.email) || assignedEmail || undefined;

    const draftCase: ProcurementCase = recalculateCase({
      id: newId,
      fiscalYear,
      caseNumber: row.caseNumber,
      caseName: row.caseName || row.caseNumber,
      category: row.category || '勞務',
      budgetAmount: row.budgetAmount ?? 0,
      awardAmount: row.awardAmount,
      contractorName: row.contractorName,
      contractorContact: row.contractorContact,
      tenderMethod,
      awardMethod,
      currentStageId: stageId,
      currentStageName: stageName,
      progressPercentage: 0,
      nodes,
      budgetItemId: matchedBudget?.id,
      budgetCode: matchedBudget?.budgetCode || row.budgetCode,
      driveRootFolderId: row.driveRootFolderId,
      driveRootFolderUrl: row.driveRootFolderUrl,
      spreadsheetId: sheetSnapshot.spreadsheetId,
      spreadsheetUrl: sheetSnapshot.spreadsheetUrl,
      createdByUid: fallbackActor?.uid,
      createdByEmail: creatorEmail,
      createdByName: fallbackActor?.name || assignedName,
      assignedToEmail: assignedEmail,
      assignedToName: assignedName,
      createdAt: baseDate.date,
      updatedAt: nowIso,
      memo: `從 Google Sheets 總控試算表（Case_Master）自動補回；${recoveryBaseDateMemoNote(baseDate)}`
    });

    nextCases.push(draftCase);
    caseIndexByNum.set(key, nextCases.length - 1);
    addedFromSheetCount += 1;
    modifiedCaseIds.push(draftCase.id);
  }

  const dedupedFinal = deduplicateDateCoercedCases(nextCases);
  if (dedupedFinal.removedDuplicateIds.length > 0) {
    removedDuplicateIds.push(...dedupedFinal.removedDuplicateIds);
  }
  if (dedupedFinal.updatedSurvivingIds.length > 0) {
    modifiedCaseIds.push(...dedupedFinal.updatedSurvivingIds);
  }

  return {
    mergedCases: dedupedFinal.cases,
    mergedBudgets,
    addedFromSheetCount,
    updatedFromSheetCount,
    addedBudgetsCount: newBudgets.length,
    modifiedCaseIds: Array.from(new Set(modifiedCaseIds)),
    removedDuplicateIds: Array.from(new Set(removedDuplicateIds))
  };
}

/**
 * 原地覆寫同步既有 Google Sheet 總控庫的六大工作表（Visual_Dashboard、Case_Master、Case_Timeline、Budget_Master、Payment_Reimbursement、Case_History）。
 * - 若有遺失的工作表頁籤，會自動補建。
 * - 寫入前先清除各頁籤舊資料殘留列，再以最新完整清單批次寫入。
 * - 若授權過期或缺少編輯權限會明確拋錯，避免靜默失敗讓使用者誤以為寫入成功。
 */
export async function syncProcurementSpreadsheet(
  spreadsheetId: string,
  cases: ProcurementCase[],
  accessToken: string,
  budgets: BudgetItem[] = [],
  caseHistory: CaseHistoryEntry[] = [],
  options?: {
    explicitDeletedCaseCount?: number;
    explicitDeletedBudgetCount?: number;
  }
): Promise<SheetSyncResult> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');
  if (!spreadsheetId) throw new Error('缺少 Google Sheet 試算表識別碼');

  const encodedId = encodeURIComponent(spreadsheetId);
  const spreadsheetUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

  // 1. 讀取目前試算表結構確認 6 個標準分頁是否存在（缺少則自動補建）
  await ensureRequiredProcurementTabs(spreadsheetId, accessToken);

  // 1.5 B-09 follow-up：覆寫前先讀既有 Case_History。
  // 匯出端本機 history 可能因權限或 stale 分頁不完整；合併既有列後
  // 再去重覆寫，才能移除 Sheet 上殘留的 18:56 重複列，同時不洗掉歷程。
  // 讀不到就明確失敗，不靜默用不完整清單覆寫。
  const existingHistoryRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodedId}/values/Case_History!A1:O?majorDimension=ROWS`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`
      }
    }
  );
  if (!existingHistoryRes.ok) {
    const err = await existingHistoryRes.json().catch(() => ({}));
    throw buildSheetsApiError(
      existingHistoryRes.status,
      `讀取既有總控表失敗，已停止覆寫以免洗掉資料: ${err.error?.message || existingHistoryRes.statusText}`
    );
  }
  const existingData = await existingHistoryRes.json().catch(() => ({}));
  const existingRanges: Array<{ values?: any[][] }> = existingData.valueRanges || [];
  const existingCaseRows = Math.max(0, (existingRanges[0]?.values?.length || 0) - 1);
  const existingBudgetRows = Math.max(0, (existingRanges[1]?.values?.length || 0) - 1);
  // B-08：clear-all 前護欄。空/驟減本機清單不得清空總控表；
  // 合法批次刪除由呼叫端傳入 pending-delete 數量證明。
  assertListShrinkAllowed({
    label: '採購案件',
    localCount: cases.length,
    remoteCount: existingCaseRows,
    explicitDeleteCount: options?.explicitDeletedCaseCount || 0
  });
  assertListShrinkAllowed({
    label: '預算科目',
    localCount: budgets.length,
    remoteCount: existingBudgetRows,
    explicitDeleteCount: options?.explicitDeletedBudgetCount || 0
  });
  const caseHistoryValues = buildCaseHistorySheetValues(
    caseHistory,
    existingRanges[2]?.values || []
  );

  // 2. 先清空既有資料列，避免刪除案件後舊列殘留
  const clearRanges = [
    'Visual_Dashboard!A1:D24',
    'Case_Master!A1:W',
    'Case_Timeline!A1:M',
    'Budget_Master!A1:R',
    'Payment_Reimbursement!A1:O',
    'Case_History!A1:O'
  ];
  const clearRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodedId}/values:batchClear`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ ranges: clearRanges })
    }
  );
  if (!clearRes.ok) {
    const err = await clearRes.json().catch(() => ({}));
    throw buildSheetsApiError(
      clearRes.status,
      `清除 Google Sheet 舊資料列失敗: ${err.error?.message || clearRes.statusText}`
    );
  }

  // 3. 原地批次寫入 6 個工作表最新完整資料
  const updateRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodedId}/values:batchUpdate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data: [
          {
            range: 'Visual_Dashboard!A1:D24',
            values: buildVisualDashboardValues()
          },
          {
            range: 'Case_Master!A1:W',
            values: buildCaseMasterSheetValues(cases, budgets)
          },
          {
            range: 'Case_Timeline!A1:M',
            values: buildCaseTimelineSheetValues(cases)
          },
          {
            range: 'Budget_Master!A1:R',
            values: buildBudgetMasterSheetValues(budgets, cases)
          },
          {
            range: 'Payment_Reimbursement!A1:O',
            values: buildPaymentReimbursementSheetValues(cases, budgets)
          },
          {
            range: 'Case_History!A1:O',
            values: caseHistoryValues
          }
        ]
      })
    }
  );

  if (!updateRes.ok) {
    const err = await updateRes.json().catch(() => ({}));
    throw buildSheetsApiError(
      updateRes.status,
      `寫入 Google Sheet 總控庫失敗: ${err.error?.message || updateRes.statusText}`
    );
  }

  return {
    spreadsheetId,
    spreadsheetUrl,
    syncedTabs: REQUIRED_PROCUREMENT_TABS.map((t) => t.title),
    updatedAt: new Date().toISOString()
  };
}

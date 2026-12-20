/**
 * @file src/services/deletionTombstones.ts
 * @description 刪除 tombstone 判讀（B-05/B-06 刪除復活批）。
 *
 * pending-delete marker 在刪除操作成功後會被清除，但 Sheet / legacy 集合
 * 可能還留著舊列；若只靠 marker，舊列會被 reconcile / merge 當新資料
 * 加回並回寫 Firestore。Case_History 的預算事件（lastStageName 為
 * 「預算項目」、caseNumber 為預算代碼）因此作為長期 tombstone：
 * 以「會計年度 + 預算代碼」為鍵，取時間序最後一個事件，
 * 最後事件為 deleted 者不得由 Sheet / legacy 復活；
 * 之後若同代碼重新建立（created/updated），tombstone 自動失效。
 */
import { BudgetItem, CaseHistoryEntry } from '../types/procurement';

export function normalizeBudgetCodeKey(code?: string): string {
  return String(code || '')
    .trim()
    .replace(/[－—–]/g, '-')
    .replace(/\s+/g, '')
    .toLowerCase();
}

export function budgetTombstoneKey(fiscalYear: number | undefined, budgetCode?: string): string {
  return `${fiscalYear || ''}::${normalizeBudgetCodeKey(budgetCode)}`;
}

/**
 * 從一筆預算歷程事件取出涉及的預算代碼。
 * 單筆事件以 caseNumber/budgetCode 為準；批次事件（批次刪除／批次匯入）
 * 的 note 格式為「…：代碼 科目 NT$金額；代碼 科目 NT$金額」，
 * 逐段取第一個 token 為代碼，讓批次內每一筆都有 tombstone 覆蓋。
 */
export function budgetHistoryCodes(entry: CaseHistoryEntry): string[] {
  if (entry.lastStageName !== '預算項目') return [];
  const codes = new Set<string>();
  const primary = String(entry.caseNumber || entry.budgetCode || '').trim();
  if (primary) codes.add(primary);
  const note = String(entry.note || '');
  const colonIdx = Math.max(note.lastIndexOf('：'), note.lastIndexOf(':'));
  if (note.includes('批次') && colonIdx >= 0) {
    note
      .slice(colonIdx + 1)
      .split('；')
      .forEach((segment) => {
        const token = segment.trim().split(/\s+/)[0];
        if (token) codes.add(token);
      });
  }
  return Array.from(codes);
}

/**
 * 依時間序重播預算歷程，回傳「最後事件為刪除」的預算 tombstone 鍵集合。
 */
export function collectDeletedBudgetTombstoneKeys(
  history: CaseHistoryEntry[]
): Set<string> {
  const lastActionByKey = new Map<string, CaseHistoryEntry['action']>();
  const sorted = [...(history || [])].sort(
    (a, b) => new Date(a.timestamp || 0).getTime() - new Date(b.timestamp || 0).getTime()
  );
  for (const entry of sorted) {
    for (const code of budgetHistoryCodes(entry)) {
      lastActionByKey.set(budgetTombstoneKey(entry.fiscalYear, code), entry.action);
    }
  }
  const deleted = new Set<string>();
  for (const [key, action] of lastActionByKey.entries()) {
    if (action === 'deleted') deleted.add(key);
  }
  return deleted;
}

/**
 * 案件案號正規化鍵：與 googleSheetsService.normalizeSheetCaseKey 對齊
 * （去前導引號、全形連字號、空白、小寫；Sheets 日期誤判的 0116-08-01 還原為 116-08-01）。
 */
export function normalizeCaseNumberKey(caseNumber?: string): string {
  let cleaned = String(caseNumber || '')
    .trim()
    .replace(/^'+/, '')
    .replace(/[－—–]/g, '-')
    .replace(/\s+/g, '')
    .toLowerCase();
  const dateLike = cleaned.match(/^0?(\d{2,3})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (dateLike) {
    const yr = Number(dateLike[1]);
    const mm = Number(dateLike[2]);
    const dd = Number(dateLike[3]);
    if (yr >= 90 && yr <= 250 && mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      cleaned = `${yr}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
  }
  return cleaned;
}

/**
 * 案件 tombstone（2026-12-20 誤刪事件）：比照預算 B-05，
 * 以 Case_History 案件事件（排除預算項目）依時間序重播；
 * 最後生命週期事件為 deleted 且其後無 created 者，
 * 不得由 Sheet 舊列 reconcile 加回（草稿復活）。
 * updated 不解除 tombstone；合法重建（created）才解除。
 */
export function collectDeletedCaseTombstoneKeys(
  history: CaseHistoryEntry[]
): Set<string> {
  const tombstoned = new Map<string, boolean>();
  const sorted = [...(history || [])].sort(
    (a, b) => new Date(a.timestamp || 0).getTime() - new Date(b.timestamp || 0).getTime()
  );
  for (const entry of sorted) {
    if (entry.lastStageName === '預算項目') continue;
    const key = normalizeCaseNumberKey(entry.caseNumber);
    if (!key) continue;
    if (entry.action === 'deleted') tombstoned.set(key, true);
    else if (entry.action === 'created') tombstoned.set(key, false);
  }
  const deleted = new Set<string>();
  for (const [key, isDeleted] of tombstoned.entries()) {
    if (isDeleted) deleted.add(key);
  }
  return deleted;
}

export function isCaseTombstoned(
  tombstoneKeys: Set<string>,
  caseNumber?: string
): boolean {
  const key = normalizeCaseNumberKey(caseNumber);
  return Boolean(key) && tombstoneKeys.has(key);
}

export function isBudgetTombstoned(
  tombstoneKeys: Set<string>,
  budget: Pick<BudgetItem, 'fiscalYear' | 'budgetCode'>
): boolean {
  if (!budget.budgetCode) return false;
  return tombstoneKeys.has(budgetTombstoneKey(budget.fiscalYear, budget.budgetCode));
}

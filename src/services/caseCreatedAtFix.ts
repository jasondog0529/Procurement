// 管理員專用「修正案件建立日期」（2026-12-21 Ko 核准）。
// 背景：116-08-01 被刪除後由 Sheet reconcile 復活，createdAt 被寫成復活日
// 2026-12-20，原始節點基準為 2026-12-11；還原路徑改用建立日當基準後，
// 建立日本身錯誤會讓未來還原再次晚 9 天。
// 原則：只改 createdAt，不動節點（期限還原由管理員照對照表手動，
// 避免自動重算覆寫完成證據）、不動 createdByEmail/assignedToEmail。

import type { ProcurementCase } from '../types/procurement';

export type CreatedAtFixResult =
  | { ok: true; updatedCase: ProcurementCase; oldDate: string; newDate: string; historyNote: string }
  | { ok: false; error: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// 編輯表單「起算基準日」與 createdAt 同一欄位（2026-12-22 Ko 核准改唯讀）：
// 編輯既有案件時表單不得改寫 createdAt，修正只走管理員入口
// （applyCaseCreatedAtFix）或還原路徑；新增案件時基準日即建立日，可選。
// 這也保證 handler 編輯存檔 payload 的 createdAt 與雲端舊值相同，
// rules v4（createdAt 僅管理員可改）不會連帶擋下整包存檔。
export function resolveFormCreatedAt(
  editingCase: Pick<ProcurementCase, 'createdAt'> | null | undefined,
  formStartDate: string
): string {
  if (editingCase) return editingCase.createdAt;
  return formStartDate;
}

export function validateCreatedAtFix(
  newDate: string,
  todayStr: string
): string | null {
  if (!DATE_RE.test(newDate)) return '日期格式須為 YYYY-MM-DD。';
  const parsed = new Date(`${newDate}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== newDate) {
    return '日期不存在，請重新選擇。';
  }
  if (newDate > todayStr) return '建立日期不可為未來日期。';
  return null;
}

export function applyCaseCreatedAtFix(
  caseItem: ProcurementCase,
  newDate: string,
  role: string | undefined,
  todayStr: string
): CreatedAtFixResult {
  if (role !== 'admin') {
    return { ok: false, error: '僅系統管理員可修正案件建立日期。' };
  }
  const validationError = validateCreatedAtFix(newDate, todayStr);
  if (validationError) return { ok: false, error: validationError };
  const oldDate = (caseItem.createdAt || '').slice(0, 10);
  if (oldDate === newDate) {
    return { ok: false, error: `建立日期已是 ${newDate}，不需修正。` };
  }
  return {
    ok: true,
    // 節點陣列原樣保留（同一參照），不重算期限、不動歸屬欄位。
    updatedCase: { ...caseItem, createdAt: newDate },
    oldDate: oldDate || '（未記錄）',
    newDate,
    historyNote: `修正案件建立日期：${oldDate || '（未記錄）'} → ${newDate}（管理員修正；節點期限未自動重算）`
  };
}

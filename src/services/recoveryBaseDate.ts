/**
 * 還原路徑節點基準日解析（2026-12-21）。
 *
 * 背景：正常建案的 22 節點日期存於 Case_Timeline，登入讀取不會重算；
 * 但 Sheet reconcile 補回、Drive 掃描還原等「還原路徑」過去以登入當天
 * 產生預設節點，導致管理員幾天後登入還原時，節點期限跟著登入日跑
 * （116-08-01 期限整體晚 9 天即此因）。
 *
 * 原則：還原時依可信度取案件建立日當基準日；完全找不到才退回今天，
 * 並回報來源供 memo 註明，讓人看得出日期是推估的。
 */

export interface RecoveryBaseDateCandidate {
  /** 來源代碼（sheet-created-at / history-created / folder-created / earliest-file / ...） */
  source: string;
  /** 給人看的來源說明，寫入 memo */
  label: string;
  /** 原始日期值：YYYY-MM-DD、YYYY/MM/DD 或 ISO timestamp 皆可 */
  value?: string | null;
}

export interface RecoveryBaseDateResult {
  /** YYYY-MM-DD */
  date: string;
  source: string;
  label: string;
  /** true = 找不到建立日、退回今天（推估） */
  isFallbackToday: boolean;
}

/** 將各種日期字串正規化為台北時區的 YYYY-MM-DD；無效回 undefined。 */
export function normalizeRecoveryDateOnly(value?: string | null): string | undefined {
  const raw = String(value || '').trim();
  if (!raw) return undefined;

  // 純日期（YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD）：直接取，不做時區換算
  const dateOnly = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (dateOnly) {
    const y = Number(dateOnly[1]);
    const m = Number(dateOnly[2]);
    const d = Number(dateOnly[3]);
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
      return undefined;
    }
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  // ISO timestamp 等含時間者：換算台北日期（Drive createdTime 為 UTC）
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return undefined;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(parsed);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
  const y = get('year');
  const m = get('month');
  const d = get('day');
  if (!y || !m || !d) return undefined;
  return `${y}-${m}-${d}`;
}

/**
 * 依候選順序（呼叫端按可信度排序）取第一個有效且非未來的建立日；
 * 全部無效時退回 todayStr。
 */
export function resolveRecoveryBaseDate(
  candidates: RecoveryBaseDateCandidate[],
  todayStr: string
): RecoveryBaseDateResult {
  const today = normalizeRecoveryDateOnly(todayStr) || todayStr;
  for (const candidate of candidates) {
    const date = normalizeRecoveryDateOnly(candidate.value);
    if (!date) continue;
    // 未來日期不可信（時鐘/欄位誤植），跳過找下一個來源
    if (date > today) continue;
    return { date, source: candidate.source, label: candidate.label, isFallbackToday: false };
  }
  return {
    date: today,
    source: 'today-fallback',
    label: '找不到案件建立日，以還原當天推估',
    isFallbackToday: true
  };
}

/** memo 註記文字：讓還原案件看得出節點基準日來源。 */
export function recoveryBaseDateMemoNote(result: RecoveryBaseDateResult): string {
  return `節點基準日 ${result.date}（來源：${result.label}）`;
}

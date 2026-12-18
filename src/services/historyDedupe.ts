/**
 * B-09：Case_History 冪等去重。
 *
 * 同一語意事件可能由第二分頁／第二帳號的 stale 清單再次產生，
 * 因此去重不能只靠單一瀏覽器當下 state。本模組提供純函式，
 * 供產生端、Firestore 合併端與 Sheet 匯出端共用同一套判斷。
 *
 * 指紋欄位：action、fiscalYear、budgetCode、caseNumber、caseName、
 * category、budgetAmount、awardAmount、reimbursedAmount、
 * lastStageName、note（正規化空白與批次明細順序）。
 * 不納入 operatorEmail，避免雙帳號同事件無法去重；
 * 不同操作者的合法相近事件靠時間窗與中間事件區分。
 *
 * 時間窗：10 分鐘（涵蓋 2026-12-18 18:52:48 / 18:56:04 間隔 3 分 16 秒）。
 * 保留最早一筆；若兩筆同指紋事件之間有同主體的 created/updated
 * （或與候選不同 action 的事件），視為合法重複操作，保留後者。
 */
import { CaseHistoryEntry } from '../types/procurement';

export const HISTORY_DEDUPE_WINDOW_MS = 10 * 60 * 1000;
/** 合併／匯出端只處理最近 24 小時的重複，避免大批改寫既有歷程列。 */
export const HISTORY_DEDUPE_RECENT_MS = 24 * 60 * 60 * 1000;

export function parseHistoryTime(entry: Pick<CaseHistoryEntry, 'timestamp' | 'rocDateTime'>): number {
  const fromTimestamp = Date.parse(entry.timestamp || '');
  if (Number.isFinite(fromTimestamp)) return fromTimestamp;
  const roc = String(entry.rocDateTime || '').trim().replace(/\//g, '-');
  if (!roc) return Number.NaN;
  // rocDateTime 為本地時間字串（YYYY-MM-DD HH:mm:ss），以本地時區解析。
  const fromRoc = Date.parse(roc.replace(' ', 'T'));
  return Number.isFinite(fromRoc) ? fromRoc : Number.NaN;
}

function normalizeText(value: unknown): string {
  return String(value ?? '').trim().replace(/\s+/g, ' ');
}

function normalizeNote(note: unknown): string {
  const text = normalizeText(note);
  if (!text.includes('；')) return text;
  // 批次刪除／批次匯入明細順序可能因清單順序不同而不同，
  // 指紋比對時排序分段，避免同批事件因順序不同漏去重。
  const colonIndex = text.indexOf('：');
  const prefix = colonIndex >= 0 ? text.slice(0, colonIndex + 1) : '';
  const body = colonIndex >= 0 ? text.slice(colonIndex + 1) : text;
  return (
    prefix +
    body
      .split('；')
      .map((part) => part.trim())
      .filter(Boolean)
      .sort()
      .join('；')
  );
}

function normalizeAmount(value: unknown): string {
  const num = Number(value);
  return Number.isFinite(num) ? String(Math.round(num)) : '';
}

export function historyEventFingerprint(entry: CaseHistoryEntry): string {
  return [
    entry.action,
    entry.fiscalYear ?? '',
    normalizeText(entry.budgetCode),
    normalizeText(entry.caseNumber),
    normalizeText(entry.caseName),
    normalizeText(entry.category),
    normalizeAmount(entry.budgetAmount),
    entry.awardAmount === undefined || entry.awardAmount === null
      ? ''
      : normalizeAmount(entry.awardAmount),
    normalizeAmount(entry.reimbursedAmount),
    normalizeText(entry.lastStageName),
    normalizeNote(entry.note)
  ].join('::');
}

/** 同一主體（案件或預算項目）鍵，用來判斷中間是否有重新建立／更新事件。 */
export function historySubjectKey(entry: CaseHistoryEntry): string {
  return [
    entry.fiscalYear ?? '',
    normalizeText(entry.budgetCode),
    normalizeText(entry.caseNumber),
    normalizeText(entry.caseName)
  ].join('::');
}

/**
 * 判斷 candidate 是否為 existing 中某筆事件的短時間重複。
 * existing 可為任意順序；只看時間不晚於 candidate 的事件。
 */
export function isDuplicateHistoryEntry(
  existing: CaseHistoryEntry[],
  candidate: CaseHistoryEntry,
  windowMs: number = HISTORY_DEDUPE_WINDOW_MS
): boolean {
  const candidateTime = parseHistoryTime(candidate);
  if (!Number.isFinite(candidateTime)) return false;
  const fingerprint = historyEventFingerprint(candidate);
  const subjectKey = historySubjectKey(candidate);

  let latestSameFingerprintTime = Number.NEGATIVE_INFINITY;
  let latestInterveningTime = Number.NEGATIVE_INFINITY;

  for (const entry of existing) {
    if (entry.id && candidate.id && entry.id === candidate.id) return true;
    const time = parseHistoryTime(entry);
    if (!Number.isFinite(time) || time > candidateTime) continue;
    if (historyEventFingerprint(entry) === fingerprint) {
      if (time > latestSameFingerprintTime) latestSameFingerprintTime = time;
    } else if (
      historySubjectKey(entry) === subjectKey &&
      entry.action !== candidate.action &&
      time > latestInterveningTime
    ) {
      latestInterveningTime = time;
    }
  }

  if (!Number.isFinite(latestSameFingerprintTime)) return false;
  if (candidateTime - latestSameFingerprintTime > windowMs) return false;
  // 中間有重新建立／更新（不同 action）事件，之後的同型事件是合法重複操作。
  if (latestInterveningTime > latestSameFingerprintTime) return false;
  return true;
}

/**
 * 產生端入口：把新歷程 prepend 到清單，重複事件直接丟棄（保留最早一筆）。
 */
export function appendHistoryEntryDeduped(
  prev: CaseHistoryEntry[],
  entry: CaseHistoryEntry,
  limit = 1000
): CaseHistoryEntry[] {
  if (isDuplicateHistoryEntry(prev, entry)) return prev;
  return [entry, ...prev].slice(0, limit);
}

/**
 * 合併／匯出端入口：依時間順序掃描，短時間同指紋只保留最早一筆，
 * 輸出維持輸入順序（通常為最新在前），不重排既有列。
 * 預設只去重最近 24 小時內的候選列，避免大批改寫舊歷程；
 * 傳入 recentMs: Infinity 可全量去重（測試用）。
 */
export function dedupeCaseHistory(
  entries: CaseHistoryEntry[] = [],
  options?: { windowMs?: number; recentMs?: number }
): CaseHistoryEntry[] {
  const windowMs = options?.windowMs ?? HISTORY_DEDUPE_WINDOW_MS;
  const recentMs = options?.recentMs ?? HISTORY_DEDUPE_RECENT_MS;
  if (entries.length <= 1) return entries;

  const times = entries.map((entry) => parseHistoryTime(entry));
  const newestTime = Math.max(...times.filter((t) => Number.isFinite(t)), Number.NEGATIVE_INFINITY);
  const recentCutoff = Number.isFinite(newestTime) ? newestTime - recentMs : Number.NEGATIVE_INFINITY;

  const chronological = entries
    .map((entry, index) => ({ entry, index, time: times[index] }))
    .sort((a, b) => {
      const at = Number.isFinite(a.time) ? a.time : Number.NEGATIVE_INFINITY;
      const bt = Number.isFinite(b.time) ? b.time : Number.NEGATIVE_INFINITY;
      return at - bt || a.index - b.index;
    });

  const kept: CaseHistoryEntry[] = [];
  const droppedIndexes = new Set<number>();
  for (const item of chronological) {
    const isRecentCandidate =
      !Number.isFinite(item.time) || item.time >= recentCutoff;
    if (isRecentCandidate && isDuplicateHistoryEntry(kept, item.entry, windowMs)) {
      droppedIndexes.add(item.index);
    } else {
      kept.push(item.entry);
    }
  }

  if (droppedIndexes.size === 0) return entries;
  return entries.filter((_, index) => !droppedIndexes.has(index));
}

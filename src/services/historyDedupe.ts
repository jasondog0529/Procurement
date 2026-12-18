/**
 * B-09：Case_History 冪等去重。
 *
 * 同一語意事件可能由第二分頁／第二帳號的 stale 清單再次產生，
 * 因此去重不能只靠單一瀏覽器當下 state。本模組提供純函式，
 * 供產生端、Firestore 合併端與 Sheet 匯出端共用同一套判斷。
 *
 * Follow-up（2026-12-19）：Ko 已 Publish 第一版去重，但 Sheet 上
 * 18:52:48 / 18:56:04 兩列顯示欄位相同仍同時存在。顯示相同不代表
 * 原始 entry 逐欄相同：awardAmount undefined/0、代碼前導單引號、
 * 全形字元、零寬字元、timestamp 與 rocDateTime 時區表示都可能讓
 * 舊指紋不同。因此指紋改以 Sheet 顯示語意正規化，時間以顯示時間
 * rocDateTime（Asia/Taipei）為準；合併／匯出也不再用「最近 24 小時」
 * 限制，避免匯出時機較晚或未來時間戳讓舊重複列永遠清不掉。
 *
 * 指紋欄位：action、fiscalYear、budgetCode、caseNumber、caseName、
 * category、budgetAmount、awardAmount、reimbursedAmount、
 * lastStageName、note（正規化空白與批次明細順序）。
 * 不納入 operatorEmail，避免雙帳號同事件無法去重。
 *
 * 時間窗：10 分鐘（涵蓋 2026-12-18 18:52:48 / 18:56:04 間隔 3 分 16 秒）。
 * 保留最早一筆；刪除後重新建立（created）再刪除是合法重複操作，
 * 但刪除之間夾一筆 updated 不應讓第二次刪除變合法。
 */
import { CaseHistoryEntry } from '../types/procurement';

export const HISTORY_DEDUPE_WINDOW_MS = 10 * 60 * 1000;
/** @deprecated 合併／匯出已改為全量語意去重；保留常數供舊呼叫端相容。 */
export const HISTORY_DEDUPE_RECENT_MS = 24 * 60 * 60 * 1000;

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

function parseNaiveTaipeiDateTime(value: unknown): number {
  const text = String(value ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/\//g, '-');
  if (!text) return Number.NaN;

  // 顯示時間可能是 2026-12-18 18:52:48、2026-12-18 6:52:48 PM、
  // 或 zh-TW locale 的 2026-12-18 下午6:52:48。這些都是台北牆鐘時間，
  // 不能用瀏覽器所在時區解析，否則跨裝置會差出數小時而超出時間窗。
  const match = text.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T]+(?:(上午|下午|AM|PM)\s*)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(上午|下午|AM|PM)?)?/i
  );
  if (!match) return Number.NaN;

  let hour = Number(match[5] || 0);
  const meridiem = String(match[4] || match[8] || '').toUpperCase();
  if ((meridiem === '下午' || meridiem === 'PM') && hour < 12) hour += 12;
  if ((meridiem === '上午' || meridiem === 'AM') && hour === 12) hour = 0;

  return (
    Date.UTC(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      hour,
      Number(match[6] || 0),
      Number(match[7] || 0)
    ) - TAIPEI_OFFSET_MS
  );
}

function parseTimestampValue(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number' && Number.isFinite(value)) {
    // 秒或毫秒 epoch 都接受；避免 Date.parse('1797...') 變 NaN。
    return Math.abs(value) < 10_000_000_000 ? value * 1000 : value;
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.toDate === 'function') {
      const date = (obj.toDate as () => Date)();
      return date instanceof Date ? date.getTime() : Number.NaN;
    }
    const seconds = Number(obj.seconds ?? obj._seconds);
    if (Number.isFinite(seconds)) {
      const nanos = Number(obj.nanoseconds ?? obj._nanoseconds ?? 0);
      return seconds * 1000 + Math.floor(nanos / 1_000_000);
    }
  }

  const text = String(value ?? '').trim();
  if (!text) return Number.NaN;
  if (/^\d{10,13}$/.test(text)) return parseTimestampValue(Number(text));
  // 無時區的 timestamp 與 rocDateTime 一樣視為台北牆鐘時間；
  // 有 Z 或 offset 的 ISO 才交給 Date.parse。
  if (!/(?:z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const naive = parseNaiveTaipeiDateTime(text);
    if (Number.isFinite(naive)) return naive;
  }
  return Date.parse(text);
}

export function parseHistoryTime(
  entry: Pick<CaseHistoryEntry, 'timestamp' | 'rocDateTime'>
): number {
  // Sheet 與 Telegram 看到的是 rocDateTime 顯示時間；hidden timestamp
  // 若時區表示不同，不應讓同一顯示事件被判成相隔數小時。
  const fromRoc = parseNaiveTaipeiDateTime(entry.rocDateTime);
  if (Number.isFinite(fromRoc)) return fromRoc;
  return parseTimestampValue(entry.timestamp);
}

function normalizeText(value: unknown): string {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .replace(/^'+/, '')
    .replace(/[－—–]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeNote(note: unknown): string {
  const text = normalizeText(note)
    // 金額千分位寫法不應造成指紋不同：NT$1,000,000 = NT$1000000。
    .replace(/(\d),(?=\d)/g, '$1');
  if (!text.includes(';')) return text;
  // 批次刪除／批次匯入明細順序可能因清單順序不同而不同，
  // 指紋比對時排序分段，避免同批事件因順序不同漏去重。
  const colonIndex = text.indexOf(':');
  const prefix = colonIndex >= 0 ? text.slice(0, colonIndex + 1) : '';
  const body = colonIndex >= 0 ? text.slice(colonIndex + 1) : text;
  return (
    prefix +
    body
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .sort()
      .join(';')
  );
}

function parseAmount(value: unknown): number {
  if (typeof value === 'number') return value;
  const text = normalizeText(value)
    .replace(/^NT\$/i, '')
    .replace(/,/g, '')
    .trim();
  if (!text || text === '-' || text === '未決標' || text === '未確定') return Number.NaN;
  return Number(text);
}

function normalizeAmount(value: unknown, emptyValue = ''): string {
  const num = parseAmount(value);
  return Number.isFinite(num) ? String(Math.round(num)) : emptyValue;
}

function normalizeAwardAmount(value: unknown): string {
  const num = parseAmount(value);
  // Sheet 語意上 undefined/null/''/'未決標'/0 都表示尚無決標金額；
  // 舊指紋把 undefined 與 0 分開，是顯示相同卻去重失敗的入口之一。
  return Number.isFinite(num) && Math.round(num) !== 0 ? String(Math.round(num)) : '';
}

export function historyEventFingerprint(entry: CaseHistoryEntry): string {
  return [
    normalizeText(entry.action),
    normalizeAmount(entry.fiscalYear),
    normalizeText(entry.budgetCode),
    normalizeText(entry.caseNumber),
    normalizeText(entry.caseName),
    normalizeText(entry.category),
    normalizeAmount(entry.budgetAmount, '0'),
    normalizeAwardAmount(entry.awardAmount),
    normalizeAmount(entry.reimbursedAmount, '0'),
    normalizeText(entry.lastStageName),
    normalizeNote(entry.note)
  ].join('::');
}

/** 同一主體（案件或預算項目）鍵，用來判斷中間是否有重新建立事件。 */
export function historySubjectKey(entry: CaseHistoryEntry): string {
  const budgetCode = normalizeText(entry.budgetCode);
  const caseNumber = normalizeText(entry.caseNumber);
  return [
    normalizeAmount(entry.fiscalYear),
    budgetCode || caseNumber,
    caseNumber,
    budgetCode || caseNumber ? '' : normalizeText(entry.caseName)
  ].join('::');
}

function isLifecycleReset(candidateAction: string, interveningAction: string): boolean {
  if (candidateAction === 'deleted') return interveningAction === 'created';
  if (candidateAction === 'created') return interveningAction === 'deleted';
  if (candidateAction === 'updated') {
    return interveningAction === 'created' || interveningAction === 'deleted';
  }
  return interveningAction !== candidateAction;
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
  let latestResetTime = Number.NEGATIVE_INFINITY;

  for (const entry of existing) {
    if (entry.id && candidate.id && entry.id === candidate.id) return true;
    const time = parseHistoryTime(entry);
    if (!Number.isFinite(time) || time > candidateTime) continue;
    if (historyEventFingerprint(entry) === fingerprint) {
      if (time > latestSameFingerprintTime) latestSameFingerprintTime = time;
    } else if (
      historySubjectKey(entry) === subjectKey &&
      isLifecycleReset(candidate.action, entry.action) &&
      time > latestResetTime
    ) {
      latestResetTime = time;
    }
  }

  if (!Number.isFinite(latestSameFingerprintTime)) return false;
  if (candidateTime - latestSameFingerprintTime > windowMs) return false;
  // 刪除後重新建立、再刪除是合法重複操作；夾一筆 updated 不算重建。
  if (latestResetTime > latestSameFingerprintTime) return false;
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
 *
 * 預設全量去重。完整 Sheet 匯出本來就覆寫整張 Case_History，
 * 若只清最近 24 小時，Ko 隔天才同步時舊重複列會永遠留著；
 * 移除的是較新的重複列且時間不晚於既有 watermark，不會讓
 * Telegram 重推舊事件。recentMs 仍保留給需要限制範圍的呼叫端，
 * 且 cutoff 以 min(newest, now+5分鐘) 計算，未來時間戳不能讓
 * cutoff 被推到重複列之後而失效。
 */
export function dedupeCaseHistory(
  entries: CaseHistoryEntry[] = [],
  options?: { windowMs?: number; recentMs?: number; nowMs?: number }
): CaseHistoryEntry[] {
  const windowMs = options?.windowMs ?? HISTORY_DEDUPE_WINDOW_MS;
  const recentMs = options?.recentMs ?? Number.POSITIVE_INFINITY;
  if (entries.length <= 1) return entries;

  const times = entries.map((entry) => parseHistoryTime(entry));
  const finiteTimes = times.filter((t) => Number.isFinite(t));
  const newestTime = finiteTimes.length ? Math.max(...finiteTimes) : Number.NEGATIVE_INFINITY;
  const nowMs = options?.nowMs ?? Date.now();
  const referenceTime = Number.isFinite(newestTime)
    ? Math.min(newestTime, nowMs + 5 * 60 * 1000)
    : Number.NEGATIVE_INFINITY;
  const recentCutoff = Number.isFinite(referenceTime)
    ? referenceTime - recentMs
    : Number.NEGATIVE_INFINITY;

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

/**
 * 完整匯出用合併：incoming（App/Firestore）優先，既有 Sheet 列補齊
 * 本機沒有的歷程，再全量去重並依顯示時間最新在前排序。
 * 這讓匯出端即使本機 history 不完整，也能真正覆寫並移除 Sheet
 * 上的重複列，而不是把舊列原樣留著或把歷程洗掉。
 */
export function mergeCaseHistoryEntries(
  incoming: CaseHistoryEntry[] = [],
  existing: CaseHistoryEntry[] = []
): CaseHistoryEntry[] {
  const deduped = dedupeCaseHistory([...incoming, ...existing]);
  return deduped
    .map((entry, index) => ({ entry, index, time: parseHistoryTime(entry) }))
    .sort((a, b) => {
      const at = Number.isFinite(a.time) ? a.time : Number.NEGATIVE_INFINITY;
      const bt = Number.isFinite(b.time) ? b.time : Number.NEGATIVE_INFINITY;
      return bt - at || a.index - b.index;
    })
    .map((item) => item.entry);
}

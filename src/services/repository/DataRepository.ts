/**
 * @file src/services/repository/DataRepository.ts
 * @description 資料存取抽象層（Repository Pattern），徹底解耦「前端 UI 業務模組」與「底層儲存引擎」。
 * 支援兩種儲存引擎無痛切換：
 * 1. LocalStorageRepository：預設本機／PWA／iOS & Android 離線儲存模式
 * 2. RemoteApiRepository：標準 RESTful API 遠端連線模式（供後續自架 Node.js / Express / PostgreSQL 伺服器直接對接，UI 零改動即可移植）
 */
import { BudgetItem, CaseHistoryEntry, ProcurementCase } from '../../types/procurement';
import { migrateCaseToLatestNodes } from '../procurementDefaults';

export type StorageEngineMode = 'local' | 'remote_api';

export interface ServerConnectionConfig {
  engineMode: StorageEngineMode;
  apiBaseUrl: string;
}

export interface RepositorySnapshot {
  cases: ProcurementCase[];
  budgets: BudgetItem[];
  caseHistory: CaseHistoryEntry[];
  sheetUrl: string;
  lastDriveSyncAt: string;
}

export interface HealthCheckResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

export interface IDataRepository {
  readonly mode: StorageEngineMode;
  loadSnapshot(): Promise<RepositorySnapshot>;
  loadSnapshotSync(): RepositorySnapshot;
  saveCases(cases: ProcurementCase[]): Promise<void>;
  saveBudgets(budgets: BudgetItem[]): Promise<void>;
  saveCaseHistory(history: CaseHistoryEntry[]): Promise<void>;
  saveMeta(patch: { sheetUrl?: string; lastDriveSyncAt?: string }): Promise<void>;
  healthCheck(): Promise<HealthCheckResult>;
}

export type CloudSyncMode = 'manual_commit' | 'auto_bidirectional';

export interface PendingCloudChangeCounts {
  dirtyCasesCount: number;
  deletedCasesCount: number;
  dirtyBudgetsCount: number;
  deletedBudgetsCount: number;
  totalCount: number;
}

export const STORAGE_KEYS = {
  CASES: 'gov_procurement_cases_v2',
  BUDGETS: 'gov_procurement_budgets_v1',
  CASE_HISTORY: 'gov_procurement_case_history_v1',
  SHEET_URL: 'gov_procurement_sheet_url_v2',
  DRIVE_SYNC_AT: 'gov_procurement_drive_sync_at_v1',
  SERVER_CONFIG: 'gov_procurement_server_config_v1',
  SEEDED_116: 'gov_procurement_seeded_116_v1',
  DRIVE_VERIFY_RESET_116: 'gov_procurement_reset_116_node11_v1',
  PENDING_DIRTY_CASES: 'gov_procurement_pending_dirty_cases_v1',
  PENDING_DELETED_CASES: 'gov_procurement_pending_deleted_cases_v1',
  PENDING_DIRTY_BUDGETS: 'gov_procurement_pending_dirty_budgets_v1',
  PENDING_DELETED_BUDGETS: 'gov_procurement_pending_deleted_budgets_v1',
  CLOUD_SYNC_MODE: 'gov_procurement_cloud_sync_mode_v1',
  CLOUD_SYNC_MODE_V2_MIGRATED: 'gov_procurement_cloud_sync_mode_v2_migrated'
} as const;

const memoryDirtyCaseIds = new Set<string>();
const memoryDeletedCaseIds = new Set<string>();
const memoryDirtyBudgetIds = new Set<string>();
const memoryDeletedBudgetIds = new Set<string>();
let memoryCloudSyncMode: CloudSyncMode | null = null;

const pendingDirtyListeners = new Set<(ids: Set<string>) => void>();
const pendingCountListeners = new Set<(counts: PendingCloudChangeCounts) => void>();
const cloudSyncModeListeners = new Set<(mode: CloudSyncMode) => void>();

function sanitizeTrackingId(id: string): string {
  return String(id || '')
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .slice(0, 128);
}

function loadIdSetFromStore(storageKey: string, memorySet: Set<string>): Set<string> {
  const result = new Set<string>(memorySet);
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          parsed.forEach((id) => {
            if (typeof id === 'string' && id.trim()) {
              result.add(sanitizeTrackingId(id));
            }
          });
        }
      }
    }
  } catch {
    // ignore storage read errors
  }
  return result;
}

function persistIdSetToStore(
  storageKey: string,
  memorySet: Set<string>,
  nextSet: Set<string>
): void {
  memorySet.clear();
  nextSet.forEach((id) => memorySet.add(id));
  try {
    if (typeof localStorage !== 'undefined') {
      if (nextSet.size === 0) {
        localStorage.removeItem(storageKey);
      } else {
        localStorage.setItem(storageKey, JSON.stringify(Array.from(nextSet)));
      }
    }
  } catch {
    // ignore storage quota errors
  }
}

export function loadPendingDirtyCaseIds(): Set<string> {
  return loadIdSetFromStore(STORAGE_KEYS.PENDING_DIRTY_CASES, memoryDirtyCaseIds);
}

export function loadPendingDeletedCaseIds(): Set<string> {
  return loadIdSetFromStore(STORAGE_KEYS.PENDING_DELETED_CASES, memoryDeletedCaseIds);
}

export function loadPendingDirtyBudgetIds(): Set<string> {
  return loadIdSetFromStore(STORAGE_KEYS.PENDING_DIRTY_BUDGETS, memoryDirtyBudgetIds);
}

export function loadPendingDeletedBudgetIds(): Set<string> {
  return loadIdSetFromStore(STORAGE_KEYS.PENDING_DELETED_BUDGETS, memoryDeletedBudgetIds);
}

export function loadPendingCloudChangeCounts(): PendingCloudChangeCounts {
  const dirtyCases = loadPendingDirtyCaseIds();
  const deletedCases = loadPendingDeletedCaseIds();
  const dirtyBudgets = loadPendingDirtyBudgetIds();
  const deletedBudgets = loadPendingDeletedBudgetIds();
  return {
    dirtyCasesCount: dirtyCases.size,
    deletedCasesCount: deletedCases.size,
    dirtyBudgetsCount: dirtyBudgets.size,
    deletedBudgetsCount: deletedBudgets.size,
    totalCount: dirtyCases.size + deletedCases.size + dirtyBudgets.size + deletedBudgets.size
  };
}

function notifyPendingSubscribers(): void {
  const dirtyCasesSnapshot = loadPendingDirtyCaseIds();
  pendingDirtyListeners.forEach((listener) => {
    try {
      listener(new Set(dirtyCasesSnapshot));
    } catch {
      // ignore listener errors
    }
  });
  const counts = loadPendingCloudChangeCounts();
  pendingCountListeners.forEach((listener) => {
    try {
      listener({ ...counts });
    } catch {
      // ignore listener errors
    }
  });
}

export function subscribePendingDirtyCaseIds(
  listener: (ids: Set<string>) => void
): () => void {
  pendingDirtyListeners.add(listener);
  listener(loadPendingDirtyCaseIds());
  return () => {
    pendingDirtyListeners.delete(listener);
  };
}

export function subscribePendingCloudChangeCounts(
  listener: (counts: PendingCloudChangeCounts) => void
): () => void {
  pendingCountListeners.add(listener);
  listener(loadPendingCloudChangeCounts());
  return () => {
    pendingCountListeners.delete(listener);
  };
}

export function markPendingDirtyCaseIds(caseIds: string[]): void {
  if (!caseIds || caseIds.length === 0) return;
  const currentDirty = loadPendingDirtyCaseIds();
  const currentDeleted = loadPendingDeletedCaseIds();
  let changed = false;
  let deletedChanged = false;
  caseIds.forEach((id) => {
    const clean = sanitizeTrackingId(id);
    if (!clean) return;
    if (!currentDirty.has(clean)) {
      currentDirty.add(clean);
      changed = true;
    }
    if (currentDeleted.delete(clean)) {
      deletedChanged = true;
    }
  });
  if (changed) {
    persistIdSetToStore(STORAGE_KEYS.PENDING_DIRTY_CASES, memoryDirtyCaseIds, currentDirty);
  }
  if (deletedChanged) {
    persistIdSetToStore(STORAGE_KEYS.PENDING_DELETED_CASES, memoryDeletedCaseIds, currentDeleted);
  }
  if (changed || deletedChanged) {
    notifyPendingSubscribers();
  }
}

export function clearPendingDirtyCaseIds(caseIds?: string[]): void {
  if (!caseIds) {
    persistIdSetToStore(STORAGE_KEYS.PENDING_DIRTY_CASES, memoryDirtyCaseIds, new Set());
    notifyPendingSubscribers();
    return;
  }
  if (caseIds.length === 0) return;
  const current = loadPendingDirtyCaseIds();
  let changed = false;
  caseIds.forEach((id) => {
    const clean = sanitizeTrackingId(id);
    if (clean && current.delete(clean)) {
      changed = true;
    }
  });
  if (changed) {
    persistIdSetToStore(STORAGE_KEYS.PENDING_DIRTY_CASES, memoryDirtyCaseIds, current);
    notifyPendingSubscribers();
  }
}

export function markPendingDeletedCaseIds(caseIds: string[]): void {
  if (!caseIds || caseIds.length === 0) return;
  const currentDeleted = loadPendingDeletedCaseIds();
  const currentDirty = loadPendingDirtyCaseIds();
  let deletedChanged = false;
  let dirtyChanged = false;
  caseIds.forEach((id) => {
    const clean = sanitizeTrackingId(id);
    if (!clean) return;
    if (!currentDeleted.has(clean)) {
      currentDeleted.add(clean);
      deletedChanged = true;
    }
    if (currentDirty.delete(clean)) {
      dirtyChanged = true;
    }
  });
  if (deletedChanged) {
    persistIdSetToStore(STORAGE_KEYS.PENDING_DELETED_CASES, memoryDeletedCaseIds, currentDeleted);
  }
  if (dirtyChanged) {
    persistIdSetToStore(STORAGE_KEYS.PENDING_DIRTY_CASES, memoryDirtyCaseIds, currentDirty);
  }
  if (deletedChanged || dirtyChanged) {
    notifyPendingSubscribers();
  }
}

export function clearPendingDeletedCaseIds(caseIds?: string[]): void {
  if (!caseIds) {
    persistIdSetToStore(STORAGE_KEYS.PENDING_DELETED_CASES, memoryDeletedCaseIds, new Set());
    notifyPendingSubscribers();
    return;
  }
  if (caseIds.length === 0) return;
  const current = loadPendingDeletedCaseIds();
  let changed = false;
  caseIds.forEach((id) => {
    const clean = sanitizeTrackingId(id);
    if (clean && current.delete(clean)) {
      changed = true;
    }
  });
  if (changed) {
    persistIdSetToStore(STORAGE_KEYS.PENDING_DELETED_CASES, memoryDeletedCaseIds, current);
    notifyPendingSubscribers();
  }
}

export function markPendingDirtyBudgetIds(budgetIds: string[]): void {
  if (!budgetIds || budgetIds.length === 0) return;
  const currentDirty = loadPendingDirtyBudgetIds();
  const currentDeleted = loadPendingDeletedBudgetIds();
  let changed = false;
  let deletedChanged = false;
  budgetIds.forEach((id) => {
    const clean = sanitizeTrackingId(id);
    if (!clean) return;
    if (!currentDirty.has(clean)) {
      currentDirty.add(clean);
      changed = true;
    }
    if (currentDeleted.delete(clean)) {
      deletedChanged = true;
    }
  });
  if (changed) {
    persistIdSetToStore(STORAGE_KEYS.PENDING_DIRTY_BUDGETS, memoryDirtyBudgetIds, currentDirty);
  }
  if (deletedChanged) {
    persistIdSetToStore(
      STORAGE_KEYS.PENDING_DELETED_BUDGETS,
      memoryDeletedBudgetIds,
      currentDeleted
    );
  }
  if (changed || deletedChanged) {
    notifyPendingSubscribers();
  }
}

export function clearPendingDirtyBudgetIds(budgetIds?: string[]): void {
  if (!budgetIds) {
    persistIdSetToStore(STORAGE_KEYS.PENDING_DIRTY_BUDGETS, memoryDirtyBudgetIds, new Set());
    notifyPendingSubscribers();
    return;
  }
  if (budgetIds.length === 0) return;
  const current = loadPendingDirtyBudgetIds();
  let changed = false;
  budgetIds.forEach((id) => {
    const clean = sanitizeTrackingId(id);
    if (clean && current.delete(clean)) {
      changed = true;
    }
  });
  if (changed) {
    persistIdSetToStore(STORAGE_KEYS.PENDING_DIRTY_BUDGETS, memoryDirtyBudgetIds, current);
    notifyPendingSubscribers();
  }
}

export function markPendingDeletedBudgetIds(budgetIds: string[]): void {
  if (!budgetIds || budgetIds.length === 0) return;
  const currentDeleted = loadPendingDeletedBudgetIds();
  const currentDirty = loadPendingDirtyBudgetIds();
  let deletedChanged = false;
  let dirtyChanged = false;
  budgetIds.forEach((id) => {
    const clean = sanitizeTrackingId(id);
    if (!clean) return;
    if (!currentDeleted.has(clean)) {
      currentDeleted.add(clean);
      deletedChanged = true;
    }
    if (currentDirty.delete(clean)) {
      dirtyChanged = true;
    }
  });
  if (deletedChanged) {
    persistIdSetToStore(
      STORAGE_KEYS.PENDING_DELETED_BUDGETS,
      memoryDeletedBudgetIds,
      currentDeleted
    );
  }
  if (dirtyChanged) {
    persistIdSetToStore(STORAGE_KEYS.PENDING_DIRTY_BUDGETS, memoryDirtyBudgetIds, currentDirty);
  }
  if (deletedChanged || dirtyChanged) {
    notifyPendingSubscribers();
  }
}

export function clearPendingDeletedBudgetIds(budgetIds?: string[]): void {
  if (!budgetIds) {
    persistIdSetToStore(STORAGE_KEYS.PENDING_DELETED_BUDGETS, memoryDeletedBudgetIds, new Set());
    notifyPendingSubscribers();
    return;
  }
  if (budgetIds.length === 0) return;
  const current = loadPendingDeletedBudgetIds();
  let changed = false;
  budgetIds.forEach((id) => {
    const clean = sanitizeTrackingId(id);
    if (clean && current.delete(clean)) {
      changed = true;
    }
  });
  if (changed) {
    persistIdSetToStore(STORAGE_KEYS.PENDING_DELETED_BUDGETS, memoryDeletedBudgetIds, current);
    notifyPendingSubscribers();
  }
}

/**
 * 只清除 dirty marker，保留 pending-delete marker。
 * B-07：刪除 marker 只能在 master + legacy 刪除操作成功後由同步引擎
 * 逐筆清除；forceSyncNow 成功後若整包清除，快照未到齊或 legacy 尚未
 * 清完的刪除會被遺忘，之後 merge 把已刪資料帶回。
 */
export function clearPendingDirtyCloudChanges(): void {
  persistIdSetToStore(STORAGE_KEYS.PENDING_DIRTY_CASES, memoryDirtyCaseIds, new Set());
  persistIdSetToStore(STORAGE_KEYS.PENDING_DIRTY_BUDGETS, memoryDirtyBudgetIds, new Set());
  notifyPendingSubscribers();
}

export function clearAllPendingCloudChanges(): void {
  persistIdSetToStore(STORAGE_KEYS.PENDING_DIRTY_CASES, memoryDirtyCaseIds, new Set());
  persistIdSetToStore(STORAGE_KEYS.PENDING_DELETED_CASES, memoryDeletedCaseIds, new Set());
  persistIdSetToStore(STORAGE_KEYS.PENDING_DIRTY_BUDGETS, memoryDirtyBudgetIds, new Set());
  persistIdSetToStore(STORAGE_KEYS.PENDING_DELETED_BUDGETS, memoryDeletedBudgetIds, new Set());
  notifyPendingSubscribers();
}

export function loadCloudSyncMode(): CloudSyncMode {
  if (memoryCloudSyncMode) return memoryCloudSyncMode;
  try {
    if (typeof localStorage !== 'undefined') {
      const migratedV2 = localStorage.getItem(STORAGE_KEYS.CLOUD_SYNC_MODE_V2_MIGRATED);
      const raw = localStorage.getItem(STORAGE_KEYS.CLOUD_SYNC_MODE);
      if (!migratedV2) {
        localStorage.setItem(STORAGE_KEYS.CLOUD_SYNC_MODE_V2_MIGRATED, 'done');
        localStorage.setItem(STORAGE_KEYS.CLOUD_SYNC_MODE, 'auto_bidirectional');
        memoryCloudSyncMode = 'auto_bidirectional';
        return 'auto_bidirectional';
      }
      if (raw === 'auto_bidirectional' || raw === 'manual_commit') {
        memoryCloudSyncMode = raw;
        return raw;
      }
    }
  } catch {
    // ignore storage read errors
  }
  memoryCloudSyncMode = 'auto_bidirectional';
  return 'auto_bidirectional';
}

export function saveCloudSyncMode(mode: CloudSyncMode): void {
  memoryCloudSyncMode = mode;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEYS.CLOUD_SYNC_MODE, mode);
    }
  } catch {
    // ignore storage quota errors
  }
  cloudSyncModeListeners.forEach((listener) => {
    try {
      listener(mode);
    } catch {
      // ignore listener errors
    }
  });
}

export function subscribeCloudSyncMode(listener: (mode: CloudSyncMode) => void): () => void {
  cloudSyncModeListeners.add(listener);
  listener(loadCloudSyncMode());
  return () => {
    cloudSyncModeListeners.delete(listener);
  };
}

export function markLocalDefaultsSeeded(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEYS.SEEDED_116, 'done');
      localStorage.setItem(STORAGE_KEYS.DRIVE_VERIFY_RESET_116, 'done');
    }
  } catch {
    // ignore storage quota errors
  }
}

export function loadServerConfig(): ServerConnectionConfig {
  const envUrl =
    (typeof window !== 'undefined' && typeof (window as any).__TFD_API_BASE_URL__ === 'string'
      ? (window as any).__TFD_API_BASE_URL__
      : '') || '';
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEYS.SERVER_CONFIG) : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        engineMode: parsed.engineMode === 'remote_api' ? 'remote_api' : 'local',
        apiBaseUrl: typeof parsed.apiBaseUrl === 'string' ? parsed.apiBaseUrl : envUrl
      };
    }
  } catch (e) {
    console.warn('讀取伺服器連線組態失敗:', e);
  }
  return {
    engineMode: envUrl ? 'remote_api' : 'local',
    apiBaseUrl: envUrl
  };
}

export function saveServerConfig(config: ServerConnectionConfig): void {
  try {
    localStorage.setItem(STORAGE_KEYS.SERVER_CONFIG, JSON.stringify(config));
  } catch (e) {
    console.error('儲存伺服器連線組態失敗:', e);
  }
}

/**
 * 本機／PWA 離線儲存庫實作
 */
export class LocalStorageRepository implements IDataRepository {
  readonly mode: StorageEngineMode = 'local';

  loadSnapshotSync(): RepositorySnapshot {
    let cases: ProcurementCase[] = [];
    let budgets: BudgetItem[] = [];
    let caseHistory: CaseHistoryEntry[] = [];
    let sheetUrl = '';
    let lastDriveSyncAt = '';

    try {
      const savedCases = localStorage.getItem(STORAGE_KEYS.CASES);
      if (savedCases !== null) {
        const parsed = JSON.parse(savedCases);
        if (Array.isArray(parsed)) {
          cases = parsed.map((c) => migrateCaseToLatestNodes(c));
        }
      }
    } catch (e) {
      console.warn('讀取本機快取採購案件失敗:', e);
    }

    try {
      const savedBudgets = localStorage.getItem(STORAGE_KEYS.BUDGETS);
      if (savedBudgets !== null) {
        const parsed = JSON.parse(savedBudgets);
        if (Array.isArray(parsed)) {
          budgets = parsed;
        }
      }
    } catch (e) {
      console.warn('讀取本機快取預算項目失敗:', e);
    }

    try {
      if (localStorage.getItem(STORAGE_KEYS.SEEDED_116) !== 'done') {
        localStorage.setItem(STORAGE_KEYS.SEEDED_116, 'done');
      }
      if (localStorage.getItem(STORAGE_KEYS.DRIVE_VERIFY_RESET_116) !== 'done') {
        localStorage.setItem(STORAGE_KEYS.DRIVE_VERIFY_RESET_116, 'done');
      }
    } catch {
      // ignore storage quota errors
    }

    try {
      const savedHistory = localStorage.getItem(STORAGE_KEYS.CASE_HISTORY);
      if (savedHistory) {
        const parsed = JSON.parse(savedHistory);
        if (Array.isArray(parsed)) {
          caseHistory = parsed;
        }
      }
    } catch (e) {
      console.warn('讀取本機快取異動歷程失敗:', e);
    }

    try {
      sheetUrl = localStorage.getItem(STORAGE_KEYS.SHEET_URL) || '';
      lastDriveSyncAt = localStorage.getItem(STORAGE_KEYS.DRIVE_SYNC_AT) || '';
    } catch {
      // ignore
    }

    return { cases, budgets, caseHistory, sheetUrl, lastDriveSyncAt };
  }

  async loadSnapshot(): Promise<RepositorySnapshot> {
    return this.loadSnapshotSync();
  }

  async saveCases(cases: ProcurementCase[]): Promise<void> {
    try {
      localStorage.setItem(STORAGE_KEYS.CASES, JSON.stringify(cases));
    } catch (e) {
      console.error('儲存採購資料至本機快取失敗:', e);
    }
  }

  async saveBudgets(budgets: BudgetItem[]): Promise<void> {
    try {
      localStorage.setItem(STORAGE_KEYS.BUDGETS, JSON.stringify(budgets));
    } catch (e) {
      console.error('儲存預算資料至本機快取失敗:', e);
    }
  }

  async saveCaseHistory(history: CaseHistoryEntry[]): Promise<void> {
    try {
      localStorage.setItem(STORAGE_KEYS.CASE_HISTORY, JSON.stringify(history));
    } catch (e) {
      console.error('儲存採購異動歷程至本機快取失敗:', e);
    }
  }

  async saveMeta(patch: { sheetUrl?: string; lastDriveSyncAt?: string }): Promise<void> {
    try {
      if (patch.sheetUrl !== undefined) {
        localStorage.setItem(STORAGE_KEYS.SHEET_URL, patch.sheetUrl);
      }
      if (patch.lastDriveSyncAt !== undefined) {
        localStorage.setItem(STORAGE_KEYS.DRIVE_SYNC_AT, patch.lastDriveSyncAt);
      }
    } catch (e) {
      console.error('儲存系統中繼資料失敗:', e);
    }
  }

  async healthCheck(): Promise<HealthCheckResult> {
    return {
      ok: true,
      latencyMs: 1,
      message: '本機離線儲存引擎（LocalStorage / PWA 快取）運作正常'
    };
  }
}

/**
 * 自架後端 REST API 儲存庫實作（搭配本機離線快取鏡像，斷網仍可查閱）
 * 標準端點規範：
 * - GET  /api/health
 * - GET  /api/bootstrap  -> 回傳 { cases, budgets, sheetUrl, lastDriveSyncAt }
 * - PUT  /api/cases      -> 傳送 { cases }
 * - PUT  /api/budgets    -> 傳送 { budgets }
 * - PUT  /api/meta       -> 傳送 { sheetUrl, lastDriveSyncAt }
 */
export class RemoteApiRepository implements IDataRepository {
  readonly mode: StorageEngineMode = 'remote_api';
  private readonly localFallback = new LocalStorageRepository();
  private readonly baseUrl: string;

  constructor(config: ServerConnectionConfig) {
    this.baseUrl = config.apiBaseUrl.trim().replace(/\/+$/, '');
  }

  private buildHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json'
    };
  }

  loadSnapshotSync(): RepositorySnapshot {
    return this.localFallback.loadSnapshotSync();
  }

  async loadSnapshot(): Promise<RepositorySnapshot> {
    if (!this.baseUrl) {
      return this.localFallback.loadSnapshotSync();
    }
    try {
      const res = await fetch(`${this.baseUrl}/api/bootstrap`, {
        headers: this.buildHeaders()
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      const data = await res.json();
      const snapshot: RepositorySnapshot = {
        cases: Array.isArray(data.cases)
          ? data.cases.map((c: ProcurementCase) => migrateCaseToLatestNodes(c))
          : this.localFallback.loadSnapshotSync().cases,
        budgets: Array.isArray(data.budgets)
          ? data.budgets
          : this.localFallback.loadSnapshotSync().budgets,
        caseHistory: Array.isArray(data.caseHistory)
          ? data.caseHistory
          : this.localFallback.loadSnapshotSync().caseHistory,
        sheetUrl: typeof data.sheetUrl === 'string' ? data.sheetUrl : '',
        lastDriveSyncAt: typeof data.lastDriveSyncAt === 'string' ? data.lastDriveSyncAt : ''
      };
      // 鏡像同步至本機作為離線緩衝
      await this.localFallback.saveCases(snapshot.cases);
      await this.localFallback.saveBudgets(snapshot.budgets);
      await this.localFallback.saveCaseHistory(snapshot.caseHistory);
      await this.localFallback.saveMeta({
        sheetUrl: snapshot.sheetUrl,
        lastDriveSyncAt: snapshot.lastDriveSyncAt
      });
      return snapshot;
    } catch (e) {
      console.warn('遠端自架伺服器讀取失敗，暫時降級使用本機離線快取:', e);
      return this.localFallback.loadSnapshotSync();
    }
  }

  async saveCases(cases: ProcurementCase[]): Promise<void> {
    await this.localFallback.saveCases(cases);
    if (!this.baseUrl) return;
    try {
      await fetch(`${this.baseUrl}/api/cases`, {
        method: 'PUT',
        headers: this.buildHeaders(),
        body: JSON.stringify({ cases })
      });
    } catch (e) {
      console.warn('遠端採購主檔寫入失敗（已保留於本機離線緩衝）:', e);
    }
  }

  async saveBudgets(budgets: BudgetItem[]): Promise<void> {
    await this.localFallback.saveBudgets(budgets);
    if (!this.baseUrl) return;
    try {
      await fetch(`${this.baseUrl}/api/budgets`, {
        method: 'PUT',
        headers: this.buildHeaders(),
        body: JSON.stringify({ budgets })
      });
    } catch (e) {
      console.warn('遠端預算主檔寫入失敗（已保留於本機離線緩衝）:', e);
    }
  }

  async saveCaseHistory(history: CaseHistoryEntry[]): Promise<void> {
    await this.localFallback.saveCaseHistory(history);
    if (!this.baseUrl) return;
    try {
      await fetch(`${this.baseUrl}/api/history`, {
        method: 'PUT',
        headers: this.buildHeaders(),
        body: JSON.stringify({ caseHistory: history })
      });
    } catch (e) {
      console.warn('遠端採購異動歷程寫入失敗（已保留於本機離線緩衝）:', e);
    }
  }

  async saveMeta(patch: { sheetUrl?: string; lastDriveSyncAt?: string }): Promise<void> {
    await this.localFallback.saveMeta(patch);
    if (!this.baseUrl) return;
    try {
      await fetch(`${this.baseUrl}/api/meta`, {
        method: 'PUT',
        headers: this.buildHeaders(),
        body: JSON.stringify(patch)
      });
    } catch (e) {
      console.warn('遠端中繼資料寫入失敗:', e);
    }
  }

  async healthCheck(): Promise<HealthCheckResult> {
    if (!this.baseUrl) {
      return {
        ok: false,
        latencyMs: 0,
        message: '尚未填入自架伺服器 API 網址（例如 https://procurement.tfd.gov.tw）'
      };
    }
    const start = performance.now();
    try {
      const res = await fetch(`${this.baseUrl}/api/health`, {
        headers: this.buildHeaders()
      });
      const latencyMs = Math.round(performance.now() - start);
      if (!res.ok) {
        return {
          ok: false,
          latencyMs,
          message: `伺服器回應錯誤：HTTP ${res.status}`
        };
      }
      return {
        ok: true,
        latencyMs,
        message: `已成功連線自架後端伺服器（延遲 ${latencyMs} ms）`
      };
    } catch (err: any) {
      return {
        ok: false,
        latencyMs: Math.round(performance.now() - start),
        message: `無法連線至伺服器：${err?.message || '請確認 CORS 或網路位址'}`
      };
    }
  }
}

export function createRepository(config?: ServerConnectionConfig): IDataRepository {
  const activeConfig = config || loadServerConfig();
  if (activeConfig.engineMode === 'remote_api' && activeConfig.apiBaseUrl.trim()) {
    return new RemoteApiRepository(activeConfig);
  }
  return new LocalStorageRepository();
}

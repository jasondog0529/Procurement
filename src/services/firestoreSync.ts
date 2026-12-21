/**
 * @file src/services/firestoreSync.ts
 * @description Cloud Firestore 團隊共用工作區暨 RBAC 跨裝置即時自動同步引擎（對齊 Google Sheet 總庫六分頁關聯架構）。
 * 路徑結構（/workspaces/tfd_telecom_main/...）：
 * - Workspace_Meta/workspace（工作區初始化狀態、Google Sheet 連結、共用 Drive 根目錄與唯一年度資料夾映射）
 * - Permission_Management/{memberId}（團隊授權成員、角色預設與細部權限設定）
 * - Visual_Dashboard/summary（總庫視覺化儀表板即時彙總指標）
 * - Budget_Master/{budgetId}（上層年度預算科目主檔暨即時動支／核銷彙算）
 * - Case_Master/{caseId}（採購案件主檔、母案／後續擴充關聯、承辦人歸屬）
 * - Case_Timeline/{timelineId}（22 個法定節點明細，完成日與檔案驗證嚴格依 Google Drive 階段資料夾為準）
 * - Payment_Reimbursement/{paymentId}（履約分期計價與 15 日法定撥付核銷明細）
 * - Case_History/{historyId}（案件新增、變更與刪除稽核歷程）
 * - presence/{uid}（團隊協作即時在線狀態）
 * 並向下相容舊版 /workspaces/tfd_telecom_main/{meta,members,cases,budgets,caseHistory} 與 /users/{uid}/... 自動遷移。
 */
import { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  DocumentData,
  DocumentReference,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  onSnapshot,
  Query,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch
} from 'firebase/firestore';
import { auth, db } from './firebaseAuth';
import {
  BudgetItem,
  CaseHistoryEntry,
  PerformancePaymentInstallment,
  ProcurementCase,
  TimelineNode,
  VisualDashboardSummary
} from '../types/procurement';
import {
  clearAllPendingCloudChanges,
  clearPendingDeletedBudgetIds,
  clearPendingDirtyCloudChanges,
  clearPendingDeletedCaseIds,
  clearPendingDirtyBudgetIds,
  clearPendingDirtyCaseIds,
  CloudSyncMode,
  loadCloudSyncMode,
  loadPendingDeletedBudgetIds,
  loadPendingDeletedCaseIds,
  loadPendingDirtyBudgetIds,
  loadPendingDirtyCaseIds,
  RepositorySnapshot
} from './repository/DataRepository';
import {
  collectDeletedBudgetTombstoneKeys,
  isBudgetTombstoned
} from './deletionTombstones';
import {
  assessListShrink,
  filterPendingDeletedFromSnapshot,
  mergeCloudCasesRespectingDirty
} from './syncGuards';
import {
  dedupeCaseHistory,
  isDuplicateHistoryEntry,
  parseHistoryTime
} from './historyDedupe';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  canUserEditBilling,
  canUserEditCase,
  cloneRolePermissions,
  createBootstrapAdminMember,
  emailToMemberDocId,
  LEGACY_TEAM_COLLECTIONS,
  normalizeEmail,
  resolveWorkspaceAccess,
  RolePermissions,
  TEAM_COLLECTIONS,
  TEAM_WORKSPACE_ID,
  TeamRole,
  WorkspaceAccessState,
  WorkspaceMember
} from './permissions';
import { get116StarterProcurementCases, getInitialProcurementCases } from './procurementDefaults';
import {
  computeVisualDashboardSummary,
  get116FireTelcomBudgetItems,
  getInitialBudgetItems
} from './budgetDefaults';
import {
  areYearFolderMapsEqual,
  buildCaseTimelineUpdatePayload,
  buildPaymentReimbursementUpdatePayload,
  buildTeamBudgetRollupPayload,
  buildTeamBudgetUpdatePayload,
  buildTeamCaseUpdatePayload,
  clampString,
  computeBudgetFingerprint,
  computeCaseFingerprint,
  docDataToPaymentInstallment,
  docDataToTimelineNode,
  ExistingCloudBudgetMeta,
  ExistingCloudCaseMeta,
  ExistingCloudChildMeta,
  extractBudgetCloudMeta,
  extractCaseCloudMeta,
  extractChildCloudMeta,
  isFirestoreTimestamp,
  isPermissionDeniedError,
  makeNormalizedChildDocId,
  parseTimestampMs,
  sanitizeDocId,
  sanitizeSharedYearFolderIds,
  serializeCaseTimelineNodeForFirestore,
  serializePaymentReimbursementForFirestore,
  serializeTeamBudgetForFirestore,
  serializeTeamCaseChecked,
  serializeTeamCaseForFirestore,
  serializeTeamHistoryForFirestore,
  serializeTeamMemberForFirestore,
  serializeVisualDashboardForFirestore,
  stitchCasesFromNormalizedMaps,
  stripFirestoreSystemFields,
  stripUndefinedDeep,
  TEAM_BUDGET_ALLOWED_KEYS,
  TEAM_CASE_ALLOWED_KEYS,
  TEAM_HISTORY_ALLOWED_KEYS,
  TEAM_MEMBER_ALLOWED_KEYS,
  TEAM_META_ALLOWED_KEYS,
  TEAM_PAYMENT_ALLOWED_KEYS,
  TEAM_TIMELINE_ALLOWED_KEYS,
  TEAM_WORKSPACE_ROOT_ALLOWED_KEYS,
  validateSerializedCaseTimelinePayload,
  validateSerializedPaymentReimbursementPayload,
  validateSerializedTeamBudgetPayload,
  validateSerializedTeamCasePayload,
  validateSerializedTeamHistoryPayload,
  validateSerializedTeamMemberPayload,
  validateSerializedTeamMetaPayload,
  validateSerializedVisualDashboardPayload,
  validateSerializedWorkspaceRootPayload
} from './firestoreSerializers';
import firebaseConfig from '../../firebase-applet-config.json';

export {
  buildCaseTimelineUpdatePayload,
  buildPaymentReimbursementUpdatePayload,
  buildTeamBudgetRollupPayload,
  buildTeamBudgetUpdatePayload,
  buildTeamCaseUpdatePayload,
  computeBudgetFingerprint,
  computeCaseFingerprint,
  extractBudgetCloudMeta,
  extractCaseCloudMeta,
  extractChildCloudMeta,
  isPermissionDeniedError,
  makeNormalizedChildDocId,
  parseTimestampMs,
  sanitizeDocId,
  sanitizeSharedYearFolderIds,
  serializeCaseTimelineNodeForFirestore,
  serializePaymentReimbursementForFirestore,
  serializeTeamBudgetForFirestore,
  serializeTeamCaseForFirestore,
  serializeTeamHistoryForFirestore,
  serializeTeamMemberForFirestore,
  serializeVisualDashboardForFirestore,
  stitchCasesFromNormalizedMaps,
  TEAM_BUDGET_ALLOWED_KEYS,
  TEAM_CASE_ALLOWED_KEYS,
  TEAM_HISTORY_ALLOWED_KEYS,
  TEAM_MEMBER_ALLOWED_KEYS,
  TEAM_META_ALLOWED_KEYS,
  TEAM_WORKSPACE_ROOT_ALLOWED_KEYS,
  validateSerializedCaseTimelinePayload,
  validateSerializedPaymentReimbursementPayload,
  validateSerializedTeamBudgetPayload,
  validateSerializedTeamCasePayload,
  validateSerializedTeamHistoryPayload,
  validateSerializedTeamMemberPayload,
  validateSerializedTeamMetaPayload,
  validateSerializedVisualDashboardPayload,
  validateSerializedWorkspaceRootPayload
};
export type { ExistingCloudBudgetMeta, ExistingCloudCaseMeta, ExistingCloudChildMeta };

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write'
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email
        })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function getFirestoreDatabaseId(): string {
  return firebaseConfig.firestoreDatabaseId || '(default)';
}

export function getFirestoreDatabaseConsoleUrl(): string {
  return `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${getFirestoreDatabaseId()}/data`;
}

export function getQuotaUpgradeUrl(): string {
  return `${getFirestoreDatabaseConsoleUrl()}?openUpgradeDialog=true`;
}

function computeTimelineChildFingerprint(caseItem: ProcurementCase, node: TimelineNode): string {
  return JSON.stringify(
    stripUndefinedDeep({
      caseNumber: clampString(caseItem.caseNumber, 100).trim(),
      caseName: clampString(caseItem.caseName, 300).trim(),
      ...node
    })
  );
}

function computePaymentChildFingerprint(
  caseItem: ProcurementCase,
  inst: PerformancePaymentInstallment,
  resolvedBudgetCode?: string
): string {
  return JSON.stringify(
    stripUndefinedDeep({
      fiscalYear: Math.round(Number(caseItem.fiscalYear) || 116),
      caseNumber: clampString(caseItem.caseNumber, 100).trim(),
      caseName: clampString(caseItem.caseName, 300).trim(),
      budgetItemId: caseItem.budgetItemId || '',
      budgetCode: (resolvedBudgetCode ?? caseItem.budgetCode) || '',
      paymentFrequency: caseItem.paymentFrequency || 'once',
      ...inst
    })
  );
}

function computeDashboardFingerprint(summary: VisualDashboardSummary): string {
  const { updatedAt: _u, ...rest } = summary;
  return JSON.stringify(stripUndefinedDeep(rest));
}

function computeBudgetRollupFingerprint(b: BudgetItem, allCases: ProcurementCase[]): string {
  const summary = computeBudgetSummarySnapshot(b, allCases);
  return JSON.stringify(summary);
}

function computeBudgetSummarySnapshot(b: BudgetItem, allCases: ProcurementCase[]) {
  const payload = buildTeamBudgetRollupPayload({ budgetItem: b, allCases });
  const { serverUpdatedAt: _s, updatedAt: _u, ...rest } = payload;
  return rest;
}

async function updateOrRepairTeamCaseDoc(params: {
  ref: DocumentReference<DocumentData, DocumentData>;
  caseItem: ProcurementCase;
  fallbackUser: User;
  existingMeta: ExistingCloudCaseMeta;
  access: WorkspaceAccessState;
  resolvedBudgetCode?: string;
}): Promise<ExistingCloudCaseMeta> {
  const { ref, caseItem, fallbackUser, existingMeta, access, resolvedBudgetCode } = params;
  const isAdmin = access.role === 'admin';
  const built = buildTeamCaseUpdatePayload({
    caseItem,
    fallbackUser,
    existingMeta,
    access,
    resolvedBudgetCode
  });
  try {
    await updateDoc(ref, built.payload);
    return built.nextMeta;
  } catch (err) {
    if (!isAdmin || !isPermissionDeniedError(err)) {
      throw err;
    }
    const docId = sanitizeDocId(caseItem.id);
    const repaired = serializeTeamCaseChecked(
      { ...caseItem, id: docId },
      fallbackUser,
      undefined,
      {
        createdByUid: existingMeta.createdByUid,
        createdByEmail: existingMeta.createdByEmail,
        assignedToEmail: caseItem.assignedToEmail
      },
      resolvedBudgetCode,
      'Case_Master repair'
    );
    await setDoc(ref, repaired);
    return {
      hasValidServerCreatedAt: true,
      createdByUid: typeof repaired.createdByUid === 'string' ? repaired.createdByUid : undefined,
      createdByEmail:
        typeof repaired.createdByEmail === 'string' ? repaired.createdByEmail : undefined,
      assignedToEmail:
        typeof repaired.assignedToEmail === 'string' ? repaired.assignedToEmail : undefined,
      budgetCode: typeof repaired.budgetCode === 'string' ? repaired.budgetCode : undefined,
      id: docId,
      workspaceId: TEAM_WORKSPACE_ID,
      keys: Object.keys(repaired)
    };
  }
}

async function updateOrRepairTeamBudgetDoc(params: {
  ref: DocumentReference<DocumentData, DocumentData>;
  budgetItem: BudgetItem;
  allCases?: ProcurementCase[];
  existingMeta: ExistingCloudBudgetMeta;
  isAdmin: boolean;
}): Promise<ExistingCloudBudgetMeta> {
  const { ref, budgetItem, allCases, existingMeta, isAdmin } = params;
  const built = buildTeamBudgetUpdatePayload({
    budgetItem,
    allCases,
    existingMeta,
    isAdmin
  });
  try {
    await updateDoc(ref, built.payload);
    return built.nextMeta;
  } catch (err) {
    if (!isAdmin || !isPermissionDeniedError(err)) {
      throw err;
    }
    const docId = sanitizeDocId(budgetItem.id);
    const repaired = serializeTeamBudgetForFirestore({ ...budgetItem, id: docId }, allCases);
    await setDoc(ref, repaired);
    return {
      hasValidServerCreatedAt: true,
      id: docId,
      workspaceId: TEAM_WORKSPACE_ID,
      keys: Object.keys(repaired)
    };
  }
}

async function updateOrRepairCaseTimelineDoc(params: {
  ref: DocumentReference<DocumentData, DocumentData>;
  caseItem: ProcurementCase;
  node: TimelineNode;
  existingMeta: ExistingCloudChildMeta;
  isAdmin: boolean;
}): Promise<ExistingCloudChildMeta> {
  const { ref, caseItem, node, existingMeta, isAdmin } = params;
  const built = buildCaseTimelineUpdatePayload({
    caseItem,
    node,
    existingMeta,
    isAdmin
  });
  try {
    await updateDoc(ref, built.payload);
    return built.nextMeta;
  } catch (err) {
    if (!isAdmin || !isPermissionDeniedError(err)) {
      throw err;
    }
    const repaired = serializeCaseTimelineNodeForFirestore(caseItem, node);
    await setDoc(ref, repaired);
    return {
      hasValidServerCreatedAt: true,
      id: String(repaired.id),
      workspaceId: TEAM_WORKSPACE_ID,
      caseId: String(repaired.caseId),
      code: String(repaired.code),
      keys: Object.keys(repaired)
    };
  }
}

async function updateOrRepairPaymentReimbursementDoc(params: {
  ref: DocumentReference<DocumentData, DocumentData>;
  caseItem: ProcurementCase;
  installment: PerformancePaymentInstallment;
  resolvedBudgetCode?: string;
  existingMeta: ExistingCloudChildMeta;
  isAdmin: boolean;
}): Promise<ExistingCloudChildMeta> {
  const { ref, caseItem, installment, resolvedBudgetCode, existingMeta, isAdmin } = params;
  const built = buildPaymentReimbursementUpdatePayload({
    caseItem,
    installment,
    resolvedBudgetCode,
    existingMeta,
    isAdmin
  });
  try {
    await updateDoc(ref, built.payload);
    return built.nextMeta;
  } catch (err) {
    if (!isAdmin || !isPermissionDeniedError(err)) {
      throw err;
    }
    const repaired = serializePaymentReimbursementForFirestore(
      caseItem,
      installment,
      resolvedBudgetCode
    );
    await setDoc(ref, repaired);
    return {
      hasValidServerCreatedAt: true,
      id: String(repaired.id),
      workspaceId: TEAM_WORKSPACE_ID,
      caseId: String(repaired.caseId),
      keys: Object.keys(repaired)
    };
  }
}

export interface CloudSyncDiagnostics {
  status: 'disconnected' | 'connecting' | 'synced' | 'error';
  workspaceId: string;
  accessStatus: WorkspaceAccessState['status'];
  accessRole: WorkspaceAccessState['role'];
  cloudCasesCount: number;
  cloudBudgetsCount: number;
  metaInitialized: boolean | null;
  lastSuccessAt: string;
  lastError: string;
  lastErrorOperation?: string;
  lastErrorPath?: string;
}

export interface WorkspacePresenceActivity {
  currentTab: string;
  activeCaseNumber?: string;
  activeCaseName?: string;
  isEditing: boolean;
}

export interface WorkspacePresence extends WorkspacePresenceActivity {
  id: string;
  workspaceId: string;
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  role: TeamRole;
  lastSeenMs: number;
}

export const PRESENCE_HEARTBEAT_MS = 25_000;
export const PRESENCE_STALE_MS = 90_000;

export function filterActiveCollaborators(
  list: WorkspacePresence[],
  nowMs: number = Date.now(),
  staleMs: number = PRESENCE_STALE_MS
): WorkspacePresence[] {
  const byEmailOrUid = new Map<string, WorkspacePresence>();
  for (const item of list) {
    if (!item || typeof item.lastSeenMs !== 'number') continue;
    if (nowMs - item.lastSeenMs > staleMs) continue;
    const key = normalizeEmail(item.email) || item.uid;
    const existing = byEmailOrUid.get(key);
    if (!existing || item.lastSeenMs > existing.lastSeenMs) {
      byEmailOrUid.set(key, item);
    }
  }
  return Array.from(byEmailOrUid.values()).sort((a, b) => {
    if (a.isEditing !== b.isEditing) return a.isEditing ? -1 : 1;
    return b.lastSeenMs - a.lastSeenMs;
  });
}

export interface SyncConsentItem {
  caseId: string;
  caseNumber: string;
  caseName: string;
  changeType: 'new_local' | 'modified_local';
  localCase: ProcurementCase;
  cloudCase?: ProcurementCase;
  localUpdatedAt: string;
  cloudUpdatedAt?: string;
  localIsNewer: boolean;
  summary: string;
}

export interface SkippedPermissionItem {
  kind:
    | 'case_create'
    | 'case_edit'
    | 'case_delete'
    | 'budget_create'
    | 'budget_edit'
    | 'budget_delete'
    | 'history_create'
    | 'meta_update';
  id: string;
  path: string;
  label: string;
  reason: string;
}

export interface FirestoreWorkspaceSyncSession {
  pushDiff: (snapshot: RepositorySnapshot) => Promise<{
    uploadedCases: number;
    uploadedBudgets: number;
    error?: string;
    isPermissionBlocked?: boolean;
    skippedPermissionItems?: SkippedPermissionItem[];
  }>;
  forceSyncNow: (snapshot: RepositorySnapshot) => Promise<{
    uploadedCases: number;
    uploadedBudgets: number;
    cloudCases: number;
    cloudBudgets: number;
    error?: string;
    skippedPermissionItems?: SkippedPermissionItem[];
  }>;
  discardLocalAndPullFromCloud: () => Promise<{
    cloudCases: number;
    cloudBudgets: number;
    cases?: ProcurementCase[];
    budgets?: BudgetItem[];
    sheetUrl?: string;
    sharedDriveRootFolderId?: string;
    sharedDriveOwnerEmail?: string;
    error?: string;
  }>;
  commitApprovedLocalCases: (
    approvedCases: ProcurementCase[],
    discardedCaseIds?: string[]
  ) => Promise<{
    uploadedCases: number;
    failedCases: number;
    error?: string;
  }>;
  updatePresence: (activity: WorkspacePresenceActivity) => Promise<void>;
  getCloudCaseCount: () => number;
  dispose: () => void;
}

export interface TeamWorkspaceDriveConfig {
  sharedDriveRootFolderId: string;
  sharedDriveRootFolderUrl: string;
  sharedDriveOwnerEmail: string;
  sharedYearFolderIds?: Record<string, string>;
}

export interface WorkspaceMetaPayload {
  sheetUrl: string;
  lastDriveSyncAt: string;
  sharedDriveRootFolderId?: string;
  sharedDriveRootFolderUrl?: string;
  sharedDriveOwnerEmail?: string;
  sharedYearFolderIds?: Record<string, string>;
}

export interface CloudSyncCallbacks {
  onAccessStateChanged: (access: WorkspaceAccessState) => void;
  onMembersSnapshot: (members: WorkspaceMember[]) => void;
  onPresenceSnapshot?: (collaborators: WorkspacePresence[]) => void;
  onHydratedFromCloud: (info: {
    seededFromLocal: boolean;
    casesCount: number;
    budgetsCount: number;
    mergedLocalCases?: number;
    pendingConsentCount?: number;
    skippedPermissionItems?: SkippedPermissionItem[];
  }) => void;
  onSyncConsentRequired?: (items: SyncConsentItem[]) => void;
  onCasesSnapshot: (cases: ProcurementCase[]) => void;
  onBudgetsSnapshot: (budgets: BudgetItem[]) => void;
  onHistorySnapshot: (history: CaseHistoryEntry[]) => void;
  onMetaSnapshot: (meta: WorkspaceMetaPayload) => void;
  onSyncError: (message: string, isQuota?: boolean) => void;
  onDiagnosticsChanged?: (diag: CloudSyncDiagnostics) => void;
}

let cachedStarterCaseIds: Set<string> | null = null;
let cachedStarterBudgetIds: Set<string> | null = null;

export function getStarterCaseIdSet(): Set<string> {
  if (!cachedStarterCaseIds) {
    cachedStarterCaseIds = new Set(
      [...getInitialProcurementCases(), ...get116StarterProcurementCases()].map((c) =>
        sanitizeDocId(c.id)
      )
    );
  }
  return cachedStarterCaseIds;
}

export function getStarterBudgetIdSet(): Set<string> {
  if (!cachedStarterBudgetIds) {
    cachedStarterBudgetIds = new Set(
      [...getInitialBudgetItems(), ...get116FireTelcomBudgetItems()].map((b) =>
        sanitizeDocId(b.id)
      )
    );
  }
  return cachedStarterBudgetIds;
}

export function reconcileWorkspaceSnapshots(params: {
  cloudCases: ProcurementCase[];
  cloudBudgets: BudgetItem[];
  cloudHistory: CaseHistoryEntry[];
  localSnapshot: RepositorySnapshot;
  legacySnapshot?: RepositorySnapshot | null;
  canCreateCase: boolean;
  canManageBudgets: boolean;
  pendingDirtyCaseIds?: Set<string>;
  pendingDeletedCaseIds?: Set<string>;
  pendingDirtyBudgetIds?: Set<string>;
  pendingDeletedBudgetIds?: Set<string>;
  syncMode?: CloudSyncMode;
  accessState?: WorkspaceAccessState;
  starterCaseIds?: Set<string>;
  starterBudgetIds?: Set<string>;
}): {
  mergedCases: ProcurementCase[];
  mergedBudgets: BudgetItem[];
  casesToUpload: ProcurementCase[];
  budgetsToUpload: BudgetItem[];
  skippedPermissionItems: SkippedPermissionItem[];
} {
  const starterCases = params.starterCaseIds ?? getStarterCaseIdSet();
  const starterBudgets = params.starterBudgetIds ?? getStarterBudgetIdSet();
  const dirtyIds = params.pendingDirtyCaseIds;
  const deletedCaseIds = params.pendingDeletedCaseIds;
  const dirtyBudgetIds = params.pendingDirtyBudgetIds;
  const deletedBudgetIds = params.pendingDeletedBudgetIds;
  const isManualCommit = params.syncMode === 'manual_commit';

  const deletedKeys = new Set(
    params.cloudHistory
      .filter((h) => h.action === 'deleted')
      .map((h) => `${h.caseNumber}::${h.caseName}`)
  );

  const cloudCaseMap = new Map(params.cloudCases.map((c) => [sanitizeDocId(c.id), c]));
  const cloudCaseIdSet = new Set(cloudCaseMap.keys());
  const cloudBudgetIdSet = new Set(params.cloudBudgets.map((b) => sanitizeDocId(b.id)));

  const mergedCaseMap = new Map<string, ProcurementCase>(cloudCaseMap);
  if (deletedCaseIds && deletedCaseIds.size > 0) {
    deletedCaseIds.forEach((delId) => mergedCaseMap.delete(delId));
  }
  const casesToUpload: ProcurementCase[] = [];
  const queuedUploadIds = new Set<string>();
  const skippedPermissionItems: SkippedPermissionItem[] = [];
  const seenSkippedIds = new Set<string>();
  const wsCasePrefix = `workspaces/${TEAM_WORKSPACE_ID}/${TEAM_COLLECTIONS.CASES}`;
  const wsBudgetPrefix = `workspaces/${TEAM_WORKSPACE_ID}/${TEAM_COLLECTIONS.BUDGETS}`;

  if (dirtyIds && dirtyIds.size > 0) {
    for (const c of params.localSnapshot.cases || []) {
      const docId = sanitizeDocId(c.id);
      if (deletedCaseIds?.has(docId)) continue;
      if (!cloudCaseIdSet.has(docId)) continue;
      if (!dirtyIds.has(docId) && !dirtyIds.has(c.id)) continue;

      const cloudTarget = cloudCaseMap.get(docId) || c;
      const normalized: ProcurementCase = { ...c, id: docId };
      if (computeCaseFingerprint(normalized) === computeCaseFingerprint(cloudTarget)) {
        continue;
      }

      const canEditDirty = params.accessState
        ? canUserEditCase(params.accessState, cloudTarget) ||
          canUserEditBilling(params.accessState, cloudTarget)
        : params.canCreateCase;
      if (!canEditDirty) {
        if (!seenSkippedIds.has(`case_edit::${docId}`)) {
          seenSkippedIds.add(`case_edit::${docId}`);
          skippedPermissionItems.push({
            kind: 'case_edit',
            id: docId,
            path: `${wsCasePrefix}/${docId}`,
            label: `${c.caseNumber} ${c.caseName}`,
            reason:
              '目前登入帳號無此案件的編輯權限（須為管理員、具協作編輯全股案件權限，或為該案建立者／被指派承辦人）'
          });
        }
        continue;
      }

      casesToUpload.push(normalized);
      queuedUploadIds.add(docId);
      mergedCaseMap.set(docId, normalized);
    }
  }

  const legacyCaseIdSet = new Set(
    (params.legacySnapshot?.cases || []).map((c) => sanitizeDocId(c.id))
  );
  const candidateCases = [
    ...(params.legacySnapshot?.cases || []),
    ...(params.localSnapshot.cases || [])
  ];
  for (const c of candidateCases) {
    const docId = sanitizeDocId(c.id);
    if (cloudCaseIdSet.has(docId) || queuedUploadIds.has(docId)) continue;
    if (deletedCaseIds?.has(docId)) continue;
    if (deletedKeys.has(`${c.caseNumber}::${c.caseName}`)) continue;
    const isStarter = starterCases.has(docId) || starterCases.has(c.id);
    if (isStarter && !dirtyIds?.has(docId) && !dirtyIds?.has(c.id)) continue;
    if (
      isManualCommit &&
      params.cloudCases.length > 0 &&
      dirtyIds !== undefined &&
      !dirtyIds.has(docId) &&
      !dirtyIds.has(c.id) &&
      !legacyCaseIdSet.has(docId)
    ) {
      continue;
    }
    const canCollaborateAll = Boolean(
      params.accessState?.role === 'admin' ||
        params.accessState?.role === 'handler' ||
        params.accessState?.permissions?.canEditAllCases
    );
    if (params.accessState && !canCollaborateAll) {
      const currentActorEmail = normalizeEmail(params.accessState.currentEmail);
      const explicitCreatorEmail = normalizeEmail(c.createdByEmail);
      const explicitAssigneeEmail = normalizeEmail(c.assignedToEmail);
      const belongsToOtherMember =
        Boolean(explicitCreatorEmail || explicitAssigneeEmail) &&
        explicitCreatorEmail !== currentActorEmail &&
        explicitAssigneeEmail !== currentActorEmail;
      if (belongsToOtherMember) {
        continue;
      }
    }

    if (!params.canCreateCase) {
      if (dirtyIds?.has(docId) || dirtyIds?.has(c.id)) {
        if (!seenSkippedIds.has(`case_create::${docId}`)) {
          seenSkippedIds.add(`case_create::${docId}`);
          skippedPermissionItems.push({
            kind: 'case_create',
            id: docId,
            path: `${wsCasePrefix}/${docId}`,
            label: `${c.caseNumber} ${c.caseName}`,
            reason: '目前登入帳號無「新增採購案（canCreateCase）」權限'
          });
        }
      }
      continue;
    }

    cloudCaseIdSet.add(docId);
    queuedUploadIds.add(docId);
    const normalized = { ...c, id: docId };
    casesToUpload.push(normalized);
    mergedCaseMap.set(docId, normalized);
  }

  const mergedCases: ProcurementCase[] = Array.from(mergedCaseMap.values());

  const mergedBudgetMap = new Map<string, BudgetItem>(
    params.cloudBudgets
      .filter((b) => !deletedBudgetIds?.has(sanitizeDocId(b.id)))
      .map((b) => [sanitizeDocId(b.id), b])
  );
  const budgetsToUpload: BudgetItem[] = [];
  const legacyBudgetIdSet = new Set(
    (params.legacySnapshot?.budgets || []).map((b) => sanitizeDocId(b.id))
  );

  if (dirtyBudgetIds && dirtyBudgetIds.size > 0) {
    for (const b of params.localSnapshot.budgets || []) {
      const docId = sanitizeDocId(b.id);
      if (deletedBudgetIds?.has(docId)) continue;
      if (!cloudBudgetIdSet.has(docId)) continue;
      if (!dirtyBudgetIds.has(docId) && !dirtyBudgetIds.has(b.id)) continue;
      const cloudTarget = mergedBudgetMap.get(docId);
      const normalized = { ...b, id: docId };
      if (cloudTarget && computeBudgetFingerprint(normalized) === computeBudgetFingerprint(cloudTarget)) {
        continue;
      }
      if (!params.canManageBudgets) {
        if (!seenSkippedIds.has(`budget_edit::${docId}`)) {
          seenSkippedIds.add(`budget_edit::${docId}`);
          skippedPermissionItems.push({
            kind: 'budget_edit',
            id: docId,
            path: `${wsBudgetPrefix}/${docId}`,
            label: `${b.budgetCode} ${b.subjectName}`,
            reason: '目前登入帳號無「預算科目管理（canManageBudgets）」權限'
          });
        }
        continue;
      }
      budgetsToUpload.push(normalized);
      mergedBudgetMap.set(docId, normalized);
    }
  }

  const candidateBudgets = [
    ...(params.legacySnapshot?.budgets || []),
    ...(params.localSnapshot.budgets || [])
  ];
  for (const b of candidateBudgets) {
    const docId = sanitizeDocId(b.id);
    if (cloudBudgetIdSet.has(docId) || deletedBudgetIds?.has(docId)) continue;
    const isStarter = starterBudgets.has(docId) || starterBudgets.has(b.id);
    if (isStarter && !dirtyBudgetIds?.has(docId) && !dirtyBudgetIds?.has(b.id)) continue;
    if (
      isManualCommit &&
      params.cloudBudgets.length > 0 &&
      dirtyBudgetIds !== undefined &&
      !dirtyBudgetIds.has(docId) &&
      !dirtyBudgetIds.has(b.id) &&
      !legacyBudgetIdSet.has(docId)
    ) {
      continue;
    }

    if (!params.canManageBudgets) {
      if (dirtyBudgetIds?.has(docId) || dirtyBudgetIds?.has(b.id)) {
        if (!seenSkippedIds.has(`budget_create::${docId}`)) {
          seenSkippedIds.add(`budget_create::${docId}`);
          skippedPermissionItems.push({
            kind: 'budget_create',
            id: docId,
            path: `${wsBudgetPrefix}/${docId}`,
            label: `${b.budgetCode} ${b.subjectName}`,
            reason: '目前登入帳號無「預算科目管理（canManageBudgets）」權限'
          });
        }
      }
      continue;
    }

    cloudBudgetIdSet.add(docId);
    const normalized = { ...b, id: docId };
    budgetsToUpload.push(normalized);
    mergedBudgetMap.set(docId, normalized);
  }

  const mergedBudgets: BudgetItem[] = Array.from(mergedBudgetMap.values());

  return {
    mergedCases,
    mergedBudgets,
    casesToUpload,
    budgetsToUpload,
    skippedPermissionItems
  };
}

export function reconcileByLatestTimestamp(
  currentCases: ProcurementCase[],
  incomingCases: ProcurementCase[],
  currentBudgets: BudgetItem[] = [],
  incomingBudgets: BudgetItem[] = []
): {
  mergedCases: ProcurementCase[];
  mergedBudgets: BudgetItem[];
  updatedFromIncomingCount: number;
  preservedNewerCurrentCount: number;
  addedFromIncomingCount: number;
} {
  const caseMap = new Map<string, ProcurementCase>(
    currentCases.map((c) => [sanitizeDocId(c.id), { ...c, id: sanitizeDocId(c.id) }])
  );
  let updatedFromIncomingCount = 0;
  let preservedNewerCurrentCount = 0;
  let addedFromIncomingCount = 0;

  for (const rawInc of incomingCases) {
    const id = sanitizeDocId(rawInc.id);
    const inc: ProcurementCase = { ...rawInc, id };
    const cur = caseMap.get(id);
    if (!cur) {
      caseMap.set(id, inc);
      addedFromIncomingCount++;
      continue;
    }
    if (computeCaseFingerprint(inc) === computeCaseFingerprint(cur)) {
      continue;
    }
    const incMs = parseTimestampMs(inc.updatedAt);
    const curMs = parseTimestampMs(cur.updatedAt);
    if (incMs > curMs) {
      caseMap.set(id, inc);
      updatedFromIncomingCount++;
    } else {
      preservedNewerCurrentCount++;
    }
  }

  const budgetMap = new Map<string, BudgetItem>(
    currentBudgets.map((b) => [sanitizeDocId(b.id), { ...b, id: sanitizeDocId(b.id) }])
  );
  for (const rawInc of incomingBudgets) {
    const id = sanitizeDocId(rawInc.id);
    const inc: BudgetItem = { ...rawInc, id };
    const cur = budgetMap.get(id);
    if (!cur) {
      budgetMap.set(id, inc);
      continue;
    }
    if (computeBudgetFingerprint(inc) === computeBudgetFingerprint(cur)) {
      continue;
    }
    if (parseTimestampMs(inc.updatedAt) > parseTimestampMs(cur.updatedAt)) {
      budgetMap.set(id, inc);
    }
  }

  return {
    mergedCases: Array.from(caseMap.values()),
    mergedBudgets: Array.from(budgetMap.values()),
    updatedFromIncomingCount,
    preservedNewerCurrentCount,
    addedFromIncomingCount
  };
}

export function buildSyncConsentItems(params: {
  casesToUpload: ProcurementCase[];
  cloudCases: ProcurementCase[];
}): SyncConsentItem[] {
  const cloudMap = new Map(params.cloudCases.map((c) => [sanitizeDocId(c.id), c]));
  return params.casesToUpload.map((c) => {
    const caseId = sanitizeDocId(c.id);
    const cloudCase = cloudMap.get(caseId);
    const localUpdatedAt = c.updatedAt || '';
    const cloudUpdatedAt = cloudCase?.updatedAt || '';
    const localIsNewer =
      !cloudCase || parseTimestampMs(localUpdatedAt) >= parseTimestampMs(cloudUpdatedAt);

    let summary = '本機新建或尚未上傳至雲端之採購案件';
    if (cloudCase) {
      const diffs: string[] = [];
      if (cloudCase.currentStageId !== c.currentStageId) {
        diffs.push(`階段：${cloudCase.currentStageName} ➔ ${c.currentStageName}`);
      }
      if (normalizeEmail(cloudCase.assignedToEmail) !== normalizeEmail(c.assignedToEmail)) {
        diffs.push(
          `承辦人：${cloudCase.assignedToName || cloudCase.assignedToEmail || '未指派'} ➔ ${
            c.assignedToName || c.assignedToEmail || '未指派'
          }`
        );
      }
      if (diffs.length === 0) {
        diffs.push('節點日期、基本資料或核銷分期異動');
      }
      summary = diffs.join('；');
    }

    return {
      caseId,
      caseNumber: c.caseNumber || caseId,
      caseName: c.caseName || '未命名採購案',
      changeType: cloudCase ? 'modified_local' : 'new_local',
      localCase: { ...c, id: caseId },
      cloudCase,
      localUpdatedAt,
      cloudUpdatedAt: cloudCase ? cloudUpdatedAt : undefined,
      localIsNewer,
      summary
    };
  });
}

// Note: Firestore WriteBatches evaluate security rules across every write in the batch;
// small bounded per-tier chunks inside commitWriteOpsWithIsolation keep rule doc-accesses strictly < 20.

async function getDocServerFirst<AppModelType = DocumentData, DbModelType extends DocumentData = DocumentData>(
  ref: DocumentReference<AppModelType, DbModelType>
) {
  try {
    return await getDocFromServer(ref);
  } catch (err: any) {
    const code = String(err?.code || '');
    const msg = String(err?.message || '').toLowerCase();
    if (
      code === 'unavailable' ||
      code === 'failed-precondition' ||
      msg.includes('offline') ||
      msg.includes('client is offline')
    ) {
      return await getDoc(ref);
    }
    throw err;
  }
}

async function getDocsServerFirst<AppModelType = DocumentData, DbModelType extends DocumentData = DocumentData>(
  q: Query<AppModelType, DbModelType>
) {
  try {
    return await getDocsFromServer(q);
  } catch (err: any) {
    const code = String(err?.code || '');
    const msg = String(err?.message || '').toLowerCase();
    if (
      code === 'unavailable' ||
      code === 'failed-precondition' ||
      msg.includes('offline') ||
      msg.includes('client is offline')
    ) {
      return await getDocs(q);
    }
    throw err;
  }
}

async function loadLegacyUserSnapshotIfAny(uid: string): Promise<RepositorySnapshot | null> {
  try {
    const legacyMetaSnap = await getDoc(doc(db, 'users', uid, 'meta', 'workspace'));
    if (!legacyMetaSnap.exists()) return null;

    const [casesSnap, budgetsSnap, historySnap] = await Promise.all([
      getDocs(query(collection(db, 'users', uid, 'cases'), where('ownerUid', '==', uid))),
      getDocs(query(collection(db, 'users', uid, 'budgets'), where('ownerUid', '==', uid))),
      getDocs(query(collection(db, 'users', uid, 'caseHistory'), where('ownerUid', '==', uid)))
    ]);

    const cases: ProcurementCase[] = [];
    casesSnap.forEach((d) => {
      cases.push(stripFirestoreSystemFields(d.data()) as ProcurementCase);
    });
    const budgets: BudgetItem[] = [];
    budgetsSnap.forEach((d) => {
      budgets.push(stripFirestoreSystemFields(d.data()) as BudgetItem);
    });
    const caseHistory: CaseHistoryEntry[] = [];
    historySnap.forEach((d) => {
      caseHistory.push(stripFirestoreSystemFields(d.data()) as CaseHistoryEntry);
    });

    const metaData = legacyMetaSnap.data();
    return {
      cases,
      budgets,
      caseHistory,
      sheetUrl: typeof metaData.sheetUrl === 'string' ? metaData.sheetUrl : '',
      lastDriveSyncAt: typeof metaData.lastDriveSyncAt === 'string' ? metaData.lastDriveSyncAt : ''
    };
  } catch (err) {
    throw new Error(
      `讀取舊版個人工作區資料失敗，已停止以不完整資料繼續同步：${err instanceof Error ? err.message : String(err)}`
    );
  }
}

export async function startFirestoreWorkspaceSync(
  user: User,
  getLocalSnapshot: () => RepositorySnapshot,
  callbacks: CloudSyncCallbacks
): Promise<FirestoreWorkspaceSyncSession> {
  const userEmail = normalizeEmail(user.email);
  const memberKey = emailToMemberDocId(userEmail);
  let disposed = false;

  const caseCreatorMap = new Map<
    string,
    { createdByUid?: string; createdByEmail?: string; assignedToEmail?: string }
  >();
  const caseCloudMetaMap = new Map<string, ExistingCloudCaseMeta>();
  const budgetCloudMetaMap = new Map<string, ExistingCloudBudgetMeta>();
  const timelineCloudMetaMap = new Map<string, ExistingCloudChildMeta>();
  const paymentCloudMetaMap = new Map<string, ExistingCloudChildMeta>();

  const cloudCaseFingerprints = new Map<string, string>();
  const cloudBudgetFingerprints = new Map<string, string>();
  const cloudBudgetRollupFingerprints = new Map<string, string>();
  const cloudTimelineFingerprints = new Map<string, string>();
  const cloudPaymentFingerprints = new Map<string, string>();
  const cloudHistoryIds = new Set<string>();
  // B-09：保留雲端歷程內容供語意去重（不只比對文件 ID）。
  const cloudHistoryEntries = new Map<string, CaseHistoryEntry>();
  const knownLocalHistoryIdsAtHydration = new Set<string>();

  const cloudMasterCaseMap = new Map<string, ProcurementCase>();
  const cloudTimelineByCaseMap = new Map<string, Map<string, TimelineNode>>();
  const cloudTimelineDocIdsByCase = new Map<string, Set<string>>();
  const cloudPaymentsByCaseMap = new Map<string, Map<string, PerformancePaymentInstallment>>();
  const cloudPaymentDocIdsByCase = new Map<string, Set<string>>();
  const cloudBudgetsMap = new Map<string, BudgetItem>();

  // B-07：pending-delete 的 orphan 處理必須等雲端快照到齊後才能執行。
  // 若登入後、快照載入前就刪除，pushDiff 會誤判「雲端沒有此項目」，
  // 清掉刪除 marker 後快照進來被刪項目又復活。
  let casesSnapshotReceived = false;
  let budgetsSnapshotReceived = false;

  let dashboardMeta: { hasValidServerCreatedAt: boolean; serverCreatedAt?: unknown } = {
    hasValidServerCreatedAt: false
  };
  let cloudDashboardFingerprint = '';

  const blockedPermissionOps = new Map<string, string>();
  const ignoredNonCriticalPaths = new Set<string>();
  let lastNotifiedErrorKey = '';
  let lastNotifiedErrorAt = 0;
  let cloudMetaSnapshot: WorkspaceMetaPayload = {
    sheetUrl: '',
    lastDriveSyncAt: '',
    sharedDriveRootFolderId: '',
    sharedDriveRootFolderUrl: '',
    sharedDriveOwnerEmail: ''
  };
  let isReadyForOutgoingDiff = false;
  let hasHydratedWorkspaceData = false;
  let isHydratingWorkspaceData = false;
  let deferredPushSnapshot: RepositorySnapshot | null = null;
  let currentAccess: WorkspaceAccessState = resolveWorkspaceAccess(user, null);
  let unsubs: Array<() => void> = [];
  let pushQueue: Promise<unknown> = Promise.resolve();
  const inFlightDirtyCaseIds = new Set<string>();
  let stitchEmitTimer: ReturnType<typeof setTimeout> | null = null;

  let diagnostics: CloudSyncDiagnostics = {
    status: 'connecting',
    workspaceId: TEAM_WORKSPACE_ID,
    accessStatus: currentAccess.status,
    accessRole: currentAccess.role,
    cloudCasesCount: 0,
    cloudBudgetsCount: 0,
    metaInitialized: null,
    lastSuccessAt: '',
    lastError: ''
  };

  const emitDiagnostics = (patch: Partial<CloudSyncDiagnostics>) => {
    if (disposed) return;
    diagnostics = { ...diagnostics, ...patch };
    callbacks.onDiagnosticsChanged?.(diagnostics);
  };

  callbacks.onAccessStateChanged(currentAccess);
  emitDiagnostics({ accessStatus: currentAccess.status, accessRole: currentAccess.role });

  const notifyError = (err: unknown, op: OperationType, path: string): string => {
    const msg = err instanceof Error ? err.message : String(err);
    const isQuota = msg.toLowerCase().includes('quota exceeded');
    emitDiagnostics({
      status: 'error',
      lastError: msg,
      lastErrorOperation: op,
      lastErrorPath: path
    });
    const now = Date.now();
    const errorKey = `${op}::${path}::${msg}`;
    if (errorKey !== lastNotifiedErrorKey || now - lastNotifiedErrorAt > 8000) {
      lastNotifiedErrorKey = errorKey;
      lastNotifiedErrorAt = now;
      if (isQuota) {
        callbacks.onSyncError('雲端資料庫今日免費讀寫額度已達上限，資料仍會安全保存於本機。', true);
      } else {
        callbacks.onSyncError(`雲端自動同步異常：${msg}`, false);
      }
    }
    handleFirestoreError(err, op, path);
  };

  interface SyncWriteOp {
    kind:
      | 'meta_root'
      | 'meta'
      | 'member'
      | 'budget'
      | 'case'
      | 'timeline'
      | 'payment'
      | 'delete_timeline'
      | 'delete_payment'
      | 'delete_case'
      | 'delete_budget'
      | 'budget_rollup'
      | 'dashboard'
      | 'history';
    id: string;
    path: string;
    opType: OperationType;
    dirtyCaseId?: string;
    parentCaseId?: string;
    committedFp?: string;
    committedEffectiveFp?: string;
    opFingerprint?: string;
    nonCritical?: boolean;
    apply: (batch: ReturnType<typeof writeBatch>) => void;
    fallbackRetry?: () => Promise<boolean>;
    onSuccess: () => void;
  }

  const commitWriteOpsWithIsolation = async (
    ops: SyncWriteOp[]
  ): Promise<{
    succeededOps: SyncWriteOp[];
    failedOps: Array<{ op: SyncWriteOp; error: unknown }>;
    secondaryFailures: Array<{ op: SyncWriteOp; error: unknown }>;
  }> => {
    if (ops.length === 0) {
      return { succeededOps: [], failedOps: [], secondaryFailures: [] };
    }

    // 嚴格遵守上下層相依順序，且每批限制安全規則文件存取次數 (< 20 doc accesses/batch)：
    // 2026-12-10 修復 Case_Master 寫入被擋：舊版規則每個案件操作展開後最多
    // 66（新建）/ 215（更新）次文件查閱，遠超每操作 10 次、每批 20 次上限，
    // 即使規則已改為單次查閱（每操作最多 4-6 次），仍把案件與子集合改為
    // 逐筆提交（chunkSize 1），讓單一案件欄位有問題時只擋那一筆，不會整批
    // 失敗，也不會再踩到批次上限。
    // 1. Root/Meta/Member/Budget (<=5)
    // 2. Case_Master (逐筆，確保先落庫後子集合 existsAfter/getAfter 必通過)
    // 3. Case_Timeline & Payment_Reimbursement (逐筆)
    // 4. Delete Timeline/Payment (<=2) -> Delete Case/Budget (<=2)
    // 5. Rollups / Visual_Dashboard / History (<=2)
    const tiers: Array<{ kinds: SyncWriteOp['kind'][]; chunkSize: number }> = [
      { kinds: ['meta_root', 'meta', 'member', 'budget'], chunkSize: 5 },
      { kinds: ['case'], chunkSize: 1 },
      { kinds: ['timeline', 'payment'], chunkSize: 1 },
      { kinds: ['delete_timeline', 'delete_payment'], chunkSize: 2 },
      { kinds: ['delete_case', 'delete_budget'], chunkSize: 2 },
      { kinds: ['budget_rollup', 'dashboard', 'history'], chunkSize: 2 }
    ];

    const succeededOps: SyncWriteOp[] = [];
    const failedOps: Array<{ op: SyncWriteOp; error: unknown }> = [];
    const secondaryFailures: Array<{ op: SyncWriteOp; error: unknown }> = [];
    const failedParentCaseIds = new Set<string>();
    const succeededParentCaseIds = new Set<string>();
    const queuedParentCaseIds = new Set(
      ops.filter((op) => op.kind === 'case').map((op) => sanitizeDocId(op.id))
    );

    const recordOpFailure = (op: SyncWriteOp, err: unknown) => {
      if (op.nonCritical) {
        if (isPermissionDeniedError(err)) {
          ignoredNonCriticalPaths.add(op.path);
        }
        console.warn(`次要彙總更新已略過（不影響主檔儲存）[${op.path}]:`, err);
        secondaryFailures.push({ op, error: err });
      } else {
        if (isPermissionDeniedError(err)) {
          blockedPermissionOps.set(op.path, op.opFingerprint || op.committedFp || 'blocked');
        }
        if (op.kind === 'case') {
          failedParentCaseIds.add(sanitizeDocId(op.id));
        }
        failedOps.push({ op, error: err });
      }
    };

    for (const tier of tiers) {
      if (disposed) break;
      const tierOps = ops.filter((op) => {
        if (!tier.kinds.includes(op.kind)) return false;
        if ((op.kind === 'timeline' || op.kind === 'payment') && op.parentCaseId) {
          const parentId = sanitizeDocId(op.parentCaseId);
          const parentFailed = failedParentCaseIds.has(parentId);
          const parentMissingEverywhere =
            queuedParentCaseIds.has(parentId)
              ? !succeededParentCaseIds.has(parentId)
              : !caseCloudMetaMap.has(parentId) && !cloudMasterCaseMap.has(parentId);
          if (parentFailed || parentMissingEverywhere) {
            secondaryFailures.push({
              op,
              error: new Error(`母案（${parentId}）尚未成功寫入，已略過子節點寫入`)
            });
            return false;
          }
        }
        return true;
      });
      for (let i = 0; i < tierOps.length; i += tier.chunkSize) {
        if (disposed) break;
        const chunk = tierOps.slice(i, i + tier.chunkSize);
        try {
          const batch = writeBatch(db);
          chunk.forEach((op) => op.apply(batch));
          await batch.commit();
          chunk.forEach((op) => {
            if (op.kind === 'case') succeededParentCaseIds.add(sanitizeDocId(op.id));
            blockedPermissionOps.delete(op.path);
            ignoredNonCriticalPaths.delete(op.path);
            op.onSuccess();
            succeededOps.push(op);
          });
        } catch {
          // 該小批次失敗時逐筆隔離提交並嘗試 fallbackRetry（自動補救 legacy serverCreatedAt 等問題）
          for (const op of chunk) {
            if (disposed) break;
            try {
              const singleBatch = writeBatch(db);
              op.apply(singleBatch);
              await singleBatch.commit();
              if (op.kind === 'case') succeededParentCaseIds.add(sanitizeDocId(op.id));
              blockedPermissionOps.delete(op.path);
              ignoredNonCriticalPaths.delete(op.path);
              op.onSuccess();
              succeededOps.push(op);
            } catch (opErr) {
              if (op.fallbackRetry) {
                try {
                  const recovered = await op.fallbackRetry();
                  if (recovered) {
                    if (op.kind === 'case') succeededParentCaseIds.add(sanitizeDocId(op.id));
                    blockedPermissionOps.delete(op.path);
                    ignoredNonCriticalPaths.delete(op.path);
                    op.onSuccess();
                    succeededOps.push(op);
                    continue;
                  }
                } catch (retryErr) {
                  recordOpFailure(op, retryErr);
                  continue;
                }
              }
              recordOpFailure(op, opErr);
            }
          }
        }
      }
    }

    if (failedOps.length > 0 && !disposed) {
      const firstFailed = failedOps[0];
      try {
        notifyError(firstFailed.error, firstFailed.op.opType, firstFailed.op.path);
      } catch {
        // logged & notified
      }
    }

    return { succeededOps, failedOps, secondaryFailures };
  };

  // Sheet 分頁命名之主要團隊工作區集合
  const wsPrefix = `workspaces/${TEAM_WORKSPACE_ID}`;
  const workspaceRootRef = doc(db, 'workspaces', TEAM_WORKSPACE_ID);
  const metaRef = doc(db, 'workspaces', TEAM_WORKSPACE_ID, TEAM_COLLECTIONS.META, 'workspace');
  const membersCol = collection(db, 'workspaces', TEAM_WORKSPACE_ID, TEAM_COLLECTIONS.MEMBERS);
  const myMemberRef = doc(
    db,
    'workspaces',
    TEAM_WORKSPACE_ID,
    TEAM_COLLECTIONS.MEMBERS,
    memberKey
  );
  const dashboardRef = doc(
    db,
    'workspaces',
    TEAM_WORKSPACE_ID,
    TEAM_COLLECTIONS.DASHBOARD,
    'summary'
  );
  const budgetsCol = collection(db, 'workspaces', TEAM_WORKSPACE_ID, TEAM_COLLECTIONS.BUDGETS);
  const casesCol = collection(db, 'workspaces', TEAM_WORKSPACE_ID, TEAM_COLLECTIONS.CASES);
  const timelineCol = collection(db, 'workspaces', TEAM_WORKSPACE_ID, TEAM_COLLECTIONS.TIMELINE);
  const paymentsCol = collection(db, 'workspaces', TEAM_WORKSPACE_ID, TEAM_COLLECTIONS.PAYMENTS);
  const historyCol = collection(db, 'workspaces', TEAM_WORKSPACE_ID, TEAM_COLLECTIONS.HISTORY);
  const presenceCol = collection(db, 'workspaces', TEAM_WORKSPACE_ID, TEAM_COLLECTIONS.PRESENCE);
  const myPresenceRef = doc(
    db,
    'workspaces',
    TEAM_WORKSPACE_ID,
    TEAM_COLLECTIONS.PRESENCE,
    sanitizeDocId(user.uid)
  );

  // 舊版集合（僅供無痛遷移與向下相容讀取）
  const legacyMetaRef = doc(
    db,
    'workspaces',
    TEAM_WORKSPACE_ID,
    LEGACY_TEAM_COLLECTIONS.META,
    'workspace'
  );
  const legacyMembersCol = collection(
    db,
    'workspaces',
    TEAM_WORKSPACE_ID,
    LEGACY_TEAM_COLLECTIONS.MEMBERS
  );
  const legacyMyMemberRef = doc(
    db,
    'workspaces',
    TEAM_WORKSPACE_ID,
    LEGACY_TEAM_COLLECTIONS.MEMBERS,
    memberKey
  );
  const legacyBudgetsCol = collection(
    db,
    'workspaces',
    TEAM_WORKSPACE_ID,
    LEGACY_TEAM_COLLECTIONS.BUDGETS
  );
  const legacyCasesCol = collection(
    db,
    'workspaces',
    TEAM_WORKSPACE_ID,
    LEGACY_TEAM_COLLECTIONS.CASES
  );
  const legacyHistoryCol = collection(
    db,
    'workspaces',
    TEAM_WORKSPACE_ID,
    LEGACY_TEAM_COLLECTIONS.HISTORY
  );

  let latestPresenceActivity: WorkspacePresenceActivity = {
    currentTab: 'kanban',
    isEditing: false
  };
  let presenceTimer: ReturnType<typeof setInterval> | null = null;
  let presencePruneTimer: ReturnType<typeof setInterval> | null = null;
  let rawPresenceDocs: WorkspacePresence[] = [];

  const getStitchedCloudCases = (): ProcurementCase[] =>
    stitchCasesFromNormalizedMaps({
      masterCaseMap: cloudMasterCaseMap,
      timelineByCaseMap: cloudTimelineByCaseMap,
      paymentsByCaseMap: cloudPaymentsByCaseMap,
      budgetsMap: cloudBudgetsMap
    });

  const emitStitchedCasesRespectingPending = () => {
    if (disposed) return;
    const stitchedCases = getStitchedCloudCases();
    emitDiagnostics({
      cloudCasesCount: stitchedCases.length,
      lastSuccessAt: new Date().toISOString()
    });

    const pendingDirtyIds = loadPendingDirtyCaseIds();
    const pendingDeletedIds = loadPendingDeletedCaseIds();
    if (
      pendingDirtyIds.size > 0 ||
      pendingDeletedIds.size > 0 ||
      inFlightDirtyCaseIds.size > 0
    ) {
      const localById = new Map(
        getLocalSnapshot().cases.map((c) => [sanitizeDocId(c.id), c])
      );
      const mergedNextMap = new Map<string, ProcurementCase>();
      stitchedCases.forEach((c) => {
        const docId = sanitizeDocId(c.id);
        if (pendingDeletedIds.has(docId)) return;
        if (
          (pendingDirtyIds.has(docId) || inFlightDirtyCaseIds.has(docId)) &&
          localById.has(docId)
        ) {
          mergedNextMap.set(docId, { ...localById.get(docId)!, id: docId });
        } else {
          mergedNextMap.set(docId, c);
        }
      });
      localById.forEach((localCase, docId) => {
        if (
          !pendingDeletedIds.has(docId) &&
          (pendingDirtyIds.has(docId) || inFlightDirtyCaseIds.has(docId)) &&
          !mergedNextMap.has(docId)
        ) {
          mergedNextMap.set(docId, { ...localCase, id: docId });
        }
      });
      callbacks.onCasesSnapshot(Array.from(mergedNextMap.values()));
    } else {
      callbacks.onCasesSnapshot(stitchedCases);
    }
  };

  const scheduleEmitStitchedCases = () => {
    if (disposed) return;
    if (stitchEmitTimer) clearTimeout(stitchEmitTimer);
    stitchEmitTimer = setTimeout(() => {
      stitchEmitTimer = null;
      emitStitchedCasesRespectingPending();
    }, 60);
  };

  const writePresenceInternal = async (activity: WorkspacePresenceActivity) => {
    latestPresenceActivity = activity;
    if (disposed || currentAccess.status !== 'authorized') return;
    if (!auth.currentUser || auth.currentUser.uid !== user.uid) return;
    const uidId = sanitizeDocId(user.uid);
    const payload = stripUndefinedDeep({
      id: uidId,
      workspaceId: TEAM_WORKSPACE_ID,
      uid: user.uid,
      email: clampString(userEmail, 200),
      displayName:
        clampString(currentAccess.currentName || user.displayName, 120) ||
        userEmail.split('@')[0] ||
        '採購同仁',
      photoURL: user.photoURL ? clampString(user.photoURL, 1000) : undefined,
      role: currentAccess.role,
      currentTab: clampString(activity.currentTab, 60) || 'kanban',
      activeCaseNumber: activity.activeCaseNumber
        ? clampString(activity.activeCaseNumber, 100)
        : undefined,
      activeCaseName: activity.activeCaseName
        ? clampString(activity.activeCaseName, 300)
        : undefined,
      isEditing: Boolean(activity.isEditing),
      lastSeenMs: Math.max(0, Math.round(Date.now())),
      serverUpdatedAt: serverTimestamp()
    });
    try {
      await setDoc(myPresenceRef, payload);
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.WRITE, `${wsPrefix}/${TEAM_COLLECTIONS.PRESENCE}/${uidId}`);
      } catch {
        // non-blocking presence heartbeat log
      }
    }
  };

  /**
   * 讀取並整合雲端正規化集合資料（Budget_Master, Case_Master, Case_Timeline, Payment_Reimbursement, Visual_Dashboard, Case_History）
   */
  const loadNormalizedWorkspaceState = async (includeHistory: boolean) => {
    const [casesSnap, timelineSnap, paymentsSnap, budgetsSnap, dashboardSnap, historySnap] =
      await Promise.all([
        getDocsServerFirst(query(casesCol, where('workspaceId', '==', TEAM_WORKSPACE_ID))),
        getDocsServerFirst(query(timelineCol, where('workspaceId', '==', TEAM_WORKSPACE_ID))),
        getDocsServerFirst(query(paymentsCol, where('workspaceId', '==', TEAM_WORKSPACE_ID))),
        getDocsServerFirst(query(budgetsCol, where('workspaceId', '==', TEAM_WORKSPACE_ID))),
        getDocServerFirst(dashboardRef),
        includeHistory
          ? getDocsServerFirst(query(historyCol, where('workspaceId', '==', TEAM_WORKSPACE_ID)))
          : Promise.resolve(null)
      ]);

    casesSnapshotReceived = true;
    budgetsSnapshotReceived = true;

    cloudMasterCaseMap.clear();
    cloudCaseFingerprints.clear();
    caseCloudMetaMap.clear();
    caseCreatorMap.clear();

    cloudTimelineByCaseMap.clear();
    cloudTimelineDocIdsByCase.clear();
    cloudTimelineFingerprints.clear();
    timelineCloudMetaMap.clear();

    cloudPaymentsByCaseMap.clear();
    cloudPaymentDocIdsByCase.clear();
    cloudPaymentFingerprints.clear();
    paymentCloudMetaMap.clear();

    cloudBudgetsMap.clear();
    cloudBudgetFingerprints.clear();
    cloudBudgetRollupFingerprints.clear();
    budgetCloudMetaMap.clear();

    budgetsSnap.forEach((d) => {
      const data = d.data() as Record<string, unknown>;
      const bMeta = extractBudgetCloudMeta(data);
      budgetCloudMetaMap.set(d.id, bMeta);
      const clean = {
        ...(stripFirestoreSystemFields(data) as unknown as BudgetItem),
        id: d.id
      };
      cloudBudgetsMap.set(d.id, clean);
      cloudBudgetFingerprints.set(d.id, computeBudgetFingerprint(clean));
    });

    casesSnap.forEach((d) => {
      const data = d.data() as Record<string, unknown>;
      const meta = extractCaseCloudMeta(data);
      caseCloudMetaMap.set(d.id, meta);
      caseCreatorMap.set(d.id, {
        createdByUid: meta.createdByUid,
        createdByEmail: meta.createdByEmail,
        assignedToEmail: meta.assignedToEmail
      });
      const clean = {
        ...(stripFirestoreSystemFields(data) as unknown as ProcurementCase),
        id: d.id
      };
      cloudMasterCaseMap.set(d.id, clean);
    });

    timelineSnap.forEach((d) => {
      const data = d.data() as Record<string, unknown>;
      const meta = extractChildCloudMeta(data);
      timelineCloudMetaMap.set(d.id, meta);
      const caseId = sanitizeDocId(String(data.caseId || ''));
      if (!caseId) return;
      const node = docDataToTimelineNode(data);
      if (!cloudTimelineByCaseMap.has(caseId)) {
        cloudTimelineByCaseMap.set(caseId, new Map());
      }
      cloudTimelineByCaseMap.get(caseId)!.set(node.code, node);
      if (!cloudTimelineDocIdsByCase.has(caseId)) {
        cloudTimelineDocIdsByCase.set(caseId, new Set());
      }
      cloudTimelineDocIdsByCase.get(caseId)!.add(d.id);
    });

    paymentsSnap.forEach((d) => {
      const data = d.data() as Record<string, unknown>;
      const meta = extractChildCloudMeta(data);
      paymentCloudMetaMap.set(d.id, meta);
      const caseId = sanitizeDocId(String(data.caseId || ''));
      if (!caseId) return;
      const inst = docDataToPaymentInstallment(data);
      if (!cloudPaymentsByCaseMap.has(caseId)) {
        cloudPaymentsByCaseMap.set(caseId, new Map());
      }
      cloudPaymentsByCaseMap.get(caseId)!.set(inst.id, inst);
      if (!cloudPaymentDocIdsByCase.has(caseId)) {
        cloudPaymentDocIdsByCase.set(caseId, new Set());
      }
      cloudPaymentDocIdsByCase.get(caseId)!.add(d.id);
    });

    const stitchedCases = getStitchedCloudCases();
    stitchedCases.forEach((c) => {
      cloudCaseFingerprints.set(c.id, computeCaseFingerprint(c));
      const budgetCode =
        (c.budgetItemId ? cloudBudgetsMap.get(sanitizeDocId(c.budgetItemId))?.budgetCode : undefined) ||
        c.budgetCode;
      (c.nodes || []).forEach((n) => {
        const tlId = makeNormalizedChildDocId(c.id, n.code);
        if (timelineCloudMetaMap.has(tlId)) {
          cloudTimelineFingerprints.set(tlId, computeTimelineChildFingerprint(c, n));
        }
      });
      (c.installments || []).forEach((inst) => {
        const payId = makeNormalizedChildDocId(c.id, inst.id);
        if (paymentCloudMetaMap.has(payId)) {
          cloudPaymentFingerprints.set(
            payId,
            computePaymentChildFingerprint(c, inst, budgetCode)
          );
        }
      });
    });

    const initialBudgets = Array.from(cloudBudgetsMap.values());
    initialBudgets.forEach((b) => {
      cloudBudgetRollupFingerprints.set(b.id, computeBudgetRollupFingerprint(b, stitchedCases));
    });

    if (dashboardSnap.exists()) {
      const dashData = dashboardSnap.data() as Record<string, unknown>;
      dashboardMeta = {
        hasValidServerCreatedAt: isFirestoreTimestamp(dashData.serverCreatedAt),
        serverCreatedAt: isFirestoreTimestamp(dashData.serverCreatedAt)
          ? dashData.serverCreatedAt
          : undefined
      };
      cloudDashboardFingerprint = computeDashboardFingerprint(
        stripFirestoreSystemFields(dashData) as unknown as VisualDashboardSummary
      );
    } else {
      dashboardMeta = { hasValidServerCreatedAt: false };
      cloudDashboardFingerprint = '';
    }

    const initialHistory: CaseHistoryEntry[] = [];
    if (historySnap) {
      cloudHistoryIds.clear();
      cloudHistoryEntries.clear();
      historySnap.forEach((d) => {
        cloudHistoryIds.add(d.id);
        const entry = stripFirestoreSystemFields(d.data()) as CaseHistoryEntry;
        cloudHistoryEntries.set(d.id, entry);
        initialHistory.push(entry);
      });
      initialHistory.sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
    }

    return {
      initialCases: stitchedCases,
      initialBudgets,
      initialHistory,
      dashboardExists: dashboardSnap.exists()
    };
  };

  const buildWorkspaceRootPayload = (existingServerCreatedAt?: unknown): Record<string, unknown> =>
    stripUndefinedDeep({
      id: TEAM_WORKSPACE_ID,
      workspaceId: TEAM_WORKSPACE_ID,
      name: '臺北市政府消防局指揮中心電信股採購工作區',
      schemaVersion: 2,
      initialized: true,
      serverCreatedAt: isFirestoreTimestamp(existingServerCreatedAt)
        ? existingServerCreatedAt
        : serverTimestamp(),
      serverUpdatedAt: serverTimestamp()
    });

  const ensureWorkspaceRootOpIfAdminNeeded = async (ops: SyncWriteOp[]) => {
    try {
      const rootSnap = await getDocServerFirst(workspaceRootRef);
      if (!rootSnap.exists()) {
        const payload = buildWorkspaceRootPayload();
        ops.push({
          kind: 'meta_root',
          id: TEAM_WORKSPACE_ID,
          path: wsPrefix,
          opType: OperationType.CREATE,
          nonCritical: true,
          apply: (batch) => batch.set(workspaceRootRef, payload),
          fallbackRetry: async () => {
            await setDoc(workspaceRootRef, buildWorkspaceRootPayload());
            return true;
          },
          onSuccess: () => {}
        });
        return;
      }
      const d = rootSnap.data() as Record<string, unknown>;
      if (
        d.id !== TEAM_WORKSPACE_ID ||
        d.workspaceId !== TEAM_WORKSPACE_ID ||
        d.initialized !== true ||
        !isFirestoreTimestamp(d.serverCreatedAt)
      ) {
        const payload = buildWorkspaceRootPayload(d.serverCreatedAt);
        ops.push({
          kind: 'meta_root',
          id: TEAM_WORKSPACE_ID,
          path: wsPrefix,
          opType: OperationType.UPDATE,
          nonCritical: true,
          apply: (batch) => batch.update(workspaceRootRef, payload),
          fallbackRetry: async () => {
            await setDoc(workspaceRootRef, buildWorkspaceRootPayload());
            return true;
          },
          onSuccess: () => {}
        });
      }
    } catch {
      // ignore if cannot read before migration
    }
  };

  const loadLegacyCollectionsData = async (isAdmin: boolean) => {
    const readWithAdminFallback = async (colRef: ReturnType<typeof collection>) => {
      const filteredSnap = await getDocsServerFirst(
        query(colRef, where('workspaceId', '==', TEAM_WORKSPACE_ID))
      ).catch(() => null);
      if (filteredSnap && !filteredSnap.empty) {
        return filteredSnap;
      }
      if (!isAdmin) return filteredSnap;
      return await getDocsServerFirst(colRef).catch(() => filteredSnap);
    };

    const [lMembersSnap, lCasesSnap, lBudgetsSnap, lHistorySnap] = await Promise.all([
      isAdmin ? readWithAdminFallback(legacyMembersCol) : Promise.resolve(null),
      readWithAdminFallback(legacyCasesCol),
      readWithAdminFallback(legacyBudgetsCol),
      isAdmin ? readWithAdminFallback(legacyHistoryCol) : Promise.resolve(null)
    ]);

    const legacyMembers: WorkspaceMember[] = [];
    lMembersSnap?.forEach((d) => {
      legacyMembers.push({
        ...(stripFirestoreSystemFields(d.data()) as WorkspaceMember),
        id: d.id
      });
    });
    const legacyCases: ProcurementCase[] = [];
    lCasesSnap?.forEach((d) => {
      legacyCases.push({
        ...(stripFirestoreSystemFields(d.data()) as ProcurementCase),
        id: d.id
      });
    });
    const legacyBudgets: BudgetItem[] = [];
    lBudgetsSnap?.forEach((d) => {
      legacyBudgets.push({
        ...(stripFirestoreSystemFields(d.data()) as BudgetItem),
        id: d.id
      });
    });
    const legacyHistory: CaseHistoryEntry[] = [];
    lHistorySnap?.forEach((d) => {
      legacyHistory.push({
        ...(stripFirestoreSystemFields(d.data()) as CaseHistoryEntry),
        id: d.id
      });
    });

    return { legacyMembers, legacyCases, legacyBudgets, legacyHistory };
  };

  const mergeMissingLegacyIntoNormalized = (params: {
    baseCases: ProcurementCase[];
    baseBudgets: BudgetItem[];
    history: CaseHistoryEntry[];
    legacyCases: ProcurementCase[];
    legacyBudgets: BudgetItem[];
    personalCases?: ProcurementCase[];
    personalBudgets?: BudgetItem[];
    pendingDeletedCaseIds?: Set<string>;
    pendingDeletedBudgetIds?: Set<string>;
  }): {
    mergedCases: ProcurementCase[];
    mergedBudgets: BudgetItem[];
    missingCases: ProcurementCase[];
    missingBudgets: BudgetItem[];
  } => {
    const normNum = (v?: string) =>
      String(v || '')
        .trim()
        .replace(/[－—–]/g, '-')
        .replace(/\s+/g, '')
        .toLowerCase();

    const deletedCaseNumbers = new Set<string>();
    const sortedHist = [...params.history].sort(
      (a, b) => new Date(a.timestamp || 0).getTime() - new Date(b.timestamp || 0).getTime()
    );
    const lastActionMap = new Map<string, CaseHistoryEntry['action']>();
    for (const h of sortedHist) {
      const k = normNum(h.caseNumber);
      if (k) lastActionMap.set(k, h.action);
    }
    for (const [k, act] of lastActionMap.entries()) {
      if (act === 'deleted') deletedCaseNumbers.add(k);
    }

    // B-06：待刪除清單與歷程 tombstone 內的預算不得由 legacy 合併帶回。
    const pendingDeletedBudgetIdSet =
      params.pendingDeletedBudgetIds || loadPendingDeletedBudgetIds();
    const deletedBudgetTombstones = collectDeletedBudgetTombstoneKeys(params.history);
    const seenBudgetIds = new Set(params.baseBudgets.map((b) => sanitizeDocId(b.id)));
    const seenBudgetCodes = new Set(
      params.baseBudgets.map((b) => `${b.fiscalYear || ''}::${String(b.budgetCode || '').trim()}`)
    );
    const missingBudgets: BudgetItem[] = [];
    for (const b of [...params.legacyBudgets, ...(params.personalBudgets || [])]) {
      const docId = sanitizeDocId(b.id);
      if (pendingDeletedBudgetIdSet.has(docId)) continue;
      if (isBudgetTombstoned(deletedBudgetTombstones, b)) continue;
      const codeKey = `${b.fiscalYear || ''}::${String(b.budgetCode || '').trim()}`;
      if (seenBudgetIds.has(docId) || (b.budgetCode && seenBudgetCodes.has(codeKey))) continue;
      seenBudgetIds.add(docId);
      if (b.budgetCode) seenBudgetCodes.add(codeKey);
      missingBudgets.push({ ...b, id: docId });
    }

    const pendingDeletedCaseIdSet =
      params.pendingDeletedCaseIds || loadPendingDeletedCaseIds();
    const seenCaseIds = new Set(params.baseCases.map((c) => sanitizeDocId(c.id)));
    const seenCaseNums = new Set(params.baseCases.map((c) => normNum(c.caseNumber)).filter(Boolean));
    const missingCases: ProcurementCase[] = [];
    for (const c of [...params.legacyCases, ...(params.personalCases || [])]) {
      const docId = sanitizeDocId(c.id);
      if (pendingDeletedCaseIdSet.has(docId)) continue;
      const numKey = normNum(c.caseNumber);
      if (seenCaseIds.has(docId) || (numKey && seenCaseNums.has(numKey))) continue;
      if (numKey && deletedCaseNumbers.has(numKey)) continue;
      seenCaseIds.add(docId);
      if (numKey) seenCaseNums.add(numKey);
      missingCases.push({ ...c, id: docId });
    }

    return {
      mergedCases: [...params.baseCases, ...missingCases],
      mergedBudgets: [...params.baseBudgets, ...missingBudgets],
      missingCases,
      missingBudgets
    };
  };

  /**
   * 建置單一採購案（含 22 節點 Case_Timeline 與分期 Payment_Reimbursement）之初始寫入操作清單
   * 注意：Case_Master 必須排在同案子文件之前，透過分層批次確保 existsAfter() 與規則讀取數限制通過
   */
  const enqueueSeedCaseWithChildrenOps = (
    ops: SyncWriteOp[],
    c: ProcurementCase,
    budgetsById: Map<string, BudgetItem>,
    ownerFallback: { createdByUid: string; createdByEmail: string; createdByName?: string }
  ): ProcurementCase => {
    const docId = sanitizeDocId(c.id);
    const linkedBudget = c.budgetItemId
      ? budgetsById.get(sanitizeDocId(c.budgetItemId))
      : undefined;
    const budgetCode = linkedBudget?.budgetCode || c.budgetCode;
    const normalized: ProcurementCase = {
      ...c,
      id: docId,
      budgetCode: c.budgetItemId ? budgetCode : undefined,
      createdByUid: c.createdByUid || ownerFallback.createdByUid,
      createdByEmail: normalizeEmail(c.createdByEmail) || ownerFallback.createdByEmail,
      createdByName: c.createdByName || ownerFallback.createdByName
    };
    const serializedMaster = serializeTeamCaseChecked(
      normalized,
      user,
      undefined,
      undefined,
      budgetCode,
      'Case_Master seed'
    );
    ops.push({
      kind: 'case',
      id: docId,
      path: `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${docId}`,
      opType: OperationType.WRITE,
      apply: (batch) => batch.set(doc(casesCol, docId), serializedMaster),
      fallbackRetry: async () => {
        await setDoc(doc(casesCol, docId), serializedMaster);
        return true;
      },
      onSuccess: () => {}
    });

    (normalized.nodes || []).forEach((node) => {
      const serializedNode = serializeCaseTimelineNodeForFirestore(normalized, node);
      const tlId = String(serializedNode.id);
      ops.push({
        kind: 'timeline',
        id: tlId,
        parentCaseId: docId,
        path: `${wsPrefix}/${TEAM_COLLECTIONS.TIMELINE}/${tlId}`,
        opType: OperationType.WRITE,
        apply: (batch) => batch.set(doc(timelineCol, tlId), serializedNode),
        fallbackRetry: async () => {
          await setDoc(doc(timelineCol, tlId), serializedNode);
          return true;
        },
        onSuccess: () => {}
      });
    });

    (normalized.installments || []).forEach((inst) => {
      const serializedPay = serializePaymentReimbursementForFirestore(
        normalized,
        inst,
        budgetCode
      );
      const payId = String(serializedPay.id);
      ops.push({
        kind: 'payment',
        id: payId,
        parentCaseId: docId,
        path: `${wsPrefix}/${TEAM_COLLECTIONS.PAYMENTS}/${payId}`,
        opType: OperationType.WRITE,
        apply: (batch) => batch.set(doc(paymentsCol, payId), serializedPay),
        fallbackRetry: async () => {
          await setDoc(doc(paymentsCol, payId), serializedPay);
          return true;
        },
        onSuccess: () => {}
      });
    });

    return normalized;
  };

  const attachWorkspaceListeners = async (access: WorkspaceAccessState) => {
    if (
      disposed ||
      hasHydratedWorkspaceData ||
      isHydratingWorkspaceData ||
      access.status !== 'authorized'
    ) {
      return;
    }
    isHydratingWorkspaceData = true;
    emitDiagnostics({
      status: 'connecting',
      accessStatus: access.status,
      accessRole: access.role
    });

    try {
      const metaSnap = await getDocServerFirst(metaRef);
      if (disposed) return;

      let metaSeededForAdmin = false;
      if (!metaSnap.exists() && access.role === 'admin') {
        metaSeededForAdmin = true;
        // 檢查是否存在舊版團隊集合（/workspaces/tfd_telecom_main/meta/workspace）待升級遷移
        const legacyMetaSnap = await getDocServerFirst(legacyMetaRef).catch(() => null);
        if (disposed) return;

        // 管理員首次建立或自舊版團隊集合／個人集合自動遷移至 Sheet 分頁正規化架構
        let seedMetaPayload: WorkspaceMetaPayload = {
          sheetUrl: '',
          lastDriveSyncAt: ''
        };
        let seedCases: ProcurementCase[] = [];
        let seedBudgets: BudgetItem[] = [];
        let seedHistory: CaseHistoryEntry[] = [];
        let seedMembers: WorkspaceMember[] = [];

        const legacyData = await loadLegacyCollectionsData(true);
        if (legacyMetaSnap?.exists()) {
          const lm = legacyMetaSnap.data() as Record<string, unknown>;
          seedMetaPayload = {
            sheetUrl: typeof lm.sheetUrl === 'string' ? lm.sheetUrl : '',
            lastDriveSyncAt: typeof lm.lastDriveSyncAt === 'string' ? lm.lastDriveSyncAt : '',
            sharedDriveRootFolderId:
              typeof lm.sharedDriveRootFolderId === 'string' ? lm.sharedDriveRootFolderId : '',
            sharedDriveRootFolderUrl:
              typeof lm.sharedDriveRootFolderUrl === 'string' ? lm.sharedDriveRootFolderUrl : '',
            sharedDriveOwnerEmail:
              typeof lm.sharedDriveOwnerEmail === 'string' ? lm.sharedDriveOwnerEmail : '',
            sharedYearFolderIds: sanitizeSharedYearFolderIds(lm.sharedYearFolderIds)
          };
        }
        seedMembers = legacyData.legacyMembers;
        seedCases = legacyData.legacyCases;
        seedBudgets = legacyData.legacyBudgets;
        seedHistory = legacyData.legacyHistory;

        const localSeedSnap = getLocalSnapshot();
        const legacyUser =
          seedCases.length === 0 || seedBudgets.length === 0
            ? await loadLegacyUserSnapshotIfAny(sanitizeDocId(user.uid))
            : null;
        const fallbackSource =
          legacyUser && (legacyUser.cases.length > 0 || legacyUser.budgets.length > 0)
            ? legacyUser
            : localSeedSnap;

        if (!seedMetaPayload.sheetUrl && fallbackSource.sheetUrl) {
          seedMetaPayload.sheetUrl = fallbackSource.sheetUrl;
        }
        if (!seedMetaPayload.lastDriveSyncAt && fallbackSource.lastDriveSyncAt) {
          seedMetaPayload.lastDriveSyncAt = fallbackSource.lastDriveSyncAt;
        }
        if (seedCases.length === 0) {
          seedCases = fallbackSource.cases;
        }
        if (seedBudgets.length === 0) {
          seedBudgets = fallbackSource.budgets;
        }
        if (seedHistory.length === 0) {
          seedHistory = fallbackSource.caseHistory;
        }
        // 合併本機尚未寫入之有效採購案（排除已明確刪除案件）
        const pendingDeletedSeedIds = loadPendingDeletedCaseIds();
        const deletedSeedKeys = new Set(
          seedHistory
            .filter((h) => h.action === 'deleted')
            .map((h) => `${h.caseNumber}::${h.caseName}`)
        );
        const seedCaseIdSet = new Set(seedCases.map((c) => sanitizeDocId(c.id)));
        for (const lc of localSeedSnap.cases || []) {
          const cleanId = sanitizeDocId(lc.id);
          if (seedCaseIdSet.has(cleanId) || pendingDeletedSeedIds.has(cleanId)) continue;
          if (deletedSeedKeys.has(`${lc.caseNumber}::${lc.caseName}`)) continue;
          seedCaseIdSet.add(cleanId);
          seedCases.push(lc);
        }

        const seedOps: SyncWriteOp[] = [];
        await ensureWorkspaceRootOpIfAdminNeeded(seedOps);

        const initialMetaSerialized = stripUndefinedDeep({
          workspaceId: TEAM_WORKSPACE_ID,
          initialized: true,
          schemaVersion: 2,
          sheetUrl: clampString(seedMetaPayload.sheetUrl, 1000),
          lastDriveSyncAt: clampString(seedMetaPayload.lastDriveSyncAt, 100),
          sharedDriveRootFolderId: seedMetaPayload.sharedDriveRootFolderId
            ? clampString(seedMetaPayload.sharedDriveRootFolderId, 200)
            : undefined,
          sharedDriveRootFolderUrl: seedMetaPayload.sharedDriveRootFolderUrl
            ? clampString(seedMetaPayload.sharedDriveRootFolderUrl, 1000)
            : undefined,
          sharedDriveOwnerEmail: seedMetaPayload.sharedDriveOwnerEmail
            ? clampString(normalizeEmail(seedMetaPayload.sharedDriveOwnerEmail), 200)
            : undefined,
          sharedYearFolderIds:
            seedMetaPayload.sharedYearFolderIds &&
            Object.keys(seedMetaPayload.sharedYearFolderIds).length > 0
              ? seedMetaPayload.sharedYearFolderIds
              : undefined,
          serverCreatedAt: serverTimestamp(),
          serverUpdatedAt: serverTimestamp()
        });
        seedOps.push({
          kind: 'meta',
          id: 'workspace',
          path: `${wsPrefix}/${TEAM_COLLECTIONS.META}/workspace`,
          opType: OperationType.CREATE,
          apply: (batch) => batch.set(metaRef, initialMetaSerialized),
          fallbackRetry: async () => {
            await setDoc(metaRef, initialMetaSerialized);
            return true;
          },
          onSuccess: () => {}
        });

        // 遷移成員權限至 Permission_Management
        const adminSeed = createBootstrapAdminMember(user);
        const memberById = new Map<string, WorkspaceMember>();
        seedMembers.forEach((m) => memberById.set(emailToMemberDocId(m.email), m));
        if (!memberById.has(memberKey)) {
          memberById.set(memberKey, adminSeed);
        }
        memberById.forEach((m, mId) => {
          const serializedMember = serializeTeamMemberForFirestore(m);
          seedOps.push({
            kind: 'member',
            id: mId,
            path: `${wsPrefix}/${TEAM_COLLECTIONS.MEMBERS}/${mId}`,
            opType: OperationType.WRITE,
            apply: (batch) => batch.set(doc(membersCol, mId), serializedMember),
            fallbackRetry: async () => {
              await setDoc(doc(membersCol, mId), serializedMember);
              return true;
            },
            onSuccess: () => {}
          });
        });

        const normalizedBudgets: BudgetItem[] = seedBudgets.map((b) => ({
          ...b,
          id: sanitizeDocId(b.id)
        }));
        const budgetsById = new Map(normalizedBudgets.map((b) => [b.id, b]));

        const normalizedCases: ProcurementCase[] = seedCases.map((c) =>
          enqueueSeedCaseWithChildrenOps(seedOps, c, budgetsById, {
            createdByUid: user.uid,
            createdByEmail: userEmail,
            createdByName: user.displayName || userEmail.split('@')[0]
          })
        );

        normalizedBudgets.forEach((b) => {
          const serializedBudget = serializeTeamBudgetForFirestore(b, normalizedCases);
          seedOps.push({
            kind: 'budget',
            id: b.id,
            path: `${wsPrefix}/${TEAM_COLLECTIONS.BUDGETS}/${b.id}`,
            opType: OperationType.WRITE,
            apply: (batch) => batch.set(doc(budgetsCol, b.id), serializedBudget),
            fallbackRetry: async () => {
              await setDoc(doc(budgetsCol, b.id), serializedBudget);
              return true;
            },
            onSuccess: () => {}
          });
        });

        const normalizedHistory = seedHistory.map((h) => {
          const docId = sanitizeDocId(h.id);
          const normalized = { ...h, id: docId };
          const serializedHistory = serializeTeamHistoryForFirestore(normalized);
          seedOps.push({
            kind: 'history',
            id: docId,
            path: `${wsPrefix}/${TEAM_COLLECTIONS.HISTORY}/${docId}`,
            opType: OperationType.CREATE,
            nonCritical: true,
            apply: (batch) => batch.set(doc(historyCol, docId), serializedHistory),
            fallbackRetry: async () => {
              await setDoc(doc(historyCol, docId), serializedHistory);
              return true;
            },
            onSuccess: () => {}
          });
          return normalized;
        });

        const dashboardSummary = computeVisualDashboardSummary(
          normalizedCases,
          normalizedBudgets,
          TEAM_WORKSPACE_ID
        );
        const serializedDashboard = serializeVisualDashboardForFirestore(dashboardSummary);
        seedOps.push({
          kind: 'dashboard',
          id: 'summary',
          path: `${wsPrefix}/${TEAM_COLLECTIONS.DASHBOARD}/summary`,
          opType: OperationType.CREATE,
          nonCritical: true,
          apply: (batch) => batch.set(dashboardRef, serializedDashboard),
          fallbackRetry: async () => {
            await setDoc(dashboardRef, serializedDashboard);
            return true;
          },
          onSuccess: () => {}
        });

        await commitWriteOpsWithIsolation(seedOps);

        // 重新從伺服器水合以取得真實 serverCreatedAt 與元資料
        await loadNormalizedWorkspaceState(true);
        cloudMetaSnapshot = seedMetaPayload;

        const hydratedCases = getStitchedCloudCases();
        const hydratedBudgets = Array.from(cloudBudgetsMap.values());
        callbacks.onCasesSnapshot(hydratedCases);
        callbacks.onBudgetsSnapshot(hydratedBudgets);
        callbacks.onHistorySnapshot(normalizedHistory);
        callbacks.onMetaSnapshot(cloudMetaSnapshot);

        callbacks.onHydratedFromCloud({
          seededFromLocal: true,
          casesCount: hydratedCases.length,
          budgetsCount: hydratedBudgets.length
        });
        emitDiagnostics({
          status: 'synced',
          metaInitialized: true,
          cloudCasesCount: hydratedCases.length,
          cloudBudgetsCount: hydratedBudgets.length,
          lastSuccessAt: new Date().toISOString(),
          lastError: ''
        });
      } else {
        const metaData = metaSnap.exists() ? metaSnap.data() : {};
        const isMetaInitialized = metaSnap.exists();
        cloudMetaSnapshot = {
          sheetUrl: typeof metaData.sheetUrl === 'string' ? metaData.sheetUrl : '',
          lastDriveSyncAt:
            typeof metaData.lastDriveSyncAt === 'string' ? metaData.lastDriveSyncAt : '',
          sharedDriveRootFolderId:
            typeof metaData.sharedDriveRootFolderId === 'string'
              ? metaData.sharedDriveRootFolderId
              : '',
          sharedDriveRootFolderUrl:
            typeof metaData.sharedDriveRootFolderUrl === 'string'
              ? metaData.sharedDriveRootFolderUrl
              : '',
          sharedDriveOwnerEmail:
            typeof metaData.sharedDriveOwnerEmail === 'string'
              ? metaData.sharedDriveOwnerEmail
              : '',
          sharedYearFolderIds: sanitizeSharedYearFolderIds(metaData.sharedYearFolderIds)
        };
        if (!isMetaInitialized) {
          emitDiagnostics({ metaInitialized: false });
        }

        const isAdmin = access.role === 'admin';
        const [{ initialCases: loadedCases, initialBudgets: loadedBudgets, initialHistory: loadedHistory, dashboardExists }, legacySnapshot, legacyCollections] =
          await Promise.all([
            loadNormalizedWorkspaceState(isAdmin),
            isAdmin ? loadLegacyUserSnapshotIfAny(sanitizeDocId(user.uid)) : Promise.resolve(null),
            loadLegacyCollectionsData(isAdmin)
          ]);

        if (disposed) return;

        let initialCases = loadedCases;
        let initialBudgets = loadedBudgets;
        let initialHistory = loadedHistory;

        const legacyFallback = mergeMissingLegacyIntoNormalized({
          baseCases: initialCases,
          baseBudgets: initialBudgets,
          history: initialHistory,
          legacyCases: legacyCollections?.legacyCases || [],
          legacyBudgets: legacyCollections?.legacyBudgets || [],
          personalCases: isAdmin ? legacySnapshot?.cases || [] : [],
          personalBudgets: isAdmin ? legacySnapshot?.budgets || [] : []
        });

        // 增量補齊與舊版資料修復：
        // 1. 若為管理員，補建根文件 /workspaces/tfd_telecom_main 與遷移缺漏的 Permission_Management 成員
        // 2. 逐案／逐科目比對並補齊 Case_Master / Budget_Master 缺漏的 legacy 集合資料（非管理員亦以唯讀視角讀入團隊 legacy 案件）
        // 3. 補齊既有案件缺漏的 Case_Timeline / Payment_Reimbursement / Visual_Dashboard
        const backfillOps: SyncWriteOp[] = [];
        let didBackfillPrimaryCollections = false;

        if (isAdmin) {
          await ensureWorkspaceRootOpIfAdminNeeded(backfillOps);

          const existingPermSnap = await getDocsServerFirst(
            query(membersCol, where('workspaceId', '==', TEAM_WORKSPACE_ID))
          ).catch(() => null);
          const existingPermIds = new Set<string>();
          existingPermSnap?.forEach((d) => existingPermIds.add(d.id));
          for (const lm of legacyCollections?.legacyMembers || []) {
            const mId = emailToMemberDocId(lm.email);
            if (!existingPermIds.has(mId)) {
              existingPermIds.add(mId);
              const serializedMember = serializeTeamMemberForFirestore(lm);
              backfillOps.push({
                kind: 'member',
                id: mId,
                path: `${wsPrefix}/${TEAM_COLLECTIONS.MEMBERS}/${mId}`,
                opType: OperationType.CREATE,
                apply: (batch) => batch.set(doc(membersCol, mId), serializedMember),
                fallbackRetry: async () => {
                  await setDoc(doc(membersCol, mId), serializedMember);
                  return true;
                },
                onSuccess: () => {}
              });
            }
          }

          const backfillBudgetsSource = legacyFallback.missingBudgets;
          const normalizedBackfillBudgets: BudgetItem[] = backfillBudgetsSource.map((b) => ({
            ...b,
            id: sanitizeDocId(b.id)
          }));
          const effectiveBudgetsForSeed = [
            ...initialBudgets,
            ...normalizedBackfillBudgets
          ];
          const seedBudgetsById = new Map(
            effectiveBudgetsForSeed.map((b) => [sanitizeDocId(b.id), b])
          );

          const backfillCasesSource = legacyFallback.missingCases;

          const seededCasesForBudgetRollup = backfillCasesSource.map((c) => {
            didBackfillPrimaryCollections = true;
            return enqueueSeedCaseWithChildrenOps(backfillOps, c, seedBudgetsById, {
              createdByUid: user.uid,
              createdByEmail: userEmail,
              createdByName: user.displayName || userEmail.split('@')[0]
            });
          });

          const rollupCasesPool = [
            ...initialCases,
            ...seededCasesForBudgetRollup
          ];
          normalizedBackfillBudgets.forEach((b) => {
            didBackfillPrimaryCollections = true;
            const serializedBudget = serializeTeamBudgetForFirestore(b, rollupCasesPool);
            backfillOps.push({
              kind: 'budget',
              id: b.id,
              path: `${wsPrefix}/${TEAM_COLLECTIONS.BUDGETS}/${b.id}`,
              opType: OperationType.CREATE,
              apply: (batch) => batch.set(doc(budgetsCol, b.id), serializedBudget),
              fallbackRetry: async () => {
                await setDoc(doc(budgetsCol, b.id), serializedBudget);
                return true;
              },
              onSuccess: () => {}
            });
          });

          if (initialHistory.length === 0 && legacyCollections?.legacyHistory.length) {
            legacyCollections.legacyHistory.forEach((h) => {
              const docId = sanitizeDocId(h.id);
              const normalized = { ...h, id: docId };
              const serializedHistory = serializeTeamHistoryForFirestore(normalized);
              backfillOps.push({
                kind: 'history',
                id: docId,
                path: `${wsPrefix}/${TEAM_COLLECTIONS.HISTORY}/${docId}`,
                opType: OperationType.CREATE,
                nonCritical: true,
                apply: (batch) => batch.set(doc(historyCol, docId), serializedHistory),
                fallbackRetry: async () => {
                  await setDoc(doc(historyCol, docId), serializedHistory);
                  return true;
                },
                onSuccess: () => {}
              });
            });
          }
        }

        if (isAdmin && metaSnap.exists()) {
          const allowedMetaKeysSet = new Set<string>(TEAM_META_ALLOWED_KEYS);
          const metaKeys = Object.keys(metaData);
          const metaNeedsRepair =
            metaKeys.some((k) => !allowedMetaKeysSet.has(k)) ||
            metaData.workspaceId !== TEAM_WORKSPACE_ID ||
            typeof metaData.initialized !== 'boolean' ||
            !isFirestoreTimestamp(metaData.serverCreatedAt);
          if (metaNeedsRepair) {
            const repairedMetaPayload = stripUndefinedDeep({
              workspaceId: TEAM_WORKSPACE_ID,
              initialized: true,
              schemaVersion: 2,
              sheetUrl: clampString(cloudMetaSnapshot.sheetUrl, 1000),
              lastDriveSyncAt: clampString(cloudMetaSnapshot.lastDriveSyncAt, 100),
              sharedDriveRootFolderId: cloudMetaSnapshot.sharedDriveRootFolderId
                ? clampString(cloudMetaSnapshot.sharedDriveRootFolderId, 200)
                : undefined,
              sharedDriveRootFolderUrl: cloudMetaSnapshot.sharedDriveRootFolderUrl
                ? clampString(cloudMetaSnapshot.sharedDriveRootFolderUrl, 1000)
                : undefined,
              sharedDriveOwnerEmail: cloudMetaSnapshot.sharedDriveOwnerEmail
                ? clampString(normalizeEmail(cloudMetaSnapshot.sharedDriveOwnerEmail), 200)
                : undefined,
              sharedYearFolderIds:
                cloudMetaSnapshot.sharedYearFolderIds &&
                Object.keys(cloudMetaSnapshot.sharedYearFolderIds).length > 0
                  ? cloudMetaSnapshot.sharedYearFolderIds
                  : undefined,
              serverCreatedAt: isFirestoreTimestamp(metaData.serverCreatedAt)
                ? metaData.serverCreatedAt
                : serverTimestamp(),
              serverUpdatedAt: serverTimestamp()
            });
            backfillOps.push({
              kind: 'meta',
              id: 'workspace',
              path: `${wsPrefix}/${TEAM_COLLECTIONS.META}/workspace`,
              opType: OperationType.UPDATE,
              nonCritical: true,
              apply: (batch) => batch.set(metaRef, repairedMetaPayload),
              fallbackRetry: async () => {
                await setDoc(metaRef, repairedMetaPayload);
                return true;
              },
              onSuccess: () => {}
            });
          }
        }

        const budgetsById = new Map(initialBudgets.map((b) => [sanitizeDocId(b.id), b]));
        if (isAdmin) {
          const allowedBudgetKeysSet = new Set<string>(TEAM_BUDGET_ALLOWED_KEYS);
          for (const b of initialBudgets) {
            const bId = sanitizeDocId(b.id);
            const existingBudgetMeta = budgetCloudMetaMap.get(bId);
            if (!existingBudgetMeta) continue;
            const hasUnexpectedBudgetKeys = existingBudgetMeta.keys.some(
              (k) => !allowedBudgetKeysSet.has(k)
            );
            const budgetNeedsRepair =
              hasUnexpectedBudgetKeys ||
              !existingBudgetMeta.hasValidServerCreatedAt ||
              existingBudgetMeta.id !== bId ||
              existingBudgetMeta.workspaceId !== TEAM_WORKSPACE_ID;
            if (budgetNeedsRepair) {
              const repairBudgetRef = doc(budgetsCol, bId);
              let repairedBudgetMeta: ExistingCloudBudgetMeta | undefined;
              backfillOps.push({
                kind: 'budget',
                id: bId,
                path: `${wsPrefix}/${TEAM_COLLECTIONS.BUDGETS}/${bId}`,
                opType: OperationType.UPDATE,
                nonCritical: true,
                apply: (batch) => {
                  const built = buildTeamBudgetUpdatePayload({
                    budgetItem: { ...b, id: bId },
                    allCases: initialCases,
                    existingMeta: existingBudgetMeta,
                    isAdmin: true
                  });
                  repairedBudgetMeta = built.nextMeta;
                  batch.update(repairBudgetRef, built.payload);
                },
                fallbackRetry: async () => {
                  repairedBudgetMeta = await updateOrRepairTeamBudgetDoc({
                    ref: repairBudgetRef,
                    budgetItem: { ...b, id: bId },
                    allCases: initialCases,
                    existingMeta: existingBudgetMeta,
                    isAdmin: true
                  });
                  return true;
                },
                onSuccess: () => {
                  if (repairedBudgetMeta) {
                    budgetCloudMetaMap.set(bId, repairedBudgetMeta);
                  }
                }
              });
            }
          }
        }

        const allowedCaseKeysSet = new Set<string>(TEAM_CASE_ALLOWED_KEYS);
        const allowedTimelineKeysSet = new Set<string>(TEAM_TIMELINE_ALLOWED_KEYS);
        const allowedPaymentKeysSet = new Set<string>(TEAM_PAYMENT_ALLOWED_KEYS);
        for (const c of initialCases) {
          const canEditThisCase = canUserEditCase(access, c) || canUserEditBilling(access, c);
          if (!canEditThisCase) continue;
          const docId = sanitizeDocId(c.id);
          const budgetCode = c.budgetItemId
            ? budgetsById.get(sanitizeDocId(c.budgetItemId))?.budgetCode || c.budgetCode
            : undefined;
          const existingCaseMeta = caseCloudMetaMap.get(docId);
          if (isAdmin && existingCaseMeta) {
            const hasUnexpectedKeys = existingCaseMeta.keys.some((k) => !allowedCaseKeysSet.has(k));
            const needsSchemaRepair =
              hasUnexpectedKeys ||
              !existingCaseMeta.hasValidServerCreatedAt ||
              existingCaseMeta.id !== docId ||
              existingCaseMeta.workspaceId !== TEAM_WORKSPACE_ID ||
              !existingCaseMeta.createdByUid ||
              !existingCaseMeta.createdByEmail;
            if (needsSchemaRepair) {
              const repairRef = doc(casesCol, docId);
              let repairedMeta: ExistingCloudCaseMeta | undefined;
              backfillOps.push({
                kind: 'case',
                id: docId,
                path: `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${docId}`,
                opType: OperationType.UPDATE,
                nonCritical: true,
                apply: (batch) => {
                  const built = buildTeamCaseUpdatePayload({
                    caseItem: c,
                    fallbackUser: user,
                    existingMeta: existingCaseMeta,
                    access,
                    resolvedBudgetCode: budgetCode
                  });
                  repairedMeta = built.nextMeta;
                  batch.update(repairRef, built.payload);
                },
                fallbackRetry: async () => {
                  repairedMeta = await updateOrRepairTeamCaseDoc({
                    ref: repairRef,
                    caseItem: c,
                    fallbackUser: user,
                    existingMeta: existingCaseMeta,
                    access,
                    resolvedBudgetCode: budgetCode
                  });
                  return true;
                },
                onSuccess: () => {
                  if (repairedMeta) {
                    caseCloudMetaMap.set(docId, repairedMeta);
                    caseCreatorMap.set(docId, {
                      createdByUid: repairedMeta.createdByUid,
                      createdByEmail: repairedMeta.createdByEmail,
                      assignedToEmail: repairedMeta.assignedToEmail
                    });
                  }
                }
              });
            }
          }
          for (const node of c.nodes || []) {
            const tlId = makeNormalizedChildDocId(c.id, node.code);
            const existingTlMeta = timelineCloudMetaMap.get(tlId);
            if (!existingTlMeta) {
              const serialized = serializeCaseTimelineNodeForFirestore(c, node);
              const fp = computeTimelineChildFingerprint(c, node);
              backfillOps.push({
                kind: 'timeline',
                id: tlId,
                parentCaseId: sanitizeDocId(c.id),
                path: `${wsPrefix}/${TEAM_COLLECTIONS.TIMELINE}/${tlId}`,
                opType: OperationType.CREATE,
                apply: (batch) => batch.set(doc(timelineCol, tlId), serialized),
                fallbackRetry: async () => {
                  await setDoc(doc(timelineCol, tlId), serialized);
                  return true;
                },
                onSuccess: () => {
                  timelineCloudMetaMap.set(tlId, {
                    hasValidServerCreatedAt: true,
                    id: tlId,
                    workspaceId: TEAM_WORKSPACE_ID,
                    caseId: c.id,
                    code: node.code,
                    keys: Object.keys(serialized)
                  });
                  cloudTimelineFingerprints.set(tlId, fp);
                  if (!cloudTimelineByCaseMap.has(c.id)) {
                    cloudTimelineByCaseMap.set(c.id, new Map());
                  }
                  cloudTimelineByCaseMap.get(c.id)!.set(node.code, node);
                  if (!cloudTimelineDocIdsByCase.has(c.id)) {
                    cloudTimelineDocIdsByCase.set(c.id, new Set());
                  }
                  cloudTimelineDocIdsByCase.get(c.id)!.add(tlId);
                }
              });
            } else if (isAdmin) {
              const tlHasUnexpectedKeys = existingTlMeta.keys.some(
                (k) => !allowedTimelineKeysSet.has(k)
              );
              const tlNeedsRepair =
                tlHasUnexpectedKeys ||
                !existingTlMeta.hasValidServerCreatedAt ||
                existingTlMeta.id !== tlId ||
                existingTlMeta.workspaceId !== TEAM_WORKSPACE_ID ||
                existingTlMeta.caseId !== sanitizeDocId(c.id) ||
                existingTlMeta.code !== node.code;
              if (tlNeedsRepair) {
                const tlRef = doc(timelineCol, tlId);
                let repairedTlMeta: ExistingCloudChildMeta | undefined;
                backfillOps.push({
                  kind: 'timeline',
                  id: tlId,
                  parentCaseId: sanitizeDocId(c.id),
                  path: `${wsPrefix}/${TEAM_COLLECTIONS.TIMELINE}/${tlId}`,
                  opType: OperationType.UPDATE,
                  nonCritical: true,
                  apply: (batch) => {
                    const built = buildCaseTimelineUpdatePayload({
                      caseItem: c,
                      node,
                      existingMeta: existingTlMeta,
                      isAdmin: true
                    });
                    repairedTlMeta = built.nextMeta;
                    batch.update(tlRef, built.payload);
                  },
                  fallbackRetry: async () => {
                    repairedTlMeta = await updateOrRepairCaseTimelineDoc({
                      ref: tlRef,
                      caseItem: c,
                      node,
                      existingMeta: existingTlMeta,
                      isAdmin: true
                    });
                    return true;
                  },
                  onSuccess: () => {
                    if (repairedTlMeta) {
                      timelineCloudMetaMap.set(tlId, repairedTlMeta);
                    }
                  }
                });
              }
            }
          }
          for (const inst of c.installments || []) {
            const payId = makeNormalizedChildDocId(c.id, inst.id);
            const existingPayMeta = paymentCloudMetaMap.get(payId);
            if (!existingPayMeta) {
              const serialized = serializePaymentReimbursementForFirestore(c, inst, budgetCode);
              const fp = computePaymentChildFingerprint(c, inst, budgetCode);
              backfillOps.push({
                kind: 'payment',
                id: payId,
                parentCaseId: sanitizeDocId(c.id),
                path: `${wsPrefix}/${TEAM_COLLECTIONS.PAYMENTS}/${payId}`,
                opType: OperationType.CREATE,
                apply: (batch) => batch.set(doc(paymentsCol, payId), serialized),
                fallbackRetry: async () => {
                  await setDoc(doc(paymentsCol, payId), serialized);
                  return true;
                },
                onSuccess: () => {
                  paymentCloudMetaMap.set(payId, {
                    hasValidServerCreatedAt: true,
                    id: payId,
                    workspaceId: TEAM_WORKSPACE_ID,
                    caseId: c.id,
                    keys: Object.keys(serialized)
                  });
                  cloudPaymentFingerprints.set(payId, fp);
                  if (!cloudPaymentsByCaseMap.has(c.id)) {
                    cloudPaymentsByCaseMap.set(c.id, new Map());
                  }
                  cloudPaymentsByCaseMap.get(c.id)!.set(inst.id, inst);
                  if (!cloudPaymentDocIdsByCase.has(c.id)) {
                    cloudPaymentDocIdsByCase.set(c.id, new Set());
                  }
                  cloudPaymentDocIdsByCase.get(c.id)!.add(payId);
                }
              });
            } else if (isAdmin) {
              const payHasUnexpectedKeys = existingPayMeta.keys.some(
                (k) => !allowedPaymentKeysSet.has(k)
              );
              const payNeedsRepair =
                payHasUnexpectedKeys ||
                !existingPayMeta.hasValidServerCreatedAt ||
                existingPayMeta.id !== payId ||
                existingPayMeta.workspaceId !== TEAM_WORKSPACE_ID ||
                existingPayMeta.caseId !== sanitizeDocId(c.id);
              if (payNeedsRepair) {
                const payRef = doc(paymentsCol, payId);
                let repairedPayMeta: ExistingCloudChildMeta | undefined;
                backfillOps.push({
                  kind: 'payment',
                  id: payId,
                  parentCaseId: sanitizeDocId(c.id),
                  path: `${wsPrefix}/${TEAM_COLLECTIONS.PAYMENTS}/${payId}`,
                  opType: OperationType.UPDATE,
                  nonCritical: true,
                  apply: (batch) => {
                    const built = buildPaymentReimbursementUpdatePayload({
                      caseItem: c,
                      installment: inst,
                      resolvedBudgetCode: budgetCode,
                      existingMeta: existingPayMeta,
                      isAdmin: true
                    });
                    repairedPayMeta = built.nextMeta;
                    batch.update(payRef, built.payload);
                  },
                  fallbackRetry: async () => {
                    repairedPayMeta = await updateOrRepairPaymentReimbursementDoc({
                      ref: payRef,
                      caseItem: c,
                      installment: inst,
                      resolvedBudgetCode: budgetCode,
                      existingMeta: existingPayMeta,
                      isAdmin: true
                    });
                    return true;
                  },
                  onSuccess: () => {
                    if (repairedPayMeta) {
                      paymentCloudMetaMap.set(payId, repairedPayMeta);
                    }
                  }
                });
              }
            }
          }
        }
        if (!dashboardExists) {
          const summary = computeVisualDashboardSummary(
            initialCases,
            initialBudgets,
            TEAM_WORKSPACE_ID
          );
          const dashFp = computeDashboardFingerprint(summary);
          backfillOps.push({
            kind: 'dashboard',
            id: 'summary',
            path: `${wsPrefix}/${TEAM_COLLECTIONS.DASHBOARD}/summary`,
            opType: OperationType.CREATE,
            nonCritical: true,
            apply: (batch) =>
              batch.set(dashboardRef, serializeVisualDashboardForFirestore(summary)),
            fallbackRetry: async () => {
              await setDoc(dashboardRef, serializeVisualDashboardForFirestore(summary));
              return true;
            },
            onSuccess: () => {
              dashboardMeta = { hasValidServerCreatedAt: true };
              cloudDashboardFingerprint = dashFp;
            }
          });
        }
        if (backfillOps.length > 0) {
          await commitWriteOpsWithIsolation(backfillOps);
          if (didBackfillPrimaryCollections) {
            const refreshed = await loadNormalizedWorkspaceState(isAdmin);
            initialCases = refreshed.initialCases;
            initialBudgets = refreshed.initialBudgets;
            initialHistory = refreshed.initialHistory;
          }
        } else if (!isAdmin && (legacyFallback.missingCases.length > 0 || legacyFallback.missingBudgets.length > 0)) {
          initialCases = legacyFallback.mergedCases;
          initialBudgets = legacyFallback.mergedBudgets;
        }
        if (isAdmin && (legacyFallback.missingCases.length > 0 || legacyFallback.missingBudgets.length > 0)) {
          const postRefreshedFallback = mergeMissingLegacyIntoNormalized({
            baseCases: initialCases,
            baseBudgets: initialBudgets,
            history: initialHistory,
            legacyCases: legacyFallback.missingCases,
            legacyBudgets: legacyFallback.missingBudgets
          });
          initialCases = postRefreshedFallback.mergedCases;
          initialBudgets = postRefreshedFallback.mergedBudgets;
        }

        const localSnap = getLocalSnapshot();
        (localSnap.caseHistory || []).forEach((h) => {
          knownLocalHistoryIdsAtHydration.add(sanitizeDocId(h.id));
        });
        const pendingDirtyIds = loadPendingDirtyCaseIds();
        const pendingDeletedIds = loadPendingDeletedCaseIds();
        const pendingDirtyBudgetIds = loadPendingDirtyBudgetIds();
        const pendingDeletedBudgetIds = loadPendingDeletedBudgetIds();
        const cloudCaseIdSetBeforeMerge = new Set(initialCases.map((c) => sanitizeDocId(c.id)));
        const reconciled = reconcileWorkspaceSnapshots({
          cloudCases: initialCases,
          cloudBudgets: initialBudgets,
          cloudHistory: initialHistory,
          localSnapshot: localSnap,
          legacySnapshot,
          canCreateCase: access.permissions.canCreateCase,
          canManageBudgets: access.permissions.canManageBudgets,
          pendingDirtyCaseIds: pendingDirtyIds,
          pendingDeletedCaseIds: pendingDeletedIds,
          pendingDirtyBudgetIds,
          pendingDeletedBudgetIds,
          syncMode: loadCloudSyncMode(),
          accessState: access
        });

        let finalCases = initialCases;
        let finalBudgets = initialBudgets;
        let mergedLocalCasesCount = 0;
        let pendingConsentCount = 0;
        const skippedPermissionItems = reconciled.skippedPermissionItems;

        const requiresConsentModal =
          initialCases.length > 0 &&
          reconciled.casesToUpload.length > 0 &&
          Boolean(callbacks.onSyncConsentRequired);

        if (requiresConsentModal) {
          callbacks.onCasesSnapshot(initialCases);

          if (reconciled.budgetsToUpload.length > 0) {
            const budgetOps: SyncWriteOp[] = [];
            const syncedBudgets = new Map<string, BudgetItem>();
            reconciled.budgetsToUpload.forEach((b) => {
              const docId = sanitizeDocId(b.id);
              const normalized: BudgetItem = { ...b, id: docId };
              const fp = computeBudgetFingerprint(normalized);
              const existingBudgetMeta = budgetCloudMetaMap.get(docId);
              let nextBudgetMeta: ExistingCloudBudgetMeta = {
                hasValidServerCreatedAt: true,
                id: docId,
                workspaceId: TEAM_WORKSPACE_ID,
                keys: Object.keys(serializeTeamBudgetForFirestore(normalized, initialCases))
              };
              budgetOps.push({
                kind: 'budget',
                id: docId,
                path: `${wsPrefix}/${TEAM_COLLECTIONS.BUDGETS}/${docId}`,
                opType: existingBudgetMeta ? OperationType.UPDATE : OperationType.WRITE,
                apply: (batch) => {
                  const ref = doc(budgetsCol, docId);
                  if (existingBudgetMeta) {
                    const built = buildTeamBudgetUpdatePayload({
                      budgetItem: normalized,
                      allCases: initialCases,
                      existingMeta: existingBudgetMeta,
                      isAdmin: access.role === 'admin'
                    });
                    nextBudgetMeta = built.nextMeta;
                    batch.update(ref, built.payload);
                  } else {
                    batch.set(ref, serializeTeamBudgetForFirestore(normalized, initialCases));
                  }
                },
                fallbackRetry: async () => {
                  const ref = doc(budgetsCol, docId);
                  const snap = await getDocServerFirst(ref);
                  if (snap.exists()) {
                    const snapMeta = extractBudgetCloudMeta(snap.data());
                    budgetCloudMetaMap.set(docId, snapMeta);
                    nextBudgetMeta = await updateOrRepairTeamBudgetDoc({
                      ref,
                      budgetItem: normalized,
                      allCases: initialCases,
                      existingMeta: snapMeta,
                      isAdmin: access.role === 'admin'
                    });
                    return true;
                  }
                  await setDoc(ref, serializeTeamBudgetForFirestore(normalized, initialCases));
                  return true;
                },
                onSuccess: () => {
                  budgetCloudMetaMap.set(docId, nextBudgetMeta);
                  cloudBudgetsMap.set(docId, normalized);
                  cloudBudgetFingerprints.set(docId, fp);
                  syncedBudgets.set(docId, normalized);
                }
              });
            });
            await commitWriteOpsWithIsolation(budgetOps);
            finalBudgets = Array.from(cloudBudgetsMap.values());
          }
          callbacks.onBudgetsSnapshot(finalBudgets);

          const consentItems = buildSyncConsentItems({
            casesToUpload: reconciled.casesToUpload,
            cloudCases: initialCases
          });
          pendingConsentCount = consentItems.length;
          emitDiagnostics({
            status: 'synced',
            metaInitialized: true,
            cloudCasesCount: initialCases.length,
            cloudBudgetsCount: finalBudgets.length,
            lastSuccessAt: new Date().toISOString(),
            lastError: '',
            lastErrorOperation: undefined,
            lastErrorPath: undefined
          });
          callbacks.onSyncConsentRequired?.(consentItems);
        } else if (reconciled.casesToUpload.length > 0 || reconciled.budgetsToUpload.length > 0) {
          const mergeOps: SyncWriteOp[] = [];
          const syncedCaseItems = new Map<string, ProcurementCase>();
          const syncedBudgetItems = new Map<string, BudgetItem>();

          const projectedBudgetsMap = new Map(budgetsById);
          reconciled.budgetsToUpload.forEach((b) => {
            projectedBudgetsMap.set(sanitizeDocId(b.id), { ...b, id: sanitizeDocId(b.id) });
          });

          reconciled.casesToUpload.forEach((c) => {
            const docId = sanitizeDocId(c.id);
            const isExisting = cloudCaseIdSetBeforeMerge.has(docId);
            const existingMeta = isExisting ? caseCloudMetaMap.get(docId) : undefined;
            const existingCreator = isExisting ? caseCreatorMap.get(docId) : undefined;
            const resolvedBudgetCode = c.budgetItemId
              ? projectedBudgetsMap.get(sanitizeDocId(c.budgetItemId))?.budgetCode || c.budgetCode
              : undefined;

            const adminPreservedUid =
              access.role === 'admin' ? c.createdByUid || user.uid : user.uid;
            const adminPreservedEmail =
              access.role === 'admin'
                ? normalizeEmail(c.createdByEmail) || userEmail
                : userEmail;
            const adminPreservedName =
              c.createdByName || user.displayName || adminPreservedEmail.split('@')[0];

            const normalized: ProcurementCase = isExisting
              ? {
                  ...c,
                  id: docId,
                  budgetCode: resolvedBudgetCode,
                  createdByUid: existingCreator?.createdByUid || c.createdByUid,
                  createdByEmail: existingCreator?.createdByEmail || c.createdByEmail
                }
              : {
                  ...c,
                  id: docId,
                  budgetCode: resolvedBudgetCode,
                  createdByUid: adminPreservedUid,
                  createdByEmail: adminPreservedEmail,
                  createdByName: adminPreservedName
                };

            const creatorInfo = isExisting
              ? existingCreator || {
                  createdByUid: normalized.createdByUid,
                  createdByEmail: normalized.createdByEmail
                }
              : { createdByUid: adminPreservedUid, createdByEmail: adminPreservedEmail };

            let effectiveCase = normalized;
            let effectiveFp = computeCaseFingerprint(normalized);
            let effectiveCreator = creatorInfo;
            let nextMeta: ExistingCloudCaseMeta = {
              hasValidServerCreatedAt: true,
              createdByUid: creatorInfo.createdByUid,
              createdByEmail: creatorInfo.createdByEmail,
              assignedToEmail: normalized.assignedToEmail,
              budgetCode: resolvedBudgetCode,
              id: docId,
              workspaceId: TEAM_WORKSPACE_ID,
              keys: Object.keys(
                serializeTeamCaseForFirestore(
                  normalized,
                  user,
                  undefined,
                  undefined,
                  resolvedBudgetCode
                )
              )
            };

            mergeOps.push({
              kind: 'case',
              id: docId,
              path: `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${docId}`,
              opType: isExisting ? OperationType.UPDATE : OperationType.WRITE,
              dirtyCaseId: docId,
              committedFp: effectiveFp,
              apply: (batch) => {
                const ref = doc(casesCol, docId);
                if (isExisting && existingMeta) {
                  const built = buildTeamCaseUpdatePayload({
                    caseItem: normalized,
                    fallbackUser: user,
                    existingMeta,
                    access,
                    resolvedBudgetCode
                  });
                  nextMeta = built.nextMeta;
                  batch.update(ref, built.payload);
                } else {
                  batch.set(
                    ref,
                    serializeTeamCaseChecked(
                      normalized,
                      user,
                      undefined,
                      undefined,
                      resolvedBudgetCode,
                      'Case_Master merge create'
                    )
                  );
                }
              },
              fallbackRetry: async () => {
                const ref = doc(casesCol, docId);
                const snap = await getDocServerFirst(ref);
                if (snap.exists()) {
                  const snapMeta = extractCaseCloudMeta(snap.data());
                  caseCloudMetaMap.set(docId, snapMeta);
                  const serverCreator = {
                    createdByUid: snapMeta.createdByUid,
                    createdByEmail: snapMeta.createdByEmail,
                    assignedToEmail: snapMeta.assignedToEmail
                  };
                  caseCreatorMap.set(docId, serverCreator);
                  effectiveCreator = {
                    createdByUid: serverCreator.createdByUid || user.uid,
                    createdByEmail: serverCreator.createdByEmail || userEmail
                  };
                  effectiveCase = {
                    ...normalized,
                    createdByUid: serverCreator.createdByUid || normalized.createdByUid,
                    createdByEmail: serverCreator.createdByEmail || normalized.createdByEmail
                  };
                  effectiveFp = computeCaseFingerprint(effectiveCase);
                  nextMeta = await updateOrRepairTeamCaseDoc({
                    ref,
                    caseItem: effectiveCase,
                    fallbackUser: user,
                    existingMeta: snapMeta,
                    access,
                    resolvedBudgetCode
                  });
                  return true;
                }
                const isAdminRole = access.role === 'admin';
                const createUid = isAdminRole ? normalized.createdByUid || user.uid : user.uid;
                const createEmail = isAdminRole
                  ? normalizeEmail(normalized.createdByEmail) || userEmail
                  : userEmail;
                const createCase: ProcurementCase = {
                  ...normalized,
                  createdByUid: createUid,
                  createdByEmail: createEmail,
                  createdByName:
                    normalized.createdByName || user.displayName || createEmail.split('@')[0]
                };
                effectiveCreator = { createdByUid: createUid, createdByEmail: createEmail };
                effectiveCase = createCase;
                effectiveFp = computeCaseFingerprint(createCase);
                const serializedCreate = serializeTeamCaseForFirestore(
                  createCase,
                  user,
                  undefined,
                  undefined,
                  resolvedBudgetCode
                );
                const schemaErrs = validateSerializedTeamCasePayload(
                  serializedCreate,
                  TEAM_WORKSPACE_ID,
                  docId
                );
                if (schemaErrs.length > 0) {
                  // 2026-12-10：欄位不合規則時不要只 warn 後又去寫入，
                  // 那樣 Firestore 只會回一句籠統的 Missing or insufficient
                  // permissions，完全看不出是哪個欄位。直接拋出具體欄位，
                  // 讓同步錯誤顯示真正原因。
                  throw new Error(
                    `[Case_Master ${docId} 欄位不合 Firestore 規則] ${schemaErrs.join('; ')}`
                  );
                }
                nextMeta = {
                  hasValidServerCreatedAt: true,
                  createdByUid: createUid,
                  createdByEmail: createEmail,
                  assignedToEmail: createCase.assignedToEmail,
                  budgetCode: resolvedBudgetCode,
                  id: docId,
                  workspaceId: TEAM_WORKSPACE_ID,
                  keys: Object.keys(serializedCreate)
                };
                // 2026-12-11 診斷用（只印 log、不改行為）：預算寫得進、案件寫不進，
                // 欄位檢查也通過，須看實際送出的酬載才知道規則擋下哪一項；確認後即可移除。
                try {
                  const diagMemberSnap = await getDocServerFirst(
                    doc(
                      db,
                      'workspaces',
                      TEAM_WORKSPACE_ID,
                      'Permission_Management',
                      emailToMemberDocId(userEmail)
                    )
                  );
                  console.log('[DIAG member doc]', {
                    exists: diagMemberSnap.exists(),
                    role: diagMemberSnap.exists()
                      ? (diagMemberSnap.data() as Record<string, unknown>).role
                      : undefined,
                    status: diagMemberSnap.exists()
                      ? (diagMemberSnap.data() as Record<string, unknown>).status
                      : undefined,
                    email: diagMemberSnap.exists()
                      ? (diagMemberSnap.data() as Record<string, unknown>).email
                      : undefined
                  });
                } catch (diagErr) {
                  console.log('[DIAG member doc read failed]', diagErr);
                }
                // 2026-12-11 診斷 v2：v1 證明成員文件、時間戳記、建立者、欄位數都正常，
                // 但寫入仍被擋；這版把規則會檢查的每個值都印出來（含型別與長度），
                // 以及 18 個必填欄位中缺了哪幾個，確認後即可移除。
                const diagPayload = serializedCreate as Record<string, unknown>;
                const diagRequiredKeys = [
                  'id', 'workspaceId', 'caseNumber', 'caseName', 'category',
                  'budgetAmount', 'tenderMethod', 'awardMethod',
                  'currentStageId', 'currentStageName', 'progressPercentage',
                  'nodes', 'createdAt', 'updatedAt',
                  'createdByUid', 'createdByEmail',
                  'serverCreatedAt', 'serverUpdatedAt'
                ];
                const diagStrLen = (v: unknown): number | string =>
                  typeof v === 'string' ? v.length : 'not-string';
                console.log('[DIAG Case_Master create]', {
                  docId,
                  authUid: user.uid,
                  authEmail: userEmail,
                  payloadId: diagPayload.id,
                  idMatchesDocId: diagPayload.id === docId,
                  workspaceIdValue: diagPayload.workspaceId,
                  createdByUid: diagPayload.createdByUid,
                  createdByEmail: diagPayload.createdByEmail,
                  serverCreatedAtMethod: (diagPayload.serverCreatedAt as any)?._methodName,
                  serverUpdatedAtMethod: (diagPayload.serverUpdatedAt as any)?._methodName,
                  keysJoined: Object.keys(serializedCreate).join(','),
                  missingRequiredKeys: diagRequiredKeys.filter((k) => !(k in diagPayload)),
                  budgetAmount: diagPayload.budgetAmount,
                  budgetAmountType: typeof diagPayload.budgetAmount,
                  progressPercentage: diagPayload.progressPercentage,
                  progressPercentageType: typeof diagPayload.progressPercentage,
                  currentStageName: diagPayload.currentStageName,
                  currentStageNameLen: diagStrLen(diagPayload.currentStageName),
                  createdAt: diagPayload.createdAt,
                  createdAtLen: diagStrLen(diagPayload.createdAt),
                  updatedAt: diagPayload.updatedAt,
                  updatedAtLen: diagStrLen(diagPayload.updatedAt),
                  caseNumber: diagPayload.caseNumber,
                  caseNumberLen: diagStrLen(diagPayload.caseNumber),
                  caseNameLen: diagStrLen(diagPayload.caseName),
                  tenderMethod: diagPayload.tenderMethod,
                  awardMethod: diagPayload.awardMethod,
                  category: diagPayload.category,
                  currentStageId: diagPayload.currentStageId,
                  fiscalYear: diagPayload.fiscalYear,
                  fiscalYearType: typeof diagPayload.fiscalYear,
                  noReservePrice: diagPayload.noReservePrice,
                  noReservePriceType: typeof diagPayload.noReservePrice,
                  hasPreInspection: diagPayload.hasPreInspection,
                  hasPreInspectionType: typeof diagPayload.hasPreInspection,
                  hasFollowOnExpansion: diagPayload.hasFollowOnExpansion,
                  hasFollowOnExpansionType: typeof diagPayload.hasFollowOnExpansion,
                  isCarryover: diagPayload.isCarryover,
                  isCarryoverType: typeof diagPayload.isCarryover,
                  nodesCount: Array.isArray(diagPayload.nodes)
                    ? (diagPayload.nodes as unknown[]).length
                    : 'not-array',
                  tags: diagPayload.tags,
                  memoLen:
                    typeof diagPayload.memo === 'string'
                      ? (diagPayload.memo as string).length
                      : 'absent'
                });
                await setDoc(ref, serializedCreate);
                return true;
              },
              onSuccess: () => {
                caseCloudMetaMap.set(docId, nextMeta);
                caseCreatorMap.set(docId, effectiveCreator);
                cloudMasterCaseMap.set(docId, effectiveCase);
                cloudCaseFingerprints.set(docId, effectiveFp);
                syncedCaseItems.set(docId, effectiveCase);
              }
            });

            // 同步該案件之 Case_Timeline 與 Payment_Reimbursement
            enqueueCaseChildSyncOps(mergeOps, normalized, resolvedBudgetCode);
          });

          const projectedCasesMap = new Map(initialCases.map((c) => [c.id, c]));
          reconciled.casesToUpload.forEach((c) => projectedCasesMap.set(sanitizeDocId(c.id), c));
          const projectedCasesList = Array.from(projectedCasesMap.values());

          reconciled.budgetsToUpload.forEach((b) => {
            const docId = sanitizeDocId(b.id);
            const normalized: BudgetItem = { ...b, id: docId };
            const fp = computeBudgetFingerprint(normalized);
            const existingBudgetMeta = budgetCloudMetaMap.get(docId);
            let nextBudgetMeta: ExistingCloudBudgetMeta = {
              hasValidServerCreatedAt: true,
              id: docId,
              workspaceId: TEAM_WORKSPACE_ID,
              keys: Object.keys(serializeTeamBudgetForFirestore(normalized, projectedCasesList))
            };
            mergeOps.push({
              kind: 'budget',
              id: docId,
              path: `${wsPrefix}/${TEAM_COLLECTIONS.BUDGETS}/${docId}`,
              opType: existingBudgetMeta ? OperationType.UPDATE : OperationType.WRITE,
              apply: (batch) => {
                const ref = doc(budgetsCol, docId);
                if (existingBudgetMeta) {
                  const built = buildTeamBudgetUpdatePayload({
                    budgetItem: normalized,
                    allCases: projectedCasesList,
                    existingMeta: existingBudgetMeta,
                    isAdmin: access.role === 'admin'
                  });
                  nextBudgetMeta = built.nextMeta;
                  batch.update(ref, built.payload);
                } else {
                  batch.set(ref, serializeTeamBudgetForFirestore(normalized, projectedCasesList));
                }
              },
              fallbackRetry: async () => {
                const ref = doc(budgetsCol, docId);
                const snap = await getDocServerFirst(ref);
                if (snap.exists()) {
                  const snapMeta = extractBudgetCloudMeta(snap.data());
                  budgetCloudMetaMap.set(docId, snapMeta);
                  nextBudgetMeta = await updateOrRepairTeamBudgetDoc({
                    ref,
                    budgetItem: normalized,
                    allCases: projectedCasesList,
                    existingMeta: snapMeta,
                    isAdmin: access.role === 'admin'
                  });
                  return true;
                }
                await setDoc(ref, serializeTeamBudgetForFirestore(normalized, projectedCasesList));
                return true;
              },
              onSuccess: () => {
                budgetCloudMetaMap.set(docId, nextBudgetMeta);
                cloudBudgetsMap.set(docId, normalized);
                cloudBudgetFingerprints.set(docId, fp);
                syncedBudgetItems.set(docId, normalized);
              }
            });
          });

          const mergeResult = await commitWriteOpsWithIsolation(mergeOps);

          const latestLocalById = new Map(
            getLocalSnapshot().cases.map((c) => [sanitizeDocId(c.id), c])
          );
          const syncedDirtyIds: string[] = [];
          syncedCaseItems.forEach((caseItem, docId) => {
            const latestLocal = latestLocalById.get(docId);
            const fp = computeCaseFingerprint(caseItem);
            if (!latestLocal || computeCaseFingerprint(latestLocal) === fp) {
              syncedDirtyIds.push(docId);
            }
          });
          if (syncedDirtyIds.length > 0) {
            clearPendingDirtyCaseIds(syncedDirtyIds);
          }

          const mergedCaseMap = new Map<string, ProcurementCase>(
            initialCases.map((c) => [sanitizeDocId(c.id), c])
          );
          syncedCaseItems.forEach((caseItem, docId) => {
            mergedCaseMap.set(docId, caseItem);
          });

          if (mergeResult.failedOps.length > 0) {
            const remainingDirtyIds = loadPendingDirtyCaseIds();
            localSnap.cases.forEach((c) => {
              const docId = sanitizeDocId(c.id);
              if (
                (remainingDirtyIds.has(docId) || !mergedCaseMap.has(docId)) &&
                !syncedCaseItems.has(docId)
              ) {
                mergedCaseMap.set(docId, { ...c, id: docId });
              }
            });
          }

          finalCases = Array.from(mergedCaseMap.values());
          finalBudgets = Array.from(cloudBudgetsMap.values());
          mergedLocalCasesCount = syncedCaseItems.size;

          if (finalCases.length > 0) {
            callbacks.onCasesSnapshot(finalCases);
          }
          if (finalBudgets.length > 0) {
            callbacks.onBudgetsSnapshot(finalBudgets);
          }

          if (mergeResult.failedOps.length === 0 && skippedPermissionItems.length === 0) {
            emitDiagnostics({
              status: 'synced',
              metaInitialized: true,
              cloudCasesCount: finalCases.length,
              cloudBudgetsCount: finalBudgets.length,
              lastSuccessAt: new Date().toISOString(),
              lastError: '',
              lastErrorOperation: undefined,
              lastErrorPath: undefined
            });
          }
        } else {
          if (pendingDirtyIds.size > 0) {
            const skippedIds = new Set(
              skippedPermissionItems
                .filter((item) => item.kind === 'case_edit' || item.kind === 'case_create')
                .map((item) => item.id)
            );
            const cleanDirtyIds = Array.from(pendingDirtyIds).filter((dirtyId) => {
              if (skippedIds.has(dirtyId)) return true;
              const cloudFp = cloudCaseFingerprints.get(dirtyId);
              if (!cloudFp) return false;
              const localMatch = localSnap.cases.find((c) => sanitizeDocId(c.id) === dirtyId);
              return Boolean(localMatch && computeCaseFingerprint(localMatch) === cloudFp);
            });
            if (cleanDirtyIds.length > 0) {
              clearPendingDirtyCaseIds(cleanDirtyIds);
            }
          }
          callbacks.onCasesSnapshot(initialCases);
          callbacks.onBudgetsSnapshot(initialBudgets);
          if (skippedPermissionItems.length === 0) {
            emitDiagnostics({
              status: 'synced',
              metaInitialized: true,
              cloudCasesCount: initialCases.length,
              cloudBudgetsCount: initialBudgets.length,
              lastSuccessAt: new Date().toISOString(),
              lastError: '',
              lastErrorOperation: undefined,
              lastErrorPath: undefined
            });
          }
        }

        if (skippedPermissionItems.length > 0) {
          const firstSkipped = skippedPermissionItems[0];
          const skipSummary =
            skippedPermissionItems.length === 1
              ? `${firstSkipped.label}（${firstSkipped.reason}）`
              : `本機另有 ${skippedPermissionItems.length} 筆暫存變更因帳號權限不足未寫入雲端（例如 ${firstSkipped.label}：${firstSkipped.reason}）`;
          emitDiagnostics({
            status: 'error',
            metaInitialized: true,
            cloudCasesCount: finalCases.length,
            cloudBudgetsCount: finalBudgets.length,
            lastError: `Missing or insufficient permissions. ${skipSummary}`,
            lastErrorOperation: OperationType.WRITE,
            lastErrorPath: firstSkipped.path
          });
          callbacks.onSyncError(`帳號權限不足，部分本機暫存無法寫入雲端：${skipSummary}`, false);
        }

        if (access.role === 'admin') {
          callbacks.onHistorySnapshot(initialHistory);
        }
        callbacks.onMetaSnapshot(cloudMetaSnapshot);
        callbacks.onHydratedFromCloud({
          seededFromLocal: false,
          casesCount: finalCases.length,
          budgetsCount: finalBudgets.length,
          mergedLocalCases: mergedLocalCasesCount,
          pendingConsentCount,
          skippedPermissionItems
        });
      }

      hasHydratedWorkspaceData = true;
      isReadyForOutgoingDiff = true;

      if (deferredPushSnapshot && !disposed) {
        deferredPushSnapshot = null;
        // B-08/B-23：deferred 快照是 hydration 前的舊清單，補推時改用
        // hydration 後最新本機快照，並以最新 pending-delete 過濾，
        // 避免舊快照覆蓋較新刪除或把已刪項目寫回。
        const latestSnapshot = filterPendingDeletedFromSnapshot(
          getLocalSnapshot(),
          loadPendingDeletedCaseIds(),
          loadPendingDeletedBudgetIds()
        );
        void runSerializedPush(latestSnapshot, { allowDeletes: true });
      }

      // 掛載即時雙向監聽器：Workspace_Meta, Budget_Master, Case_Master, Case_Timeline, Payment_Reimbursement, presence, Case_History, Permission_Management
      const unsubMeta = onSnapshot(
        metaRef,
        (snap) => {
          if (!snap.exists() || disposed) return;
          const data = snap.data();
          const nextMeta: WorkspaceMetaPayload = {
            sheetUrl: typeof data.sheetUrl === 'string' ? data.sheetUrl : '',
            lastDriveSyncAt:
              typeof data.lastDriveSyncAt === 'string' ? data.lastDriveSyncAt : '',
            sharedDriveRootFolderId:
              typeof data.sharedDriveRootFolderId === 'string'
                ? data.sharedDriveRootFolderId
                : '',
            sharedDriveRootFolderUrl:
              typeof data.sharedDriveRootFolderUrl === 'string'
                ? data.sharedDriveRootFolderUrl
                : '',
            sharedDriveOwnerEmail:
              typeof data.sharedDriveOwnerEmail === 'string'
                ? data.sharedDriveOwnerEmail
                : '',
            sharedYearFolderIds: sanitizeSharedYearFolderIds(data.sharedYearFolderIds)
          };
          if (
            nextMeta.sheetUrl !== cloudMetaSnapshot.sheetUrl ||
            nextMeta.lastDriveSyncAt !== cloudMetaSnapshot.lastDriveSyncAt ||
            nextMeta.sharedDriveRootFolderId !== cloudMetaSnapshot.sharedDriveRootFolderId ||
            nextMeta.sharedDriveRootFolderUrl !== cloudMetaSnapshot.sharedDriveRootFolderUrl ||
            nextMeta.sharedDriveOwnerEmail !== cloudMetaSnapshot.sharedDriveOwnerEmail ||
            !areYearFolderMapsEqual(nextMeta.sharedYearFolderIds, cloudMetaSnapshot.sharedYearFolderIds)
          ) {
            cloudMetaSnapshot = nextMeta;
            callbacks.onMetaSnapshot(nextMeta);
          }
        },
        (err) => {
          try {
            notifyError(err, OperationType.GET, `${wsPrefix}/${TEAM_COLLECTIONS.META}/workspace`);
          } catch {
            // logged & notified
          }
        }
      );

      const unsubCases = onSnapshot(
        query(casesCol, where('workspaceId', '==', TEAM_WORKSPACE_ID)),
        (snap) => {
          if (disposed || snap.metadata.hasPendingWrites) return;
          casesSnapshotReceived = true;
          const nextIds = new Set<string>();
          let changedFromKnown = snap.size !== cloudMasterCaseMap.size;

          snap.forEach((d) => {
            const data = d.data() as Record<string, unknown>;
            const meta = extractCaseCloudMeta(data);
            caseCloudMetaMap.set(d.id, meta);
            caseCreatorMap.set(d.id, {
              createdByUid: meta.createdByUid,
              createdByEmail: meta.createdByEmail,
              assignedToEmail: meta.assignedToEmail
            });
            const clean = {
              ...(stripFirestoreSystemFields(data) as unknown as ProcurementCase),
              id: d.id
            };
            const prevMaster = cloudMasterCaseMap.get(d.id);
            cloudMasterCaseMap.set(d.id, clean);
            const fp = computeCaseFingerprint(clean);
            if (!prevMaster || cloudCaseFingerprints.get(d.id) !== fp) {
              changedFromKnown = true;
            }
            nextIds.add(d.id);
          });

          for (const oldId of Array.from(cloudMasterCaseMap.keys())) {
            if (!nextIds.has(oldId)) {
              cloudMasterCaseMap.delete(oldId);
              cloudCaseFingerprints.delete(oldId);
              caseCreatorMap.delete(oldId);
              caseCloudMetaMap.delete(oldId);
              changedFromKnown = true;
            }
          }

          if (changedFromKnown) {
            getStitchedCloudCases().forEach((c) => {
              cloudCaseFingerprints.set(c.id, computeCaseFingerprint(c));
            });
            scheduleEmitStitchedCases();
          }
        },
        (err) => {
          try {
            notifyError(err, OperationType.LIST, `${wsPrefix}/${TEAM_COLLECTIONS.CASES}`);
          } catch {
            // logged & notified
          }
        }
      );

      const unsubTimeline = onSnapshot(
        query(timelineCol, where('workspaceId', '==', TEAM_WORKSPACE_ID)),
        (snap) => {
          if (disposed || snap.metadata.hasPendingWrites) return;
          const nextDocIds = new Set<string>();
          const nextTimelineByCase = new Map<string, Map<string, TimelineNode>>();
          const nextDocIdsByCase = new Map<string, Set<string>>();
          let changed = snap.size !== timelineCloudMetaMap.size;

          snap.forEach((d) => {
            const data = d.data() as Record<string, unknown>;
            const meta = extractChildCloudMeta(data);
            timelineCloudMetaMap.set(d.id, meta);
            nextDocIds.add(d.id);
            const caseId = sanitizeDocId(String(data.caseId || ''));
            if (!caseId) return;
            const node = docDataToTimelineNode(data);
            if (!nextTimelineByCase.has(caseId)) nextTimelineByCase.set(caseId, new Map());
            nextTimelineByCase.get(caseId)!.set(node.code, node);
            if (!nextDocIdsByCase.has(caseId)) nextDocIdsByCase.set(caseId, new Set());
            nextDocIdsByCase.get(caseId)!.add(d.id);

            const master = cloudMasterCaseMap.get(caseId);
            const fp = master
              ? computeTimelineChildFingerprint(master, node)
              : JSON.stringify(node);
            if (cloudTimelineFingerprints.get(d.id) !== fp) {
              changed = true;
            }
            cloudTimelineFingerprints.set(d.id, fp);
          });

          for (const oldId of Array.from(timelineCloudMetaMap.keys())) {
            if (!nextDocIds.has(oldId)) {
              timelineCloudMetaMap.delete(oldId);
              cloudTimelineFingerprints.delete(oldId);
              changed = true;
            }
          }

          cloudTimelineByCaseMap.clear();
          nextTimelineByCase.forEach((m, cid) => cloudTimelineByCaseMap.set(cid, m));
          cloudTimelineDocIdsByCase.clear();
          nextDocIdsByCase.forEach((s, cid) => cloudTimelineDocIdsByCase.set(cid, s));

          if (changed) {
            getStitchedCloudCases().forEach((c) => {
              cloudCaseFingerprints.set(c.id, computeCaseFingerprint(c));
            });
            scheduleEmitStitchedCases();
          }
        },
        (err) => {
          try {
            notifyError(err, OperationType.LIST, `${wsPrefix}/${TEAM_COLLECTIONS.TIMELINE}`);
          } catch {
            // logged & notified
          }
        }
      );

      const unsubPayments = onSnapshot(
        query(paymentsCol, where('workspaceId', '==', TEAM_WORKSPACE_ID)),
        (snap) => {
          if (disposed || snap.metadata.hasPendingWrites) return;
          const nextDocIds = new Set<string>();
          const nextPaymentsByCase = new Map<string, Map<string, PerformancePaymentInstallment>>();
          const nextDocIdsByCase = new Map<string, Set<string>>();
          let changed = snap.size !== paymentCloudMetaMap.size;

          snap.forEach((d) => {
            const data = d.data() as Record<string, unknown>;
            const meta = extractChildCloudMeta(data);
            paymentCloudMetaMap.set(d.id, meta);
            nextDocIds.add(d.id);
            const caseId = sanitizeDocId(String(data.caseId || ''));
            if (!caseId) return;
            const inst = docDataToPaymentInstallment(data);
            if (!nextPaymentsByCase.has(caseId)) nextPaymentsByCase.set(caseId, new Map());
            nextPaymentsByCase.get(caseId)!.set(inst.id, inst);
            if (!nextDocIdsByCase.has(caseId)) nextDocIdsByCase.set(caseId, new Set());
            nextDocIdsByCase.get(caseId)!.add(d.id);

            const master = cloudMasterCaseMap.get(caseId);
            const resolvedBudgetCode = master
              ? (master.budgetItemId
                  ? cloudBudgetsMap.get(sanitizeDocId(master.budgetItemId))?.budgetCode
                  : undefined) || master.budgetCode
              : undefined;
            const fp = master
              ? computePaymentChildFingerprint(master, inst, resolvedBudgetCode)
              : JSON.stringify(inst);
            if (cloudPaymentFingerprints.get(d.id) !== fp) {
              changed = true;
            }
            cloudPaymentFingerprints.set(d.id, fp);
          });

          for (const oldId of Array.from(paymentCloudMetaMap.keys())) {
            if (!nextDocIds.has(oldId)) {
              paymentCloudMetaMap.delete(oldId);
              cloudPaymentFingerprints.delete(oldId);
              changed = true;
            }
          }

          cloudPaymentsByCaseMap.clear();
          nextPaymentsByCase.forEach((m, cid) => cloudPaymentsByCaseMap.set(cid, m));
          cloudPaymentDocIdsByCase.clear();
          nextDocIdsByCase.forEach((s, cid) => cloudPaymentDocIdsByCase.set(cid, s));

          if (changed) {
            getStitchedCloudCases().forEach((c) => {
              cloudCaseFingerprints.set(c.id, computeCaseFingerprint(c));
            });
            scheduleEmitStitchedCases();
          }
        },
        (err) => {
          try {
            notifyError(err, OperationType.LIST, `${wsPrefix}/${TEAM_COLLECTIONS.PAYMENTS}`);
          } catch {
            // logged & notified
          }
        }
      );

      const unsubBudgets = onSnapshot(
        query(budgetsCol, where('workspaceId', '==', TEAM_WORKSPACE_ID)),
        (snap) => {
          if (disposed || snap.metadata.hasPendingWrites) return;
          budgetsSnapshotReceived = true;
          const nextBudgets: BudgetItem[] = [];
          const nextIds = new Set<string>();
          let changedFromKnown = snap.size !== cloudBudgetFingerprints.size;

          snap.forEach((d) => {
            const data = d.data() as Record<string, unknown>;
            const bMeta = extractBudgetCloudMeta(data);
            budgetCloudMetaMap.set(d.id, bMeta);
            const clean = {
              ...(stripFirestoreSystemFields(data) as unknown as BudgetItem),
              id: d.id
            };
            cloudBudgetsMap.set(d.id, clean);
            const fp = computeBudgetFingerprint(clean);
            if (cloudBudgetFingerprints.get(d.id) !== fp) {
              changedFromKnown = true;
            }
            cloudBudgetFingerprints.set(d.id, fp);
            nextIds.add(d.id);
            nextBudgets.push(clean);
          });

          for (const oldId of Array.from(cloudBudgetFingerprints.keys())) {
            if (!nextIds.has(oldId)) {
              cloudBudgetFingerprints.delete(oldId);
              cloudBudgetRollupFingerprints.delete(oldId);
              budgetCloudMetaMap.delete(oldId);
              cloudBudgetsMap.delete(oldId);
              changedFromKnown = true;
            }
          }

          if (changedFromKnown) {
            emitDiagnostics({
              cloudBudgetsCount: nextBudgets.length,
              lastSuccessAt: new Date().toISOString()
            });
            const pendingDirtyBudgetIds = loadPendingDirtyBudgetIds();
            const pendingDeletedBudgetIds = loadPendingDeletedBudgetIds();
            if (pendingDirtyBudgetIds.size > 0 || pendingDeletedBudgetIds.size > 0) {
              const localBudgetMap = new Map(
                getLocalSnapshot().budgets.map((b) => [sanitizeDocId(b.id), b])
              );
              const mergedBudgetMap = new Map<string, BudgetItem>();
              nextBudgets.forEach((b) => {
                const docId = sanitizeDocId(b.id);
                if (pendingDeletedBudgetIds.has(docId)) return;
                if (pendingDirtyBudgetIds.has(docId) && localBudgetMap.has(docId)) {
                  mergedBudgetMap.set(docId, { ...localBudgetMap.get(docId)!, id: docId });
                } else {
                  mergedBudgetMap.set(docId, b);
                }
              });
              localBudgetMap.forEach((localB, docId) => {
                if (
                  !pendingDeletedBudgetIds.has(docId) &&
                  pendingDirtyBudgetIds.has(docId) &&
                  !mergedBudgetMap.has(docId)
                ) {
                  mergedBudgetMap.set(docId, { ...localB, id: docId });
                }
              });
              callbacks.onBudgetsSnapshot(Array.from(mergedBudgetMap.values()));
            } else {
              callbacks.onBudgetsSnapshot(nextBudgets);
            }
          }
        },
        (err) => {
          try {
            notifyError(err, OperationType.LIST, `${wsPrefix}/${TEAM_COLLECTIONS.BUDGETS}`);
          } catch {
            // logged & notified
          }
        }
      );

      const unsubPresence = onSnapshot(
        query(presenceCol, where('workspaceId', '==', TEAM_WORKSPACE_ID)),
        (snap) => {
          if (disposed) return;
          const docs: WorkspacePresence[] = [];
          snap.forEach((d) => {
            docs.push(stripFirestoreSystemFields(d.data()) as WorkspacePresence);
          });
          rawPresenceDocs = docs;
          callbacks.onPresenceSnapshot?.(filterActiveCollaborators(rawPresenceDocs));
        },
        (err) => {
          try {
            handleFirestoreError(err, OperationType.LIST, `${wsPrefix}/${TEAM_COLLECTIONS.PRESENCE}`);
          } catch {
            // logged
          }
        }
      );

      unsubs.push(unsubMeta, unsubCases, unsubTimeline, unsubPayments, unsubBudgets, unsubPresence);

      void writePresenceInternal(latestPresenceActivity);
      if (!presenceTimer) {
        presenceTimer = setInterval(() => {
          void writePresenceInternal(latestPresenceActivity);
        }, PRESENCE_HEARTBEAT_MS);
      }
      if (!presencePruneTimer) {
        presencePruneTimer = setInterval(() => {
          if (!disposed) {
            callbacks.onPresenceSnapshot?.(filterActiveCollaborators(rawPresenceDocs));
          }
        }, 15_000);
      }

      if (access.role === 'admin') {
        const unsubHistory = onSnapshot(
          query(historyCol, where('workspaceId', '==', TEAM_WORKSPACE_ID)),
          (snap) => {
            if (disposed || snap.metadata.hasPendingWrites) return;
            const nextHistory: CaseHistoryEntry[] = [];
            let changed = snap.size !== cloudHistoryIds.size;
            const nextIds = new Set<string>();

            snap.forEach((d) => {
              if (!cloudHistoryIds.has(d.id)) changed = true;
              nextIds.add(d.id);
              const entry = stripFirestoreSystemFields(d.data()) as CaseHistoryEntry;
              cloudHistoryEntries.set(d.id, entry);
              nextHistory.push(entry);
            });

            if (changed) {
              cloudHistoryIds.clear();
              nextIds.forEach((id) => cloudHistoryIds.add(id));
              Array.from(cloudHistoryEntries.keys()).forEach((id) => {
                if (!nextIds.has(id)) cloudHistoryEntries.delete(id);
              });
              nextHistory.sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
              // B-09：合併端去重，雲端已有同事件重複文件時只呈現最早一筆。
              callbacks.onHistorySnapshot(dedupeCaseHistory(nextHistory));
            }
          },
          (err) => {
            try {
              notifyError(err, OperationType.LIST, `${wsPrefix}/${TEAM_COLLECTIONS.HISTORY}`);
            } catch {
              // logged & notified
            }
          }
        );

        const unsubMembers = onSnapshot(
          query(membersCol, where('workspaceId', '==', TEAM_WORKSPACE_ID)),
          (snap) => {
            if (disposed) return;
            const list: WorkspaceMember[] = [];
            snap.forEach((d) => {
              list.push(stripFirestoreSystemFields(d.data()) as WorkspaceMember);
            });
            list.sort((a, b) => {
              if (a.role === 'admin' && b.role !== 'admin') return -1;
              if (a.role !== 'admin' && b.role === 'admin') return 1;
              return a.email.localeCompare(b.email);
            });
            callbacks.onMembersSnapshot(list);
          },
          (err) => {
            try {
              notifyError(err, OperationType.LIST, `${wsPrefix}/${TEAM_COLLECTIONS.MEMBERS}`);
            } catch {
              // logged & notified
            }
          }
        );

        unsubs.push(unsubHistory, unsubMembers);
      } else {
        if (access.member) {
          callbacks.onMembersSnapshot([access.member]);
        }
        const unsubMyMember = onSnapshot(
          myMemberRef,
          (snap) => {
            if (disposed) return;
            if (snap.exists()) {
              const memberDoc = stripFirestoreSystemFields(snap.data()) as WorkspaceMember;
              callbacks.onMembersSnapshot([memberDoc]);
            }
          },
          () => {
            // non-blocking self-member watch
          }
        );
        unsubs.push(unsubMyMember);
      }
      void metaSeededForAdmin;
    } catch (err) {
      try {
        notifyError(err, OperationType.GET, `${wsPrefix}/${TEAM_COLLECTIONS.META}/workspace`);
      } catch {
        // logged & notified
      }
    } finally {
      isHydratingWorkspaceData = false;
    }

    /** 將單一案件對應之 Case_Timeline (22節點) 與 Payment_Reimbursement (分期) 差量加入批次 */
    function enqueueCaseChildSyncOps(
      ops: SyncWriteOp[],
      c: ProcurementCase,
      resolvedBudgetCode?: string
    ) {
      const docId = sanitizeDocId(c.id);
      const isAdmin = access.role === 'admin';
      const perms = access.permissions;
      const canEditCaseNodes = canUserEditCase(access, c);
      const canEditCaseBilling = canEditCaseNodes || canUserEditBilling(access, c);

      if (canEditCaseNodes) {
        (c.nodes || []).forEach((node) => {
          const tlId = makeNormalizedChildDocId(docId, node.code);
          const fp = computeTimelineChildFingerprint(c, node);
          if (cloudTimelineFingerprints.get(tlId) === fp) return;

          const existingTlMeta = timelineCloudMetaMap.get(tlId);
          let nextTlMeta: ExistingCloudChildMeta = {
            hasValidServerCreatedAt: true,
            id: tlId,
            workspaceId: TEAM_WORKSPACE_ID,
            caseId: docId,
            code: node.code,
            keys: Object.keys(serializeCaseTimelineNodeForFirestore(c, node))
          };
          ops.push({
            kind: 'timeline',
            id: tlId,
            parentCaseId: docId,
            path: `${wsPrefix}/${TEAM_COLLECTIONS.TIMELINE}/${tlId}`,
            opType: existingTlMeta ? OperationType.UPDATE : OperationType.WRITE,
            opFingerprint: fp,
            apply: (batch) => {
              const ref = doc(timelineCol, tlId);
              if (existingTlMeta) {
                const built = buildCaseTimelineUpdatePayload({
                  caseItem: c,
                  node,
                  existingMeta: existingTlMeta,
                  isAdmin
                });
                nextTlMeta = built.nextMeta;
                batch.update(ref, built.payload);
              } else {
                batch.set(ref, serializeCaseTimelineNodeForFirestore(c, node));
              }
            },
            fallbackRetry: async () => {
              const ref = doc(timelineCol, tlId);
              const snap = await getDocServerFirst(ref);
              if (snap.exists()) {
                const snapMeta = extractChildCloudMeta(snap.data());
                timelineCloudMetaMap.set(tlId, snapMeta);
                nextTlMeta = await updateOrRepairCaseTimelineDoc({
                  ref,
                  caseItem: c,
                  node,
                  existingMeta: snapMeta,
                  isAdmin
                });
                return true;
              }
              await setDoc(ref, serializeCaseTimelineNodeForFirestore(c, node));
              return true;
            },
            onSuccess: () => {
              timelineCloudMetaMap.set(tlId, nextTlMeta);
              cloudTimelineFingerprints.set(tlId, fp);
              if (!cloudTimelineByCaseMap.has(docId)) {
                cloudTimelineByCaseMap.set(docId, new Map());
              }
              cloudTimelineByCaseMap.get(docId)!.set(node.code, node);
              if (!cloudTimelineDocIdsByCase.has(docId)) {
                cloudTimelineDocIdsByCase.set(docId, new Set());
              }
              cloudTimelineDocIdsByCase.get(docId)!.add(tlId);
            }
          });
        });
      }

      if (canEditCaseBilling) {
        const nextPayIds = new Set<string>();
        (c.installments || []).forEach((inst) => {
          const payId = makeNormalizedChildDocId(docId, inst.id);
          nextPayIds.add(payId);
          const fp = computePaymentChildFingerprint(c, inst, resolvedBudgetCode);
          if (cloudPaymentFingerprints.get(payId) === fp) return;

          const existingPayMeta = paymentCloudMetaMap.get(payId);
          let nextPayMeta: ExistingCloudChildMeta = {
            hasValidServerCreatedAt: true,
            id: payId,
            workspaceId: TEAM_WORKSPACE_ID,
            caseId: docId,
            keys: Object.keys(serializePaymentReimbursementForFirestore(c, inst, resolvedBudgetCode))
          };
          ops.push({
            kind: 'payment',
            id: payId,
            parentCaseId: docId,
            path: `${wsPrefix}/${TEAM_COLLECTIONS.PAYMENTS}/${payId}`,
            opType: existingPayMeta ? OperationType.UPDATE : OperationType.WRITE,
            opFingerprint: fp,
            apply: (batch) => {
              const ref = doc(paymentsCol, payId);
              if (existingPayMeta) {
                const built = buildPaymentReimbursementUpdatePayload({
                  caseItem: c,
                  installment: inst,
                  resolvedBudgetCode,
                  existingMeta: existingPayMeta,
                  isAdmin
                });
                nextPayMeta = built.nextMeta;
                batch.update(ref, built.payload);
              } else {
                batch.set(
                  ref,
                  serializePaymentReimbursementForFirestore(c, inst, resolvedBudgetCode)
                );
              }
            },
            fallbackRetry: async () => {
              const ref = doc(paymentsCol, payId);
              const snap = await getDocServerFirst(ref);
              if (snap.exists()) {
                const snapMeta = extractChildCloudMeta(snap.data());
                paymentCloudMetaMap.set(payId, snapMeta);
                nextPayMeta = await updateOrRepairPaymentReimbursementDoc({
                  ref,
                  caseItem: c,
                  installment: inst,
                  resolvedBudgetCode,
                  existingMeta: snapMeta,
                  isAdmin
                });
                return true;
              }
              await setDoc(
                ref,
                serializePaymentReimbursementForFirestore(c, inst, resolvedBudgetCode)
              );
              return true;
            },
            onSuccess: () => {
              paymentCloudMetaMap.set(payId, nextPayMeta);
              cloudPaymentFingerprints.set(payId, fp);
              if (!cloudPaymentsByCaseMap.has(docId)) {
                cloudPaymentsByCaseMap.set(docId, new Map());
              }
              cloudPaymentsByCaseMap.get(docId)!.set(inst.id, inst);
              if (!cloudPaymentDocIdsByCase.has(docId)) {
                cloudPaymentDocIdsByCase.set(docId, new Set());
              }
              cloudPaymentDocIdsByCase.get(docId)!.add(payId);
            }
          });
        });

        // 清除重新產生排程後不再存在之舊分期文件
        const oldPayDocIds = cloudPaymentDocIdsByCase.get(docId);
        if (oldPayDocIds && (isAdmin || perms.canManageBilling || perms.canEditAllCases || perms.canDeleteCase)) {
          oldPayDocIds.forEach((oldPayId) => {
            if (nextPayIds.has(oldPayId)) return;
            ops.push({
              kind: 'delete_payment',
              id: oldPayId,
              path: `${wsPrefix}/${TEAM_COLLECTIONS.PAYMENTS}/${oldPayId}`,
              opType: OperationType.DELETE,
              apply: (batch) => batch.delete(doc(paymentsCol, oldPayId)),
              onSuccess: () => {
                paymentCloudMetaMap.delete(oldPayId);
                cloudPaymentFingerprints.delete(oldPayId);
                cloudPaymentDocIdsByCase.get(docId)?.delete(oldPayId);
              }
            });
          });
        }
      }
    }
  };

  try {
    const [permSnap, legacySnap] = await Promise.all([
      getDocServerFirst(myMemberRef).catch(() => null),
      getDocServerFirst(legacyMyMemberRef).catch(() => null)
    ]);
    if (disposed) {
      return {
        pushDiff: async () => ({
          uploadedCases: 0,
          uploadedBudgets: 0,
          error: '同步階段已結束'
        }),
        forceSyncNow: async () => ({
          uploadedCases: 0,
          uploadedBudgets: 0,
          cloudCases: 0,
          cloudBudgets: 0,
          error: '同步階段已結束'
        }),
        discardLocalAndPullFromCloud: async () => ({
          cloudCases: 0,
          cloudBudgets: 0,
          error: '同步階段已結束'
        }),
        commitApprovedLocalCases: async () => ({
          uploadedCases: 0,
          failedCases: 0,
          error: '同步階段已結束'
        }),
        updatePresence: async () => {},
        getCloudCaseCount: () => 0,
        dispose: () => {}
      };
    }

    let latestPermMemberDoc: WorkspaceMember | null = permSnap?.exists()
      ? (stripFirestoreSystemFields(permSnap.data()) as WorkspaceMember)
      : null;
    let latestLegacyMemberDoc: WorkspaceMember | null = legacySnap?.exists()
      ? (stripFirestoreSystemFields(legacySnap.data()) as WorkspaceMember)
      : null;

    if (userEmail === BOOTSTRAP_ADMIN_EMAIL && user.emailVerified) {
      if (!latestPermMemberDoc) {
        const adminDoc = latestLegacyMemberDoc || createBootstrapAdminMember(user);
        await setDoc(myMemberRef, serializeTeamMemberForFirestore(adminDoc));
        latestPermMemberDoc = adminDoc;
      }
    }

    const recomputeMemberAccess = (shouldHydrateIfAuthorized: boolean) => {
      const effectiveMember = latestPermMemberDoc || latestLegacyMemberDoc;
      const nextAccess = resolveWorkspaceAccess(user, effectiveMember);
      if (
        nextAccess.role !== currentAccess.role ||
        nextAccess.status !== currentAccess.status
      ) {
        blockedPermissionOps.clear();
        ignoredNonCriticalPaths.clear();
      }
      currentAccess = nextAccess;
      callbacks.onAccessStateChanged(nextAccess);
      emitDiagnostics({
        accessStatus: nextAccess.status,
        accessRole: nextAccess.role
      });
      if (shouldHydrateIfAuthorized && nextAccess.status === 'authorized' && !hasHydratedWorkspaceData) {
        void attachWorkspaceListeners(nextAccess);
      }
    };

    recomputeMemberAccess(false);

    const unsubMyMember = onSnapshot(
      myMemberRef,
      (snap) => {
        if (disposed) return;
        latestPermMemberDoc = snap.exists()
          ? (stripFirestoreSystemFields(snap.data()) as WorkspaceMember)
          : null;
        recomputeMemberAccess(true);
      },
      (err) => {
        try {
          notifyError(err, OperationType.GET, `${wsPrefix}/${TEAM_COLLECTIONS.MEMBERS}/${memberKey}`);
        } catch {
          // logged & notified
        }
      }
    );
    const unsubLegacyMyMember = onSnapshot(
      legacyMyMemberRef,
      (snap) => {
        if (disposed) return;
        latestLegacyMemberDoc = snap.exists()
          ? (stripFirestoreSystemFields(snap.data()) as WorkspaceMember)
          : null;
        if (!latestPermMemberDoc) {
          recomputeMemberAccess(true);
        }
      },
      () => {
        // legacy fallback member doc is optional
      }
    );
    unsubs.push(unsubMyMember, unsubLegacyMyMember);

    if (currentAccess.status === 'authorized') {
      await attachWorkspaceListeners(currentAccess);
    }
  } catch (err) {
    try {
      notifyError(err, OperationType.GET, `${wsPrefix}/${TEAM_COLLECTIONS.MEMBERS}/${memberKey}`);
    } catch {
      // logged & notified
    }
  }

  /** 將單一案件對應之 Case_Timeline 與 Payment_Reimbursement 子文件異動加入 ops（共用邏輯） */
  const enqueueChildSyncOpsForCase = (
    ops: SyncWriteOp[],
    c: ProcurementCase,
    resolvedBudgetCode?: string
  ) => {
    const docId = sanitizeDocId(c.id);
    const isAdmin = currentAccess.role === 'admin';
    const perms = currentAccess.permissions;
    const canEditCaseNodes = canUserEditCase(currentAccess, c);
    const canEditCaseBilling = canEditCaseNodes || canUserEditBilling(currentAccess, c);

    if (canEditCaseNodes) {
      (c.nodes || []).forEach((node) => {
        const tlId = makeNormalizedChildDocId(docId, node.code);
        const fp = computeTimelineChildFingerprint(c, node);
        if (cloudTimelineFingerprints.get(tlId) === fp) return;

        const existingTlMeta = timelineCloudMetaMap.get(tlId);
        let nextTlMeta: ExistingCloudChildMeta = {
          hasValidServerCreatedAt: true,
          id: tlId,
          workspaceId: TEAM_WORKSPACE_ID,
          caseId: docId,
          code: node.code,
          keys: Object.keys(serializeCaseTimelineNodeForFirestore(c, node))
        };
        ops.push({
          kind: 'timeline',
          id: tlId,
          parentCaseId: docId,
          path: `${wsPrefix}/${TEAM_COLLECTIONS.TIMELINE}/${tlId}`,
          opType: existingTlMeta ? OperationType.UPDATE : OperationType.WRITE,
          opFingerprint: fp,
          apply: (batch) => {
            const ref = doc(timelineCol, tlId);
            if (existingTlMeta) {
              const built = buildCaseTimelineUpdatePayload({
                caseItem: c,
                node,
                existingMeta: existingTlMeta,
                isAdmin
              });
              nextTlMeta = built.nextMeta;
              batch.update(ref, built.payload);
            } else {
              batch.set(ref, serializeCaseTimelineNodeForFirestore(c, node));
            }
          },
          fallbackRetry: async () => {
            const ref = doc(timelineCol, tlId);
            const snap = await getDocServerFirst(ref);
            if (snap.exists()) {
              const snapMeta = extractChildCloudMeta(snap.data());
              timelineCloudMetaMap.set(tlId, snapMeta);
              nextTlMeta = await updateOrRepairCaseTimelineDoc({
                ref,
                caseItem: c,
                node,
                existingMeta: snapMeta,
                isAdmin
              });
              return true;
            }
            await setDoc(ref, serializeCaseTimelineNodeForFirestore(c, node));
            return true;
          },
          onSuccess: () => {
            timelineCloudMetaMap.set(tlId, nextTlMeta);
            cloudTimelineFingerprints.set(tlId, fp);
            if (!cloudTimelineByCaseMap.has(docId)) {
              cloudTimelineByCaseMap.set(docId, new Map());
            }
            cloudTimelineByCaseMap.get(docId)!.set(node.code, node);
            if (!cloudTimelineDocIdsByCase.has(docId)) {
              cloudTimelineDocIdsByCase.set(docId, new Set());
            }
            cloudTimelineDocIdsByCase.get(docId)!.add(tlId);
          }
        });
      });
    }

    if (canEditCaseBilling) {
      const nextPayIds = new Set<string>();
      (c.installments || []).forEach((inst) => {
        const payId = makeNormalizedChildDocId(docId, inst.id);
        nextPayIds.add(payId);
        const fp = computePaymentChildFingerprint(c, inst, resolvedBudgetCode);
        if (cloudPaymentFingerprints.get(payId) === fp) return;

        const existingPayMeta = paymentCloudMetaMap.get(payId);
        let nextPayMeta: ExistingCloudChildMeta = {
          hasValidServerCreatedAt: true,
          id: payId,
          workspaceId: TEAM_WORKSPACE_ID,
          caseId: docId,
          keys: Object.keys(serializePaymentReimbursementForFirestore(c, inst, resolvedBudgetCode))
        };
        ops.push({
          kind: 'payment',
          id: payId,
          parentCaseId: docId,
          path: `${wsPrefix}/${TEAM_COLLECTIONS.PAYMENTS}/${payId}`,
          opType: existingPayMeta ? OperationType.UPDATE : OperationType.WRITE,
          opFingerprint: fp,
          apply: (batch) => {
            const ref = doc(paymentsCol, payId);
            if (existingPayMeta) {
              const built = buildPaymentReimbursementUpdatePayload({
                caseItem: c,
                installment: inst,
                resolvedBudgetCode,
                existingMeta: existingPayMeta,
                isAdmin
              });
              nextPayMeta = built.nextMeta;
              batch.update(ref, built.payload);
            } else {
              batch.set(
                ref,
                serializePaymentReimbursementForFirestore(c, inst, resolvedBudgetCode)
              );
            }
          },
          fallbackRetry: async () => {
            const ref = doc(paymentsCol, payId);
            const snap = await getDocServerFirst(ref);
            if (snap.exists()) {
              const snapMeta = extractChildCloudMeta(snap.data());
              paymentCloudMetaMap.set(payId, snapMeta);
              nextPayMeta = await updateOrRepairPaymentReimbursementDoc({
                ref,
                caseItem: c,
                installment: inst,
                resolvedBudgetCode,
                existingMeta: snapMeta,
                isAdmin
              });
              return true;
            }
            await setDoc(
              ref,
              serializePaymentReimbursementForFirestore(c, inst, resolvedBudgetCode)
            );
            return true;
          },
          onSuccess: () => {
            paymentCloudMetaMap.set(payId, nextPayMeta);
            cloudPaymentFingerprints.set(payId, fp);
            if (!cloudPaymentsByCaseMap.has(docId)) {
              cloudPaymentsByCaseMap.set(docId, new Map());
            }
            cloudPaymentsByCaseMap.get(docId)!.set(inst.id, inst);
            if (!cloudPaymentDocIdsByCase.has(docId)) {
              cloudPaymentDocIdsByCase.set(docId, new Set());
            }
            cloudPaymentDocIdsByCase.get(docId)!.add(payId);
          }
        });
      });

      const oldPayDocIds = cloudPaymentDocIdsByCase.get(docId);
      if (
        oldPayDocIds &&
        (isAdmin || perms.canManageBilling || perms.canEditAllCases || perms.canDeleteCase)
      ) {
        oldPayDocIds.forEach((oldPayId) => {
          if (nextPayIds.has(oldPayId)) return;
          ops.push({
            kind: 'delete_payment',
            id: oldPayId,
            path: `${wsPrefix}/${TEAM_COLLECTIONS.PAYMENTS}/${oldPayId}`,
            opType: OperationType.DELETE,
            apply: (batch) => batch.delete(doc(paymentsCol, oldPayId)),
            onSuccess: () => {
              paymentCloudMetaMap.delete(oldPayId);
              cloudPaymentFingerprints.delete(oldPayId);
              cloudPaymentDocIdsByCase.get(docId)?.delete(oldPayId);
            }
          });
        });
      }
    }
  };

  const enqueueDashboardAndBudgetRollupOps = (
    ops: SyncWriteOp[],
    casesList: ProcurementCase[],
    budgetsList: BudgetItem[],
    alreadyQueuedBudgetIds: Set<string>
  ) => {
    const perms = currentAccess.permissions;
    const canWriteDashboard =
      currentAccess.role === 'admin' ||
      perms.canCreateCase ||
      perms.canEditAllCases ||
      perms.canEditOwnCases ||
      perms.canDeleteCase ||
      perms.canManageBudgets ||
      perms.canManageBilling ||
      perms.canExportWorkspace;

    if (!canWriteDashboard) return;

    // 同步未在預算主檔修改清單中、但關聯案件動支/核銷統計已改變之 Budget_Master 彙算指標
    for (const b of budgetsList) {
      const docId = sanitizeDocId(b.id);
      if (alreadyQueuedBudgetIds.has(docId)) continue;
      const meta = budgetCloudMetaMap.get(docId);
      if (!meta || !meta.hasValidServerCreatedAt || meta.id !== docId || meta.workspaceId !== TEAM_WORKSPACE_ID) {
        continue;
      }
      const nextRollupFp = computeBudgetRollupFingerprint(b, casesList);
      if (cloudBudgetRollupFingerprints.get(docId) === nextRollupFp) continue;
      const rollupPayload = buildTeamBudgetRollupPayload({ budgetItem: b, allCases: casesList });
      ops.push({
        kind: 'budget_rollup',
        id: docId,
        path: `${wsPrefix}/${TEAM_COLLECTIONS.BUDGETS}/${docId}`,
        opType: OperationType.UPDATE,
        opFingerprint: nextRollupFp,
        nonCritical: true,
        apply: (batch) => batch.update(doc(budgetsCol, docId), rollupPayload),
        fallbackRetry: async () => {
          const ref = doc(budgetsCol, docId);
          const snap = await getDocServerFirst(ref);
          if (!snap.exists()) return false;
          const data = snap.data() as Record<string, unknown>;
          if (currentAccess.role !== 'admin' && !isFirestoreTimestamp(data.serverCreatedAt)) {
            return false;
          }
          await updateDoc(ref, {
            ...rollupPayload,
            ...(currentAccess.role === 'admin' && !isFirestoreTimestamp(data.serverCreatedAt)
              ? { serverCreatedAt: serverTimestamp() }
              : {})
          });
          return true;
        },
        onSuccess: () => {
          cloudBudgetRollupFingerprints.set(docId, nextRollupFp);
        }
      });
    }

    // 同步 Visual_Dashboard/summary 即時彙總儀表板
    const summary = computeVisualDashboardSummary(casesList, budgetsList, TEAM_WORKSPACE_ID);
    const dashFp = computeDashboardFingerprint(summary);
    if (cloudDashboardFingerprint !== dashFp) {
      const hasExistingDash = dashboardMeta.hasValidServerCreatedAt;
      const serializedDash = serializeVisualDashboardForFirestore(
        summary,
        dashboardMeta.serverCreatedAt
      );
      const { id: _id, workspaceId: _ws, serverCreatedAt: _sc, ...dashUpdateFields } =
        serializedDash;
      ops.push({
        kind: 'dashboard',
        id: 'summary',
        path: `${wsPrefix}/${TEAM_COLLECTIONS.DASHBOARD}/summary`,
        opType: hasExistingDash ? OperationType.UPDATE : OperationType.WRITE,
        opFingerprint: dashFp,
        nonCritical: true,
        apply: (batch) => {
          if (hasExistingDash) {
            batch.update(dashboardRef, { ...dashUpdateFields, serverUpdatedAt: serverTimestamp() });
          } else {
            batch.set(dashboardRef, serializedDash);
          }
        },
        fallbackRetry: async () => {
          const snap = await getDocServerFirst(dashboardRef);
          if (snap.exists() && isFirestoreTimestamp(snap.data().serverCreatedAt)) {
            dashboardMeta = {
              hasValidServerCreatedAt: true,
              serverCreatedAt: snap.data().serverCreatedAt
            };
            await updateDoc(dashboardRef, { ...dashUpdateFields, serverUpdatedAt: serverTimestamp() });
          } else {
            await setDoc(dashboardRef, serializeVisualDashboardForFirestore(summary));
            dashboardMeta = { hasValidServerCreatedAt: true };
          }
          return true;
        },
        onSuccess: () => {
          dashboardMeta = { ...dashboardMeta, hasValidServerCreatedAt: true };
          cloudDashboardFingerprint = dashFp;
        }
      });
    }
  };

  const pushDiffInternal = async (
    snapshot: RepositorySnapshot,
    options?: {
      allowDeletes?: boolean;
      explicitDeleteCaseIds?: Set<string>;
      explicitDeleteBudgetIds?: Set<string>;
      skipBlockedPermissionOps?: boolean;
    }
  ): Promise<{
    uploadedCases: number;
    uploadedBudgets: number;
    error?: string;
    isPermissionBlocked?: boolean;
    skippedPermissionItems?: SkippedPermissionItem[];
  }> => {
    if (disposed) {
      return { uploadedCases: 0, uploadedBudgets: 0, error: '同步連線已中斷' };
    }
    if (currentAccess.status !== 'authorized') {
      return {
        uploadedCases: 0,
        uploadedBudgets: 0,
        error: `目前帳號（${currentAccess.currentEmail}）尚未獲得團隊工作區寫入授權（${currentAccess.status}）`
      };
    }
    if (!isReadyForOutgoingDiff) {
      deferredPushSnapshot = snapshot;
      return {
        uploadedCases: 0,
        uploadedBudgets: 0,
        error: 'DEFERRED_NOT_READY'
      };
    }

    const allowDeletes = options?.allowDeletes !== false;
    const explicitDeleteCaseIds = options?.explicitDeleteCaseIds;
    const explicitDeleteBudgetIds = options?.explicitDeleteBudgetIds;
    const skipBlockedPermissionOps = options?.skipBlockedPermissionOps !== false;
    const pendingDirtyCaseIds = loadPendingDirtyCaseIds();
    const pendingDeletedCaseIds = loadPendingDeletedCaseIds();
    const pendingDirtyBudgetIds = loadPendingDirtyBudgetIds();
    const pendingDeletedBudgetIds = loadPendingDeletedBudgetIds();

    // B-23：任何補推/手動存儲都先以最新 pending-delete 過濾快照，
    // 已刪項目不得因舊快照仍含該筆而復活。
    snapshot = filterPendingDeletedFromSnapshot(
      snapshot,
      pendingDeletedCaseIds,
      pendingDeletedBudgetIds
    );

    // B-08：空/驟減本機清單 fail-closed。未被 pending/explicit delete
    // 證明的缺少項目不得轉成大量雲端 delete。
    const caseGuard = assessListShrink({
      label: '採購案件',
      localCount: snapshot.cases?.length || 0,
      remoteCount: cloudCaseFingerprints.size,
      explicitDeleteCount: new Set([
        ...pendingDeletedCaseIds,
        ...(explicitDeleteCaseIds || [])
      ]).size
    });
    const budgetGuard = assessListShrink({
      label: '預算科目',
      localCount: snapshot.budgets?.length || 0,
      remoteCount: cloudBudgetFingerprints.size,
      explicitDeleteCount: new Set([
        ...pendingDeletedBudgetIds,
        ...(explicitDeleteBudgetIds || [])
      ]).size
    });
    const blockedGuard = caseGuard.blocked ? caseGuard : budgetGuard;
    if (blockedGuard.blocked) {
      emitDiagnostics({
        status: 'error',
        lastError: blockedGuard.reason || '同步護欄已停止寫回'
      });
      callbacks.onSyncError(blockedGuard.reason || '同步護欄已停止寫回', false);
      return {
        uploadedCases: 0,
        uploadedBudgets: 0,
        error: blockedGuard.reason
      };
    }
    const ops: SyncWriteOp[] = [];
    const skippedPermissionItems: Array<SkippedPermissionItem & { fpKey: string }> = [];
    const perms = currentAccess.permissions;
    const alreadySyncedCaseIds: string[] = [];
    const alreadySyncedBudgetIds: string[] = [];
    const trackedInFlightIds = new Set<string>();
    const queuedBudgetIds = new Set<string>();
    let currentReadPath = wsPrefix;

    const snapshotBudgetMap = new Map(
      (snapshot.budgets || []).map((b) => [sanitizeDocId(b.id), b])
    );

    try {
      // 1. Diff Case_Master + Case_Timeline + Payment_Reimbursement
      const localCaseIds = new Set<string>();
      for (const c of snapshot.cases) {
        const docId = sanitizeDocId(c.id);
        localCaseIds.add(docId);
        const resolvedBudgetCode = c.budgetItemId
          ? snapshotBudgetMap.get(sanitizeDocId(c.budgetItemId))?.budgetCode ||
            cloudBudgetsMap.get(sanitizeDocId(c.budgetItemId))?.budgetCode ||
            c.budgetCode
          : undefined;
        const normalizedCase: ProcurementCase = {
          ...c,
          id: docId,
          budgetCode: c.budgetItemId ? resolvedBudgetCode : undefined
        };
        const fp = computeCaseFingerprint(normalizedCase);
        const prevFp = cloudCaseFingerprints.get(docId);
        const existingCloudBudgetCode = caseCloudMetaMap.get(docId)?.budgetCode;
        const budgetCodeChanged =
          prevFp !== undefined &&
          (existingCloudBudgetCode || '') !== (normalizedCase.budgetCode || '');

        if (prevFp === undefined) {
          const isDirtyCase = pendingDirtyCaseIds.has(docId) || pendingDirtyCaseIds.has(c.id);
          const isAdminRole = currentAccess.role === 'admin';
          const canCollaborateAll = Boolean(
            isAdminRole || perms.canEditAllCases || currentAccess.role === 'handler'
          );
          const explicitCreatorEmail = normalizeEmail(normalizedCase.createdByEmail);
          const explicitAssigneeEmail = normalizeEmail(normalizedCase.assignedToEmail);
          const isOwnedByAnotherMember =
            !canCollaborateAll &&
            Boolean(explicitCreatorEmail || explicitAssigneeEmail) &&
            explicitCreatorEmail !== userEmail &&
            explicitAssigneeEmail !== userEmail;
          if (isOwnedByAnotherMember) {
            // 僅唯讀或無跨案權限角色不可寫入他人採購案
            continue;
          }

          // 寫入前即時檢查伺服器端是否已存在同 ID 文件（避免多人同步時誤以 set 覆蓋已存在文件觸發 immutable 權限拒絕）
          currentReadPath = `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${docId}`;
          const existingServerSnap = await getDocServerFirst(doc(casesCol, docId));
          if (existingServerSnap.exists()) {
            const existingMeta = extractCaseCloudMeta(existingServerSnap.data());
            caseCloudMetaMap.set(docId, existingMeta);
            caseCreatorMap.set(docId, {
              createdByUid: existingMeta.createdByUid,
              createdByEmail: existingMeta.createdByEmail,
              assignedToEmail: existingMeta.assignedToEmail
            });
            const mergedWithServerCreator: ProcurementCase = {
              ...normalizedCase,
              createdByUid: existingMeta.createdByUid || normalizedCase.createdByUid,
              createdByEmail: existingMeta.createdByEmail || normalizedCase.createdByEmail
            };
            const allowExistingEdit =
              canUserEditCase(currentAccess, mergedWithServerCreator) ||
              canUserEditBilling(currentAccess, mergedWithServerCreator);
            if (!allowExistingEdit) {
              if (isDirtyCase) {
                skippedPermissionItems.push({
                  kind: 'case_edit',
                  id: docId,
                  path: `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${docId}`,
                  label: `修改採購案「${normalizedCase.caseNumber} ${normalizedCase.caseName}」`,
                  reason: `帳號（${currentAccess.currentEmail}）非此案建立者／被指派承辦人，且無協作編輯全股案件權限，變更未寫入雲端`,
                  fpKey: `case_edit::${fp}`
                });
              }
              continue;
            }
            let effectiveFp = computeCaseFingerprint(mergedWithServerCreator);
            let nextMeta: ExistingCloudCaseMeta | undefined = existingMeta;
            trackedInFlightIds.add(docId);
            ops.push({
              kind: 'case',
              id: docId,
              path: `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${docId}`,
              opType: OperationType.UPDATE,
              dirtyCaseId: docId,
              committedFp: fp,
              committedEffectiveFp: effectiveFp,
              apply: (batch) => {
                const built = buildTeamCaseUpdatePayload({
                  caseItem: mergedWithServerCreator,
                  fallbackUser: user,
                  existingMeta,
                  access: currentAccess,
                  resolvedBudgetCode
                });
                nextMeta = built.nextMeta;
                batch.update(doc(casesCol, docId), built.payload);
              },
              fallbackRetry: async () => {
                const ref = doc(casesCol, docId);
                const snap = await getDocServerFirst(ref);
                if (snap.exists()) {
                  const snapMeta = extractCaseCloudMeta(snap.data());
                  caseCloudMetaMap.set(docId, snapMeta);
                  const retryMerged: ProcurementCase = {
                    ...normalizedCase,
                    createdByUid: snapMeta.createdByUid || normalizedCase.createdByUid,
                    createdByEmail: snapMeta.createdByEmail || normalizedCase.createdByEmail
                  };
                  effectiveFp = computeCaseFingerprint(retryMerged);
                  nextMeta = await updateOrRepairTeamCaseDoc({
                    ref,
                    caseItem: retryMerged,
                    fallbackUser: user,
                    existingMeta: snapMeta,
                    access: currentAccess,
                    resolvedBudgetCode
                  });
                  return true;
                }
                return false;
              },
              onSuccess: () => {
                if (nextMeta) {
                  caseCloudMetaMap.set(docId, nextMeta);
                  caseCreatorMap.set(docId, {
                    createdByUid: nextMeta.createdByUid,
                    createdByEmail: nextMeta.createdByEmail,
                    assignedToEmail: nextMeta.assignedToEmail
                  });
                }
                cloudMasterCaseMap.set(docId, mergedWithServerCreator);
                cloudCaseFingerprints.set(docId, effectiveFp);
              }
            });
            enqueueChildSyncOpsForCase(ops, mergedWithServerCreator, resolvedBudgetCode);
            continue;
          }

          if (!perms.canCreateCase) {
            if (isDirtyCase) {
              skippedPermissionItems.push({
                kind: 'case_create',
                id: docId,
                path: `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${docId}`,
                label: `新增採購案「${normalizedCase.caseNumber} ${normalizedCase.caseName}」`,
                reason: `帳號（${currentAccess.currentEmail}）無「新增採購案」權限，未寫入雲端`,
                fpKey: `case_create::${fp}`
              });
            }
            continue;
          }
          const stampedCreatorUid = isAdminRole
            ? normalizedCase.createdByUid || user.uid
            : user.uid;
          const stampedCreatorEmail = isAdminRole
            ? explicitCreatorEmail || userEmail
            : userEmail;
          const stampedCase: ProcurementCase = {
            ...normalizedCase,
            createdByUid: stampedCreatorUid,
            createdByEmail: stampedCreatorEmail,
            createdByName:
              normalizedCase.createdByName ||
              user.displayName ||
              stampedCreatorEmail.split('@')[0]
          };
          let effectiveCreator = {
            createdByUid: stampedCreatorUid,
            createdByEmail: stampedCreatorEmail
          };
          let effectiveFp = computeCaseFingerprint(stampedCase);
          let nextMeta: ExistingCloudCaseMeta = {
            hasValidServerCreatedAt: true,
            createdByUid: stampedCreatorUid,
            createdByEmail: stampedCreatorEmail,
            assignedToEmail: stampedCase.assignedToEmail,
            budgetCode: resolvedBudgetCode,
            id: docId,
            workspaceId: TEAM_WORKSPACE_ID,
            keys: Object.keys(
              serializeTeamCaseForFirestore(
                stampedCase,
                user,
                undefined,
                undefined,
                resolvedBudgetCode
              )
            )
          };
          trackedInFlightIds.add(docId);
          ops.push({
            kind: 'case',
            id: docId,
            path: `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${docId}`,
            opType: OperationType.WRITE,
            dirtyCaseId: docId,
            committedFp: fp,
            committedEffectiveFp: effectiveFp,
            apply: (batch) => {
              const serializedCreate = serializeTeamCaseChecked(
                stampedCase,
                user,
                undefined,
                undefined,
                resolvedBudgetCode,
                'Case_Master create'
              );
              batch.set(doc(casesCol, docId), serializedCreate);
            },
            fallbackRetry: async () => {
              const ref = doc(casesCol, docId);
              const snap = await getDocServerFirst(ref);
              if (snap.exists()) {
                const snapMeta = extractCaseCloudMeta(snap.data());
                caseCloudMetaMap.set(docId, snapMeta);
                const serverCreator = {
                  createdByUid: snapMeta.createdByUid,
                  createdByEmail: snapMeta.createdByEmail,
                  assignedToEmail: snapMeta.assignedToEmail
                };
                caseCreatorMap.set(docId, serverCreator);
                effectiveCreator = {
                  createdByUid: serverCreator.createdByUid || user.uid,
                  createdByEmail: serverCreator.createdByEmail || userEmail
                };
                const existingCase: ProcurementCase = {
                  ...normalizedCase,
                  createdByUid: serverCreator.createdByUid || normalizedCase.createdByUid,
                  createdByEmail: serverCreator.createdByEmail || normalizedCase.createdByEmail
                };
                effectiveFp = computeCaseFingerprint(existingCase);
                nextMeta = await updateOrRepairTeamCaseDoc({
                  ref,
                  caseItem: existingCase,
                  fallbackUser: user,
                  existingMeta: snapMeta,
                  access: currentAccess,
                  resolvedBudgetCode
                });
                return true;
              }
              const serializedCreate = serializeTeamCaseChecked(
                stampedCase,
                user,
                undefined,
                undefined,
                resolvedBudgetCode,
                'Case_Master create retry'
              );
              nextMeta = {
                hasValidServerCreatedAt: true,
                createdByUid: stampedCreatorUid,
                createdByEmail: stampedCreatorEmail,
                assignedToEmail: stampedCase.assignedToEmail,
                budgetCode: resolvedBudgetCode,
                id: docId,
                workspaceId: TEAM_WORKSPACE_ID,
                keys: Object.keys(serializedCreate)
              };
              await setDoc(ref, serializedCreate);
              return true;
            },
            onSuccess: () => {
              caseCloudMetaMap.set(docId, nextMeta);
              caseCreatorMap.set(docId, effectiveCreator);
              cloudMasterCaseMap.set(docId, stampedCase);
              cloudCaseFingerprints.set(docId, effectiveFp);
            }
          });

          enqueueChildSyncOpsForCase(ops, stampedCase, resolvedBudgetCode);
        } else if (prevFp !== fp || budgetCodeChanged) {
          const isDirtyCase = pendingDirtyCaseIds.has(docId) || pendingDirtyCaseIds.has(c.id);
          const allowEdit =
            canUserEditCase(currentAccess, normalizedCase) ||
            canUserEditBilling(currentAccess, normalizedCase);
          if (!allowEdit) {
            if (budgetCodeChanged && perms.canManageBudgets) {
              // 會計／預算管理員修改預算科目代碼時，僅更新關聯採購案之 budgetItemId / budgetCode
              ops.push({
                kind: 'case',
                id: docId,
                path: `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${docId}`,
                opType: OperationType.UPDATE,
                dirtyCaseId: docId,
                committedFp: fp,
                apply: (batch) => {
                  batch.update(
                    doc(casesCol, docId),
                    stripUndefinedDeep({
                      budgetItemId: normalizedCase.budgetItemId || deleteField(),
                      budgetCode: normalizedCase.budgetCode || deleteField(),
                      updatedAt: new Date().toISOString(),
                      serverUpdatedAt: serverTimestamp()
                    })
                  );
                },
                onSuccess: () => {
                  const prevMeta = caseCloudMetaMap.get(docId);
                  if (prevMeta) {
                    caseCloudMetaMap.set(docId, { ...prevMeta, budgetCode: normalizedCase.budgetCode });
                  }
                }
              });
              continue;
            }
            if (isDirtyCase) {
              skippedPermissionItems.push({
                kind: 'case_edit',
                id: docId,
                path: `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${docId}`,
                label: `修改採購案「${normalizedCase.caseNumber} ${normalizedCase.caseName}」`,
                reason: `帳號（${currentAccess.currentEmail}）非此案建立者／被指派承辦人，且無協作編輯全股案件權限，變更未寫入雲端`,
                fpKey: `case_edit::${fp}`
              });
            }
            continue;
          }

          let existingMeta = caseCloudMetaMap.get(docId);
          let docMissingOnServer = false;
          if (
            !existingMeta ||
            !existingMeta.hasValidServerCreatedAt ||
            !existingMeta.createdByUid ||
            !existingMeta.createdByEmail
          ) {
            currentReadPath = `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${docId}`;
            const snap = await getDocServerFirst(doc(casesCol, docId));
            if (snap.exists()) {
              existingMeta = extractCaseCloudMeta(snap.data());
              caseCloudMetaMap.set(docId, existingMeta);
              caseCreatorMap.set(docId, {
                createdByUid: existingMeta.createdByUid,
                createdByEmail: existingMeta.createdByEmail,
                assignedToEmail: existingMeta.assignedToEmail
              });
            } else {
              docMissingOnServer = true;
              existingMeta = undefined;
            }
          }
          let effectiveFp = fp;
          let nextMeta: ExistingCloudCaseMeta | undefined = existingMeta;
          trackedInFlightIds.add(docId);
          ops.push({
            kind: 'case',
            id: docId,
            path: `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${docId}`,
            opType: docMissingOnServer ? OperationType.WRITE : OperationType.UPDATE,
            dirtyCaseId: docId,
            committedFp: fp,
            apply: (batch) => {
              const ref = doc(casesCol, docId);
              if (!docMissingOnServer && existingMeta) {
                const built = buildTeamCaseUpdatePayload({
                  caseItem: normalizedCase,
                  fallbackUser: user,
                  existingMeta,
                  access: currentAccess,
                  resolvedBudgetCode
                });
                nextMeta = built.nextMeta;
                batch.update(ref, built.payload);
              } else {
                const isAdminRole = currentAccess.role === 'admin';
                const createUid = isAdminRole ? normalizedCase.createdByUid || user.uid : user.uid;
                const createEmail = isAdminRole
                  ? normalizeEmail(normalizedCase.createdByEmail) || userEmail
                  : userEmail;
                const createCase: ProcurementCase = {
                  ...normalizedCase,
                  createdByUid: createUid,
                  createdByEmail: createEmail,
                  createdByName:
                    normalizedCase.createdByName || user.displayName || createEmail.split('@')[0]
                };
                const serializedCreate = serializeTeamCaseChecked(
                  createCase,
                  user,
                  undefined,
                  undefined,
                  resolvedBudgetCode,
                  'Case_Master update->create'
                );
                nextMeta = {
                  hasValidServerCreatedAt: true,
                  createdByUid: createUid,
                  createdByEmail: createEmail,
                  assignedToEmail: createCase.assignedToEmail,
                  budgetCode: resolvedBudgetCode,
                  id: docId,
                  workspaceId: TEAM_WORKSPACE_ID,
                  keys: Object.keys(serializedCreate)
                };
                batch.set(ref, serializedCreate);
              }
            },
            fallbackRetry: async () => {
              const ref = doc(casesCol, docId);
              const snap = await getDocServerFirst(ref);
              if (snap.exists()) {
                const snapMeta = extractCaseCloudMeta(snap.data());
                caseCloudMetaMap.set(docId, snapMeta);
                const serverCreator = {
                  createdByUid: snapMeta.createdByUid,
                  createdByEmail: snapMeta.createdByEmail,
                  assignedToEmail: snapMeta.assignedToEmail
                };
                caseCreatorMap.set(docId, serverCreator);
                const mergedForRetry: ProcurementCase = {
                  ...normalizedCase,
                  createdByUid: serverCreator.createdByUid || normalizedCase.createdByUid,
                  createdByEmail: serverCreator.createdByEmail || normalizedCase.createdByEmail
                };
                effectiveFp = computeCaseFingerprint(mergedForRetry);
                nextMeta = await updateOrRepairTeamCaseDoc({
                  ref,
                  caseItem: mergedForRetry,
                  fallbackUser: user,
                  existingMeta: snapMeta,
                  access: currentAccess,
                  resolvedBudgetCode
                });
                return true;
              }
              const isAdminRole = currentAccess.role === 'admin';
              const createUid = isAdminRole ? normalizedCase.createdByUid || user.uid : user.uid;
              const createEmail = isAdminRole
                ? normalizeEmail(normalizedCase.createdByEmail) || userEmail
                : userEmail;
              const createCase: ProcurementCase = {
                ...normalizedCase,
                createdByUid: createUid,
                createdByEmail: createEmail,
                createdByName:
                  normalizedCase.createdByName || user.displayName || createEmail.split('@')[0]
              };
              effectiveFp = computeCaseFingerprint(createCase);
              const serializedCreate = serializeTeamCaseChecked(
                createCase,
                user,
                undefined,
                undefined,
                resolvedBudgetCode,
                'Case_Master update->create retry'
              );
              nextMeta = {
                hasValidServerCreatedAt: true,
                createdByUid: createUid,
                createdByEmail: createEmail,
                assignedToEmail: createCase.assignedToEmail,
                budgetCode: resolvedBudgetCode,
                id: docId,
                workspaceId: TEAM_WORKSPACE_ID,
                keys: Object.keys(serializedCreate)
              };
              await setDoc(ref, serializedCreate);
              return true;
            },
            onSuccess: () => {
              if (nextMeta) {
                caseCloudMetaMap.set(docId, nextMeta);
                caseCreatorMap.set(docId, {
                  createdByUid: nextMeta.createdByUid,
                  createdByEmail: nextMeta.createdByEmail,
                  assignedToEmail: nextMeta.assignedToEmail
                });
              }
              cloudMasterCaseMap.set(docId, normalizedCase);
              cloudCaseFingerprints.set(docId, effectiveFp);
            }
          });

          enqueueChildSyncOpsForCase(ops, normalizedCase, resolvedBudgetCode);
        } else {
          alreadySyncedCaseIds.push(docId);
        }
      }

      for (const oldId of Array.from(cloudCaseFingerprints.keys())) {
        if (localCaseIds.has(oldId)) continue;
        const isExplicitDelete = Boolean(
          explicitDeleteCaseIds?.has(oldId) || pendingDeletedCaseIds.has(oldId)
        );
        const shouldDeleteThisCase = allowDeletes || isExplicitDelete;
        if (!shouldDeleteThisCase) continue;
        if (!perms.canDeleteCase) {
          if (isExplicitDelete) {
            skippedPermissionItems.push({
              kind: 'case_delete',
              id: oldId,
              path: `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${oldId}`,
              label: `刪除採購案（${oldId}）`,
              reason: `帳號（${currentAccess.currentEmail}）無「刪除採購案」權限，雲端資料未刪除`,
              fpKey: `case_delete::${oldId}`
            });
          }
          continue;
        }
        // 同步刪除該採購案底下所有 Case_Timeline 與 Payment_Reimbursement 子文件
        const tlIds = cloudTimelineDocIdsByCase.get(oldId);
        if (tlIds) {
          tlIds.forEach((tlId) => {
            ops.push({
              kind: 'delete_timeline',
              id: tlId,
              path: `${wsPrefix}/${TEAM_COLLECTIONS.TIMELINE}/${tlId}`,
              opType: OperationType.DELETE,
              apply: (batch) => batch.delete(doc(timelineCol, tlId)),
              onSuccess: () => {
                timelineCloudMetaMap.delete(tlId);
                cloudTimelineFingerprints.delete(tlId);
              }
            });
          });
        }
        const payIds = cloudPaymentDocIdsByCase.get(oldId);
        if (payIds) {
          payIds.forEach((payId) => {
            ops.push({
              kind: 'delete_payment',
              id: payId,
              path: `${wsPrefix}/${TEAM_COLLECTIONS.PAYMENTS}/${payId}`,
              opType: OperationType.DELETE,
              apply: (batch) => batch.delete(doc(paymentsCol, payId)),
              onSuccess: () => {
                paymentCloudMetaMap.delete(payId);
                cloudPaymentFingerprints.delete(payId);
              }
            });
          });
        }
        ops.push({
          kind: 'delete_case',
          id: oldId,
          path: `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${oldId}`,
          opType: OperationType.DELETE,
          apply: (batch) => {
            batch.delete(doc(casesCol, oldId));
            // B-06：一併刪除 legacy 集合舊文件，避免 legacy 合併把已刪案件帶回
            batch.delete(doc(legacyCasesCol, oldId));
          },
          onSuccess: () => {
            cloudCaseFingerprints.delete(oldId);
            cloudMasterCaseMap.delete(oldId);
            cloudTimelineByCaseMap.delete(oldId);
            cloudTimelineDocIdsByCase.delete(oldId);
            cloudPaymentsByCaseMap.delete(oldId);
            cloudPaymentDocIdsByCase.delete(oldId);
            caseCreatorMap.delete(oldId);
            caseCloudMetaMap.delete(oldId);
          }
        });
      }

      if (casesSnapshotReceived && explicitDeleteCaseIds && explicitDeleteCaseIds.size > 0) {
        // B-07：Case_Master 查無此 ID 時仍須刪除 legacy 舊文件，否則 legacy
        // 合併會把已刪案件帶回；不得直接清 marker，刪除成功後才清除。
        const orphanDeleteIds = Array.from(explicitDeleteCaseIds).filter(
          (id) => !localCaseIds.has(id) && !cloudCaseFingerprints.has(id)
        );
        if (perms.canDeleteCase) {
          orphanDeleteIds.forEach((oldId) => {
            ops.push({
              kind: 'delete_case',
              id: oldId,
              path: `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${oldId}`,
              opType: OperationType.DELETE,
              apply: (batch) => {
                batch.delete(doc(casesCol, oldId));
                batch.delete(doc(legacyCasesCol, oldId));
              },
              onSuccess: () => {
                cloudCaseFingerprints.delete(oldId);
                cloudMasterCaseMap.delete(oldId);
                cloudTimelineByCaseMap.delete(oldId);
                cloudTimelineDocIdsByCase.delete(oldId);
                cloudPaymentsByCaseMap.delete(oldId);
                cloudPaymentDocIdsByCase.delete(oldId);
                caseCreatorMap.delete(oldId);
                caseCloudMetaMap.delete(oldId);
              }
            });
          });
        }
      }

      // 2. Diff Budget_Master（含彙算統計）
      const localBudgetIds = new Set<string>();
      for (const b of snapshot.budgets) {
        const docId = sanitizeDocId(b.id);
        localBudgetIds.add(docId);
        const normalizedBudget: BudgetItem = { ...b, id: docId };
        const fp = computeBudgetFingerprint(normalizedBudget);
        const prevFp = cloudBudgetFingerprints.get(docId);
        if (prevFp !== fp) {
          if (!perms.canManageBudgets) {
            if (pendingDirtyBudgetIds.has(docId) || pendingDirtyBudgetIds.has(b.id)) {
              skippedPermissionItems.push({
                kind: prevFp === undefined ? 'budget_create' : 'budget_edit',
                id: docId,
                path: `${wsPrefix}/${TEAM_COLLECTIONS.BUDGETS}/${docId}`,
                label: `${prevFp === undefined ? '新增' : '修改'}預算科目「${normalizedBudget.budgetCode} ${normalizedBudget.subjectName}」`,
                reason: `帳號（${currentAccess.currentEmail}）無「預算科目管理」權限，變更未寫入雲端`,
                fpKey: `budget::${fp}`
              });
            }
            continue;
          }
          queuedBudgetIds.add(docId);
          let existingBudgetMeta = budgetCloudMetaMap.get(docId);
          let budgetMissingOnServer = prevFp === undefined;
          if (prevFp !== undefined && (!existingBudgetMeta || !existingBudgetMeta.hasValidServerCreatedAt)) {
            currentReadPath = `${wsPrefix}/${TEAM_COLLECTIONS.BUDGETS}/${docId}`;
            const snap = await getDocServerFirst(doc(budgetsCol, docId));
            if (snap.exists()) {
              existingBudgetMeta = extractBudgetCloudMeta(snap.data());
              budgetCloudMetaMap.set(docId, existingBudgetMeta);
            } else {
              budgetMissingOnServer = true;
              existingBudgetMeta = undefined;
            }
          }
          let nextBudgetMeta: ExistingCloudBudgetMeta = {
            hasValidServerCreatedAt: true,
            id: docId,
            workspaceId: TEAM_WORKSPACE_ID,
            keys: Object.keys(serializeTeamBudgetForFirestore(normalizedBudget, snapshot.cases))
          };
          const rollupFp = computeBudgetRollupFingerprint(normalizedBudget, snapshot.cases);
          ops.push({
            kind: 'budget',
            id: docId,
            path: `${wsPrefix}/${TEAM_COLLECTIONS.BUDGETS}/${docId}`,
            opType: budgetMissingOnServer ? OperationType.WRITE : OperationType.UPDATE,
            apply: (batch) => {
              const ref = doc(budgetsCol, docId);
              if (!budgetMissingOnServer && existingBudgetMeta) {
                const built = buildTeamBudgetUpdatePayload({
                  budgetItem: normalizedBudget,
                  allCases: snapshot.cases,
                  existingMeta: existingBudgetMeta,
                  isAdmin: currentAccess.role === 'admin'
                });
                nextBudgetMeta = built.nextMeta;
                batch.update(ref, built.payload);
              } else {
                batch.set(ref, serializeTeamBudgetForFirestore(normalizedBudget, snapshot.cases));
              }
            },
            fallbackRetry: async () => {
              const ref = doc(budgetsCol, docId);
              const snap = await getDocServerFirst(ref);
              if (snap.exists()) {
                const snapMeta = extractBudgetCloudMeta(snap.data());
                budgetCloudMetaMap.set(docId, snapMeta);
                nextBudgetMeta = await updateOrRepairTeamBudgetDoc({
                  ref,
                  budgetItem: normalizedBudget,
                  allCases: snapshot.cases,
                  existingMeta: snapMeta,
                  isAdmin: currentAccess.role === 'admin'
                });
                return true;
              }
              await setDoc(ref, serializeTeamBudgetForFirestore(normalizedBudget, snapshot.cases));
              return true;
            },
            onSuccess: () => {
              budgetCloudMetaMap.set(docId, nextBudgetMeta);
              cloudBudgetsMap.set(docId, normalizedBudget);
              cloudBudgetFingerprints.set(docId, fp);
              cloudBudgetRollupFingerprints.set(docId, rollupFp);
            }
          });
        } else {
          alreadySyncedBudgetIds.push(docId);
        }
      }

      for (const oldId of Array.from(cloudBudgetFingerprints.keys())) {
        if (localBudgetIds.has(oldId)) continue;
        const isExplicitBudgetDelete = Boolean(
          explicitDeleteBudgetIds?.has(oldId) || pendingDeletedBudgetIds.has(oldId)
        );
        const shouldDeleteBudget = allowDeletes || isExplicitBudgetDelete;
        if (!shouldDeleteBudget) continue;
        if (!perms.canManageBudgets) {
          if (isExplicitBudgetDelete) {
            skippedPermissionItems.push({
              kind: 'budget_delete',
              id: oldId,
              path: `${wsPrefix}/${TEAM_COLLECTIONS.BUDGETS}/${oldId}`,
              label: `刪除預算科目（${oldId}）`,
              reason: `帳號（${currentAccess.currentEmail}）無「預算科目管理」權限，雲端預算未刪除`,
              fpKey: `budget_delete::${oldId}`
            });
          }
          continue;
        }
        ops.push({
          kind: 'delete_budget',
          id: oldId,
          path: `${wsPrefix}/${TEAM_COLLECTIONS.BUDGETS}/${oldId}`,
          opType: OperationType.DELETE,
          apply: (batch) => {
            batch.delete(doc(budgetsCol, oldId));
            // B-06：一併刪除 legacy 集合舊文件，避免 legacy 合併把已刪預算帶回
            batch.delete(doc(legacyBudgetsCol, oldId));
          },
          onSuccess: () => {
            cloudBudgetFingerprints.delete(oldId);
            cloudBudgetRollupFingerprints.delete(oldId);
            cloudBudgetsMap.delete(oldId);
            budgetCloudMetaMap.delete(oldId);
          }
        });
      }

      if (
        budgetsSnapshotReceived &&
        explicitDeleteBudgetIds &&
        explicitDeleteBudgetIds.size > 0
      ) {
        // B-07：Budget_Master 查無此 ID 時仍須刪除 legacy 舊文件，否則 legacy
        // 合併會把已刪預算帶回；不得直接清 marker，刪除成功後才清除。
        const orphanBudgetDeleteIds = Array.from(explicitDeleteBudgetIds).filter(
          (id) => !localBudgetIds.has(id) && !cloudBudgetFingerprints.has(id)
        );
        if (perms.canManageBudgets) {
          orphanBudgetDeleteIds.forEach((oldId) => {
            ops.push({
              kind: 'delete_budget',
              id: oldId,
              path: `${wsPrefix}/${TEAM_COLLECTIONS.BUDGETS}/${oldId}`,
              opType: OperationType.DELETE,
              apply: (batch) => {
                batch.delete(doc(budgetsCol, oldId));
                batch.delete(doc(legacyBudgetsCol, oldId));
              },
              onSuccess: () => {
                cloudBudgetFingerprints.delete(oldId);
                cloudBudgetRollupFingerprints.delete(oldId);
                cloudBudgetsMap.delete(oldId);
                budgetCloudMetaMap.delete(oldId);
              }
            });
          });
        }
      }

      // 3. Diff Case_History（新增、變更、刪除稽核紀錄皆依權限寫入）
      const canCreateHistory =
        perms.canDeleteCase || perms.canCreateCase || perms.canEditAllCases || perms.canEditOwnCases;
      // B-09：依時間順序處理歷程寫入，同事件只讓最早一筆進 Firestore；
      // 已在雲端的同指紋事件（第二分頁／第二帳號先寫入）也擋下後到重複。
      const acceptedHistoryEntries: CaseHistoryEntry[] = Array.from(cloudHistoryEntries.values());
      const chronologicalHistory = [...snapshot.caseHistory].sort(
        (a, b) => (parseHistoryTime(a) || 0) - (parseHistoryTime(b) || 0)
      );
      for (const h of chronologicalHistory) {
        const docId = sanitizeDocId(h.id);
        if (!cloudHistoryIds.has(docId)) {
          if (isDuplicateHistoryEntry(acceptedHistoryEntries, h)) {
            continue;
          }
          acceptedHistoryEntries.push(h);
          if (currentAccess.role !== 'admin' && knownLocalHistoryIdsAtHydration.has(docId)) {
            continue;
          }
          if (!canCreateHistory) {
            if (!knownLocalHistoryIdsAtHydration.has(docId)) {
              skippedPermissionItems.push({
                kind: 'history_create',
                id: docId,
                path: `${wsPrefix}/${TEAM_COLLECTIONS.HISTORY}/${docId}`,
                label: `寫入案件異動歷程「${h.caseNumber}」`,
                reason: `帳號（${currentAccess.currentEmail}）無案件稽核歷程寫入權限`,
                fpKey: `history::${docId}`
              });
            }
            continue;
          }
          ops.push({
            kind: 'history',
            id: docId,
            path: `${wsPrefix}/${TEAM_COLLECTIONS.HISTORY}/${docId}`,
            opType: OperationType.CREATE,
            nonCritical: true,
            apply: (batch) => {
              batch.set(
                doc(historyCol, docId),
                serializeTeamHistoryForFirestore({ ...h, id: docId })
              );
            },
            fallbackRetry: async () => {
              if (currentAccess.role !== 'admin') return false;
              const snap = await getDocServerFirst(doc(historyCol, docId));
              return snap.exists();
            },
            onSuccess: () => {
              cloudHistoryIds.add(docId);
              cloudHistoryEntries.set(docId, { ...h, id: docId });
            }
          });
        }
      }

      // 4. Diff Workspace_Meta（僅具匯出／系統設定權限者同步更新全域 Workspace_Meta，避免承辦人誤觸權限錯誤）
      const nextSheet = clampString(snapshot.sheetUrl, 1000);
      const nextDriveAt = clampString(snapshot.lastDriveSyncAt, 100);
      if (
        perms.canExportWorkspace &&
        (nextSheet !== cloudMetaSnapshot.sheetUrl ||
          nextDriveAt !== cloudMetaSnapshot.lastDriveSyncAt)
      ) {
        currentReadPath = `${wsPrefix}/${TEAM_COLLECTIONS.META}/workspace`;
        const metaSnap = await getDocServerFirst(metaRef);
        if (metaSnap.exists()) {
          const metaData = metaSnap.data() as Record<string, unknown>;
          const metaUpdatePayload = stripUndefinedDeep({
            ...(currentAccess.role === 'admin' && metaData.workspaceId !== TEAM_WORKSPACE_ID
              ? { workspaceId: TEAM_WORKSPACE_ID }
              : {}),
            ...(typeof metaData.initialized !== 'boolean' ? { initialized: true } : {}),
            schemaVersion: 2,
            sheetUrl: nextSheet,
            lastDriveSyncAt: nextDriveAt,
            serverUpdatedAt: serverTimestamp()
          });
          ops.push({
            kind: 'meta',
            id: 'workspace',
            path: `${wsPrefix}/${TEAM_COLLECTIONS.META}/workspace`,
            opType: OperationType.UPDATE,
            apply: (batch) => {
              batch.update(metaRef, metaUpdatePayload);
            },
            onSuccess: () => {
              cloudMetaSnapshot = {
                ...cloudMetaSnapshot,
                sheetUrl: nextSheet,
                lastDriveSyncAt: nextDriveAt
              };
            }
          });
        } else if (currentAccess.role === 'admin') {
          ops.push({
            kind: 'meta',
            id: 'workspace',
            path: `${wsPrefix}/${TEAM_COLLECTIONS.META}/workspace`,
            opType: OperationType.CREATE,
            apply: (batch) => {
              batch.set(
                metaRef,
                stripUndefinedDeep({
                  workspaceId: TEAM_WORKSPACE_ID,
                  initialized: true,
                  schemaVersion: 2,
                  sheetUrl: nextSheet,
                  lastDriveSyncAt: nextDriveAt,
                  serverCreatedAt: serverTimestamp(),
                  serverUpdatedAt: serverTimestamp()
                })
              );
            },
            onSuccess: () => {
              cloudMetaSnapshot = {
                ...cloudMetaSnapshot,
                sheetUrl: nextSheet,
                lastDriveSyncAt: nextDriveAt
              };
            }
          });
        }
      }

      // 5. 若有實質異動，一併更新關聯 Budget_Master 彙算數值與 Visual_Dashboard/summary
      if (ops.length > 0) {
        enqueueDashboardAndBudgetRollupOps(ops, snapshot.cases, snapshot.budgets, queuedBudgetIds);
      }

      const blockedParentCaseIds = new Set<string>();
      let hasBlockedCriticalOps = false;
      const candidateActiveOps = ops.filter((op) => {
        if (op.nonCritical && ignoredNonCriticalPaths.has(op.path)) {
          return false;
        }
        if (skipBlockedPermissionOps) {
          const fpKey = op.opFingerprint || op.committedFp || 'blocked';
          const isBlocked = blockedPermissionOps.get(op.path) === fpKey;
          if (isBlocked) {
            if (!op.nonCritical) {
              hasBlockedCriticalOps = true;
            }
            if (op.kind === 'case') {
              blockedParentCaseIds.add(sanitizeDocId(op.id));
            }
            return false;
          }
        }
        return true;
      });
      const activeCaseOpIds = new Set(
        candidateActiveOps
          .filter((op) => op.kind === 'case')
          .map((op) => sanitizeDocId(op.id))
      );
      // 2026-12-21：子節點 op 被略過不得靜默。過去 timeline/payment op
      // 在此被 filter 掉、或在 commit 階段進 secondaryFailures，pushDiff
      // 仍回報成功並清 dirty，雲端舊節點隨即覆寫本機檢核結果
      // （「儲存就回復」）。被略過的子節點一律視為存儲失敗並保留 dirty。
      const droppedChildOps: SyncWriteOp[] = [];
      const activeOps = candidateActiveOps.filter((op) => {
        if ((op.kind === 'timeline' || op.kind === 'payment') && op.parentCaseId) {
          const parentId = sanitizeDocId(op.parentCaseId);
          if (blockedParentCaseIds.has(parentId)) {
            droppedChildOps.push(op);
            return false;
          }
          if (
            !activeCaseOpIds.has(parentId) &&
            !caseCloudMetaMap.has(parentId) &&
            !cloudMasterCaseMap.has(parentId)
          ) {
            droppedChildOps.push(op);
            return false;
          }
        }
        return true;
      });

      const activeSkippedItems = skipBlockedPermissionOps
        ? skippedPermissionItems.filter((item) => blockedPermissionOps.get(item.path) !== item.fpKey)
        : skippedPermissionItems;

      const stripFpKey = (
        items: Array<SkippedPermissionItem & { fpKey: string }>
      ): SkippedPermissionItem[] => items.map(({ fpKey: _fpKey, ...rest }) => rest);

      const reportSkippedPermissionSummary = (
        items: Array<SkippedPermissionItem & { fpKey: string }>,
        newlyBlocked: Array<SkippedPermissionItem & { fpKey: string }>
      ): string => {
        const first = items[0];
        const summary =
          items.length === 1
            ? `${first.label}：${first.reason}`
            : `共 ${items.length} 筆異動因帳號權限不足未寫入雲端（例如 ${first.label}：${first.reason}）`;

        newlyBlocked.forEach((item) => {
          blockedPermissionOps.set(item.path, item.fpKey);
        });

        if (newlyBlocked.length > 0 || !skipBlockedPermissionOps) {
          const target = newlyBlocked[0] || first;
          const opType =
            target.kind === 'case_create' || target.kind === 'history_create'
              ? OperationType.CREATE
              : target.kind === 'case_delete' || target.kind === 'budget_delete'
                ? OperationType.DELETE
                : OperationType.UPDATE;
          emitDiagnostics({
            status: 'error',
            lastError: `Missing or insufficient permissions. ${summary}`,
            lastErrorOperation: opType,
            lastErrorPath: target.path
          });
          const now = Date.now();
          const errKey = `perm_skip::${target.path}::${summary}`;
          if (errKey !== lastNotifiedErrorKey || now - lastNotifiedErrorAt > 8000) {
            lastNotifiedErrorKey = errKey;
            lastNotifiedErrorAt = now;
            callbacks.onSyncError(`權限不足無法寫入雲端：${summary}`, false);
          }
        }
        return summary;
      };

      if (activeOps.length === 0) {
        if (droppedChildOps.length > 0) {
          return {
            uploadedCases: 0,
            uploadedBudgets: 0,
            error: `子節點寫入被略過（母案 ${droppedChildOps[0].parentCaseId || ''} 尚未在雲端建立或寫入被擋），節點變更未寫入雲端，本機變更已保留，請勿重新整理後再試存儲`
          };
        }
        if (alreadySyncedCaseIds.length > 0) {
          clearPendingDirtyCaseIds(alreadySyncedCaseIds);
        }
        if (alreadySyncedBudgetIds.length > 0) {
          clearPendingDirtyBudgetIds(alreadySyncedBudgetIds);
        }
        if (skippedPermissionItems.length > 0) {
          const summary = reportSkippedPermissionSummary(
            skippedPermissionItems,
            activeSkippedItems
          );
          return {
            uploadedCases: 0,
            uploadedBudgets: 0,
            error: summary,
            isPermissionBlocked: true,
            skippedPermissionItems: stripFpKey(skippedPermissionItems)
          };
        }
        if (hasBlockedCriticalOps && blockedPermissionOps.size > 0) {
          return {
            uploadedCases: 0,
            uploadedBudgets: 0,
            error: diagnostics.lastError || 'Missing or insufficient permissions.',
            isPermissionBlocked: true
          };
        }
        emitDiagnostics({
          status: 'synced',
          lastSuccessAt: new Date().toISOString(),
          lastError: '',
          lastErrorOperation: undefined,
          lastErrorPath: undefined
        });
        return { uploadedCases: 0, uploadedBudgets: 0 };
      }

      activeOps.forEach((op) => {
        if (op.dirtyCaseId) trackedInFlightIds.add(op.dirtyCaseId);
      });
      const { succeededOps, failedOps, secondaryFailures } =
        await commitWriteOpsWithIsolation(activeOps);

      // 子節點（timeline/payment）被略過或次要失敗＝該案存儲未完成：
      // 不得清 dirty、不得回報成功，否則雲端舊節點會覆寫本機檢核結果。
      const childFailureOps: Array<{ op: SyncWriteOp; error: unknown }> = [
        ...droppedChildOps.map((op) => ({
          op,
          error: new Error(
            `子節點寫入被略過（母案 ${op.parentCaseId || ''} 尚未在雲端建立或寫入被擋），節點變更未寫入雲端`
          )
        })),
        ...secondaryFailures.filter(
          (f) => f.op.kind === 'timeline' || f.op.kind === 'payment'
        )
      ];
      const childFailedParentIds = new Set(
        childFailureOps
          .map((f) => (f.op.parentCaseId ? sanitizeDocId(f.op.parentCaseId) : ''))
          .filter(Boolean)
      );
      const allFailedOps = [...failedOps, ...childFailureOps];

      const latestLocalById = new Map(
        getLocalSnapshot().cases.map((c) => [sanitizeDocId(c.id), c])
      );
      const idsToClear = alreadySyncedCaseIds.filter(
        (id) => !childFailedParentIds.has(sanitizeDocId(id))
      );
      const deletedCaseIdsToClear: string[] = [];
      const dirtyBudgetIdsToClear = [...alreadySyncedBudgetIds];
      const deletedBudgetIdsToClear: string[] = [];
      succeededOps.forEach((op) => {
        if (op.kind === 'case' && op.dirtyCaseId) {
          // 子節點未寫入的案件保留 dirty，雲端快照不得覆寫本機節點。
          if (childFailedParentIds.has(sanitizeDocId(op.dirtyCaseId))) return;
          const latestLocal = latestLocalById.get(op.dirtyCaseId);
          if (!latestLocal) {
            idsToClear.push(op.dirtyCaseId);
          } else {
            const latestFp = computeCaseFingerprint(latestLocal);
            if (
              latestFp === op.committedFp ||
              (op.committedEffectiveFp && latestFp === op.committedEffectiveFp)
            ) {
              idsToClear.push(op.dirtyCaseId);
            }
          }
        } else if (op.kind === 'delete_case') {
          deletedCaseIdsToClear.push(op.id);
        } else if (op.kind === 'budget') {
          dirtyBudgetIdsToClear.push(op.id);
        } else if (op.kind === 'delete_budget') {
          deletedBudgetIdsToClear.push(op.id);
        }
      });
      if (idsToClear.length > 0) {
        clearPendingDirtyCaseIds(idsToClear);
      }
      if (deletedCaseIdsToClear.length > 0) {
        clearPendingDeletedCaseIds(deletedCaseIdsToClear);
      }
      if (dirtyBudgetIdsToClear.length > 0) {
        clearPendingDirtyBudgetIds(dirtyBudgetIdsToClear);
      }
      if (deletedBudgetIdsToClear.length > 0) {
        clearPendingDeletedBudgetIds(deletedBudgetIdsToClear);
      }

      const uploadedCases = succeededOps.filter(
        (o) => o.kind === 'case' || o.kind === 'delete_case'
      ).length;
      const uploadedBudgets = succeededOps.filter(
        (o) => o.kind === 'budget' || o.kind === 'delete_budget'
      ).length;

      if (allFailedOps.length === 0) {
        if (skippedPermissionItems.length > 0) {
          const summary = reportSkippedPermissionSummary(
            skippedPermissionItems,
            activeSkippedItems
          );
          return {
            uploadedCases,
            uploadedBudgets,
            error: summary,
            isPermissionBlocked: true,
            skippedPermissionItems: stripFpKey(skippedPermissionItems)
          };
        }
        if (hasBlockedCriticalOps && blockedPermissionOps.size > 0) {
          return {
            uploadedCases,
            uploadedBudgets,
            error: diagnostics.lastError || 'Missing or insufficient permissions.',
            isPermissionBlocked: true
          };
        }
        emitDiagnostics({
          status: 'synced',
          lastSuccessAt: new Date().toISOString(),
          lastError: '',
          lastErrorOperation: undefined,
          lastErrorPath: undefined
        });
        return { uploadedCases, uploadedBudgets };
      }

      const firstErr = allFailedOps[0].error;
      const errMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
      return {
        uploadedCases,
        uploadedBudgets,
        error: errMsg,
        isPermissionBlocked: allFailedOps.some((f) => isPermissionDeniedError(f.error)),
        skippedPermissionItems:
          skippedPermissionItems.length > 0 ? stripFpKey(skippedPermissionItems) : undefined
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      try {
        notifyError(err, OperationType.WRITE, currentReadPath);
      } catch {
        // logged & notified
      }
      return { uploadedCases: 0, uploadedBudgets: 0, error: msg };
    } finally {
      trackedInFlightIds.forEach((id) => inFlightDirtyCaseIds.delete(id));
    }
  };

  const runSerializedPush = (
    snapshot: RepositorySnapshot,
    options?: {
      allowDeletes?: boolean;
      explicitDeleteCaseIds?: Set<string>;
      explicitDeleteBudgetIds?: Set<string>;
      skipBlockedPermissionOps?: boolean;
    }
  ): Promise<{
    uploadedCases: number;
    uploadedBudgets: number;
    error?: string;
    isPermissionBlocked?: boolean;
    skippedPermissionItems?: SkippedPermissionItem[];
  }> => {
    const next = pushQueue.then(
      () => pushDiffInternal(snapshot, options),
      () => pushDiffInternal(snapshot, options)
    );
    pushQueue = next.catch(() => undefined);
    return next;
  };

  return {
    pushDiff: async (snapshot: RepositorySnapshot) => {
      return await runSerializedPush(snapshot, {
        allowDeletes: true,
        skipBlockedPermissionOps: true
      });
    },
    forceSyncNow: async (snapshot: RepositorySnapshot) => {
      if (disposed) {
        return {
          uploadedCases: 0,
          uploadedBudgets: 0,
          cloudCases: snapshot.cases.length,
          cloudBudgets: snapshot.budgets.length,
          error: '雲端同步連線已釋放'
        };
      }
      if (currentAccess.status !== 'authorized') {
        return {
          uploadedCases: 0,
          uploadedBudgets: 0,
          cloudCases: snapshot.cases.length,
          cloudBudgets: snapshot.budgets.length,
          error: `目前登入帳號（${currentAccess.currentEmail}）尚未獲得團隊存取權限（${currentAccess.status}）`
        };
      }

      blockedPermissionOps.clear();
      ignoredNonCriticalPaths.clear();
      if (!hasHydratedWorkspaceData) {
        await attachWorkspaceListeners(currentAccess);
      }

      // B-06/B-07：先擷取待刪除清單，push 成功後 marker 可能已被逐筆清除，
      // 後續 legacy merge 仍須以此清單 + 歷程 tombstone 擋下已刪資料。
      const pendingDeletedCaseIdsBeforePush = loadPendingDeletedCaseIds();
      const pendingDeletedBudgetIdsBeforePush = loadPendingDeletedBudgetIds();
      const pushRes = await runSerializedPush(snapshot, {
        allowDeletes: false,
        explicitDeleteCaseIds: pendingDeletedCaseIdsBeforePush,
        explicitDeleteBudgetIds: pendingDeletedBudgetIdsBeforePush,
        skipBlockedPermissionOps: false
      });

      try {
        const isAdminRole = currentAccess.role === 'admin';
        const [{ initialCases: latestCases, initialBudgets: latestBudgets }, legacyCollections] =
          await Promise.all([
            loadNormalizedWorkspaceState(false),
            loadLegacyCollectionsData(isAdminRole).catch((err) => {
              throw new Error(`讀取舊版集合失敗，已停止以不完整資料合併：${err instanceof Error ? err.message : String(err)}`);
            })
          ]);

        const fallbackMerged = mergeMissingLegacyIntoNormalized({
          baseCases: latestCases,
          baseBudgets: latestBudgets,
          history: snapshot.caseHistory || [],
          legacyCases: legacyCollections?.legacyCases || [],
          legacyBudgets: legacyCollections?.legacyBudgets || [],
          pendingDeletedCaseIds: pendingDeletedCaseIdsBeforePush,
          pendingDeletedBudgetIds: pendingDeletedBudgetIdsBeforePush
        });

        let finalPullCases = fallbackMerged.mergedCases;
        const canCollaborateAll = Boolean(
          isAdminRole ||
            currentAccess.role === 'handler' ||
            currentAccess.permissions.canEditAllCases
        );
        if (!canCollaborateAll) {
          const presentIds = new Set(finalPullCases.map((c) => sanitizeDocId(c.id)));
          const readOnlyOtherCases = (snapshot.cases || []).filter((c) => {
            const cId = sanitizeDocId(c.id);
            if (presentIds.has(cId)) return false;
            const cCreator = normalizeEmail(c.createdByEmail);
            const cAssignee = normalizeEmail(c.assignedToEmail);
            return Boolean(cCreator || cAssignee) && cCreator !== userEmail && cAssignee !== userEmail;
          });
          if (readOnlyOtherCases.length > 0) {
            finalPullCases = [...finalPullCases, ...readOnlyOtherCases];
          }
        }
        const finalPullBudgets = fallbackMerged.mergedBudgets;

        if (!pushRes.error) {
          // B-07：只清 dirty；pending-delete 只能在 master + legacy 刪除
          // 操作成功後逐筆清除，快照未到齊/權限不足時保留 marker。
          // 2026-12-21：push 期間新產生的 dirty（例如檢核剛標記完成）
          // 不得被無條件清掉，雲端回讀也不得覆寫仍 dirty 的本機案件，
          // 否則節點完成狀態會在存儲後靜默回復。
          const remainingDirtyIds = loadPendingDirtyCaseIds();
          if (remainingDirtyIds.size === 0) {
            clearPendingDirtyCloudChanges();
          }
          callbacks.onCasesSnapshot(
            mergeCloudCasesRespectingDirty(
              finalPullCases,
              getLocalSnapshot().cases,
              remainingDirtyIds
            )
          );
          callbacks.onBudgetsSnapshot(finalPullBudgets);
          emitDiagnostics({
            status: 'synced',
            metaInitialized: true,
            cloudCasesCount: finalPullCases.length,
            cloudBudgetsCount: finalPullBudgets.length,
            lastSuccessAt: new Date().toISOString(),
            lastError: '',
            lastErrorOperation: undefined,
            lastErrorPath: undefined
          });
        }
        return {
          uploadedCases: pushRes.uploadedCases,
          uploadedBudgets: pushRes.uploadedBudgets,
          cloudCases: finalPullCases.length,
          cloudBudgets: finalPullBudgets.length,
          error: pushRes.error,
          skippedPermissionItems: pushRes.skippedPermissionItems
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        try {
          notifyError(err, OperationType.LIST, wsPrefix);
        } catch {
          // logged & notified
        }
        return {
          uploadedCases: pushRes.uploadedCases,
          uploadedBudgets: pushRes.uploadedBudgets,
          cloudCases: snapshot.cases.length,
          cloudBudgets: snapshot.budgets.length,
          error: pushRes.error || msg
        };
      }
    },
    discardLocalAndPullFromCloud: async () => {
      if (disposed) {
        return { cloudCases: 0, cloudBudgets: 0, error: '雲端同步連線已釋放' };
      }
      if (currentAccess.status !== 'authorized') {
        return {
          cloudCases: 0,
          cloudBudgets: 0,
          error: `目前登入帳號（${currentAccess.currentEmail}）尚未獲得團隊存取權限（${currentAccess.status}）`
        };
      }
      try {
        blockedPermissionOps.clear();
        ignoredNonCriticalPaths.clear();
        // B-06：discard 會清 pending，但本次 legacy merge 仍須擋下
        // 使用者已刪除的資料，先擷取清單再清除。
        const pendingDeletedCaseIdsBeforeDiscard = loadPendingDeletedCaseIds();
        const pendingDeletedBudgetIdsBeforeDiscard = loadPendingDeletedBudgetIds();
        clearAllPendingCloudChanges();
        deferredPushSnapshot = null;
        const isAdminRole = currentAccess.role === 'admin';
        const [metaSnap, normalizedState, legacyCollections, legacyUserSnap] = await Promise.all([
          getDocServerFirst(metaRef),
          loadNormalizedWorkspaceState(isAdminRole),
          loadLegacyCollectionsData(isAdminRole).catch((err) => {
              throw new Error(`讀取舊版集合失敗，已停止以不完整資料合併：${err instanceof Error ? err.message : String(err)}`);
            }),
          isAdminRole ? loadLegacyUserSnapshotIfAny(sanitizeDocId(user.uid)) : Promise.resolve(null)
        ]);
        if (disposed) {
          return { cloudCases: 0, cloudBudgets: 0, error: '雲端同步連線已釋放' };
        }

        if (metaSnap.exists()) {
          const metaData = metaSnap.data();
          cloudMetaSnapshot = {
            sheetUrl: typeof metaData.sheetUrl === 'string' ? metaData.sheetUrl : '',
            lastDriveSyncAt:
              typeof metaData.lastDriveSyncAt === 'string' ? metaData.lastDriveSyncAt : '',
            sharedDriveRootFolderId:
              typeof metaData.sharedDriveRootFolderId === 'string'
                ? metaData.sharedDriveRootFolderId
                : '',
            sharedDriveRootFolderUrl:
              typeof metaData.sharedDriveRootFolderUrl === 'string'
                ? metaData.sharedDriveRootFolderUrl
                : '',
            sharedDriveOwnerEmail:
              typeof metaData.sharedDriveOwnerEmail === 'string'
                ? metaData.sharedDriveOwnerEmail
                : '',
            sharedYearFolderIds: sanitizeSharedYearFolderIds(metaData.sharedYearFolderIds)
          };
          callbacks.onMetaSnapshot(cloudMetaSnapshot);
        }

        const mergedPull = mergeMissingLegacyIntoNormalized({
          baseCases: normalizedState.initialCases,
          baseBudgets: normalizedState.initialBudgets,
          history: normalizedState.initialHistory,
          legacyCases: legacyCollections?.legacyCases || [],
          legacyBudgets: legacyCollections?.legacyBudgets || [],
          personalCases: isAdminRole ? legacyUserSnap?.cases || [] : [],
          personalBudgets: isAdminRole ? legacyUserSnap?.budgets || [] : [],
          pendingDeletedCaseIds: pendingDeletedCaseIdsBeforeDiscard,
          pendingDeletedBudgetIds: pendingDeletedBudgetIdsBeforeDiscard
        });

        if (isAdminRole) {
          callbacks.onHistorySnapshot(normalizedState.initialHistory);
        }

        callbacks.onCasesSnapshot(mergedPull.mergedCases);
        callbacks.onBudgetsSnapshot(mergedPull.mergedBudgets);
        emitDiagnostics({
          status: 'synced',
          metaInitialized: metaSnap.exists() ? true : diagnostics.metaInitialized,
          cloudCasesCount: mergedPull.mergedCases.length,
          cloudBudgetsCount: mergedPull.mergedBudgets.length,
          lastSuccessAt: new Date().toISOString(),
          lastError: '',
          lastErrorOperation: undefined,
          lastErrorPath: undefined
        });
        return {
          cloudCases: mergedPull.mergedCases.length,
          cloudBudgets: mergedPull.mergedBudgets.length,
          cases: mergedPull.mergedCases,
          budgets: mergedPull.mergedBudgets,
          sheetUrl: cloudMetaSnapshot.sheetUrl,
          sharedDriveRootFolderId: cloudMetaSnapshot.sharedDriveRootFolderId,
          sharedDriveOwnerEmail: cloudMetaSnapshot.sharedDriveOwnerEmail
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        try {
          notifyError(err, OperationType.LIST, wsPrefix);
        } catch {
          // logged & notified
        }
        return { cloudCases: 0, cloudBudgets: 0, error: msg };
      }
    },
    commitApprovedLocalCases: async (
      approvedCases: ProcurementCase[],
      discardedCaseIds: string[] = []
    ) => {
      if (disposed) {
        return { uploadedCases: 0, failedCases: approvedCases.length, error: '雲端同步連線已釋放' };
      }
      if (currentAccess.status !== 'authorized') {
        return {
          uploadedCases: 0,
          failedCases: approvedCases.length,
          error: `目前登入帳號（${currentAccess.currentEmail}）尚未獲得團隊存取權限（${currentAccess.status}）`
        };
      }

      const ops: SyncWriteOp[] = [];
      const syncedCaseItems = new Map<string, ProcurementCase>();
      const trackedIds = new Set<string>();
      const skippedApproved: SkippedPermissionItem[] = [];

      for (const rawCase of approvedCases) {
        const docId = sanitizeDocId(rawCase.id);
        const isExisting = cloudCaseFingerprints.has(docId);
        if (isExisting) {
          const allowEdit =
            canUserEditCase(currentAccess, rawCase) ||
            canUserEditBilling(currentAccess, rawCase);
          if (!allowEdit) {
            skippedApproved.push({
              kind: 'case_edit',
              id: docId,
              path: `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${docId}`,
              label: `${rawCase.caseNumber} ${rawCase.caseName}`,
              reason: `帳號（${currentAccess.currentEmail}）無權編輯此採購案件`
            });
            continue;
          }
        } else if (!currentAccess.permissions.canCreateCase) {
          skippedApproved.push({
            kind: 'case_create',
            id: docId,
            path: `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${docId}`,
            label: `${rawCase.caseNumber} ${rawCase.caseName}`,
            reason: `帳號（${currentAccess.currentEmail}）無「新增採購案」權限`
          });
          continue;
        }

        let existingMeta = isExisting ? caseCloudMetaMap.get(docId) : undefined;
        let existingCreator = isExisting ? caseCreatorMap.get(docId) : undefined;
        let missingOnServer = !isExisting;

        if (
          isExisting &&
          (!existingMeta ||
            !existingMeta.hasValidServerCreatedAt ||
            !existingMeta.createdByUid ||
            !existingMeta.createdByEmail)
        ) {
          try {
            const snap = await getDocServerFirst(doc(casesCol, docId));
            if (snap.exists()) {
              existingMeta = extractCaseCloudMeta(snap.data());
              caseCloudMetaMap.set(docId, existingMeta);
              existingCreator = {
                createdByUid: existingMeta.createdByUid,
                createdByEmail: existingMeta.createdByEmail,
                assignedToEmail: existingMeta.assignedToEmail
              };
              caseCreatorMap.set(docId, existingCreator);
            } else {
              missingOnServer = true;
              existingMeta = undefined;
            }
          } catch {
            // 續交由 fallbackRetry 處理
          }
        }

        const resolvedBudgetCode = rawCase.budgetItemId
          ? cloudBudgetsMap.get(sanitizeDocId(rawCase.budgetItemId))?.budgetCode ||
            rawCase.budgetCode
          : undefined;
        const approvedAtIso = new Date().toISOString();
        const isAdminRole = currentAccess.role === 'admin';
        const approvedUid = isAdminRole ? rawCase.createdByUid || user.uid : user.uid;
        const approvedEmail = isAdminRole
          ? normalizeEmail(rawCase.createdByEmail) || userEmail
          : userEmail;
        const normalized: ProcurementCase = !missingOnServer
          ? {
              ...rawCase,
              id: docId,
              budgetCode: resolvedBudgetCode,
              updatedAt: approvedAtIso,
              createdByUid: existingCreator?.createdByUid || rawCase.createdByUid,
              createdByEmail: existingCreator?.createdByEmail || rawCase.createdByEmail
            }
          : {
              ...rawCase,
              id: docId,
              budgetCode: resolvedBudgetCode,
              updatedAt: approvedAtIso,
              createdByUid: approvedUid,
              createdByEmail: approvedEmail,
              createdByName:
                rawCase.createdByName || user.displayName || approvedEmail.split('@')[0]
            };

        let effectiveCase = normalized;
        let effectiveFp = computeCaseFingerprint(normalized);
        let effectiveCreator = !missingOnServer
          ? existingCreator || {
              createdByUid: normalized.createdByUid,
              createdByEmail: normalized.createdByEmail
            }
          : { createdByUid: approvedUid, createdByEmail: approvedEmail };
        let nextMeta: ExistingCloudCaseMeta = {
          hasValidServerCreatedAt: true,
          createdByUid: effectiveCreator.createdByUid,
          createdByEmail: effectiveCreator.createdByEmail,
          assignedToEmail: normalized.assignedToEmail,
          budgetCode: resolvedBudgetCode,
          id: docId,
          workspaceId: TEAM_WORKSPACE_ID,
          keys: Object.keys(
            serializeTeamCaseForFirestore(
              normalized,
              user,
              undefined,
              undefined,
              resolvedBudgetCode
            )
          )
        };

        trackedIds.add(docId);
        inFlightDirtyCaseIds.add(docId);
        ops.push({
          kind: 'case',
          id: docId,
          path: `${wsPrefix}/${TEAM_COLLECTIONS.CASES}/${docId}`,
          opType: missingOnServer ? OperationType.WRITE : OperationType.UPDATE,
          dirtyCaseId: docId,
          committedFp: effectiveFp,
          apply: (batch) => {
            const ref = doc(casesCol, docId);
            if (!missingOnServer && existingMeta) {
              const built = buildTeamCaseUpdatePayload({
                caseItem: normalized,
                fallbackUser: user,
                existingMeta,
                access: currentAccess,
                resolvedBudgetCode
              });
              nextMeta = built.nextMeta;
              batch.update(ref, built.payload);
            } else {
              const serializedCreate = serializeTeamCaseChecked(
                normalized,
                user,
                undefined,
                undefined,
                resolvedBudgetCode,
                'Case_Master commit create'
              );
              nextMeta = {
                hasValidServerCreatedAt: true,
                createdByUid: approvedUid,
                createdByEmail: approvedEmail,
                assignedToEmail: normalized.assignedToEmail,
                budgetCode: resolvedBudgetCode,
                id: docId,
                workspaceId: TEAM_WORKSPACE_ID,
                keys: Object.keys(serializedCreate)
              };
              batch.set(ref, serializedCreate);
            }
          },
          fallbackRetry: async () => {
            const ref = doc(casesCol, docId);
            const snap = await getDocServerFirst(ref);
            if (snap.exists()) {
              const snapMeta = extractCaseCloudMeta(snap.data());
              caseCloudMetaMap.set(docId, snapMeta);
              const serverCreator = {
                createdByUid: snapMeta.createdByUid,
                createdByEmail: snapMeta.createdByEmail,
                assignedToEmail: snapMeta.assignedToEmail
              };
              caseCreatorMap.set(docId, serverCreator);
              effectiveCreator = {
                createdByUid: serverCreator.createdByUid || user.uid,
                createdByEmail: serverCreator.createdByEmail || userEmail
              };
              effectiveCase = {
                ...normalized,
                createdByUid: serverCreator.createdByUid || normalized.createdByUid,
                createdByEmail: serverCreator.createdByEmail || normalized.createdByEmail
              };
              effectiveFp = computeCaseFingerprint(effectiveCase);
              nextMeta = await updateOrRepairTeamCaseDoc({
                ref,
                caseItem: effectiveCase,
                fallbackUser: user,
                existingMeta: snapMeta,
                access: currentAccess,
                resolvedBudgetCode
              });
              return true;
            }
            const fallbackUid = isAdminRole ? normalized.createdByUid || user.uid : user.uid;
            const fallbackEmail = isAdminRole
              ? normalizeEmail(normalized.createdByEmail) || userEmail
              : userEmail;
            const createCase: ProcurementCase = {
              ...normalized,
              createdByUid: fallbackUid,
              createdByEmail: fallbackEmail,
              createdByName: normalized.createdByName || user.displayName || fallbackEmail.split('@')[0]
            };
            effectiveCreator = { createdByUid: fallbackUid, createdByEmail: fallbackEmail };
            effectiveCase = createCase;
            effectiveFp = computeCaseFingerprint(createCase);
            const serializedCreate = serializeTeamCaseChecked(
              createCase,
              user,
              undefined,
              undefined,
              resolvedBudgetCode,
              'Case_Master commit create retry'
            );
            nextMeta = {
              hasValidServerCreatedAt: true,
              createdByUid: fallbackUid,
              createdByEmail: fallbackEmail,
              assignedToEmail: createCase.assignedToEmail,
              budgetCode: resolvedBudgetCode,
              id: docId,
              workspaceId: TEAM_WORKSPACE_ID,
              keys: Object.keys(serializedCreate)
            };
            await setDoc(ref, serializedCreate);
            return true;
          },
          onSuccess: () => {
            caseCloudMetaMap.set(docId, nextMeta);
            caseCreatorMap.set(docId, effectiveCreator);
            cloudMasterCaseMap.set(docId, effectiveCase);
            cloudCaseFingerprints.set(docId, effectiveFp);
            syncedCaseItems.set(docId, effectiveCase);
          }
        });

        enqueueChildSyncOpsForCase(ops, normalized, resolvedBudgetCode);
      }

      if (ops.length > 0) {
        const localSnap = getLocalSnapshot();
        const mergedPreviewMap = new Map(
          getStitchedCloudCases().map((c) => [sanitizeDocId(c.id), c])
        );
        approvedCases.forEach((c) => mergedPreviewMap.set(sanitizeDocId(c.id), { ...c, id: sanitizeDocId(c.id) }));
        enqueueDashboardAndBudgetRollupOps(
          ops,
          Array.from(mergedPreviewMap.values()),
          localSnap.budgets,
          new Set()
        );
      }

      try {
        const result = await commitWriteOpsWithIsolation(ops);
        const idsToClear = [
          ...discardedCaseIds.map((id) => sanitizeDocId(id)),
          ...Array.from(syncedCaseItems.keys())
        ];
        if (idsToClear.length > 0) {
          clearPendingDirtyCaseIds(idsToClear);
        }

        if (syncedCaseItems.size > 0) {
          const baseCases = getLocalSnapshot().cases;
          const mergedMap = new Map<string, ProcurementCase>(
            baseCases.map((c) => [sanitizeDocId(c.id), c])
          );
          syncedCaseItems.forEach((caseItem, docId) => {
            mergedMap.set(docId, caseItem);
          });
          const mergedList = Array.from(mergedMap.values());
          callbacks.onCasesSnapshot(mergedList);
          emitDiagnostics({
            status: result.failedOps.length === 0 && skippedApproved.length === 0 ? 'synced' : 'error',
            cloudCasesCount: mergedList.length,
            lastSuccessAt:
              result.failedOps.length === 0 && skippedApproved.length === 0
                ? new Date().toISOString()
                : diagnostics.lastSuccessAt,
            lastError:
              result.failedOps.length === 0 && skippedApproved.length === 0 ? '' : diagnostics.lastError
          });
        } else if (result.failedOps.length === 0 && skippedApproved.length === 0) {
          emitDiagnostics({
            status: 'synced',
            lastSuccessAt: new Date().toISOString(),
            lastError: '',
            lastErrorOperation: undefined,
            lastErrorPath: undefined
          });
        }

        if (result.failedOps.length > 0) {
          const err = result.failedOps[0].error;
          return {
            uploadedCases: syncedCaseItems.size,
            failedCases: result.failedOps.length + skippedApproved.length,
            error: err instanceof Error ? err.message : String(err)
          };
        }
        if (skippedApproved.length > 0) {
          const first = skippedApproved[0];
          const skipMsg =
            skippedApproved.length === 1
              ? `${first.label}：${first.reason}`
              : `共 ${skippedApproved.length} 件採購案因權限不足無法寫入雲端（例如 ${first.label}：${first.reason}）`;
          emitDiagnostics({
            status: 'error',
            lastError: `Missing or insufficient permissions. ${skipMsg}`,
            lastErrorOperation: OperationType.WRITE,
            lastErrorPath: first.path
          });
          callbacks.onSyncError(`權限不足無法寫入雲端：${skipMsg}`, false);
          return {
            uploadedCases: syncedCaseItems.size,
            failedCases: skippedApproved.length,
            error: skipMsg
          };
        }
        return { uploadedCases: syncedCaseItems.size, failedCases: 0 };
      } finally {
        trackedIds.forEach((id) => inFlightDirtyCaseIds.delete(id));
      }
    },
    updatePresence: async (activity: WorkspacePresenceActivity) => {
      await writePresenceInternal(activity);
    },
    getCloudCaseCount: () => cloudMasterCaseMap.size,
    dispose: () => {
      disposed = true;
      deferredPushSnapshot = null;
      if (stitchEmitTimer) {
        clearTimeout(stitchEmitTimer);
        stitchEmitTimer = null;
      }
      if (presenceTimer) {
        clearInterval(presenceTimer);
        presenceTimer = null;
      }
      if (presencePruneTimer) {
        clearInterval(presencePruneTimer);
        presencePruneTimer = null;
      }
      if (auth.currentUser && auth.currentUser.uid === user.uid) {
        void deleteDoc(myPresenceRef).catch(() => {});
      }
      unsubs.forEach((fn) => fn());
      unsubs = [];
    }
  };
}

/** 新增或更新團隊成員權限（寫入 Permission_Management 並同步相容舊版 members） */
export async function upsertTeamMember(
  input: {
    email: string;
    displayName: string;
    title?: string;
    role: TeamRole;
    status?: 'active' | 'disabled';
    permissions?: RolePermissions;
  },
  operatorEmail: string
): Promise<WorkspaceMember> {
  const normalizedEmail = normalizeEmail(input.email);
  const memberId = emailToMemberDocId(normalizedEmail);
  const memberRef = doc(db, 'workspaces', TEAM_WORKSPACE_ID, TEAM_COLLECTIONS.MEMBERS, memberId);
  const legacyMemberRef = doc(
    db,
    'workspaces',
    TEAM_WORKSPACE_ID,
    LEGACY_TEAM_COLLECTIONS.MEMBERS,
    memberId
  );
  const path = `workspaces/${TEAM_WORKSPACE_ID}/${TEAM_COLLECTIONS.MEMBERS}/${memberId}`;

  try {
    let existingSnap = await getDoc(memberRef);
    if (!existingSnap.exists()) {
      const legacySnap = await getDoc(legacyMemberRef);
      if (legacySnap.exists()) existingSnap = legacySnap;
    }
    const nowIso = new Date().toISOString();
    const existingData = existingSnap.exists() ? existingSnap.data() : null;

    const member: WorkspaceMember = {
      id: memberId,
      workspaceId: TEAM_WORKSPACE_ID,
      email: normalizedEmail,
      displayName: input.displayName.trim() || normalizedEmail.split('@')[0] || '採購同仁',
      title: input.title?.trim() || undefined,
      role: input.role,
      status: input.status || 'active',
      permissions: input.permissions || cloneRolePermissions(input.role),
      addedByEmail: normalizeEmail(operatorEmail) || BOOTSTRAP_ADMIN_EMAIL,
      createdAt:
        typeof existingData?.createdAt === 'string' ? existingData.createdAt : nowIso,
      updatedAt: nowIso
    };

    const writeMemberDoc = async (ref: DocumentReference<DocumentData, DocumentData>) => {
      const snap = await getDoc(ref);
      const data = snap.exists() ? snap.data() : null;
      const serialized = serializeTeamMemberForFirestore(member, data?.serverCreatedAt);
      if (snap.exists() && data) {
        const updatePayload: Record<string, unknown> = {
          displayName: serialized.displayName,
          role: serialized.role,
          status: serialized.status,
          permissions: serialized.permissions,
          createdAt: serialized.createdAt,
          updatedAt: serialized.updatedAt,
          serverUpdatedAt: serverTimestamp()
        };
        if (serialized.title) {
          updatePayload.title = serialized.title;
        } else if ('title' in data) {
          updatePayload.title = deleteField();
        }
        if (serialized.addedByEmail) {
          updatePayload.addedByEmail = serialized.addedByEmail;
        } else if ('addedByEmail' in data) {
          updatePayload.addedByEmail = deleteField();
        }
        if (data.id !== memberId) updatePayload.id = memberId;
        if (data.workspaceId !== TEAM_WORKSPACE_ID) {
          updatePayload.workspaceId = TEAM_WORKSPACE_ID;
        }
        if (typeof data.email !== 'string' || data.email.toLowerCase() !== normalizedEmail) {
          updatePayload.email = normalizedEmail;
        }
        if (!isFirestoreTimestamp(data.serverCreatedAt)) {
          updatePayload.serverCreatedAt = serverTimestamp();
        }
        try {
          await updateDoc(ref, updatePayload);
        } catch (updateErr) {
          if (!isPermissionDeniedError(updateErr)) throw updateErr;
          await setDoc(ref, serializeTeamMemberForFirestore(member));
        }
      } else {
        await setDoc(ref, serializeTeamMemberForFirestore(member));
      }
    };

    await writeMemberDoc(memberRef);
    await writeMemberDoc(legacyMemberRef).catch(() => {});
    return member;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

/** 移除團隊成員授權（保護主管理員帳號不可刪除） */
export async function removeTeamMember(memberId: string): Promise<void> {
  const cleanId = sanitizeDocId(memberId);
  if (cleanId === emailToMemberDocId(BOOTSTRAP_ADMIN_EMAIL)) {
    throw new Error('不可移除主系統管理員帳號。');
  }
  const memberRef = doc(db, 'workspaces', TEAM_WORKSPACE_ID, TEAM_COLLECTIONS.MEMBERS, cleanId);
  const legacyMemberRef = doc(
    db,
    'workspaces',
    TEAM_WORKSPACE_ID,
    LEGACY_TEAM_COLLECTIONS.MEMBERS,
    cleanId
  );
  const path = `workspaces/${TEAM_WORKSPACE_ID}/${TEAM_COLLECTIONS.MEMBERS}/${cleanId}`;
  try {
    await deleteDoc(memberRef);
    await deleteDoc(legacyMemberRef).catch(() => {});
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

/** 即時從雲端讀取團隊共用 Google Drive 主目錄設定（優先 Workspace_Meta，向下相容 meta） */
export async function fetchSharedTeamDriveMeta(): Promise<TeamWorkspaceDriveConfig | null> {
  const metaRef = doc(db, 'workspaces', TEAM_WORKSPACE_ID, TEAM_COLLECTIONS.META, 'workspace');
  const legacyMetaRef = doc(
    db,
    'workspaces',
    TEAM_WORKSPACE_ID,
    LEGACY_TEAM_COLLECTIONS.META,
    'workspace'
  );
  try {
    let snap;
    try {
      snap = await getDocFromServer(metaRef);
    } catch {
      snap = await getDoc(metaRef);
    }
    if (!snap.exists()) {
      try {
        snap = await getDocFromServer(legacyMetaRef);
      } catch {
        snap = await getDoc(legacyMetaRef);
      }
    }
    if (!snap.exists()) return null;
    const data = snap.data() as Record<string, unknown>;
    const rootId =
      typeof data.sharedDriveRootFolderId === 'string' ? data.sharedDriveRootFolderId.trim() : '';
    if (!rootId) return null;
    const rootUrl =
      typeof data.sharedDriveRootFolderUrl === 'string' && data.sharedDriveRootFolderUrl.trim()
        ? data.sharedDriveRootFolderUrl.trim()
        : `https://drive.google.com/drive/folders/${rootId}`;
    const ownerEmail =
      typeof data.sharedDriveOwnerEmail === 'string' && data.sharedDriveOwnerEmail.trim()
        ? normalizeEmail(data.sharedDriveOwnerEmail)
        : BOOTSTRAP_ADMIN_EMAIL;
    const sharedYearFolderIds = sanitizeSharedYearFolderIds(data.sharedYearFolderIds);
    return {
      sharedDriveRootFolderId: rootId,
      sharedDriveRootFolderUrl: rootUrl,
      sharedDriveOwnerEmail: ownerEmail,
      sharedYearFolderIds
    };
  } catch (err) {
    console.warn('讀取團隊共用 Drive 主目錄設定失敗:', err);
    return null;
  }
}

/** 儲存團隊共用 Google Drive 主目錄（統一集中至管理員硬碟）與年度唯一資料夾對照表 */
export async function saveSharedTeamDriveMeta(
  config: TeamWorkspaceDriveConfig
): Promise<void> {
  const metaRef = doc(db, 'workspaces', TEAM_WORKSPACE_ID, TEAM_COLLECTIONS.META, 'workspace');
  const path = `workspaces/${TEAM_WORKSPACE_ID}/${TEAM_COLLECTIONS.META}/workspace`;
  try {
    const snap = await getDoc(metaRef);
    const existingData = snap.exists() ? (snap.data() as Record<string, unknown>) : null;
    const mergedYearFolders = config.sharedYearFolderIds
      ? sanitizeSharedYearFolderIds({
          ...sanitizeSharedYearFolderIds(existingData?.sharedYearFolderIds),
          ...config.sharedYearFolderIds
        })
      : sanitizeSharedYearFolderIds(existingData?.sharedYearFolderIds);

    const payload = stripUndefinedDeep({
      sharedDriveRootFolderId: clampString(config.sharedDriveRootFolderId, 200),
      sharedDriveRootFolderUrl: clampString(config.sharedDriveRootFolderUrl, 1000),
      sharedDriveOwnerEmail: clampString(normalizeEmail(config.sharedDriveOwnerEmail), 200),
      ...(Object.keys(mergedYearFolders).length > 0
        ? { sharedYearFolderIds: mergedYearFolders }
        : {}),
      serverUpdatedAt: serverTimestamp()
    });
    if (snap.exists() && existingData) {
      const updatePayload = stripUndefinedDeep({
        ...payload,
        ...(existingData.workspaceId === TEAM_WORKSPACE_ID ? {} : { workspaceId: TEAM_WORKSPACE_ID }),
        ...(existingData.initialized === true || existingData.initialized === false
          ? {}
          : { initialized: true }),
        schemaVersion: 2,
        ...(isFirestoreTimestamp(existingData.serverCreatedAt)
          ? {}
          : { serverCreatedAt: serverTimestamp() })
      });
      await updateDoc(metaRef, updatePayload);
    } else {
      await setDoc(
        metaRef,
        stripUndefinedDeep({
          workspaceId: TEAM_WORKSPACE_ID,
          initialized: true,
          schemaVersion: 2,
          ...payload,
          serverCreatedAt: serverTimestamp()
        })
      );
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

/** 記錄或補登單一民國年度之唯一標準 Drive 資料夾 ID，避免團隊成員在不同裝置各自重複建立年度資料夾 */
export async function saveSharedYearFolderMapping(
  yearLabel: string,
  yearFolderId: string
): Promise<void> {
  const cleanYear = String(yearLabel || '').trim();
  const cleanFolderId = clampString(String(yearFolderId || '').trim(), 200);
  if (!/^\d{2,4}$/.test(cleanYear) || !cleanFolderId) return;
  const metaRef = doc(db, 'workspaces', TEAM_WORKSPACE_ID, TEAM_COLLECTIONS.META, 'workspace');
  try {
    const snap = await getDocServerFirst(metaRef);
    if (!snap.exists()) return;
    const existingData = snap.data() as Record<string, unknown>;
    const currentMap = sanitizeSharedYearFolderIds(existingData.sharedYearFolderIds);
    if (currentMap[cleanYear] === cleanFolderId) return;
    const nextMap = sanitizeSharedYearFolderIds({
      ...currentMap,
      [cleanYear]: cleanFolderId
    });
    await updateDoc(metaRef, {
      sharedYearFolderIds: nextMap,
      serverUpdatedAt: serverTimestamp()
    });
  } catch (err) {
    console.warn('更新共用年度資料夾對照表失敗（非致命）:', err);
  }
}

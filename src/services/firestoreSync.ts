/**
 * @file src/services/firestoreSync.ts
 * @description Cloud Firestore 團隊共用工作區暨 RBAC 跨裝置即時自動同步引擎。
 * 路徑結構（/workspaces/tfd_telecom_main/...）：
 * - meta/workspace（工作區初始化狀態、Google Sheet 連結與同步時間）
 * - members/{memberId}（團隊授權成員、角色預設與細部權限設定）
 * - cases/{caseId}（採購案件主檔暨 22 節點、承辦人歸屬與分期明細）
 * - budgets/{budgetId}（年度預算科目）
 * - caseHistory/{historyId}（刪除與異動稽核歷程）
 */
import { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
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
  ProcurementCase
} from '../types/procurement';
import {
  clearPendingDirtyCaseIds,
  loadPendingDirtyCaseIds,
  RepositorySnapshot
} from './repository/DataRepository';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  canUserEditBilling,
  canUserEditCase,
  cloneRolePermissions,
  createBootstrapAdminMember,
  emailToMemberDocId,
  normalizeEmail,
  resolveWorkspaceAccess,
  RolePermissions,
  TEAM_WORKSPACE_ID,
  TeamRole,
  WorkspaceAccessState,
  WorkspaceMember
} from './permissions';
import { getInitialProcurementCases } from './procurementDefaults';
import { getInitialBudgetItems } from './budgetDefaults';
import firebaseConfig from '../../firebase-applet-config.json';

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

export function getQuotaUpgradeUrl(): string {
  return `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${firebaseConfig.firestoreDatabaseId}/data?openUpgradeDialog=true`;
}

export function sanitizeDocId(id: string): string {
  const cleaned = String(id || 'doc')
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .slice(0, 128);
  return cleaned || 'doc';
}

function clampString(value: unknown, maxLen: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  return value.slice(0, maxLen);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isFirestoreTimestamp(value: unknown): boolean {
  return Boolean(
    value &&
      typeof value === 'object' &&
      (typeof (value as { toMillis?: unknown }).toMillis === 'function' ||
        typeof (value as { seconds?: unknown }).seconds === 'number')
  );
}

export function parseTimestampMs(iso?: string): number {
  if (!iso || typeof iso !== 'string') return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function stripUndefinedDeep<T>(value: T): T {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return undefined as unknown as T;
  }
  if (Array.isArray(value)) {
    return value
      .filter(
        (item) =>
          item !== undefined &&
          item !== null &&
          !(typeof item === 'number' && !Number.isFinite(item))
      )
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined && v !== null && !(typeof v === 'number' && !Number.isFinite(v))) {
        const cleaned = stripUndefinedDeep(v);
        if (cleaned !== undefined && cleaned !== null) {
          out[k] = cleaned;
        }
      }
    }
    return out as T;
  }
  return value;
}

function serializeTeamMemberForFirestore(
  member: WorkspaceMember,
  existingServerCreatedAt?: unknown
): Record<string, unknown> {
  const email = normalizeEmail(member.email);
  const docId = emailToMemberDocId(email);
  const validRoles: TeamRole[] = ['admin', 'handler', 'accountant', 'viewer'];
  const role: TeamRole = validRoles.includes(member.role) ? member.role : 'handler';
  const preset = cloneRolePermissions(role);

  const permissions: RolePermissions = {
    canCreateCase: Boolean(member.permissions?.canCreateCase ?? preset.canCreateCase),
    canEditOwnCases: Boolean(member.permissions?.canEditOwnCases ?? preset.canEditOwnCases),
    canEditAllCases: Boolean(member.permissions?.canEditAllCases ?? preset.canEditAllCases),
    canDeleteCase: Boolean(member.permissions?.canDeleteCase ?? preset.canDeleteCase),
    canManageBudgets: Boolean(member.permissions?.canManageBudgets ?? preset.canManageBudgets),
    canManageBilling: Boolean(member.permissions?.canManageBilling ?? preset.canManageBilling),
    canExportWorkspace: Boolean(member.permissions?.canExportWorkspace ?? preset.canExportWorkspace),
    canManagePermissions: role === 'admin'
  };

  const raw: Record<string, unknown> = {
    id: docId,
    workspaceId: TEAM_WORKSPACE_ID,
    email: clampString(email, 200),
    displayName: clampString(member.displayName, 120) || email.split('@')[0] || '採購同仁',
    title: member.title ? clampString(member.title, 120) : undefined,
    role,
    status: member.status === 'disabled' ? 'disabled' : 'active',
    permissions,
    addedByEmail: member.addedByEmail ? clampString(normalizeEmail(member.addedByEmail), 200) : undefined,
    createdAt: clampString(member.createdAt, 60).trim() || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    serverCreatedAt: isFirestoreTimestamp(existingServerCreatedAt)
      ? existingServerCreatedAt
      : serverTimestamp(),
    serverUpdatedAt: serverTimestamp()
  };

  return stripUndefinedDeep(raw);
}

export function isPermissionDeniedError(err: unknown): boolean {
  const code = String((err as { code?: unknown })?.code || '').toLowerCase();
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    code === 'permission-denied' ||
    msg.includes('permission-denied') ||
    msg.includes('missing or insufficient permissions')
  );
}

export function serializeTeamCaseForFirestore(
  c: ProcurementCase,
  fallbackUser: User,
  existingServerCreatedAt?: unknown,
  existingCreator?: {
    createdByUid?: string;
    createdByEmail?: string;
    assignedToEmail?: string;
  }
): Record<string, unknown> {
  const docId = sanitizeDocId(c.id);
  const validCategories = ['勞務', '財物', '工程'];
  const validStages = [
    'stage_1_prep',
    'stage_2_tender',
    'stage_3_award',
    'stage_4_execution',
    'stage_5_acceptance'
  ];
  const validFreq = ['once', 'monthly', 'quarterly', 'semiannual', 'milestone'];

  const fallbackEmail = normalizeEmail(fallbackUser.email) || BOOTSTRAP_ADMIN_EMAIL;
  const existingUid =
    typeof existingCreator?.createdByUid === 'string' && existingCreator.createdByUid.trim()
      ? existingCreator.createdByUid.trim()
      : undefined;
  const existingEmail =
    typeof existingCreator?.createdByEmail === 'string' && existingCreator.createdByEmail.trim()
      ? existingCreator.createdByEmail.trim()
      : undefined;
  const createdByUid =
    clampString(existingUid || c.createdByUid || fallbackUser.uid, 128).trim() ||
    clampString(fallbackUser.uid, 128);
  const createdByEmail =
    clampString(
      existingEmail || normalizeEmail(c.createdByEmail) || fallbackEmail,
      200
    ).trim() || fallbackEmail;
  const createdByName = c.createdByName ? clampString(c.createdByName, 120).trim() : undefined;
  const normalizedAssignedEmail = c.assignedToEmail
    ? clampString(normalizeEmail(c.assignedToEmail), 200)
    : undefined;
  const preservedAssignedEmail =
    normalizedAssignedEmail &&
    existingCreator?.assignedToEmail &&
    normalizeEmail(existingCreator.assignedToEmail) === normalizedAssignedEmail
      ? clampString(existingCreator.assignedToEmail, 200)
      : normalizedAssignedEmail;

  const raw: Record<string, unknown> = {
    id: docId,
    workspaceId: TEAM_WORKSPACE_ID,
    caseNumber: clampString(c.caseNumber, 100).trim() || docId.slice(0, 100),
    caseName: clampString(c.caseName, 300).trim() || '未命名採購案',
    category: validCategories.includes(c.category) ? c.category : '勞務',
    fiscalYear:
      typeof c.fiscalYear === 'number' && Number.isFinite(c.fiscalYear)
        ? Math.round(c.fiscalYear)
        : undefined,
    budgetItemId: c.budgetItemId ? clampString(c.budgetItemId, 128) : undefined,
    budgetAmount:
      typeof c.budgetAmount === 'number' && Number.isFinite(c.budgetAmount)
        ? Math.max(0, c.budgetAmount)
        : 0,
    awardAmount:
      typeof c.awardAmount === 'number' && Number.isFinite(c.awardAmount)
        ? c.awardAmount
        : undefined,
    tenderMethod: clampString(c.tenderMethod, 200).trim() || '公開招標',
    awardMethod: clampString(c.awardMethod, 200).trim() || '最低標',
    noReservePrice: typeof c.noReservePrice === 'boolean' ? c.noReservePrice : undefined,
    hasPreInspection: typeof c.hasPreInspection === 'boolean' ? c.hasPreInspection : undefined,
    legalBasisArticle: c.legalBasisArticle
      ? clampString(c.legalBasisArticle, 500)
      : undefined,
    contractorName: c.contractorName ? clampString(c.contractorName, 200) : undefined,
    contractorContact: c.contractorContact ? clampString(c.contractorContact, 200) : undefined,
    contractorEmail: c.contractorEmail ? clampString(c.contractorEmail, 200) : undefined,
    contractStartDate: c.contractStartDate ? clampString(c.contractStartDate, 40) : undefined,
    contractEndDate: c.contractEndDate ? clampString(c.contractEndDate, 40) : undefined,
    paymentFrequency:
      c.paymentFrequency && validFreq.includes(c.paymentFrequency)
        ? c.paymentFrequency
        : undefined,
    installments: Array.isArray(c.installments)
      ? c.installments.filter(isPlainObject).slice(0, 120)
      : undefined,
    driveRootFolderId: c.driveRootFolderId ? clampString(c.driveRootFolderId, 200) : undefined,
    driveRootFolderUrl: c.driveRootFolderUrl
      ? clampString(c.driveRootFolderUrl, 1000)
      : undefined,
    spreadsheetId: c.spreadsheetId ? clampString(c.spreadsheetId, 200) : undefined,
    spreadsheetUrl: c.spreadsheetUrl ? clampString(c.spreadsheetUrl, 1000) : undefined,
    currentStageId: validStages.includes(c.currentStageId) ? c.currentStageId : 'stage_1_prep',
    currentStageName: clampString(c.currentStageName, 100).trim() || '1. 準備/需求階段',
    nextDeadlineNode: c.nextDeadlineNode ? clampString(c.nextDeadlineNode, 200) : undefined,
    nextDeadlineDate: c.nextDeadlineDate ? clampString(c.nextDeadlineDate, 40) : undefined,
    daysRemaining:
      typeof c.daysRemaining === 'number' && Number.isFinite(c.daysRemaining)
        ? c.daysRemaining
        : undefined,
    progressPercentage:
      typeof c.progressPercentage === 'number' && Number.isFinite(c.progressPercentage)
        ? Math.min(100, Math.max(0, c.progressPercentage))
        : 0,
    nodes: Array.isArray(c.nodes) ? c.nodes.filter(isPlainObject).slice(0, 30) : [],
    createdAt: clampString(c.createdAt, 60).trim() || new Date().toISOString().slice(0, 10),
    updatedAt: clampString(c.updatedAt, 60).trim() || new Date().toISOString(),
    tags: Array.isArray(c.tags)
      ? c.tags.filter((t) => typeof t === 'string').slice(0, 20)
      : undefined,
    memo: c.memo ? clampString(c.memo, 4000) : undefined,
    hasFollowOnExpansion:
      typeof c.hasFollowOnExpansion === 'boolean'
        ? c.hasFollowOnExpansion
        : typeof c.followOnExpansion?.enabled === 'boolean'
          ? c.followOnExpansion.enabled
          : undefined,
    followOnExpansion: c.followOnExpansion
      ? {
          enabled: Boolean(c.followOnExpansion.enabled),
          status: ['planned', 'in_progress', 'completed', 'waived'].includes(
            c.followOnExpansion.status
          )
            ? c.followOnExpansion.status
            : 'planned',
          expansionNumber: c.followOnExpansion.expansionNumber
            ? clampString(c.followOnExpansion.expansionNumber, 120)
            : undefined,
          statutoryBasis:
            clampString(c.followOnExpansion.statutoryBasis, 300) ||
            '政府採購法第22條第1項第7款',
          maxExpansionAmount:
            typeof c.followOnExpansion.maxExpansionAmount === 'number' &&
            Number.isFinite(c.followOnExpansion.maxExpansionAmount)
              ? Math.max(0, c.followOnExpansion.maxExpansionAmount)
              : undefined,
          expansionAmount:
            typeof c.followOnExpansion.expansionAmount === 'number' &&
            Number.isFinite(c.followOnExpansion.expansionAmount)
              ? Math.max(0, c.followOnExpansion.expansionAmount)
              : undefined,
          expansionPeriodStart: c.followOnExpansion.expansionPeriodStart
            ? clampString(c.followOnExpansion.expansionPeriodStart, 40)
            : undefined,
          expansionPeriodEnd: c.followOnExpansion.expansionPeriodEnd
            ? clampString(c.followOnExpansion.expansionPeriodEnd, 40)
            : undefined,
          notes: c.followOnExpansion.notes
            ? clampString(c.followOnExpansion.notes, 2000)
            : undefined,
          milestones: Array.isArray(c.followOnExpansion.milestones)
            ? c.followOnExpansion.milestones.slice(0, 20).map((m, idx) => ({
                id: clampString(m.id, 60) || `fe-${idx + 1}`,
                code: clampString(m.code, 20) || `FE-${idx + 1}`,
                name: clampString(m.name, 120) || '擴充節點',
                description: m.description ? clampString(m.description, 400) : undefined,
                isEnabled: typeof m.isEnabled === 'boolean' ? m.isEnabled : undefined,
                status: m.status ? clampString(m.status, 30) : undefined,
                targetDate: clampString(m.targetDate, 40),
                actualDate: m.actualDate ? clampString(m.actualDate, 40) : undefined,
                notes: m.notes ? clampString(m.notes, 400) : undefined
              }))
            : []
        }
      : undefined,
    isCarryover: typeof c.isCarryover === 'boolean' ? c.isCarryover : undefined,
    sourceFiscalYear:
      typeof c.sourceFiscalYear === 'number' && Number.isFinite(c.sourceFiscalYear)
        ? Math.round(c.sourceFiscalYear)
        : undefined,
    parentCaseId: c.parentCaseId ? clampString(c.parentCaseId, 128) : undefined,
    parentCaseNumber: c.parentCaseNumber ? clampString(c.parentCaseNumber, 100) : undefined,
    createdByUid,
    createdByEmail,
    createdByName: createdByName ? clampString(createdByName, 120) : undefined,
    assignedToEmail: preservedAssignedEmail || undefined,
    assignedToName: c.assignedToName ? clampString(c.assignedToName, 120) : undefined,
    serverCreatedAt: isFirestoreTimestamp(existingServerCreatedAt)
      ? existingServerCreatedAt
      : serverTimestamp(),
    serverUpdatedAt: serverTimestamp()
  };

  return stripUndefinedDeep(raw);
}

function serializeTeamBudgetForFirestore(
  b: BudgetItem,
  existingServerCreatedAt?: unknown
): Record<string, unknown> {
  const docId = sanitizeDocId(b.id);
  const rawYear = Number(b.fiscalYear) || 116;
  const fiscalYear = Math.min(250, Math.max(90, Math.round(rawYear)));

  const raw: Record<string, unknown> = {
    id: docId,
    workspaceId: TEAM_WORKSPACE_ID,
    fiscalYear,
    budgetCode: clampString(b.budgetCode, 100) || docId,
    subjectName: clampString(b.subjectName, 300) || '未命名預算項目',
    accountType: b.accountType === '資本門' ? '資本門' : '經常門',
    budgetSource: clampString(b.budgetSource, 500) || clampString(b.subjectName, 300) || '未分類科目',
    planPrefix: b.planPrefix ? clampString(b.planPrefix, 200) : undefined,
    branchPlan: b.branchPlan ? clampString(b.branchPlan, 200) : undefined,
    primaryCategory: b.primaryCategory ? clampString(b.primaryCategory, 200) : undefined,
    secondaryCategory: b.secondaryCategory ? clampString(b.secondaryCategory, 200) : undefined,
    unit: b.unit ? clampString(b.unit, 60) : undefined,
    quantity:
      typeof b.quantity === 'number' && Number.isFinite(b.quantity) ? b.quantity : undefined,
    unitPrice:
      typeof b.unitPrice === 'number' && Number.isFinite(b.unitPrice) ? b.unitPrice : undefined,
    approvedAmount:
      typeof b.approvedAmount === 'number' && Number.isFinite(b.approvedAmount)
        ? Math.max(0, b.approvedAmount)
        : 0,
    adjustedAmount:
      typeof b.adjustedAmount === 'number' && Number.isFinite(b.adjustedAmount)
        ? b.adjustedAmount
        : 0,
    lastYearApproved:
      typeof b.lastYearApproved === 'number' && Number.isFinite(b.lastYearApproved)
        ? b.lastYearApproved
        : undefined,
    lastYearExecuted:
      typeof b.lastYearExecuted === 'number' && Number.isFinite(b.lastYearExecuted)
        ? b.lastYearExecuted
        : undefined,
    targetUtilizationRate:
      typeof b.targetUtilizationRate === 'number' && Number.isFinite(b.targetUtilizationRate)
        ? Math.min(100, Math.max(0, b.targetUtilizationRate))
        : 95,
    isRecurring: Boolean(b.isRecurring),
    notes: b.notes ? clampString(b.notes, 2000) : undefined,
    updatedAt: clampString(b.updatedAt, 60).trim() || new Date().toISOString(),
    serverCreatedAt: isFirestoreTimestamp(existingServerCreatedAt)
      ? existingServerCreatedAt
      : serverTimestamp(),
    serverUpdatedAt: serverTimestamp()
  };

  return stripUndefinedDeep(raw);
}

function serializeTeamHistoryForFirestore(h: CaseHistoryEntry): Record<string, unknown> {
  const docId = sanitizeDocId(h.id);
  const validActions = ['deleted', 'created', 'updated'];
  const raw: Record<string, unknown> = {
    id: docId,
    workspaceId: TEAM_WORKSPACE_ID,
    timestamp: clampString(h.timestamp, 60) || new Date().toISOString(),
    rocDateTime: clampString(h.rocDateTime, 60) || new Date().toLocaleString('zh-TW'),
    action: validActions.includes(h.action) ? h.action : 'deleted',
    fiscalYear: Math.round(Number(h.fiscalYear) || 116),
    budgetCode: clampString(h.budgetCode, 100) || '未綁定',
    caseNumber: clampString(h.caseNumber, 100) || '-',
    caseName: clampString(h.caseName, 300) || '-',
    category: clampString(h.category, 40) || '勞務',
    budgetAmount:
      typeof h.budgetAmount === 'number' && Number.isFinite(h.budgetAmount)
        ? h.budgetAmount
        : 0,
    awardAmount:
      typeof h.awardAmount === 'number' && Number.isFinite(h.awardAmount)
        ? h.awardAmount
        : undefined,
    reimbursedAmount:
      typeof h.reimbursedAmount === 'number' && Number.isFinite(h.reimbursedAmount)
        ? h.reimbursedAmount
        : 0,
    lastStageName: clampString(h.lastStageName, 100) || '-',
    contractorName: h.contractorName ? clampString(h.contractorName, 200) : undefined,
    driveCleanupStatus: clampString(h.driveCleanupStatus, 300) || '-',
    operatorEmail: h.operatorEmail ? clampString(h.operatorEmail, 200) : undefined,
    note: h.note ? clampString(h.note, 1000) : undefined,
    serverCreatedAt: serverTimestamp()
  };

  return stripUndefinedDeep(raw);
}

function stripFirestoreSystemFields<T extends Record<string, any>>(
  data: T
): Omit<T, 'ownerUid' | 'workspaceId' | 'serverCreatedAt' | 'serverUpdatedAt'> {
  const {
    ownerUid: _o,
    workspaceId: _w,
    serverCreatedAt: _c,
    serverUpdatedAt: _u,
    ...rest
  } = data;
  return rest;
}

/** 計算不包含動態時間戳記之業務指紋，避免遠端快照重算後產生無意義回寫迴圈 */
export function computeCaseFingerprint(c: ProcurementCase): string {
  const clone = { ...c };
  delete (clone as any).updatedAt;
  delete (clone as any).daysRemaining;
  delete (clone as any).ownerUid;
  delete (clone as any).workspaceId;
  delete (clone as any).serverCreatedAt;
  delete (clone as any).serverUpdatedAt;
  return JSON.stringify(stripUndefinedDeep(clone));
}

export function computeBudgetFingerprint(b: BudgetItem): string {
  const clone = { ...b };
  delete (clone as any).updatedAt;
  delete (clone as any).ownerUid;
  delete (clone as any).workspaceId;
  delete (clone as any).serverCreatedAt;
  delete (clone as any).serverUpdatedAt;
  return JSON.stringify(stripUndefinedDeep(clone));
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

export interface FirestoreWorkspaceSyncSession {
  pushDiff: (snapshot: RepositorySnapshot) => Promise<{
    uploadedCases: number;
    uploadedBudgets: number;
    error?: string;
    isPermissionBlocked?: boolean;
  }>;
  forceSyncNow: (snapshot: RepositorySnapshot) => Promise<{
    uploadedCases: number;
    uploadedBudgets: number;
    cloudCases: number;
    cloudBudgets: number;
    error?: string;
  }>;
  discardLocalAndPullFromCloud: () => Promise<{
    cloudCases: number;
    cloudBudgets: number;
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
  dispose: () => void;
}

export interface TeamWorkspaceDriveConfig {
  sharedDriveRootFolderId: string;
  sharedDriveRootFolderUrl: string;
  sharedDriveOwnerEmail: string;
}

export interface WorkspaceMetaPayload {
  sheetUrl: string;
  lastDriveSyncAt: string;
  sharedDriveRootFolderId?: string;
  sharedDriveRootFolderUrl?: string;
  sharedDriveOwnerEmail?: string;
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
    cachedStarterCaseIds = new Set(getInitialProcurementCases().map((c) => sanitizeDocId(c.id)));
  }
  return cachedStarterCaseIds;
}

export function getStarterBudgetIdSet(): Set<string> {
  if (!cachedStarterBudgetIds) {
    cachedStarterBudgetIds = new Set(getInitialBudgetItems().map((b) => sanitizeDocId(b.id)));
  }
  return cachedStarterBudgetIds;
}

/**
 * 連線至既有團隊工作區時，比對雲端與本機／舊版個人空間資料：
 * 保留雲端既有清單為準，但若本機或舊空間含有「使用者自建的非範本採購案／預算（且不在已刪除歷程中）」，
 * 則自動向上合併至 Firestore，避免切換裝置或發布版 PWA 時遺失自建案件。
 */
export function reconcileWorkspaceSnapshots(params: {
  cloudCases: ProcurementCase[];
  cloudBudgets: BudgetItem[];
  cloudHistory: CaseHistoryEntry[];
  localSnapshot: RepositorySnapshot;
  legacySnapshot?: RepositorySnapshot | null;
  canCreateCase: boolean;
  canManageBudgets: boolean;
  pendingDirtyCaseIds?: Set<string>;
  accessState?: WorkspaceAccessState;
  starterCaseIds?: Set<string>;
  starterBudgetIds?: Set<string>;
}): {
  mergedCases: ProcurementCase[];
  mergedBudgets: BudgetItem[];
  casesToUpload: ProcurementCase[];
  budgetsToUpload: BudgetItem[];
} {
  const starterCases = params.starterCaseIds ?? getStarterCaseIdSet();
  const starterBudgets = params.starterBudgetIds ?? getStarterBudgetIdSet();
  const dirtyIds = params.pendingDirtyCaseIds;

  const deletedKeys = new Set(
    params.cloudHistory
      .filter((h) => h.action === 'deleted')
      .map((h) => `${h.caseNumber}::${h.caseName}`)
  );

  const cloudCaseMap = new Map(params.cloudCases.map((c) => [sanitizeDocId(c.id), c]));
  const cloudCaseIdSet = new Set(cloudCaseMap.keys());
  const cloudBudgetIdSet = new Set(params.cloudBudgets.map((b) => sanitizeDocId(b.id)));

  const mergedCaseMap = new Map<string, ProcurementCase>(cloudCaseMap);
  const casesToUpload: ProcurementCase[] = [];
  const queuedUploadIds = new Set<string>();

  // 1. 優先檢查本機尚未同步至雲端的既有案件編修（例如離線/重整前指派承辦人或推進階段），避免登入時被舊雲端版本覆寫
  if (dirtyIds && dirtyIds.size > 0) {
    for (const c of params.localSnapshot.cases || []) {
      const docId = sanitizeDocId(c.id);
      if (!cloudCaseIdSet.has(docId)) continue;
      if (!dirtyIds.has(docId) && !dirtyIds.has(c.id)) continue;

      const cloudTarget = cloudCaseMap.get(docId) || c;
      const canEditDirty = params.accessState
        ? canUserEditCase(params.accessState, cloudTarget) ||
          canUserEditBilling(params.accessState, cloudTarget)
        : params.canCreateCase;
      if (!canEditDirty) continue;

      const normalized: ProcurementCase = { ...c, id: docId };
      if (computeCaseFingerprint(normalized) === computeCaseFingerprint(cloudTarget)) {
        continue;
      }

      casesToUpload.push(normalized);
      queuedUploadIds.add(docId);
      mergedCaseMap.set(docId, normalized);
    }
  }

  // 2. 檢查本機或舊個人空間尚未建立至團隊雲端的新案件
  if (params.canCreateCase) {
    const candidateCases = [
      ...(params.legacySnapshot?.cases || []),
      ...(params.localSnapshot.cases || [])
    ];
    for (const c of candidateCases) {
      const docId = sanitizeDocId(c.id);
      if (cloudCaseIdSet.has(docId) || queuedUploadIds.has(docId)) continue;
      if (deletedKeys.has(`${c.caseNumber}::${c.caseName}`)) continue;
      const isStarter = starterCases.has(docId) || starterCases.has(c.id);
      if (isStarter && params.cloudCases.length > 0) continue;

      cloudCaseIdSet.add(docId);
      queuedUploadIds.add(docId);
      const normalized = { ...c, id: docId };
      casesToUpload.push(normalized);
      mergedCaseMap.set(docId, normalized);
    }
  }

  const mergedCases: ProcurementCase[] = Array.from(mergedCaseMap.values());

  const mergedBudgets: BudgetItem[] = [...params.cloudBudgets];
  const budgetsToUpload: BudgetItem[] = [];

  if (params.canManageBudgets) {
    const candidateBudgets = [
      ...(params.legacySnapshot?.budgets || []),
      ...(params.localSnapshot.budgets || [])
    ];
    for (const b of candidateBudgets) {
      const docId = sanitizeDocId(b.id);
      if (cloudBudgetIdSet.has(docId)) continue;
      const isStarter = starterBudgets.has(docId) || starterBudgets.has(b.id);
      if (isStarter && params.cloudBudgets.length > 0) continue;

      cloudBudgetIdSet.add(docId);
      const normalized = { ...b, id: docId };
      budgetsToUpload.push(normalized);
      mergedBudgets.push(normalized);
    }
  }

  return {
    mergedCases,
    mergedBudgets,
    casesToUpload,
    budgetsToUpload
  };
}

/**
 * 依 updatedAt 最新時間戳記比對兩份採購案／預算資料，確保載入 Drive JSON 或離線備份時不會以舊版資料覆蓋雲端最新進度。
 */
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

async function commitOperationsInChunks(
  operations: Array<(batch: ReturnType<typeof writeBatch>) => void>
) {
  const CHUNK_SIZE = 420;
  for (let i = 0; i < operations.length; i += CHUNK_SIZE) {
    const batch = writeBatch(db);
    operations.slice(i, i + CHUNK_SIZE).forEach((fn) => fn(batch));
    await batch.commit();
  }
}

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

/**
 * 若舊版曾存過個人空間（/users/{uid}），於管理員首次啟用團隊共用工作區時自動匯入，確保資料無縫銜接
 */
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
  } catch {
    return null;
  }
}

/**
 * 登入 Google 後自動啟動團隊共用工作區 + RBAC 雲端雙向同步：
 * 1. 解析目前帳號在 /workspaces/tfd_telecom_main/members/{memberKey} 之角色與細部權限。
 * 2. 管理員首次登入時自動建立團隊工作區基準（優先沿用既有資料並註冊自身為系統管理員）。
 * 3. 已授權同仁／承辦人員登入後自動即時同步全股最新案件與預算，並依角色權限限制異動範圍。
 */
export async function startFirestoreWorkspaceSync(
  user: User,
  getLocalSnapshot: () => RepositorySnapshot,
  callbacks: CloudSyncCallbacks
): Promise<FirestoreWorkspaceSyncSession> {
  const userEmail = normalizeEmail(user.email);
  const memberKey = emailToMemberDocId(userEmail);
  let disposed = false;

  const caseCreatedAtMap = new Map<string, unknown>();
  const caseCreatorMap = new Map<
    string,
    { createdByUid?: string; createdByEmail?: string; assignedToEmail?: string }
  >();
  const budgetCreatedAtMap = new Map<string, unknown>();
  const cloudCaseFingerprints = new Map<string, string>();
  const cloudBudgetFingerprints = new Map<string, string>();
  const cloudHistoryIds = new Set<string>();
  const blockedPermissionOps = new Map<string, string>();
  let lastNotifiedErrorKey = '';
  let lastNotifiedErrorAt = 0;
  let metaCreatedAt: unknown = null;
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
    kind: 'case' | 'budget' | 'history' | 'meta' | 'delete_case' | 'delete_budget';
    id: string;
    path: string;
    opType: OperationType;
    dirtyCaseId?: string;
    committedFp?: string;
    opFingerprint?: string;
    apply: (batch: ReturnType<typeof writeBatch>) => void;
    fallbackRetry?: () => Promise<boolean>;
    onSuccess: () => void;
  }

  const commitWriteOpsWithIsolation = async (
    ops: SyncWriteOp[]
  ): Promise<{
    succeededOps: SyncWriteOp[];
    failedOps: Array<{ op: SyncWriteOp; error: unknown }>;
  }> => {
    if (ops.length === 0) {
      return { succeededOps: [], failedOps: [] };
    }

    try {
      await commitOperationsInChunks(ops.map((o) => o.apply));
      ops.forEach((o) => {
        blockedPermissionOps.delete(o.path);
        o.onSuccess();
      });
      return { succeededOps: ops, failedOps: [] };
    } catch {
      // 若整批原子提交中有單一文件失敗（例如舊版欄位或重複歷程），改採逐筆隔離寫入，避免牽連其他有效案件編修
      const priorityOrder: Record<SyncWriteOp['kind'], number> = {
        case: 0,
        budget: 1,
        delete_case: 2,
        delete_budget: 3,
        history: 4,
        meta: 5
      };
      const prioritized = [...ops].sort(
        (a, b) => priorityOrder[a.kind] - priorityOrder[b.kind]
      );

      const succeededOps: SyncWriteOp[] = [];
      const failedOps: Array<{ op: SyncWriteOp; error: unknown }> = [];

      for (const op of prioritized) {
        if (disposed) break;
        try {
          const singleBatch = writeBatch(db);
          op.apply(singleBatch);
          await singleBatch.commit();
          blockedPermissionOps.delete(op.path);
          op.onSuccess();
          succeededOps.push(op);
        } catch (opErr) {
          if (op.fallbackRetry) {
            try {
              const recovered = await op.fallbackRetry();
              if (recovered) {
                blockedPermissionOps.delete(op.path);
                op.onSuccess();
                succeededOps.push(op);
                continue;
              }
            } catch (retryErr) {
              if (isPermissionDeniedError(retryErr)) {
                blockedPermissionOps.set(
                  op.path,
                  op.opFingerprint || op.committedFp || 'blocked'
                );
              }
              failedOps.push({ op, error: retryErr });
              continue;
            }
          }
          if (isPermissionDeniedError(opErr)) {
            blockedPermissionOps.set(
              op.path,
              op.opFingerprint || op.committedFp || 'blocked'
            );
          }
          failedOps.push({ op, error: opErr });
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

      return { succeededOps, failedOps };
    }
  };

  const wsPrefix = `workspaces/${TEAM_WORKSPACE_ID}`;
  const metaRef = doc(db, 'workspaces', TEAM_WORKSPACE_ID, 'meta', 'workspace');
  const membersCol = collection(db, 'workspaces', TEAM_WORKSPACE_ID, 'members');
  const myMemberRef = doc(db, 'workspaces', TEAM_WORKSPACE_ID, 'members', memberKey);
  const casesCol = collection(db, 'workspaces', TEAM_WORKSPACE_ID, 'cases');
  const budgetsCol = collection(db, 'workspaces', TEAM_WORKSPACE_ID, 'budgets');
  const historyCol = collection(db, 'workspaces', TEAM_WORKSPACE_ID, 'caseHistory');
  const presenceCol = collection(db, 'workspaces', TEAM_WORKSPACE_ID, 'presence');
  const myPresenceRef = doc(db, 'workspaces', TEAM_WORKSPACE_ID, 'presence', sanitizeDocId(user.uid));
  let latestPresenceActivity: WorkspacePresenceActivity = {
    currentTab: 'kanban',
    isEditing: false
  };
  let presenceTimer: ReturnType<typeof setInterval> | null = null;
  let presencePruneTimer: ReturnType<typeof setInterval> | null = null;
  let rawPresenceDocs: WorkspacePresence[] = [];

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
        handleFirestoreError(err, OperationType.WRITE, `${wsPrefix}/presence/${uidId}`);
      } catch {
        // non-blocking presence heartbeat log
      }
    }
  };

  const attachWorkspaceListeners = async (access: WorkspaceAccessState) => {
    if (disposed || hasHydratedWorkspaceData || isHydratingWorkspaceData || access.status !== 'authorized') {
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

      if (!metaSnap.exists()) {
        if (access.role !== 'admin') {
          const msg = `團隊雲端工作區尚未完成初始化，請先請管理員（${BOOTSTRAP_ADMIN_EMAIL}）登入一次以建立基準資料。`;
          emitDiagnostics({
            status: 'error',
            metaInitialized: false,
            lastError: msg
          });
          callbacks.onSyncError(msg, false);
          return;
        }

        const legacy = await loadLegacyUserSnapshotIfAny(sanitizeDocId(user.uid));
        const seedSource = legacy && (legacy.cases.length > 0 || legacy.budgets.length > 0)
          ? legacy
          : getLocalSnapshot();

        const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];

        ops.push((batch) => {
          batch.set(
            metaRef,
            stripUndefinedDeep({
              workspaceId: TEAM_WORKSPACE_ID,
              initialized: true,
              sheetUrl: clampString(seedSource.sheetUrl, 1000),
              lastDriveSyncAt: clampString(seedSource.lastDriveSyncAt, 100),
              serverCreatedAt: serverTimestamp(),
              serverUpdatedAt: serverTimestamp()
            })
          );
        });

        const normalizedCases: ProcurementCase[] = seedSource.cases.map((c) => {
          const docId = sanitizeDocId(c.id);
          const createdByUid = user.uid;
          const createdByEmail = userEmail;
          const createdByName = c.createdByName || user.displayName || userEmail.split('@')[0];
          const normalized: ProcurementCase = {
            ...c,
            id: docId,
            createdByUid,
            createdByEmail,
            createdByName
          };
          ops.push((batch) => {
            batch.set(doc(casesCol, docId), serializeTeamCaseForFirestore(normalized, user));
          });
          return normalized;
        });

        const normalizedBudgets: BudgetItem[] = seedSource.budgets.map((b) => {
          const docId = sanitizeDocId(b.id);
          const normalized: BudgetItem = { ...b, id: docId };
          ops.push((batch) => {
            batch.set(doc(budgetsCol, docId), serializeTeamBudgetForFirestore(normalized));
          });
          return normalized;
        });

        const normalizedHistory = seedSource.caseHistory.map((h) => {
          const docId = sanitizeDocId(h.id);
          const normalized = { ...h, id: docId };
          ops.push((batch) => {
            batch.set(
              doc(historyCol, docId),
              serializeTeamHistoryForFirestore(normalized)
            );
          });
          return normalized;
        });

        await commitOperationsInChunks(ops);

        normalizedCases.forEach((normalized) => {
          caseCreatorMap.set(normalized.id, {
            createdByUid: normalized.createdByUid,
            createdByEmail: normalized.createdByEmail
          });
          cloudCaseFingerprints.set(normalized.id, computeCaseFingerprint(normalized));
        });
        normalizedBudgets.forEach((normalized) => {
          cloudBudgetFingerprints.set(normalized.id, computeBudgetFingerprint(normalized));
        });
        normalizedHistory.forEach((h) => {
          cloudHistoryIds.add(h.id);
        });

        cloudMetaSnapshot = {
          sheetUrl: seedSource.sheetUrl || '',
          lastDriveSyncAt: seedSource.lastDriveSyncAt || ''
        };

        if (legacy) {
          callbacks.onCasesSnapshot(normalizedCases);
          callbacks.onBudgetsSnapshot(normalizedBudgets);
          callbacks.onHistorySnapshot(seedSource.caseHistory);
          callbacks.onMetaSnapshot(cloudMetaSnapshot);
        }

        callbacks.onHydratedFromCloud({
          seededFromLocal: true,
          casesCount: normalizedCases.length,
          budgetsCount: normalizedBudgets.length
        });
        emitDiagnostics({
          status: 'synced',
          metaInitialized: true,
          cloudCasesCount: normalizedCases.length,
          cloudBudgetsCount: normalizedBudgets.length,
          lastSuccessAt: new Date().toISOString(),
          lastError: ''
        });
      } else {
        const metaData = metaSnap.data();
        metaCreatedAt = metaData.serverCreatedAt;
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
              : ''
        };

        const [casesSnap, budgetsSnap, historySnap, legacySnapshot] = await Promise.all([
          getDocsServerFirst(query(casesCol, where('workspaceId', '==', TEAM_WORKSPACE_ID))),
          getDocsServerFirst(query(budgetsCol, where('workspaceId', '==', TEAM_WORKSPACE_ID))),
          access.role === 'admin'
            ? getDocsServerFirst(query(historyCol, where('workspaceId', '==', TEAM_WORKSPACE_ID)))
            : Promise.resolve(null),
          access.role === 'admin'
            ? loadLegacyUserSnapshotIfAny(sanitizeDocId(user.uid))
            : Promise.resolve(null)
        ]);

        if (disposed) return;

        const initialCases: ProcurementCase[] = [];
        casesSnap.forEach((d) => {
          const data = d.data();
          if (isFirestoreTimestamp(data.serverCreatedAt)) {
            caseCreatedAtMap.set(d.id, data.serverCreatedAt);
          }
          caseCreatorMap.set(d.id, {
            createdByUid:
              typeof data.createdByUid === 'string' && data.createdByUid.trim()
                ? data.createdByUid.trim()
                : undefined,
            createdByEmail:
              typeof data.createdByEmail === 'string' && data.createdByEmail.trim()
                ? data.createdByEmail.trim()
                : undefined,
            assignedToEmail:
              typeof data.assignedToEmail === 'string' && data.assignedToEmail.trim()
                ? data.assignedToEmail.trim()
                : undefined
          });
          const clean = stripFirestoreSystemFields(data) as ProcurementCase;
          cloudCaseFingerprints.set(d.id, computeCaseFingerprint(clean));
          initialCases.push(clean);
        });

        const initialBudgets: BudgetItem[] = [];
        budgetsSnap.forEach((d) => {
          const data = d.data();
          if (isFirestoreTimestamp(data.serverCreatedAt)) {
            budgetCreatedAtMap.set(d.id, data.serverCreatedAt);
          }
          const clean = stripFirestoreSystemFields(data) as BudgetItem;
          cloudBudgetFingerprints.set(d.id, computeBudgetFingerprint(clean));
          initialBudgets.push(clean);
        });

        const initialHistory: CaseHistoryEntry[] = [];
        if (historySnap) {
          historySnap.forEach((d) => {
            cloudHistoryIds.add(d.id);
            initialHistory.push(stripFirestoreSystemFields(d.data()) as CaseHistoryEntry);
          });
          initialHistory.sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
        }

        // 自動檢查本機與舊空間是否有自建非範本案件、未同步編修或預算尚未上傳至團隊雲端
        const localSnap = getLocalSnapshot();
        const pendingDirtyIds = loadPendingDirtyCaseIds();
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
          accessState: access
        });

        let finalCases = initialCases;
        let finalBudgets = initialBudgets;
        let mergedLocalCasesCount = 0;
        let pendingConsentCount = 0;

        const requiresConsentModal =
          reconciled.casesToUpload.length > 0 && Boolean(callbacks.onSyncConsentRequired);

        // 步驟 1：先從雲端載入最新進度並立即套用顯示；若有未上傳的本機異動且有註冊確認視窗，先待承辦人員同意後再寫入雲端
        if (requiresConsentModal) {
          callbacks.onCasesSnapshot(initialCases);

          if (reconciled.budgetsToUpload.length > 0) {
            const budgetOps: SyncWriteOp[] = [];
            const syncedBudgets = new Map<string, BudgetItem>();
            reconciled.budgetsToUpload.forEach((b) => {
              const docId = sanitizeDocId(b.id);
              const normalized: BudgetItem = { ...b, id: docId };
              const fp = computeBudgetFingerprint(normalized);
              budgetOps.push({
                kind: 'budget',
                id: docId,
                path: `${wsPrefix}/budgets/${docId}`,
                opType: OperationType.WRITE,
                apply: (batch) => {
                  batch.set(doc(budgetsCol, docId), serializeTeamBudgetForFirestore(normalized));
                },
                fallbackRetry: async () => {
                  const ref = doc(budgetsCol, docId);
                  const snap = await getDocServerFirst(ref);
                  const serverCreated =
                    snap.exists() && isFirestoreTimestamp(snap.data().serverCreatedAt)
                      ? snap.data().serverCreatedAt
                      : undefined;
                  if (serverCreated) {
                    budgetCreatedAtMap.set(docId, serverCreated);
                  }
                  await setDoc(ref, serializeTeamBudgetForFirestore(normalized, serverCreated));
                  return true;
                },
                onSuccess: () => {
                  cloudBudgetFingerprints.set(docId, fp);
                  syncedBudgets.set(docId, normalized);
                }
              });
            });
            await commitWriteOpsWithIsolation(budgetOps);
            const mergedBudgetMap = new Map<string, BudgetItem>(
              initialBudgets.map((b) => [sanitizeDocId(b.id), b])
            );
            syncedBudgets.forEach((item, docId) => mergedBudgetMap.set(docId, item));
            finalBudgets = Array.from(mergedBudgetMap.values());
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

          reconciled.casesToUpload.forEach((c) => {
            const docId = sanitizeDocId(c.id);
            const isExisting = cloudCaseIdSetBeforeMerge.has(docId);
            const existingCreatedAt = isExisting ? caseCreatedAtMap.get(docId) : undefined;
            const existingCreator = isExisting ? caseCreatorMap.get(docId) : undefined;

            const normalized: ProcurementCase = isExisting
              ? {
                  ...c,
                  id: docId,
                  createdByUid: existingCreator?.createdByUid || c.createdByUid,
                  createdByEmail: existingCreator?.createdByEmail || c.createdByEmail
                }
              : {
                  ...c,
                  id: docId,
                  createdByUid: user.uid,
                  createdByEmail: userEmail,
                  createdByName: c.createdByName || user.displayName || userEmail.split('@')[0]
                };

            const creatorInfo = isExisting
              ? existingCreator || {
                  createdByUid: normalized.createdByUid,
                  createdByEmail: normalized.createdByEmail
                }
              : { createdByUid: user.uid, createdByEmail: userEmail };

            let effectiveCase = normalized;
            let effectiveFp = computeCaseFingerprint(normalized);
            let effectiveCreator = creatorInfo;

            mergeOps.push({
              kind: 'case',
              id: docId,
              path: `${wsPrefix}/cases/${docId}`,
              opType: OperationType.WRITE,
              dirtyCaseId: docId,
              committedFp: effectiveFp,
              apply: (batch) => {
                batch.set(
                  doc(casesCol, docId),
                  serializeTeamCaseForFirestore(
                    normalized,
                    user,
                    existingCreatedAt,
                    isExisting ? existingCreator : undefined
                  )
                );
              },
              fallbackRetry: async () => {
                const ref = doc(casesCol, docId);
                const snap = await getDocServerFirst(ref);
                if (snap.exists()) {
                  const snapData = snap.data();
                  const serverCreated = isFirestoreTimestamp(snapData.serverCreatedAt)
                    ? snapData.serverCreatedAt
                    : undefined;
                  if (serverCreated) {
                    caseCreatedAtMap.set(docId, serverCreated);
                  }
                  const serverCreator = {
                    createdByUid:
                      typeof snapData.createdByUid === 'string' && snapData.createdByUid.trim()
                        ? snapData.createdByUid.trim()
                        : undefined,
                    createdByEmail:
                      typeof snapData.createdByEmail === 'string' && snapData.createdByEmail.trim()
                        ? snapData.createdByEmail.trim()
                        : undefined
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
                  await setDoc(
                    ref,
                    serializeTeamCaseForFirestore(
                      effectiveCase,
                      user,
                      serverCreated,
                      serverCreator
                    )
                  );
                  return true;
                }
                const createCase: ProcurementCase = {
                  ...normalized,
                  createdByUid: user.uid,
                  createdByEmail: userEmail,
                  createdByName: normalized.createdByName || user.displayName || userEmail.split('@')[0]
                };
                effectiveCreator = { createdByUid: user.uid, createdByEmail: userEmail };
                effectiveCase = createCase;
                effectiveFp = computeCaseFingerprint(createCase);
                await setDoc(ref, serializeTeamCaseForFirestore(createCase, user));
                return true;
              },
              onSuccess: () => {
                caseCreatorMap.set(docId, effectiveCreator);
                cloudCaseFingerprints.set(docId, effectiveFp);
                syncedCaseItems.set(docId, effectiveCase);
              }
            });
          });

          reconciled.budgetsToUpload.forEach((b) => {
            const docId = sanitizeDocId(b.id);
            const normalized: BudgetItem = { ...b, id: docId };
            const fp = computeBudgetFingerprint(normalized);
            mergeOps.push({
              kind: 'budget',
              id: docId,
              path: `${wsPrefix}/budgets/${docId}`,
              opType: OperationType.WRITE,
              apply: (batch) => {
                batch.set(doc(budgetsCol, docId), serializeTeamBudgetForFirestore(normalized));
              },
              fallbackRetry: async () => {
                const ref = doc(budgetsCol, docId);
                const snap = await getDocServerFirst(ref);
                const serverCreated =
                  snap.exists() && isFirestoreTimestamp(snap.data().serverCreatedAt)
                    ? snap.data().serverCreatedAt
                    : undefined;
                if (serverCreated) {
                  budgetCreatedAtMap.set(docId, serverCreated);
                }
                await setDoc(ref, serializeTeamBudgetForFirestore(normalized, serverCreated));
                return true;
              },
              onSuccess: () => {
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

          const mergedBudgetMap = new Map<string, BudgetItem>(
            initialBudgets.map((b) => [sanitizeDocId(b.id), b])
          );
          syncedBudgetItems.forEach((budgetItem, docId) => {
            mergedBudgetMap.set(docId, budgetItem);
          });

          finalCases = Array.from(mergedCaseMap.values());
          finalBudgets = Array.from(mergedBudgetMap.values());
          mergedLocalCasesCount = syncedCaseItems.size;

          if (finalCases.length > 0) {
            callbacks.onCasesSnapshot(finalCases);
          }
          if (finalBudgets.length > 0) {
            callbacks.onBudgetsSnapshot(finalBudgets);
          }

          if (mergeResult.failedOps.length === 0) {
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
            const cleanDirtyIds = Array.from(pendingDirtyIds).filter((dirtyId) => {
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

        if (access.role === 'admin') {
          callbacks.onHistorySnapshot(initialHistory);
        }
        callbacks.onMetaSnapshot(cloudMetaSnapshot);
        callbacks.onHydratedFromCloud({
          seededFromLocal: false,
          casesCount: finalCases.length,
          budgetsCount: finalBudgets.length,
          mergedLocalCases: mergedLocalCasesCount,
          pendingConsentCount
        });
      }

      hasHydratedWorkspaceData = true;
      isReadyForOutgoingDiff = true;

      if (deferredPushSnapshot && !disposed) {
        const pendingSnapshot = deferredPushSnapshot;
        deferredPushSnapshot = null;
        void runSerializedPush(pendingSnapshot, { allowDeletes: true });
      }

      // 掛載即時監聽器（雙向同步團隊成員異動）
      const unsubMeta = onSnapshot(
        metaRef,
        (snap) => {
          if (!snap.exists() || disposed) return;
          const data = snap.data();
          metaCreatedAt = data.serverCreatedAt;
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
                : ''
          };
          if (
            nextMeta.sheetUrl !== cloudMetaSnapshot.sheetUrl ||
            nextMeta.lastDriveSyncAt !== cloudMetaSnapshot.lastDriveSyncAt ||
            nextMeta.sharedDriveRootFolderId !== cloudMetaSnapshot.sharedDriveRootFolderId ||
            nextMeta.sharedDriveRootFolderUrl !== cloudMetaSnapshot.sharedDriveRootFolderUrl ||
            nextMeta.sharedDriveOwnerEmail !== cloudMetaSnapshot.sharedDriveOwnerEmail
          ) {
            cloudMetaSnapshot = nextMeta;
            callbacks.onMetaSnapshot(nextMeta);
          }
        },
        (err) => {
          try {
            notifyError(err, OperationType.GET, `${wsPrefix}/meta/workspace`);
          } catch {
            // logged & notified
          }
        }
      );

      const unsubCases = onSnapshot(
        query(casesCol, where('workspaceId', '==', TEAM_WORKSPACE_ID)),
        (snap) => {
          if (disposed || snap.metadata.hasPendingWrites) return;
          const nextCases: ProcurementCase[] = [];
          const nextIds = new Set<string>();
          let changedFromKnown = snap.size !== cloudCaseFingerprints.size;

          snap.forEach((d) => {
            const data = d.data();
            if (isFirestoreTimestamp(data.serverCreatedAt)) {
              caseCreatedAtMap.set(d.id, data.serverCreatedAt);
            }
            caseCreatorMap.set(d.id, {
              createdByUid:
                typeof data.createdByUid === 'string' && data.createdByUid.trim()
                  ? data.createdByUid.trim()
                  : undefined,
              createdByEmail:
                typeof data.createdByEmail === 'string' && data.createdByEmail.trim()
                  ? data.createdByEmail.trim()
                  : undefined,
              assignedToEmail:
                typeof data.assignedToEmail === 'string' && data.assignedToEmail.trim()
                  ? data.assignedToEmail.trim()
                  : undefined
            });
            const clean = stripFirestoreSystemFields(data) as ProcurementCase;
            const fp = computeCaseFingerprint(clean);
            if (cloudCaseFingerprints.get(d.id) !== fp) {
              changedFromKnown = true;
            }
            cloudCaseFingerprints.set(d.id, fp);
            nextIds.add(d.id);
            nextCases.push(clean);
          });

          for (const oldId of Array.from(cloudCaseFingerprints.keys())) {
            if (!nextIds.has(oldId)) {
              cloudCaseFingerprints.delete(oldId);
              caseCreatedAtMap.delete(oldId);
              caseCreatorMap.delete(oldId);
              changedFromKnown = true;
            }
          }

          if (changedFromKnown) {
            emitDiagnostics({
              cloudCasesCount: nextCases.length,
              lastSuccessAt: new Date().toISOString()
            });

            // 若本機尚有未完成提交之修改，避免背景 onSnapshot 將剛儲存的指派／階段推進覆寫回舊值
            const pendingDirtyIds = loadPendingDirtyCaseIds();
            if (pendingDirtyIds.size > 0 || inFlightDirtyCaseIds.size > 0) {
              const localById = new Map(
                getLocalSnapshot().cases.map((c) => [sanitizeDocId(c.id), c])
              );
              const mergedNextMap = new Map<string, ProcurementCase>();
              nextCases.forEach((c) => {
                const docId = sanitizeDocId(c.id);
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
                  (pendingDirtyIds.has(docId) || inFlightDirtyCaseIds.has(docId)) &&
                  !mergedNextMap.has(docId)
                ) {
                  mergedNextMap.set(docId, { ...localCase, id: docId });
                }
              });
              callbacks.onCasesSnapshot(Array.from(mergedNextMap.values()));
            } else {
              callbacks.onCasesSnapshot(nextCases);
            }
          }
        },
        (err) => {
          try {
            notifyError(err, OperationType.LIST, `${wsPrefix}/cases`);
          } catch {
            // logged & notified
          }
        }
      );

      const unsubBudgets = onSnapshot(
        query(budgetsCol, where('workspaceId', '==', TEAM_WORKSPACE_ID)),
        (snap) => {
          if (disposed || snap.metadata.hasPendingWrites) return;
          const nextBudgets: BudgetItem[] = [];
          const nextIds = new Set<string>();
          let changedFromKnown = snap.size !== cloudBudgetFingerprints.size;

          snap.forEach((d) => {
            const data = d.data();
            if (isFirestoreTimestamp(data.serverCreatedAt)) {
              budgetCreatedAtMap.set(d.id, data.serverCreatedAt);
            }
            const clean = stripFirestoreSystemFields(data) as BudgetItem;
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
              budgetCreatedAtMap.delete(oldId);
              changedFromKnown = true;
            }
          }

          if (changedFromKnown) {
            emitDiagnostics({
              cloudBudgetsCount: nextBudgets.length,
              lastSuccessAt: new Date().toISOString()
            });
            callbacks.onBudgetsSnapshot(nextBudgets);
          }
        },
        (err) => {
          try {
            notifyError(err, OperationType.LIST, `${wsPrefix}/budgets`);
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
            handleFirestoreError(err, OperationType.LIST, `${wsPrefix}/presence`);
          } catch {
            // logged
          }
        }
      );

      unsubs.push(unsubMeta, unsubCases, unsubBudgets, unsubPresence);

      // 啟動即時協作心跳與定時清除逾時連線者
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
              nextHistory.push(stripFirestoreSystemFields(d.data()) as CaseHistoryEntry);
            });

            if (changed) {
              cloudHistoryIds.clear();
              nextIds.forEach((id) => cloudHistoryIds.add(id));
              nextHistory.sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
              callbacks.onHistorySnapshot(nextHistory);
            }
          },
          (err) => {
            try {
              notifyError(err, OperationType.LIST, `${wsPrefix}/caseHistory`);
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
              notifyError(err, OperationType.LIST, `${wsPrefix}/members`);
            } catch {
              // logged & notified
            }
          }
        );

        unsubs.push(unsubHistory, unsubMembers);
      }
    } catch (err) {
      try {
        notifyError(err, OperationType.GET, `${wsPrefix}/meta/workspace`);
      } catch {
        // logged & notified
      }
    } finally {
      isHydratingWorkspaceData = false;
    }
  };

  try {
    const myMemberSnap = await getDocServerFirst(myMemberRef);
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
        dispose: () => {}
      };
    }

    let initialMemberDoc: WorkspaceMember | null = myMemberSnap.exists()
      ? (stripFirestoreSystemFields(myMemberSnap.data()) as WorkspaceMember)
      : null;

    if (userEmail === BOOTSTRAP_ADMIN_EMAIL && user.emailVerified && !initialMemberDoc) {
      const adminDoc = createBootstrapAdminMember(user);
      await setDoc(myMemberRef, serializeTeamMemberForFirestore(adminDoc));
      initialMemberDoc = adminDoc;
    }

    currentAccess = resolveWorkspaceAccess(user, initialMemberDoc);
    callbacks.onAccessStateChanged(currentAccess);
    emitDiagnostics({
      accessStatus: currentAccess.status,
      accessRole: currentAccess.role
    });

    // 持續監聽本人權限檔案變更（若管理員事後授權或調整角色，立即自動生效）
    const unsubMyMember = onSnapshot(
      myMemberRef,
      (snap) => {
        if (disposed) return;
        const memberData = snap.exists()
          ? (stripFirestoreSystemFields(snap.data()) as WorkspaceMember)
          : null;
        const nextAccess = resolveWorkspaceAccess(user, memberData);
        if (
          nextAccess.role !== currentAccess.role ||
          nextAccess.status !== currentAccess.status
        ) {
          blockedPermissionOps.clear();
        }
        currentAccess = nextAccess;
        callbacks.onAccessStateChanged(nextAccess);
        emitDiagnostics({
          accessStatus: nextAccess.status,
          accessRole: nextAccess.role
        });

        if (nextAccess.status === 'authorized' && !hasHydratedWorkspaceData) {
          void attachWorkspaceListeners(nextAccess);
        }
      },
      (err) => {
        try {
          notifyError(err, OperationType.GET, `${wsPrefix}/members/${memberKey}`);
        } catch {
          // logged & notified
        }
      }
    );
    unsubs.push(unsubMyMember);

    if (currentAccess.status === 'authorized') {
      await attachWorkspaceListeners(currentAccess);
    }
  } catch (err) {
    try {
      notifyError(err, OperationType.GET, `${wsPrefix}/members/${memberKey}`);
    } catch {
      // logged & notified
    }
  }

  const pushDiffInternal = async (
    snapshot: RepositorySnapshot,
    options?: { allowDeletes?: boolean; skipBlockedPermissionOps?: boolean }
  ): Promise<{
    uploadedCases: number;
    uploadedBudgets: number;
    error?: string;
    isPermissionBlocked?: boolean;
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
    const skipBlockedPermissionOps = options?.skipBlockedPermissionOps !== false;
    const ops: SyncWriteOp[] = [];
    const perms = currentAccess.permissions;
    const alreadySyncedCaseIds: string[] = [];
    const trackedInFlightIds = new Set<string>();
    let currentReadPath = wsPrefix;

    try {
      // 1. Diff cases（嚴格依角色權限送出異動）
      const localCaseIds = new Set<string>();
      for (const c of snapshot.cases) {
        const docId = sanitizeDocId(c.id);
        localCaseIds.add(docId);
        const normalizedCase: ProcurementCase = { ...c, id: docId };
        const fp = computeCaseFingerprint(normalizedCase);
        const prevFp = cloudCaseFingerprints.get(docId);

        if (prevFp === undefined) {
          if (!perms.canCreateCase) continue;
          const stampedCase: ProcurementCase = {
            ...normalizedCase,
            createdByUid: user.uid,
            createdByEmail: userEmail,
            createdByName:
              normalizedCase.createdByName || user.displayName || userEmail.split('@')[0]
          };
          let effectiveCreator = { createdByUid: user.uid, createdByEmail: userEmail };
          let effectiveFp = computeCaseFingerprint(stampedCase);
          trackedInFlightIds.add(docId);
          ops.push({
            kind: 'case',
            id: docId,
            path: `${wsPrefix}/cases/${docId}`,
            opType: OperationType.WRITE,
            dirtyCaseId: docId,
            committedFp: fp,
            apply: (batch) => {
              batch.set(
                doc(casesCol, docId),
                serializeTeamCaseForFirestore(stampedCase, user)
              );
            },
              fallbackRetry: async () => {
                const ref = doc(casesCol, docId);
                const snap = await getDocServerFirst(ref);
                if (snap.exists()) {
                  const snapData = snap.data();
                  const serverCreated = isFirestoreTimestamp(snapData.serverCreatedAt)
                    ? snapData.serverCreatedAt
                    : undefined;
                  if (serverCreated) {
                    caseCreatedAtMap.set(docId, serverCreated);
                  }
                  const serverCreator = {
                    createdByUid:
                      typeof snapData.createdByUid === 'string' && snapData.createdByUid.trim()
                        ? snapData.createdByUid.trim()
                        : undefined,
                    createdByEmail:
                      typeof snapData.createdByEmail === 'string' && snapData.createdByEmail.trim()
                        ? snapData.createdByEmail.trim()
                        : undefined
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
                  await setDoc(
                    ref,
                    serializeTeamCaseForFirestore(
                      existingCase,
                      user,
                      serverCreated,
                      serverCreator
                    )
                  );
                  return true;
                }
                return false;
              },
            onSuccess: () => {
              caseCreatorMap.set(docId, effectiveCreator);
              cloudCaseFingerprints.set(docId, effectiveFp);
            }
          });
        } else if (prevFp !== fp) {
          const allowEdit =
            canUserEditCase(currentAccess, normalizedCase) ||
            canUserEditBilling(currentAccess, normalizedCase);
          if (!allowEdit) continue;

          let existingCreatedAt = caseCreatedAtMap.get(docId);
          let existingCreator = caseCreatorMap.get(docId);
          if (
            !isFirestoreTimestamp(existingCreatedAt) ||
            !existingCreator?.createdByUid ||
            !existingCreator?.createdByEmail
          ) {
            currentReadPath = `${wsPrefix}/cases/${docId}`;
            const snap = await getDocServerFirst(doc(casesCol, docId));
            if (snap.exists()) {
              const snapData = snap.data();
              existingCreatedAt = isFirestoreTimestamp(snapData.serverCreatedAt)
                ? snapData.serverCreatedAt
                : undefined;
              if (existingCreatedAt) {
                caseCreatedAtMap.set(docId, existingCreatedAt);
              }
              existingCreator = {
                createdByUid:
                  typeof snapData.createdByUid === 'string' && snapData.createdByUid.trim()
                    ? snapData.createdByUid.trim()
                    : undefined,
                createdByEmail:
                  typeof snapData.createdByEmail === 'string' && snapData.createdByEmail.trim()
                    ? snapData.createdByEmail.trim()
                    : undefined
              };
              caseCreatorMap.set(docId, existingCreator);
            }
          }
          let effectiveFp = fp;
          trackedInFlightIds.add(docId);
          ops.push({
            kind: 'case',
            id: docId,
            path: `${wsPrefix}/cases/${docId}`,
            opType: OperationType.WRITE,
            dirtyCaseId: docId,
            committedFp: fp,
            apply: (batch) => {
              batch.set(
                doc(casesCol, docId),
                serializeTeamCaseForFirestore(
                  normalizedCase,
                  user,
                  existingCreatedAt,
                  existingCreator
                )
              );
            },
            fallbackRetry: async () => {
              const ref = doc(casesCol, docId);
              const snap = await getDocServerFirst(ref);
              if (snap.exists()) {
                const snapData = snap.data();
                const serverCreated = isFirestoreTimestamp(snapData.serverCreatedAt)
                  ? snapData.serverCreatedAt
                  : undefined;
                if (serverCreated) {
                  caseCreatedAtMap.set(docId, serverCreated);
                }
                const serverCreator = {
                  createdByUid:
                    typeof snapData.createdByUid === 'string' && snapData.createdByUid.trim()
                      ? snapData.createdByUid.trim()
                      : undefined,
                  createdByEmail:
                    typeof snapData.createdByEmail === 'string' && snapData.createdByEmail.trim()
                      ? snapData.createdByEmail.trim()
                      : undefined
                };
                caseCreatorMap.set(docId, serverCreator);
                const mergedForRetry: ProcurementCase = {
                  ...normalizedCase,
                  createdByUid: serverCreator.createdByUid || normalizedCase.createdByUid,
                  createdByEmail: serverCreator.createdByEmail || normalizedCase.createdByEmail
                };
                effectiveFp = computeCaseFingerprint(mergedForRetry);
                await setDoc(
                  ref,
                  serializeTeamCaseForFirestore(
                    mergedForRetry,
                    user,
                    serverCreated,
                    serverCreator
                  )
                );
                return true;
              }
              const createCase: ProcurementCase = {
                ...normalizedCase,
                createdByUid: user.uid,
                createdByEmail: userEmail,
                createdByName:
                  normalizedCase.createdByName || user.displayName || userEmail.split('@')[0]
              };
              effectiveFp = computeCaseFingerprint(createCase);
              await setDoc(ref, serializeTeamCaseForFirestore(createCase, user));
              return true;
            },
            onSuccess: () => {
              cloudCaseFingerprints.set(docId, effectiveFp);
            }
          });
        } else {
          alreadySyncedCaseIds.push(docId);
        }
      }

      if (allowDeletes && perms.canDeleteCase) {
        for (const oldId of Array.from(cloudCaseFingerprints.keys())) {
          if (!localCaseIds.has(oldId)) {
            ops.push({
              kind: 'delete_case',
              id: oldId,
              path: `${wsPrefix}/cases/${oldId}`,
              opType: OperationType.DELETE,
              apply: (batch) => {
                batch.delete(doc(casesCol, oldId));
              },
              onSuccess: () => {
                cloudCaseFingerprints.delete(oldId);
                caseCreatedAtMap.delete(oldId);
                caseCreatorMap.delete(oldId);
              }
            });
          }
        }
      }

      // 2. Diff budgets（僅具備預算管理權限者可寫入）
      if (perms.canManageBudgets) {
        const localBudgetIds = new Set<string>();
        for (const b of snapshot.budgets) {
          const docId = sanitizeDocId(b.id);
          localBudgetIds.add(docId);
          const normalizedBudget: BudgetItem = { ...b, id: docId };
          const fp = computeBudgetFingerprint(normalizedBudget);
          const prevFp = cloudBudgetFingerprints.get(docId);
          if (prevFp !== fp) {
            let existingCreatedAt = budgetCreatedAtMap.get(docId);
            if (prevFp !== undefined && !existingCreatedAt) {
              currentReadPath = `${wsPrefix}/budgets/${docId}`;
              const snap = await getDocServerFirst(doc(budgetsCol, docId));
              if (snap.exists()) {
                existingCreatedAt = snap.data().serverCreatedAt;
                budgetCreatedAtMap.set(docId, existingCreatedAt);
              }
            }
            ops.push({
              kind: 'budget',
              id: docId,
              path: `${wsPrefix}/budgets/${docId}`,
              opType: OperationType.WRITE,
              apply: (batch) => {
                batch.set(
                  doc(budgetsCol, docId),
                  serializeTeamBudgetForFirestore(normalizedBudget, existingCreatedAt)
                );
              },
              fallbackRetry: async () => {
                const ref = doc(budgetsCol, docId);
                const snap = await getDocServerFirst(ref);
                const serverCreated = snap.exists() ? snap.data().serverCreatedAt : undefined;
                if (serverCreated) {
                  budgetCreatedAtMap.set(docId, serverCreated);
                }
                await setDoc(ref, serializeTeamBudgetForFirestore(normalizedBudget, serverCreated));
                return true;
              },
              onSuccess: () => {
                cloudBudgetFingerprints.set(docId, fp);
              }
            });
          }
        }
        if (allowDeletes) {
          for (const oldId of Array.from(cloudBudgetFingerprints.keys())) {
            if (!localBudgetIds.has(oldId)) {
              ops.push({
                kind: 'delete_budget',
                id: oldId,
                path: `${wsPrefix}/budgets/${oldId}`,
                opType: OperationType.DELETE,
                apply: (batch) => {
                  batch.delete(doc(budgetsCol, oldId));
                },
                onSuccess: () => {
                  cloudBudgetFingerprints.delete(oldId);
                  budgetCreatedAtMap.delete(oldId);
                }
              });
            }
          }
        }
      }

      // 3. Diff caseHistory（僅具備刪除權限者可新增稽核紀錄）
      if (perms.canDeleteCase) {
        for (const h of snapshot.caseHistory) {
          const docId = sanitizeDocId(h.id);
          if (!cloudHistoryIds.has(docId)) {
            ops.push({
              kind: 'history',
              id: docId,
              path: `${wsPrefix}/caseHistory/${docId}`,
              opType: OperationType.CREATE,
              apply: (batch) => {
                batch.set(
                  doc(historyCol, docId),
                  serializeTeamHistoryForFirestore({ ...h, id: docId })
                );
              },
              fallbackRetry: async () => {
                const snap = await getDocServerFirst(doc(historyCol, docId));
                return snap.exists();
              },
              onSuccess: () => {
                cloudHistoryIds.add(docId);
              }
            });
          }
        }
      }

      // 4. Diff meta（僅具備匯出總庫權限者可更新 sheetUrl / lastDriveSyncAt，不覆蓋團隊共用 Drive 根目錄設定）
      if (perms.canExportWorkspace) {
        const nextSheet = clampString(snapshot.sheetUrl, 1000);
        const nextDriveAt = clampString(snapshot.lastDriveSyncAt, 100);
        if (
          nextSheet !== cloudMetaSnapshot.sheetUrl ||
          nextDriveAt !== cloudMetaSnapshot.lastDriveSyncAt
        ) {
          currentReadPath = `${wsPrefix}/meta/workspace`;
          const metaSnap = await getDocServerFirst(metaRef);
          if (metaSnap.exists()) {
            const metaData = metaSnap.data() as Record<string, unknown>;
            metaCreatedAt = metaData.serverCreatedAt;
            const metaUpdatePayload = stripUndefinedDeep({
              ...(currentAccess.role === 'admin' && metaData.workspaceId !== TEAM_WORKSPACE_ID
                ? { workspaceId: TEAM_WORKSPACE_ID }
                : {}),
              ...(typeof metaData.initialized !== 'boolean' ? { initialized: true } : {}),
              sheetUrl: nextSheet,
              lastDriveSyncAt: nextDriveAt,
              serverUpdatedAt: serverTimestamp()
            });
            ops.push({
              kind: 'meta',
              id: 'workspace',
              path: `${wsPrefix}/meta/workspace`,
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
              path: `${wsPrefix}/meta/workspace`,
              opType: OperationType.CREATE,
              apply: (batch) => {
                batch.set(
                  metaRef,
                  stripUndefinedDeep({
                    workspaceId: TEAM_WORKSPACE_ID,
                    initialized: true,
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
      }

      const activeOps = skipBlockedPermissionOps
        ? ops.filter((op) => {
            const fpKey = op.opFingerprint || op.committedFp || 'blocked';
            return blockedPermissionOps.get(op.path) !== fpKey;
          })
        : ops;

      if (activeOps.length === 0) {
        if (ops.length > 0 && blockedPermissionOps.size > 0) {
          return {
            uploadedCases: 0,
            uploadedBudgets: 0,
            error: diagnostics.lastError || 'Missing or insufficient permissions.',
            isPermissionBlocked: true
          };
        }
        if (alreadySyncedCaseIds.length > 0) {
          clearPendingDirtyCaseIds(alreadySyncedCaseIds);
        }
        return { uploadedCases: 0, uploadedBudgets: 0 };
      }

      activeOps.forEach((op) => {
        if (op.dirtyCaseId) trackedInFlightIds.add(op.dirtyCaseId);
      });
      const { succeededOps, failedOps } = await commitWriteOpsWithIsolation(activeOps);

      const latestLocalById = new Map(
        getLocalSnapshot().cases.map((c) => [sanitizeDocId(c.id), c])
      );
      const idsToClear = [...alreadySyncedCaseIds];
      succeededOps.forEach((op) => {
        if (op.kind === 'case' && op.dirtyCaseId) {
          const latestLocal = latestLocalById.get(op.dirtyCaseId);
          if (!latestLocal || computeCaseFingerprint(latestLocal) === op.committedFp) {
            idsToClear.push(op.dirtyCaseId);
          }
        }
      });
      if (idsToClear.length > 0) {
        clearPendingDirtyCaseIds(idsToClear);
      }

      const uploadedCases = succeededOps.filter((o) => o.kind === 'case').length;
      const uploadedBudgets = succeededOps.filter((o) => o.kind === 'budget').length;

      if (failedOps.length === 0) {
        if (ops.length > activeOps.length) {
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

      const firstErr = failedOps[0].error;
      const errMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
      return {
        uploadedCases,
        uploadedBudgets,
        error: errMsg,
        isPermissionBlocked: failedOps.some((f) => isPermissionDeniedError(f.error))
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
    options?: { allowDeletes?: boolean; skipBlockedPermissionOps?: boolean }
  ): Promise<{
    uploadedCases: number;
    uploadedBudgets: number;
    error?: string;
    isPermissionBlocked?: boolean;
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
      if (!hasHydratedWorkspaceData) {
        await attachWorkspaceListeners(currentAccess);
      }

      // 先向上同步本機新增／異動（非破壞性，不刪除雲端既有項目），再強制向伺服器重新拉取完整狀態
      const pushRes = await runSerializedPush(snapshot, {
        allowDeletes: false,
        skipBlockedPermissionOps: false
      });
      try {
        const [casesSnap, budgetsSnap] = await Promise.all([
          getDocsServerFirst(query(casesCol, where('workspaceId', '==', TEAM_WORKSPACE_ID))),
          getDocsServerFirst(query(budgetsCol, where('workspaceId', '==', TEAM_WORKSPACE_ID)))
        ]);
        const latestCases: ProcurementCase[] = [];
        casesSnap.forEach((d) => {
          const data = d.data();
          caseCreatedAtMap.set(d.id, data.serverCreatedAt);
          caseCreatorMap.set(d.id, {
            createdByUid: typeof data.createdByUid === 'string' ? data.createdByUid : undefined,
            createdByEmail: typeof data.createdByEmail === 'string' ? data.createdByEmail : undefined
          });
          const clean = stripFirestoreSystemFields(data) as ProcurementCase;
          cloudCaseFingerprints.set(d.id, computeCaseFingerprint(clean));
          latestCases.push(clean);
        });
        const latestBudgets: BudgetItem[] = [];
        budgetsSnap.forEach((d) => {
          const data = d.data();
          budgetCreatedAtMap.set(d.id, data.serverCreatedAt);
          const clean = stripFirestoreSystemFields(data) as BudgetItem;
          cloudBudgetFingerprints.set(d.id, computeBudgetFingerprint(clean));
          latestBudgets.push(clean);
        });
        if (!pushRes.error) {
          callbacks.onCasesSnapshot(latestCases);
          callbacks.onBudgetsSnapshot(latestBudgets);
          emitDiagnostics({
            status: 'synced',
            metaInitialized: true,
            cloudCasesCount: latestCases.length,
            cloudBudgetsCount: latestBudgets.length,
            lastSuccessAt: new Date().toISOString(),
            lastError: '',
            lastErrorOperation: undefined,
            lastErrorPath: undefined
          });
        }
        return {
          uploadedCases: pushRes.uploadedCases,
          uploadedBudgets: pushRes.uploadedBudgets,
          cloudCases: latestCases.length,
          cloudBudgets: latestBudgets.length,
          error: pushRes.error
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
        clearPendingDirtyCaseIds();
        deferredPushSnapshot = null;
        const [metaSnap, casesSnap, budgetsSnap, historySnap] = await Promise.all([
          getDocServerFirst(metaRef),
          getDocsServerFirst(query(casesCol, where('workspaceId', '==', TEAM_WORKSPACE_ID))),
          getDocsServerFirst(query(budgetsCol, where('workspaceId', '==', TEAM_WORKSPACE_ID))),
          currentAccess.role === 'admin'
            ? getDocsServerFirst(query(historyCol, where('workspaceId', '==', TEAM_WORKSPACE_ID)))
            : Promise.resolve(null)
        ]);
        if (disposed) {
          return { cloudCases: 0, cloudBudgets: 0, error: '雲端同步連線已釋放' };
        }

        if (metaSnap.exists()) {
          const metaData = metaSnap.data();
          metaCreatedAt = metaData.serverCreatedAt;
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
                : ''
          };
          callbacks.onMetaSnapshot(cloudMetaSnapshot);
        }

        const latestCases: ProcurementCase[] = [];
        const nextCaseIds = new Set<string>();
        casesSnap.forEach((d) => {
          const data = d.data();
          caseCreatedAtMap.set(d.id, data.serverCreatedAt);
          caseCreatorMap.set(d.id, {
            createdByUid: typeof data.createdByUid === 'string' ? data.createdByUid : undefined,
            createdByEmail: typeof data.createdByEmail === 'string' ? data.createdByEmail : undefined
          });
          const clean = stripFirestoreSystemFields(data) as ProcurementCase;
          cloudCaseFingerprints.set(d.id, computeCaseFingerprint(clean));
          nextCaseIds.add(d.id);
          latestCases.push(clean);
        });
        for (const oldId of Array.from(cloudCaseFingerprints.keys())) {
          if (!nextCaseIds.has(oldId)) {
            cloudCaseFingerprints.delete(oldId);
            caseCreatedAtMap.delete(oldId);
            caseCreatorMap.delete(oldId);
          }
        }

        const latestBudgets: BudgetItem[] = [];
        const nextBudgetIds = new Set<string>();
        budgetsSnap.forEach((d) => {
          const data = d.data();
          budgetCreatedAtMap.set(d.id, data.serverCreatedAt);
          const clean = stripFirestoreSystemFields(data) as BudgetItem;
          cloudBudgetFingerprints.set(d.id, computeBudgetFingerprint(clean));
          nextBudgetIds.add(d.id);
          latestBudgets.push(clean);
        });
        for (const oldId of Array.from(cloudBudgetFingerprints.keys())) {
          if (!nextBudgetIds.has(oldId)) {
            cloudBudgetFingerprints.delete(oldId);
            budgetCreatedAtMap.delete(oldId);
          }
        }

        if (historySnap) {
          const latestHistory: CaseHistoryEntry[] = [];
          cloudHistoryIds.clear();
          historySnap.forEach((d) => {
            cloudHistoryIds.add(d.id);
            latestHistory.push(stripFirestoreSystemFields(d.data()) as CaseHistoryEntry);
          });
          latestHistory.sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
          callbacks.onHistorySnapshot(latestHistory);
        }

        callbacks.onCasesSnapshot(latestCases);
        callbacks.onBudgetsSnapshot(latestBudgets);
        emitDiagnostics({
          status: 'synced',
          metaInitialized: metaSnap.exists() ? true : diagnostics.metaInitialized,
          cloudCasesCount: latestCases.length,
          cloudBudgetsCount: latestBudgets.length,
          lastSuccessAt: new Date().toISOString(),
          lastError: '',
          lastErrorOperation: undefined,
          lastErrorPath: undefined
        });
        return {
          cloudCases: latestCases.length,
          cloudBudgets: latestBudgets.length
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

      for (const rawCase of approvedCases) {
        const docId = sanitizeDocId(rawCase.id);
        const isExisting = cloudCaseFingerprints.has(docId);
        if (isExisting) {
          const allowEdit =
            canUserEditCase(currentAccess, rawCase) ||
            canUserEditBilling(currentAccess, rawCase);
          if (!allowEdit) continue;
        } else if (!currentAccess.permissions.canCreateCase) {
          continue;
        }

        let existingCreatedAt = isExisting ? caseCreatedAtMap.get(docId) : undefined;
        let existingCreator = isExisting ? caseCreatorMap.get(docId) : undefined;

        if (isExisting && (!isFirestoreTimestamp(existingCreatedAt) || !existingCreator?.createdByUid || !existingCreator?.createdByEmail)) {
          try {
            const snap = await getDocServerFirst(doc(casesCol, docId));
            if (snap.exists()) {
              const snapData = snap.data();
              if (isFirestoreTimestamp(snapData.serverCreatedAt)) {
                existingCreatedAt = snapData.serverCreatedAt;
                caseCreatedAtMap.set(docId, existingCreatedAt);
              }
              existingCreator = {
                createdByUid:
                  typeof snapData.createdByUid === 'string' && snapData.createdByUid.trim()
                    ? snapData.createdByUid.trim()
                    : undefined,
                createdByEmail:
                  typeof snapData.createdByEmail === 'string' && snapData.createdByEmail.trim()
                    ? snapData.createdByEmail.trim()
                    : undefined
              };
              caseCreatorMap.set(docId, existingCreator);
            }
          } catch {
            // 續交由 fallbackRetry 處理
          }
        }

        const normalized: ProcurementCase = isExisting
          ? {
              ...rawCase,
              id: docId,
              createdByUid: existingCreator?.createdByUid || rawCase.createdByUid,
              createdByEmail: existingCreator?.createdByEmail || rawCase.createdByEmail
            }
          : {
              ...rawCase,
              id: docId,
              createdByUid: user.uid,
              createdByEmail: userEmail,
              createdByName: rawCase.createdByName || user.displayName || userEmail.split('@')[0]
            };

        let effectiveCase = normalized;
        let effectiveFp = computeCaseFingerprint(normalized);
        let effectiveCreator = isExisting
          ? existingCreator || {
              createdByUid: normalized.createdByUid,
              createdByEmail: normalized.createdByEmail
            }
          : { createdByUid: user.uid, createdByEmail: userEmail };

        trackedIds.add(docId);
        inFlightDirtyCaseIds.add(docId);
        ops.push({
          kind: 'case',
          id: docId,
          path: `${wsPrefix}/cases/${docId}`,
          opType: OperationType.WRITE,
          dirtyCaseId: docId,
          committedFp: effectiveFp,
          apply: (batch) => {
            batch.set(
              doc(casesCol, docId),
              serializeTeamCaseForFirestore(
                normalized,
                user,
                existingCreatedAt,
                isExisting ? existingCreator : undefined
              )
            );
          },
          fallbackRetry: async () => {
            const ref = doc(casesCol, docId);
            const snap = await getDocServerFirst(ref);
            if (snap.exists()) {
              const snapData = snap.data();
              const serverCreated = isFirestoreTimestamp(snapData.serverCreatedAt)
                ? snapData.serverCreatedAt
                : undefined;
              if (serverCreated) {
                caseCreatedAtMap.set(docId, serverCreated);
              }
              const serverCreator = {
                createdByUid:
                  typeof snapData.createdByUid === 'string' && snapData.createdByUid.trim()
                    ? snapData.createdByUid.trim()
                    : undefined,
                createdByEmail:
                  typeof snapData.createdByEmail === 'string' && snapData.createdByEmail.trim()
                    ? snapData.createdByEmail.trim()
                    : undefined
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
              await setDoc(
                ref,
                serializeTeamCaseForFirestore(effectiveCase, user, serverCreated, serverCreator)
              );
              return true;
            }
            const createCase: ProcurementCase = {
              ...normalized,
              createdByUid: user.uid,
              createdByEmail: userEmail,
              createdByName: normalized.createdByName || user.displayName || userEmail.split('@')[0]
            };
            effectiveCreator = { createdByUid: user.uid, createdByEmail: userEmail };
            effectiveCase = createCase;
            effectiveFp = computeCaseFingerprint(createCase);
            await setDoc(ref, serializeTeamCaseForFirestore(createCase, user));
            return true;
          },
          onSuccess: () => {
            caseCreatorMap.set(docId, effectiveCreator);
            cloudCaseFingerprints.set(docId, effectiveFp);
            syncedCaseItems.set(docId, effectiveCase);
          }
        });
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
            status: result.failedOps.length === 0 ? 'synced' : 'error',
            cloudCasesCount: mergedList.length,
            lastSuccessAt: result.failedOps.length === 0 ? new Date().toISOString() : diagnostics.lastSuccessAt,
            lastError: result.failedOps.length === 0 ? '' : diagnostics.lastError
          });
        }

        if (result.failedOps.length > 0) {
          const err = result.failedOps[0].error;
          return {
            uploadedCases: syncedCaseItems.size,
            failedCases: result.failedOps.length,
            error: err instanceof Error ? err.message : String(err)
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
    dispose: () => {
      disposed = true;
      deferredPushSnapshot = null;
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

/** 新增或更新團隊成員權限（限管理員呼叫） */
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
  const memberRef = doc(db, 'workspaces', TEAM_WORKSPACE_ID, 'members', memberId);
  const path = `workspaces/${TEAM_WORKSPACE_ID}/members/${memberId}`;

  try {
    const existingSnap = await getDoc(memberRef);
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

    await setDoc(
      memberRef,
      serializeTeamMemberForFirestore(
        member,
        isFirestoreTimestamp(existingData?.serverCreatedAt)
          ? existingData?.serverCreatedAt
          : undefined
      )
    );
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
  const memberRef = doc(db, 'workspaces', TEAM_WORKSPACE_ID, 'members', cleanId);
  const path = `workspaces/${TEAM_WORKSPACE_ID}/members/${cleanId}`;
  try {
    await deleteDoc(memberRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

/** 即時從雲端讀取團隊共用 Google Drive 主目錄設定（避免 React 狀態尚未同步時誤寫入個人硬碟） */
export async function fetchSharedTeamDriveMeta(): Promise<TeamWorkspaceDriveConfig | null> {
  const metaRef = doc(db, 'workspaces', TEAM_WORKSPACE_ID, 'meta', 'workspace');
  try {
    let snap;
    try {
      snap = await getDocFromServer(metaRef);
    } catch {
      snap = await getDoc(metaRef);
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
    return {
      sharedDriveRootFolderId: rootId,
      sharedDriveRootFolderUrl: rootUrl,
      sharedDriveOwnerEmail: ownerEmail
    };
  } catch (err) {
    console.warn('讀取團隊共用 Drive 主目錄設定失敗:', err);
    return null;
  }
}

/** 儲存團隊共用 Google Drive 主目錄（統一集中至管理員硬碟）設定（限管理員呼叫） */
export async function saveSharedTeamDriveMeta(
  config: TeamWorkspaceDriveConfig
): Promise<void> {
  const metaRef = doc(db, 'workspaces', TEAM_WORKSPACE_ID, 'meta', 'workspace');
  const path = `workspaces/${TEAM_WORKSPACE_ID}/meta/workspace`;
  try {
    const snap = await getDoc(metaRef);
    const payload = stripUndefinedDeep({
      sharedDriveRootFolderId: clampString(config.sharedDriveRootFolderId, 200),
      sharedDriveRootFolderUrl: clampString(config.sharedDriveRootFolderUrl, 1000),
      sharedDriveOwnerEmail: clampString(normalizeEmail(config.sharedDriveOwnerEmail), 200),
      serverUpdatedAt: serverTimestamp()
    });
    if (snap.exists()) {
      const existingData = snap.data() as Record<string, unknown>;
      const updatePayload = stripUndefinedDeep({
        ...payload,
        ...(existingData.workspaceId ? {} : { workspaceId: TEAM_WORKSPACE_ID }),
        ...(typeof existingData.initialized === 'boolean' ? {} : { initialized: true }),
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
          ...payload,
          serverCreatedAt: serverTimestamp()
        })
      );
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

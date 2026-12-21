/**
 * @file src/services/firestoreSerializers.ts
 * @description Sheet 分頁對齊之 Firestore 正規化實體序列化、更新差量酬載建置、Blueprint 結構驗證與關聯組裝工具。
 * 對應集合：
 * - Permission_Management (成員與角色權限)
 * - Budget_Master (年度預算主檔暨彙算指標)
 * - Case_Master (採購案件主檔)
 * - Case_Timeline (22 法定節點明細，以 Drive 子資料夾檢核為完成基準)
 * - Payment_Reimbursement (履約分期計價與 15 日法定撥付核銷明細)
 * - Visual_Dashboard (總庫視覺化儀表板即時彙總指標)
 * - Case_History (增刪改稽核歷程)
 */
import { User } from 'firebase/auth';
import { deleteField, serverTimestamp } from 'firebase/firestore';
import {
  BudgetItem,
  CaseHistoryEntry,
  NodeStatus,
  PerformancePaymentInstallment,
  ProcurementCase,
  StageId,
  TimelineNode,
  VisualDashboardSummary
} from '../types/procurement';
import { computeBudgetSummary, computeCaseReimbursementStats } from './budgetDefaults';
import { recalculateCase, STANDARD_NODES_CONFIG } from './procurementDefaults';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  cloneRolePermissions,
  emailToMemberDocId,
  normalizeEmail,
  RolePermissions,
  TEAM_WORKSPACE_ID,
  TeamRole,
  WorkspaceAccessState,
  WorkspaceMember
} from './permissions';

export function sanitizeDocId(id: string): string {
  const cleaned = String(id || 'doc')
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .slice(0, 128);
  return cleaned || 'doc';
}

function shortFnvHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * 產生長度保證 <= 128 字元且符合 /^[a-zA-Z0-9_\-]+$/ 的子集合文件 ID
 * （例如 Case_Timeline: `${caseId}__${code}`, Payment_Reimbursement: `${caseId}__${installmentId}`）
 */
export function makeNormalizedChildDocId(caseId: string, suffix: string): string {
  const cleanCase = sanitizeDocId(caseId);
  const cleanSuffix = sanitizeDocId(suffix);
  const combined = `${cleanCase}__${cleanSuffix}`;
  if (combined.length <= 128) {
    return combined;
  }
  const hash = shortFnvHash(`${cleanCase}::${cleanSuffix}`);
  return `${cleanCase.slice(0, 76)}__${cleanSuffix.slice(0, 40)}_${hash}`.slice(0, 128);
}

export function clampString(value: unknown, maxLen: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  return value.slice(0, maxLen);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isFirestoreTimestamp(value: unknown): boolean {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof (value as { toMillis?: unknown }).toMillis === 'function'
  );
}

export function parseTimestampMs(iso?: string): number {
  if (!iso || typeof iso !== 'string') return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function stripUndefinedDeep<T>(value: T): T {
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

export function stripFirestoreSystemFields<T extends Record<string, any>>(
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

export function sanitizeSharedYearFolderIds(raw: unknown): Record<string, string> {
  if (!isPlainObject(raw)) return {};
  const entries: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(raw)) {
    const cleanKey = String(k || '').trim();
    if (!/^\d{2,4}$/.test(cleanKey)) continue;
    if (typeof v !== 'string') continue;
    const cleanVal = clampString(v.trim(), 200);
    if (!cleanVal) continue;
    entries.push([cleanKey, cleanVal]);
    if (entries.length >= 40) break;
  }
  entries.sort(([a], [b]) => a.localeCompare(b));
  return Object.fromEntries(entries);
}

export function areYearFolderMapsEqual(
  a?: Record<string, string>,
  b?: Record<string, string>
): boolean {
  const normA = sanitizeSharedYearFolderIds(a);
  const normB = sanitizeSharedYearFolderIds(b);
  const keysA = Object.keys(normA);
  const keysB = Object.keys(normB);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => normA[k] === normB[k]);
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

export function serializeTeamMemberForFirestore(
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
    addedByEmail: member.addedByEmail
      ? clampString(normalizeEmail(member.addedByEmail), 200)
      : undefined,
    createdAt: clampString(member.createdAt, 60).trim() || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    serverCreatedAt: isFirestoreTimestamp(existingServerCreatedAt)
      ? existingServerCreatedAt
      : serverTimestamp(),
    serverUpdatedAt: serverTimestamp()
  };

  return stripUndefinedDeep(raw);
}

export function serializeTeamCaseForFirestore(
  c: ProcurementCase,
  fallbackUser: User,
  existingServerCreatedAt?: unknown,
  existingCreator?: {
    createdByUid?: string;
    createdByEmail?: string;
    assignedToEmail?: string;
  },
  resolvedBudgetCode?: string
): Record<string, unknown> {
  const docId = sanitizeDocId(c.id);
  const validCategories = ['勞務', '財物', '工程'];
  const validStages: StageId[] = [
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
    clampString(existingEmail || normalizeEmail(c.createdByEmail) || fallbackEmail, 200).trim() ||
    fallbackEmail;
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

  const billingStats = computeCaseReimbursementStats(c);
  const effectiveBudgetCode = (resolvedBudgetCode ?? c.budgetCode)?.trim();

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
    budgetCode: c.budgetItemId && effectiveBudgetCode
      ? clampString(effectiveBudgetCode, 100)
      : undefined,
    budgetAmount:
      typeof c.budgetAmount === 'number' && Number.isFinite(c.budgetAmount)
        ? Math.max(0, c.budgetAmount)
        : 0,
    awardAmount:
      typeof c.awardAmount === 'number' && Number.isFinite(c.awardAmount)
        ? Math.max(0, c.awardAmount)
        : undefined,
    reimbursedAmount: billingStats.totalReimbursed,
    reimbursementRate: billingStats.reimbursementRate,
    tenderMethod: clampString(c.tenderMethod, 200).trim() || '公開招標',
    awardMethod: clampString(c.awardMethod, 200).trim() || '最低標',
    noReservePrice: typeof c.noReservePrice === 'boolean' ? c.noReservePrice : undefined,
    hasPreInspection: typeof c.hasPreInspection === 'boolean' ? c.hasPreInspection : undefined,
    legalBasisArticle: c.legalBasisArticle ? clampString(c.legalBasisArticle, 500) : undefined,
    contractorName: c.contractorName ? clampString(c.contractorName, 200) : undefined,
    contractorContact: c.contractorContact ? clampString(c.contractorContact, 200) : undefined,
    contractorEmail: c.contractorEmail ? clampString(c.contractorEmail, 200) : undefined,
    contractStartDate: c.contractStartDate ? clampString(c.contractStartDate, 40) : undefined,
    contractEndDate: c.contractEndDate ? clampString(c.contractEndDate, 40) : undefined,
    paymentFrequency:
      c.paymentFrequency && validFreq.includes(c.paymentFrequency) ? c.paymentFrequency : undefined,
    // 2026-12-16 治本：分期只存 Payment_Reimbursement，不再內嵌 Case_Master
    // （內嵌使文件過重，承辦更新時規則求值衝破 1,000 運算式上限）。
    driveRootFolderId: c.driveRootFolderId ? clampString(c.driveRootFolderId, 200) : undefined,
    driveRootFolderUrl: c.driveRootFolderUrl ? clampString(c.driveRootFolderUrl, 1000) : undefined,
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
    // 2026-12-16 治本：節點只存 Case_Timeline，不再內嵌 Case_Master。
    createdAt: clampString(c.createdAt, 60).trim() || new Date().toISOString().slice(0, 10),
    updatedAt: clampString(c.updatedAt, 60).trim() || new Date().toISOString(),
    tags: Array.isArray(c.tags)
      ? c.tags
          .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
          .slice(0, 20)
          .map((t) => clampString(t, 60))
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
            clampString(c.followOnExpansion.statutoryBasis, 300).trim() ||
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
            ? c.followOnExpansion.milestones
                .filter(isPlainObject)
                .slice(0, 20)
                .map((m, idx) =>
                  stripUndefinedDeep({
                    id: clampString(m.id, 60) || `fe-${idx + 1}`,
                    code: clampString(m.code, 20) || `FE-${idx + 1}`,
                    name: clampString(m.name, 120) || '擴充節點',
                    description: m.description ? clampString(m.description, 400) : undefined,
                    isEnabled: typeof m.isEnabled === 'boolean' ? m.isEnabled : undefined,
                    status: m.status ? clampString(m.status, 30) : undefined,
                    targetDate: clampString(m.targetDate, 40),
                    actualDate: m.actualDate ? clampString(m.actualDate, 40) : undefined,
                    notes: m.notes ? clampString(m.notes, 400) : undefined
                  })
                )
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

/** 驗證序列化後之採購案件酬載是否完全符合 firestore.rules 之 isValidTeamProcurementCase 規範 */
export function validateSerializedTeamCasePayload(
  data: Record<string, unknown>,
  workspaceId: string = TEAM_WORKSPACE_ID,
  caseId?: string
): string[] {
  const errors: string[] = [];
  const validIdRegex = /^[a-zA-Z0-9_\-]+$/;
  const expectedId = caseId || (typeof data.id === 'string' ? data.id : '');
  const requiredKeys = [
    'id',
    'workspaceId',
    'caseNumber',
    'caseName',
    'category',
    'budgetAmount',
    'tenderMethod',
    'awardMethod',
    'currentStageId',
    'currentStageName',
    'progressPercentage',
    'createdAt',
    'updatedAt',
    'createdByUid',
    'createdByEmail',
    'serverCreatedAt',
    'serverUpdatedAt'
  ];
  for (const reqKey of requiredKeys) {
    if (!(reqKey in data)) {
      errors.push(`missing required key: ${reqKey}`);
    }
  }
  if (
    typeof data.id !== 'string' ||
    data.id.length === 0 ||
    !validIdRegex.test(data.id) ||
    data.id.length > 128
  ) {
    errors.push('invalid id');
  } else if (expectedId && data.id !== expectedId) {
    errors.push('id mismatch');
  }
  if (
    typeof data.workspaceId !== 'string' ||
    data.workspaceId !== workspaceId ||
    !validIdRegex.test(data.workspaceId)
  ) {
    errors.push('invalid workspaceId');
  }
  if (
    typeof data.caseNumber !== 'string' ||
    data.caseNumber.length === 0 ||
    data.caseNumber.length > 100
  ) {
    errors.push('invalid caseNumber');
  }
  if (
    typeof data.caseName !== 'string' ||
    data.caseName.length === 0 ||
    data.caseName.length > 300
  ) {
    errors.push('invalid caseName');
  }
  if (typeof data.category !== 'string' || !['勞務', '財物', '工程'].includes(data.category)) {
    errors.push('invalid category');
  }
  if (
    'fiscalYear' in data &&
    (typeof data.fiscalYear !== 'number' || !Number.isFinite(data.fiscalYear))
  ) {
    errors.push('invalid fiscalYear');
  }
  if (
    'budgetItemId' in data &&
    (typeof data.budgetItemId !== 'string' || data.budgetItemId.length > 128)
  ) {
    errors.push('invalid budgetItemId');
  }
  if (
    'budgetCode' in data &&
    (typeof data.budgetCode !== 'string' || data.budgetCode.length > 100)
  ) {
    errors.push('invalid budgetCode');
  }
  if (
    typeof data.budgetAmount !== 'number' ||
    !Number.isFinite(data.budgetAmount) ||
    data.budgetAmount < 0
  ) {
    errors.push('invalid budgetAmount');
  }
  for (const numKey of ['awardAmount', 'reimbursedAmount', 'reimbursementRate', 'daysRemaining', 'sourceFiscalYear']) {
    if (
      numKey in data &&
      (typeof data[numKey] !== 'number' || !Number.isFinite(data[numKey] as number))
    ) {
      errors.push(`invalid ${numKey}`);
    }
  }
  if (
    typeof data.tenderMethod !== 'string' ||
    data.tenderMethod.length === 0 ||
    data.tenderMethod.length > 200
  ) {
    errors.push('invalid tenderMethod');
  }
  if (
    typeof data.awardMethod !== 'string' ||
    data.awardMethod.length === 0 ||
    data.awardMethod.length > 200
  ) {
    errors.push('invalid awardMethod');
  }
  if (
    'paymentFrequency' in data &&
    (typeof data.paymentFrequency !== 'string' ||
      !['once', 'monthly', 'quarterly', 'semiannual', 'milestone'].includes(data.paymentFrequency))
  ) {
    errors.push('invalid paymentFrequency');
  }
  if (
    typeof data.currentStageId !== 'string' ||
    ![
      'stage_1_prep',
      'stage_2_tender',
      'stage_3_award',
      'stage_4_execution',
      'stage_5_acceptance'
    ].includes(data.currentStageId)
  ) {
    errors.push('invalid currentStageId');
  }
  if (
    typeof data.currentStageName !== 'string' ||
    data.currentStageName.length === 0 ||
    data.currentStageName.length > 100
  ) {
    errors.push('invalid currentStageName');
  }
  if (
    typeof data.progressPercentage !== 'number' ||
    !Number.isFinite(data.progressPercentage) ||
    data.progressPercentage < 0 ||
    data.progressPercentage > 100
  ) {
    errors.push('invalid progressPercentage');
  }
  if (typeof data.createdAt !== 'string' || data.createdAt.length > 60) {
    errors.push('invalid createdAt');
  }
  if (typeof data.updatedAt !== 'string' || data.updatedAt.length > 60) {
    errors.push('invalid updatedAt');
  }
  if (
    'tags' in data &&
    (!Array.isArray(data.tags) ||
      data.tags.length > 20 ||
      (data.tags.length > 0 && typeof data.tags[0] !== 'string'))
  ) {
    errors.push('invalid tags');
  }
  if ('followOnExpansion' in data) {
    const fe = data.followOnExpansion;
    if (!isPlainObject(fe)) {
      errors.push('invalid followOnExpansion');
    } else {
      const feAllowed = new Set([
        'enabled',
        'status',
        'expansionNumber',
        'statutoryBasis',
        'maxExpansionAmount',
        'expansionAmount',
        'expansionPeriodStart',
        'expansionPeriodEnd',
        'notes',
        'milestones'
      ]);
      for (const req of ['enabled', 'status', 'statutoryBasis', 'milestones']) {
        if (!(req in fe)) errors.push(`followOnExpansion missing ${req}`);
      }
      for (const fk of Object.keys(fe)) {
        if (!feAllowed.has(fk)) errors.push(`followOnExpansion unexpected key: ${fk}`);
      }
      if (typeof fe.enabled !== 'boolean') errors.push('followOnExpansion invalid enabled');
      if (
        typeof fe.status !== 'string' ||
        !['planned', 'in_progress', 'completed', 'waived'].includes(fe.status)
      ) {
        errors.push('followOnExpansion invalid status');
      }
      if (typeof fe.statutoryBasis !== 'string' || fe.statutoryBasis.length > 300) {
        errors.push('followOnExpansion invalid statutoryBasis');
      }
      if (
        !Array.isArray(fe.milestones) ||
        fe.milestones.length > 20 ||
        (fe.milestones.length > 0 && !isPlainObject(fe.milestones[0]))
      ) {
        errors.push('followOnExpansion invalid milestones');
      }
    }
  }
  if (
    typeof data.createdByUid !== 'string' ||
    data.createdByUid.length === 0 ||
    data.createdByUid.length > 128
  ) {
    errors.push('invalid createdByUid');
  }
  if (
    typeof data.createdByEmail !== 'string' ||
    data.createdByEmail.length === 0 ||
    data.createdByEmail.length > 200
  ) {
    errors.push('invalid createdByEmail');
  }
  const strMaxLens: Array<[string, number]> = [
    ['legalBasisArticle', 500],
    ['contractorName', 200],
    ['contractorContact', 200],
    ['contractorEmail', 200],
    ['contractStartDate', 40],
    ['contractEndDate', 40],
    ['driveRootFolderId', 200],
    ['driveRootFolderUrl', 1000],
    ['spreadsheetId', 200],
    ['spreadsheetUrl', 1000],
    ['nextDeadlineNode', 200],
    ['nextDeadlineDate', 40],
    ['memo', 4000],
    ['parentCaseId', 128],
    ['parentCaseNumber', 100],
    ['createdByName', 120],
    ['assignedToEmail', 200],
    ['assignedToName', 120]
  ];
  for (const [k, maxLen] of strMaxLens) {
    if (k in data && (typeof data[k] !== 'string' || (data[k] as string).length > maxLen)) {
      errors.push(`invalid ${k}`);
    }
  }
  const allowedSet = new Set<string>(TEAM_CASE_ALLOWED_KEYS);
  for (const key of Object.keys(data)) {
    if (!allowedSet.has(key)) {
      errors.push(`unexpected key: ${key}`);
    }
  }
  return errors;
}

export function serializeTeamCaseChecked(
  c: ProcurementCase,
  fallbackUser: User,
  existingServerCreatedAt?: unknown,
  existingCreator?: {
    createdByUid?: string;
    createdByEmail?: string;
    assignedToEmail?: string;
  },
  resolvedBudgetCode?: string,
  contextLabel = 'Case_Master'
): Record<string, unknown> {
  const payload = serializeTeamCaseForFirestore(
    c,
    fallbackUser,
    existingServerCreatedAt,
    existingCreator,
    resolvedBudgetCode
  );
  const docId = typeof payload.id === 'string' ? payload.id : sanitizeDocId(c.id);
  const schemaErrs = validateSerializedTeamCasePayload(payload, TEAM_WORKSPACE_ID, docId);
  if (schemaErrs.length > 0) {
    // 2026-12-10：改為 error 等級，否則欄位不合規則時只會在 Console 留一條
    // warn，寫入失敗後 Firestore 又只回籠統的權限不足，完全無法定位。
    console.error(`[Firestore ${contextLabel} schema check]`, docId, schemaErrs);
  }
  return payload;
}

export function serializeCaseTimelineNodeForFirestore(
  caseItem: ProcurementCase,
  node: TimelineNode,
  existingServerCreatedAt?: unknown
): Record<string, unknown> {
  const cleanCaseId = sanitizeDocId(caseItem.id);
  const cleanCode = clampString(node.code, 20).trim() || '1-1';
  const timelineId = makeNormalizedChildDocId(cleanCaseId, cleanCode);
  const validStages: StageId[] = [
    'stage_1_prep',
    'stage_2_tender',
    'stage_3_award',
    'stage_4_execution',
    'stage_5_acceptance'
  ];
  const validStatuses: NodeStatus[] = [
    'completed',
    'in_progress',
    'upcoming',
    'overdue',
    'skipped'
  ];

  const raw: Record<string, unknown> = {
    id: timelineId,
    workspaceId: TEAM_WORKSPACE_ID,
    caseId: cleanCaseId,
    caseNumber: clampString(caseItem.caseNumber, 100).trim() || cleanCaseId.slice(0, 100),
    caseName: clampString(caseItem.caseName, 300).trim() || '未命名採購案',
    code: cleanCode,
    name: clampString(node.name, 200).trim() || cleanCode,
    stageId: validStages.includes(node.stageId) ? node.stageId : 'stage_1_prep',
    stageName: clampString(node.stageName, 100).trim() || '1. 準備/需求階段',
    description: node.description ? clampString(node.description, 1000) : undefined,
    legalReference: node.legalReference ? clampString(node.legalReference, 500) : undefined,
    isRequired: Boolean(node.isRequired),
    isEnabled: Boolean(node.isEnabled),
    targetDate: clampString(node.targetDate, 40),
    actualDate: node.actualDate ? clampString(node.actualDate, 40) : undefined,
    alertDaysAhead:
      typeof node.alertDaysAhead === 'number' && Number.isFinite(node.alertDaysAhead)
        ? Math.min(365, Math.max(0, node.alertDaysAhead))
        : 7,
    status: validStatuses.includes(node.status) ? node.status : 'upcoming',
    notes: node.notes ? clampString(node.notes, 2000) : undefined,
    driveSubfolderName: node.driveSubfolderName
      ? clampString(node.driveSubfolderName, 120)
      : undefined,
    driveUrl: node.driveUrl ? clampString(node.driveUrl, 1000) : undefined,
    driveMatchedFileName: node.driveMatchedFileName
      ? clampString(node.driveMatchedFileName, 400)
      : undefined,
    driveMatchedFileUrl: node.driveMatchedFileUrl
      ? clampString(node.driveMatchedFileUrl, 1000)
      : undefined,
    driveVerifiedAt: node.driveVerifiedAt ? clampString(node.driveVerifiedAt, 60) : undefined,
    calendarEventId: node.calendarEventId ? clampString(node.calendarEventId, 200) : undefined,
    updatedAt: clampString(caseItem.updatedAt, 60).trim() || new Date().toISOString(),
    serverCreatedAt: isFirestoreTimestamp(existingServerCreatedAt)
      ? existingServerCreatedAt
      : serverTimestamp(),
    serverUpdatedAt: serverTimestamp()
  };

  const serialized = stripUndefinedDeep(raw) as Record<string, unknown>;
  // 2026-12-21：線上 rules 的 timelineUpdateAllowed 限制文件 keys <= 24，
  // 但 create 白名單有 27 欄。預設節點 20 欄，Drive 檢核補上 actualDate +
  // driveUrl/driveMatchedFileName/driveMatchedFileUrl/driveVerifiedAt 後變 25 欄，
  // 更新被 Missing or insufficient permissions 擋下、完成狀態被雲端舊值覆寫。
  // 超限時依序捨棄可重建欄位：driveUrl（與 driveMatchedFileUrl 重複）、
  // description/legalReference/driveSubfolderName（標準節點靜態設定，
  // docDataToTimelineNode 讀回時由 STANDARD_NODES_CONFIG 補回）。
  // 使用者資料（notes/calendarEventId/檢核證據）永不捨棄。
  const droppable = ['driveUrl', 'description', 'legalReference', 'driveSubfolderName'];
  for (const key of droppable) {
    if (Object.keys(serialized).length <= 24) break;
    delete serialized[key];
  }
  return serialized;
}

export function validateSerializedCaseTimelinePayload(
  data: Record<string, unknown>,
  workspaceId: string = TEAM_WORKSPACE_ID,
  timelineId?: string
): string[] {
  const errors: string[] = [];
  const validIdRegex = /^[a-zA-Z0-9_\-]+$/;
  const requiredKeys = [
    'id',
    'workspaceId',
    'caseId',
    'caseNumber',
    'caseName',
    'code',
    'name',
    'stageId',
    'stageName',
    'isRequired',
    'isEnabled',
    'targetDate',
    'alertDaysAhead',
    'status',
    'updatedAt',
    'serverCreatedAt',
    'serverUpdatedAt'
  ];
  for (const reqKey of requiredKeys) {
    if (!(reqKey in data)) errors.push(`missing required key: ${reqKey}`);
  }
  if (
    typeof data.id !== 'string' ||
    data.id.length === 0 ||
    !validIdRegex.test(data.id) ||
    data.id.length > 128
  ) {
    errors.push('invalid timeline id');
  } else if (timelineId && data.id !== timelineId) {
    errors.push('timeline id mismatch');
  }
  if (data.workspaceId !== workspaceId) errors.push('invalid workspaceId');
  if (
    typeof data.caseId !== 'string' ||
    data.caseId.length === 0 ||
    !validIdRegex.test(data.caseId) ||
    data.caseId.length > 128
  ) {
    errors.push('invalid caseId');
  }
  if (
    typeof data.caseNumber !== 'string' ||
    data.caseNumber.length === 0 ||
    data.caseNumber.length > 100
  ) {
    errors.push('invalid caseNumber');
  }
  if (
    typeof data.caseName !== 'string' ||
    data.caseName.length === 0 ||
    data.caseName.length > 300
  ) {
    errors.push('invalid caseName');
  }
  if (typeof data.code !== 'string' || data.code.length === 0 || data.code.length > 20) {
    errors.push('invalid code');
  }
  if (typeof data.name !== 'string' || data.name.length === 0 || data.name.length > 200) {
    errors.push('invalid name');
  }
  if (
    typeof data.stageId !== 'string' ||
    ![
      'stage_1_prep',
      'stage_2_tender',
      'stage_3_award',
      'stage_4_execution',
      'stage_5_acceptance'
    ].includes(data.stageId)
  ) {
    errors.push('invalid stageId');
  }
  if (
    typeof data.stageName !== 'string' ||
    data.stageName.length === 0 ||
    data.stageName.length > 100
  ) {
    errors.push('invalid stageName');
  }
  if (typeof data.isRequired !== 'boolean') errors.push('invalid isRequired');
  if (typeof data.isEnabled !== 'boolean') errors.push('invalid isEnabled');
  if (typeof data.targetDate !== 'string' || data.targetDate.length > 40) {
    errors.push('invalid targetDate');
  }
  if (
    typeof data.alertDaysAhead !== 'number' ||
    !Number.isFinite(data.alertDaysAhead) ||
    data.alertDaysAhead < 0 ||
    data.alertDaysAhead > 365
  ) {
    errors.push('invalid alertDaysAhead');
  }
  if (
    typeof data.status !== 'string' ||
    !['completed', 'in_progress', 'upcoming', 'overdue', 'skipped'].includes(data.status)
  ) {
    errors.push('invalid status');
  }
  if (typeof data.updatedAt !== 'string' || data.updatedAt.length > 60) {
    errors.push('invalid updatedAt');
  }
  const optStrings: Array<[string, number]> = [
    ['description', 1000],
    ['legalReference', 500],
    ['actualDate', 40],
    ['notes', 2000],
    ['driveSubfolderName', 120],
    ['driveUrl', 1000],
    ['driveMatchedFileName', 400],
    ['driveMatchedFileUrl', 1000],
    ['driveVerifiedAt', 60],
    ['calendarEventId', 200]
  ];
  for (const [k, maxLen] of optStrings) {
    if (k in data && (typeof data[k] !== 'string' || (data[k] as string).length > maxLen)) {
      errors.push(`invalid ${k}`);
    }
  }
  const allowed = new Set<string>(TEAM_TIMELINE_ALLOWED_KEYS);
  for (const k of Object.keys(data)) {
    if (!allowed.has(k)) errors.push(`unexpected key: ${k}`);
  }
  return errors;
}

export function serializePaymentReimbursementForFirestore(
  caseItem: ProcurementCase,
  inst: PerformancePaymentInstallment,
  resolvedBudgetCode?: string,
  existingServerCreatedAt?: unknown
): Record<string, unknown> {
  const cleanCaseId = sanitizeDocId(caseItem.id);
  const rawInstId = clampString(inst.id, 128).trim() || `inst-${inst.periodIndex || 1}`;
  const paymentId = makeNormalizedChildDocId(cleanCaseId, rawInstId);
  const validFreq = ['once', 'monthly', 'quarterly', 'semiannual', 'milestone'];
  const validStatus = ['scheduled', 'pending_review', 'reimbursing', 'paid'];
  const rawYear = Number(caseItem.fiscalYear) || 116;
  const fiscalYear = Math.min(250, Math.max(90, Math.round(rawYear)));
  const effectiveBudgetCode = (resolvedBudgetCode ?? caseItem.budgetCode)?.trim();

  const raw: Record<string, unknown> = {
    id: paymentId,
    workspaceId: TEAM_WORKSPACE_ID,
    caseId: cleanCaseId,
    fiscalYear,
    caseNumber: clampString(caseItem.caseNumber, 100).trim() || cleanCaseId.slice(0, 100),
    caseName: clampString(caseItem.caseName, 300).trim() || '未命名採購案',
    budgetItemId: caseItem.budgetItemId ? clampString(caseItem.budgetItemId, 128) : undefined,
    budgetCode:
      caseItem.budgetItemId && effectiveBudgetCode
        ? clampString(effectiveBudgetCode, 100)
        : undefined,
    paymentFrequency:
      caseItem.paymentFrequency && validFreq.includes(caseItem.paymentFrequency)
        ? caseItem.paymentFrequency
        : 'once',
    installmentId: rawInstId,
    periodIndex: Math.min(120, Math.max(1, Math.round(Number(inst.periodIndex) || 1))),
    periodLabel: clampString(inst.periodLabel, 200).trim() || `第 ${inst.periodIndex || 1} 期`,
    dueDate: clampString(inst.dueDate, 40),
    plannedAmount:
      typeof inst.plannedAmount === 'number' && Number.isFinite(inst.plannedAmount)
        ? Math.max(0, inst.plannedAmount)
        : 0,
    inspectionDate: inst.inspectionDate ? clampString(inst.inspectionDate, 40) : undefined,
    invoiceReceivedDate: inst.invoiceReceivedDate
      ? clampString(inst.invoiceReceivedDate, 40)
      : undefined,
    statutoryPayDeadline: inst.statutoryPayDeadline
      ? clampString(inst.statutoryPayDeadline, 40)
      : undefined,
    reimbursedDate: inst.reimbursedDate ? clampString(inst.reimbursedDate, 40) : undefined,
    reimbursedAmount:
      typeof inst.reimbursedAmount === 'number' && Number.isFinite(inst.reimbursedAmount)
        ? Math.max(0, inst.reimbursedAmount)
        : 0,
    voucherNo: inst.voucherNo ? clampString(inst.voucherNo, 120) : undefined,
    status: validStatus.includes(inst.status) ? inst.status : 'scheduled',
    notes: inst.notes ? clampString(inst.notes, 2000) : undefined,
    updatedAt: clampString(caseItem.updatedAt, 60).trim() || new Date().toISOString(),
    serverCreatedAt: isFirestoreTimestamp(existingServerCreatedAt)
      ? existingServerCreatedAt
      : serverTimestamp(),
    serverUpdatedAt: serverTimestamp()
  };

  return stripUndefinedDeep(raw);
}

export function validateSerializedPaymentReimbursementPayload(
  data: Record<string, unknown>,
  workspaceId: string = TEAM_WORKSPACE_ID,
  paymentId?: string
): string[] {
  const errors: string[] = [];
  const validIdRegex = /^[a-zA-Z0-9_\-]+$/;
  const requiredKeys = [
    'id',
    'workspaceId',
    'caseId',
    'fiscalYear',
    'caseNumber',
    'caseName',
    'paymentFrequency',
    'installmentId',
    'periodIndex',
    'periodLabel',
    'dueDate',
    'plannedAmount',
    'reimbursedAmount',
    'status',
    'updatedAt',
    'serverCreatedAt',
    'serverUpdatedAt'
  ];
  for (const reqKey of requiredKeys) {
    if (!(reqKey in data)) errors.push(`missing required key: ${reqKey}`);
  }
  if (
    typeof data.id !== 'string' ||
    data.id.length === 0 ||
    !validIdRegex.test(data.id) ||
    data.id.length > 128
  ) {
    errors.push('invalid payment id');
  } else if (paymentId && data.id !== paymentId) {
    errors.push('payment id mismatch');
  }
  if (data.workspaceId !== workspaceId) errors.push('invalid workspaceId');
  if (
    typeof data.caseId !== 'string' ||
    data.caseId.length === 0 ||
    !validIdRegex.test(data.caseId) ||
    data.caseId.length > 128
  ) {
    errors.push('invalid caseId');
  }
  if (
    typeof data.fiscalYear !== 'number' ||
    !Number.isInteger(data.fiscalYear) ||
    data.fiscalYear < 90 ||
    data.fiscalYear > 250
  ) {
    errors.push('invalid fiscalYear');
  }
  if (
    typeof data.caseNumber !== 'string' ||
    data.caseNumber.length === 0 ||
    data.caseNumber.length > 100
  ) {
    errors.push('invalid caseNumber');
  }
  if (
    typeof data.caseName !== 'string' ||
    data.caseName.length === 0 ||
    data.caseName.length > 300
  ) {
    errors.push('invalid caseName');
  }
  if (
    typeof data.paymentFrequency !== 'string' ||
    !['once', 'monthly', 'quarterly', 'semiannual', 'milestone'].includes(data.paymentFrequency)
  ) {
    errors.push('invalid paymentFrequency');
  }
  if (
    typeof data.installmentId !== 'string' ||
    data.installmentId.length === 0 ||
    data.installmentId.length > 128
  ) {
    errors.push('invalid installmentId');
  }
  if (
    typeof data.periodIndex !== 'number' ||
    !Number.isInteger(data.periodIndex) ||
    data.periodIndex < 1 ||
    data.periodIndex > 120
  ) {
    errors.push('invalid periodIndex');
  }
  if (
    typeof data.periodLabel !== 'string' ||
    data.periodLabel.length === 0 ||
    data.periodLabel.length > 200
  ) {
    errors.push('invalid periodLabel');
  }
  if (typeof data.dueDate !== 'string' || data.dueDate.length > 40) {
    errors.push('invalid dueDate');
  }
  if (
    typeof data.plannedAmount !== 'number' ||
    !Number.isFinite(data.plannedAmount) ||
    data.plannedAmount < 0
  ) {
    errors.push('invalid plannedAmount');
  }
  if (
    typeof data.reimbursedAmount !== 'number' ||
    !Number.isFinite(data.reimbursedAmount) ||
    data.reimbursedAmount < 0
  ) {
    errors.push('invalid reimbursedAmount');
  }
  if (
    typeof data.status !== 'string' ||
    !['scheduled', 'pending_review', 'reimbursing', 'paid'].includes(data.status)
  ) {
    errors.push('invalid payment status');
  }
  if (typeof data.updatedAt !== 'string' || data.updatedAt.length > 60) {
    errors.push('invalid updatedAt');
  }
  const allowed = new Set<string>(TEAM_PAYMENT_ALLOWED_KEYS);
  for (const k of Object.keys(data)) {
    if (!allowed.has(k)) errors.push(`unexpected key: ${k}`);
  }
  return errors;
}

export const TEAM_WORKSPACE_ROOT_ALLOWED_KEYS = [
  'id',
  'workspaceId',
  'name',
  'schemaVersion',
  'initialized',
  'serverCreatedAt',
  'serverUpdatedAt'
] as const;

export const TEAM_META_ALLOWED_KEYS = [
  'workspaceId',
  'initialized',
  'schemaVersion',
  'sheetUrl',
  'lastDriveSyncAt',
  'sharedDriveRootFolderId',
  'sharedDriveRootFolderUrl',
  'sharedDriveOwnerEmail',
  'sharedYearFolderIds',
  'serverCreatedAt',
  'serverUpdatedAt'
] as const;

export const TEAM_MEMBER_ALLOWED_KEYS = [
  'id',
  'workspaceId',
  'email',
  'displayName',
  'title',
  'role',
  'status',
  'permissions',
  'addedByEmail',
  'createdAt',
  'updatedAt',
  'serverCreatedAt',
  'serverUpdatedAt'
] as const;

export const TEAM_HISTORY_ALLOWED_KEYS = [
  'id',
  'workspaceId',
  'timestamp',
  'rocDateTime',
  'action',
  'fiscalYear',
  'budgetCode',
  'caseNumber',
  'caseName',
  'category',
  'budgetAmount',
  'awardAmount',
  'reimbursedAmount',
  'lastStageName',
  'contractorName',
  'driveCleanupStatus',
  'operatorEmail',
  'note',
  'serverCreatedAt'
] as const;

export const TEAM_CASE_ALLOWED_KEYS = [
  'id',
  'workspaceId',
  'caseNumber',
  'caseName',
  'category',
  'fiscalYear',
  'budgetItemId',
  'budgetCode',
  'budgetAmount',
  'awardAmount',
  'reimbursedAmount',
  'reimbursementRate',
  'tenderMethod',
  'awardMethod',
  'noReservePrice',
  'hasPreInspection',
  'legalBasisArticle',
  'contractorName',
  'contractorContact',
  'contractorEmail',
  'contractStartDate',
  'contractEndDate',
  'paymentFrequency',
  'driveRootFolderId',
  'driveRootFolderUrl',
  'spreadsheetId',
  'spreadsheetUrl',
  'currentStageId',
  'currentStageName',
  'nextDeadlineNode',
  'nextDeadlineDate',
  'daysRemaining',
  'progressPercentage',
  'createdAt',
  'updatedAt',
  'tags',
  'memo',
  'hasFollowOnExpansion',
  'followOnExpansion',
  'isCarryover',
  'sourceFiscalYear',
  'parentCaseId',
  'parentCaseNumber',
  'createdByUid',
  'createdByEmail',
  'createdByName',
  'assignedToEmail',
  'assignedToName',
  'serverCreatedAt',
  'serverUpdatedAt'
] as const;

export const TEAM_TIMELINE_ALLOWED_KEYS = [
  'id',
  'workspaceId',
  'caseId',
  'caseNumber',
  'caseName',
  'code',
  'name',
  'stageId',
  'stageName',
  'description',
  'legalReference',
  'isRequired',
  'isEnabled',
  'targetDate',
  'actualDate',
  'alertDaysAhead',
  'status',
  'notes',
  'driveSubfolderName',
  'driveUrl',
  'driveMatchedFileName',
  'driveMatchedFileUrl',
  'driveVerifiedAt',
  'calendarEventId',
  'updatedAt',
  'serverCreatedAt',
  'serverUpdatedAt'
] as const;

export const TEAM_PAYMENT_ALLOWED_KEYS = [
  'id',
  'workspaceId',
  'caseId',
  'fiscalYear',
  'caseNumber',
  'caseName',
  'budgetItemId',
  'budgetCode',
  'paymentFrequency',
  'installmentId',
  'periodIndex',
  'periodLabel',
  'dueDate',
  'plannedAmount',
  'inspectionDate',
  'invoiceReceivedDate',
  'statutoryPayDeadline',
  'reimbursedDate',
  'reimbursedAmount',
  'voucherNo',
  'status',
  'notes',
  'updatedAt',
  'serverCreatedAt',
  'serverUpdatedAt'
] as const;

export const TEAM_BUDGET_ALLOWED_KEYS = [
  'id',
  'workspaceId',
  'fiscalYear',
  'budgetCode',
  'subjectName',
  'accountType',
  'budgetSource',
  'planPrefix',
  'branchPlan',
  'primaryCategory',
  'secondaryCategory',
  'unit',
  'quantity',
  'unitPrice',
  'approvedAmount',
  'adjustedAmount',
  'totalBudget',
  'committedAmount',
  'contractSavings',
  'reimbursedAmount',
  'remainingAvailable',
  'commitRate',
  'executionRate',
  'linkedCaseCount',
  'lastYearApproved',
  'lastYearExecuted',
  'targetUtilizationRate',
  'isRecurring',
  'notes',
  'updatedAt',
  'serverCreatedAt',
  'serverUpdatedAt'
] as const;

export const TEAM_BUDGET_ROLLUP_ONLY_KEYS = [
  'totalBudget',
  'committedAmount',
  'contractSavings',
  'reimbursedAmount',
  'remainingAvailable',
  'commitRate',
  'executionRate',
  'linkedCaseCount',
  'updatedAt',
  'serverUpdatedAt'
] as const;

export const BILLING_ONLY_CASE_UPDATE_KEYS = new Set([
  'paymentFrequency',
  'contractStartDate',
  'contractEndDate',
  'reimbursedAmount',
  'reimbursementRate',
  'updatedAt',
  'serverUpdatedAt'
]);

export const CREATE_ONLY_CASE_UPDATE_KEYS = new Set([
  'driveRootFolderId',
  'driveRootFolderUrl',
  'spreadsheetId',
  'spreadsheetUrl',
  'updatedAt',
  'serverUpdatedAt'
]);

export const BUDGET_ONLY_CASE_UPDATE_KEYS = new Set([
  'budgetItemId',
  'budgetCode',
  'updatedAt',
  'serverUpdatedAt'
]);

export interface ExistingCloudCaseMeta {
  serverCreatedAt?: unknown;
  hasValidServerCreatedAt: boolean;
  createdByUid?: string;
  createdByEmail?: string;
  assignedToEmail?: string;
  budgetCode?: string;
  id?: string;
  workspaceId?: string;
  keys: string[];
}

export interface ExistingCloudBudgetMeta {
  serverCreatedAt?: unknown;
  hasValidServerCreatedAt: boolean;
  id?: string;
  workspaceId?: string;
  keys: string[];
}

export interface ExistingCloudChildMeta {
  serverCreatedAt?: unknown;
  hasValidServerCreatedAt: boolean;
  id?: string;
  workspaceId?: string;
  caseId?: string;
  code?: string;
  keys: string[];
}

export function extractCaseCloudMeta(data: Record<string, unknown>): ExistingCloudCaseMeta {
  const hasValidServerCreatedAt = isFirestoreTimestamp(data.serverCreatedAt);
  const rawUid = typeof data.createdByUid === 'string' ? data.createdByUid.trim() : '';
  const rawEmail = typeof data.createdByEmail === 'string' ? data.createdByEmail.trim() : '';
  return {
    serverCreatedAt: hasValidServerCreatedAt ? data.serverCreatedAt : undefined,
    hasValidServerCreatedAt,
    createdByUid: rawUid.length > 0 && rawUid.length <= 128 ? rawUid : undefined,
    createdByEmail: rawEmail.length > 0 && rawEmail.length <= 200 ? rawEmail : undefined,
    assignedToEmail:
      typeof data.assignedToEmail === 'string' && data.assignedToEmail.trim()
        ? data.assignedToEmail.trim()
        : undefined,
    budgetCode:
      typeof data.budgetCode === 'string' && data.budgetCode.trim()
        ? data.budgetCode.trim()
        : undefined,
    id: typeof data.id === 'string' ? data.id : undefined,
    workspaceId: typeof data.workspaceId === 'string' ? data.workspaceId : undefined,
    keys: Object.keys(data)
  };
}

export function extractBudgetCloudMeta(data: Record<string, unknown>): ExistingCloudBudgetMeta {
  const hasValidServerCreatedAt = isFirestoreTimestamp(data.serverCreatedAt);
  return {
    serverCreatedAt: hasValidServerCreatedAt ? data.serverCreatedAt : undefined,
    hasValidServerCreatedAt,
    id: typeof data.id === 'string' ? data.id : undefined,
    workspaceId: typeof data.workspaceId === 'string' ? data.workspaceId : undefined,
    keys: Object.keys(data)
  };
}

export function extractChildCloudMeta(data: Record<string, unknown>): ExistingCloudChildMeta {
  const hasValidServerCreatedAt = isFirestoreTimestamp(data.serverCreatedAt);
  return {
    serverCreatedAt: hasValidServerCreatedAt ? data.serverCreatedAt : undefined,
    hasValidServerCreatedAt,
    id: typeof data.id === 'string' ? data.id : undefined,
    workspaceId: typeof data.workspaceId === 'string' ? data.workspaceId : undefined,
    caseId: typeof data.caseId === 'string' ? data.caseId : undefined,
    code: typeof data.code === 'string' ? data.code : undefined,
    keys: Object.keys(data)
  };
}

export function buildTeamCaseUpdatePayload(params: {
  caseItem: ProcurementCase;
  fallbackUser: User;
  existingMeta?: ExistingCloudCaseMeta;
  access?: WorkspaceAccessState;
  resolvedBudgetCode?: string;
}): {
  payload: Record<string, unknown>;
  nextMeta: ExistingCloudCaseMeta;
  serialized: Record<string, unknown>;
} {
  const { caseItem, fallbackUser, existingMeta, access, resolvedBudgetCode } = params;
  const docId = sanitizeDocId(caseItem.id);
  const isAdmin = !access || access.role === 'admin';
  const canEditAll = Boolean(access?.permissions.canEditAllCases);
  const canEditOwn = Boolean(access?.permissions.canEditOwnCases);
  const canManageBillingOnly =
    !isAdmin && !canEditAll && !canEditOwn && Boolean(access?.permissions.canManageBilling);
  const canCreateCaseOnly =
    !isAdmin &&
    !canEditAll &&
    !canEditOwn &&
    !canManageBillingOnly &&
    Boolean(access?.permissions.canCreateCase);
  const canManageBudgetsOnly =
    !isAdmin &&
    !canEditAll &&
    !canEditOwn &&
    !canManageBillingOnly &&
    !canCreateCaseOnly &&
    Boolean(access?.permissions.canManageBudgets);
  const canChangeAssignee = isAdmin || canEditAll;

  const serialized = serializeTeamCaseForFirestore(
    { ...caseItem, id: docId },
    fallbackUser,
    existingMeta?.serverCreatedAt,
    existingMeta
      ? {
          createdByUid: existingMeta.createdByUid,
          createdByEmail: existingMeta.createdByEmail,
          assignedToEmail: existingMeta.assignedToEmail
        }
      : undefined,
    resolvedBudgetCode
  );

  const payload: Record<string, unknown> = {};
  const existingKeys = new Set(existingMeta?.keys || []);

  const restrictedUpdateKeys = canManageBillingOnly
    ? BILLING_ONLY_CASE_UPDATE_KEYS
    : canCreateCaseOnly
      ? CREATE_ONLY_CASE_UPDATE_KEYS
      : canManageBudgetsOnly
        ? BUDGET_ONLY_CASE_UPDATE_KEYS
        : null;

  if (restrictedUpdateKeys) {
    for (const key of restrictedUpdateKeys) {
      if (key === 'serverUpdatedAt') {
        payload.serverUpdatedAt = serverTimestamp();
      } else if (key in serialized) {
        payload[key] = serialized[key];
      } else if (existingKeys.has(key)) {
        payload[key] = deleteField();
      }
    }
    // 2026-12-16 治本：舊文件內嵌 nodes/installments 一併移除
    for (const legacyKey of ['nodes', 'installments']) {
      if (existingKeys.has(legacyKey)) payload[legacyKey] = deleteField();
    }
    const resultingKeys = new Set<string>(existingKeys);
    resultingKeys.delete('nodes');
    resultingKeys.delete('installments');
    for (const key of restrictedUpdateKeys) {
      if (key === 'serverUpdatedAt' || key in serialized) {
        resultingKeys.add(key);
      } else {
        resultingKeys.delete(key);
      }
    }
    return {
      payload,
      serialized,
      nextMeta: {
        serverCreatedAt: existingMeta?.serverCreatedAt,
        hasValidServerCreatedAt: Boolean(existingMeta?.hasValidServerCreatedAt),
        createdByUid: existingMeta?.createdByUid,
        createdByEmail: existingMeta?.createdByEmail,
        assignedToEmail: existingMeta?.assignedToEmail,
        budgetCode: canManageBudgetsOnly
          ? typeof serialized.budgetCode === 'string'
            ? serialized.budgetCode
            : undefined
          : existingMeta?.budgetCode,
        id: existingMeta?.id,
        workspaceId: existingMeta?.workspaceId,
        keys: Array.from(resultingKeys)
      }
    };
  }

  const protectedImmutableKeys = new Set([
    'id',
    'workspaceId',
    'createdByUid',
    'createdByEmail',
    'serverCreatedAt',
    'serverUpdatedAt'
  ]);

  for (const [k, v] of Object.entries(serialized)) {
    if (protectedImmutableKeys.has(k)) continue;
    if (!canChangeAssignee && (k === 'assignedToEmail' || k === 'assignedToName')) {
      continue;
    }
    payload[k] = v;
  }

  if (isAdmin && existingMeta?.id !== docId) {
    payload.id = docId;
  }
  if (isAdmin && existingMeta?.workspaceId !== TEAM_WORKSPACE_ID) {
    payload.workspaceId = TEAM_WORKSPACE_ID;
  }
  if (isAdmin && (!existingMeta?.createdByUid || !existingMeta.createdByUid.trim())) {
    payload.createdByUid = serialized.createdByUid;
  }
  if (isAdmin && (!existingMeta?.createdByEmail || !existingMeta.createdByEmail.trim())) {
    payload.createdByEmail = serialized.createdByEmail;
  }
  if (isAdmin && !existingMeta?.hasValidServerCreatedAt) {
    payload.serverCreatedAt = serverTimestamp();
  }

  payload.serverUpdatedAt = serverTimestamp();

  const allowedCaseKeySet = new Set<string>(TEAM_CASE_ALLOWED_KEYS);
  for (const oldKey of existingKeys) {
    if (protectedImmutableKeys.has(oldKey)) continue;
    if (!isAdmin && !allowedCaseKeySet.has(oldKey) && oldKey !== 'nodes' && oldKey !== 'installments') continue;
    if (!canChangeAssignee && (oldKey === 'assignedToEmail' || oldKey === 'assignedToName')) {
      continue;
    }
    if (!(oldKey in serialized)) {
      payload[oldKey] = deleteField();
    }
  }

  const resultingKeys = new Set<string>();
  for (const k of Object.keys(serialized)) {
    if (!canChangeAssignee && (k === 'assignedToEmail' || k === 'assignedToName')) {
      if (existingKeys.has(k)) resultingKeys.add(k);
      continue;
    }
    resultingKeys.add(k);
  }
  if (existingMeta?.hasValidServerCreatedAt || isAdmin) {
    resultingKeys.add('serverCreatedAt');
  }
  resultingKeys.add('serverUpdatedAt');

  return {
    payload,
    serialized,
    nextMeta: {
      serverCreatedAt: existingMeta?.serverCreatedAt,
      hasValidServerCreatedAt: Boolean(existingMeta?.hasValidServerCreatedAt || isAdmin),
      createdByUid:
        existingMeta?.createdByUid ||
        (typeof serialized.createdByUid === 'string' ? serialized.createdByUid : undefined),
      createdByEmail:
        existingMeta?.createdByEmail ||
        (typeof serialized.createdByEmail === 'string' ? serialized.createdByEmail : undefined),
      assignedToEmail: canChangeAssignee
        ? typeof serialized.assignedToEmail === 'string'
          ? serialized.assignedToEmail
          : undefined
        : existingMeta?.assignedToEmail,
      budgetCode: typeof serialized.budgetCode === 'string' ? serialized.budgetCode : undefined,
      id: existingMeta?.id === docId || isAdmin ? docId : existingMeta?.id,
      workspaceId:
        existingMeta?.workspaceId === TEAM_WORKSPACE_ID || isAdmin
          ? TEAM_WORKSPACE_ID
          : existingMeta?.workspaceId,
      keys: Array.from(resultingKeys)
    }
  };
}

export function buildCaseTimelineUpdatePayload(params: {
  caseItem: ProcurementCase;
  node: TimelineNode;
  existingMeta?: ExistingCloudChildMeta;
  isAdmin: boolean;
}): {
  payload: Record<string, unknown>;
  nextMeta: ExistingCloudChildMeta;
  serialized: Record<string, unknown>;
} {
  const { caseItem, node, existingMeta, isAdmin } = params;
  const serialized = serializeCaseTimelineNodeForFirestore(
    caseItem,
    node,
    existingMeta?.serverCreatedAt
  );
  const docId = String(serialized.id);
  const cleanCaseId = String(serialized.caseId);
  const cleanCode = String(serialized.code);

  const protectedKeys = new Set([
    'id',
    'workspaceId',
    'caseId',
    'code',
    'serverCreatedAt',
    'serverUpdatedAt'
  ]);
  const payload: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(serialized)) {
    if (protectedKeys.has(k)) continue;
    payload[k] = v;
  }
  if (isAdmin && existingMeta?.id !== docId) payload.id = docId;
  if (isAdmin && existingMeta?.workspaceId !== TEAM_WORKSPACE_ID) {
    payload.workspaceId = TEAM_WORKSPACE_ID;
  }
  if (isAdmin && existingMeta?.caseId !== cleanCaseId) payload.caseId = cleanCaseId;
  if (isAdmin && existingMeta?.code !== cleanCode) payload.code = cleanCode;
  if (isAdmin && !existingMeta?.hasValidServerCreatedAt) {
    payload.serverCreatedAt = serverTimestamp();
  }
  payload.serverUpdatedAt = serverTimestamp();

  const existingKeys = new Set(existingMeta?.keys || []);
  const allowedSet = new Set<string>(TEAM_TIMELINE_ALLOWED_KEYS);
  for (const oldKey of existingKeys) {
    if (protectedKeys.has(oldKey)) continue;
    if (!isAdmin && !allowedSet.has(oldKey)) continue;
    if (!(oldKey in serialized)) {
      payload[oldKey] = deleteField();
    }
  }

  return {
    payload,
    serialized,
    nextMeta: {
      serverCreatedAt: existingMeta?.serverCreatedAt,
      hasValidServerCreatedAt: Boolean(existingMeta?.hasValidServerCreatedAt || isAdmin),
      id: existingMeta?.id === docId || isAdmin ? docId : existingMeta?.id,
      workspaceId:
        existingMeta?.workspaceId === TEAM_WORKSPACE_ID || isAdmin
          ? TEAM_WORKSPACE_ID
          : existingMeta?.workspaceId,
      caseId: existingMeta?.caseId === cleanCaseId || isAdmin ? cleanCaseId : existingMeta?.caseId,
      code: existingMeta?.code === cleanCode || isAdmin ? cleanCode : existingMeta?.code,
      keys: Object.keys(serialized)
    }
  };
}

export function buildPaymentReimbursementUpdatePayload(params: {
  caseItem: ProcurementCase;
  installment: PerformancePaymentInstallment;
  resolvedBudgetCode?: string;
  existingMeta?: ExistingCloudChildMeta;
  isAdmin: boolean;
}): {
  payload: Record<string, unknown>;
  nextMeta: ExistingCloudChildMeta;
  serialized: Record<string, unknown>;
} {
  const { caseItem, installment, resolvedBudgetCode, existingMeta, isAdmin } = params;
  const serialized = serializePaymentReimbursementForFirestore(
    caseItem,
    installment,
    resolvedBudgetCode,
    existingMeta?.serverCreatedAt
  );
  const docId = String(serialized.id);
  const cleanCaseId = String(serialized.caseId);

  const protectedKeys = new Set([
    'id',
    'workspaceId',
    'caseId',
    'serverCreatedAt',
    'serverUpdatedAt'
  ]);
  const payload: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(serialized)) {
    if (protectedKeys.has(k)) continue;
    payload[k] = v;
  }
  if (isAdmin && existingMeta?.id !== docId) payload.id = docId;
  if (isAdmin && existingMeta?.workspaceId !== TEAM_WORKSPACE_ID) {
    payload.workspaceId = TEAM_WORKSPACE_ID;
  }
  if (isAdmin && existingMeta?.caseId !== cleanCaseId) payload.caseId = cleanCaseId;
  if (isAdmin && !existingMeta?.hasValidServerCreatedAt) {
    payload.serverCreatedAt = serverTimestamp();
  }
  payload.serverUpdatedAt = serverTimestamp();

  const existingKeys = new Set(existingMeta?.keys || []);
  const allowedSet = new Set<string>(TEAM_PAYMENT_ALLOWED_KEYS);
  for (const oldKey of existingKeys) {
    if (protectedKeys.has(oldKey)) continue;
    if (!isAdmin && !allowedSet.has(oldKey)) continue;
    if (!(oldKey in serialized)) {
      payload[oldKey] = deleteField();
    }
  }

  return {
    payload,
    serialized,
    nextMeta: {
      serverCreatedAt: existingMeta?.serverCreatedAt,
      hasValidServerCreatedAt: Boolean(existingMeta?.hasValidServerCreatedAt || isAdmin),
      id: existingMeta?.id === docId || isAdmin ? docId : existingMeta?.id,
      workspaceId:
        existingMeta?.workspaceId === TEAM_WORKSPACE_ID || isAdmin
          ? TEAM_WORKSPACE_ID
          : existingMeta?.workspaceId,
      caseId: existingMeta?.caseId === cleanCaseId || isAdmin ? cleanCaseId : existingMeta?.caseId,
      keys: Object.keys(serialized)
    }
  };
}

export function serializeTeamBudgetForFirestore(
  b: BudgetItem,
  allCases?: ProcurementCase[],
  existingServerCreatedAt?: unknown
): Record<string, unknown> {
  const docId = sanitizeDocId(b.id);
  const rawYear = Number(b.fiscalYear) || 116;
  const fiscalYear = Math.min(250, Math.max(90, Math.round(rawYear)));
  const rollup = allCases ? computeBudgetSummary(b, allCases) : null;

  const raw: Record<string, unknown> = {
    id: docId,
    workspaceId: TEAM_WORKSPACE_ID,
    fiscalYear,
    budgetCode: clampString(b.budgetCode, 100) || docId,
    subjectName: clampString(b.subjectName, 300) || '未命名預算項目',
    accountType: b.accountType === '資本門' ? '資本門' : '經常門',
    budgetSource:
      clampString(b.budgetSource, 500) || clampString(b.subjectName, 300) || '未分類科目',
    planPrefix: b.planPrefix ? clampString(b.planPrefix, 200) : undefined,
    branchPlan: b.branchPlan ? clampString(b.branchPlan, 200) : undefined,
    primaryCategory: b.primaryCategory ? clampString(b.primaryCategory, 200) : undefined,
    secondaryCategory: b.secondaryCategory ? clampString(b.secondaryCategory, 200) : undefined,
    unit: b.unit ? clampString(b.unit, 60) : undefined,
    quantity: typeof b.quantity === 'number' && Number.isFinite(b.quantity) ? b.quantity : undefined,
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
    totalBudget: rollup ? rollup.totalBudget : undefined,
    committedAmount: rollup ? rollup.committedAmount : undefined,
    contractSavings: rollup ? rollup.contractSavings : undefined,
    reimbursedAmount: rollup ? rollup.reimbursedAmount : undefined,
    remainingAvailable: rollup ? rollup.remainingAvailable : undefined,
    commitRate: rollup ? rollup.commitRate : undefined,
    executionRate: rollup ? rollup.executionRate : undefined,
    linkedCaseCount: rollup ? rollup.linkedCases.length : undefined,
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

export function buildTeamBudgetUpdatePayload(params: {
  budgetItem: BudgetItem;
  allCases?: ProcurementCase[];
  existingMeta?: ExistingCloudBudgetMeta;
  isAdmin: boolean;
}): {
  payload: Record<string, unknown>;
  nextMeta: ExistingCloudBudgetMeta;
} {
  const { budgetItem, allCases, existingMeta, isAdmin } = params;
  const docId = sanitizeDocId(budgetItem.id);
  const serialized = serializeTeamBudgetForFirestore(
    { ...budgetItem, id: docId },
    allCases,
    existingMeta?.serverCreatedAt
  );

  const payload: Record<string, unknown> = {};
  const protectedKeys = new Set(['id', 'workspaceId', 'serverCreatedAt', 'serverUpdatedAt']);
  for (const [k, v] of Object.entries(serialized)) {
    if (protectedKeys.has(k)) continue;
    payload[k] = v;
  }

  if (isAdmin && existingMeta?.id !== docId) {
    payload.id = docId;
  }
  if (isAdmin && existingMeta?.workspaceId !== TEAM_WORKSPACE_ID) {
    payload.workspaceId = TEAM_WORKSPACE_ID;
  }
  if (isAdmin && !existingMeta?.hasValidServerCreatedAt) {
    payload.serverCreatedAt = serverTimestamp();
  }
  payload.serverUpdatedAt = serverTimestamp();

  const existingKeys = new Set(existingMeta?.keys || []);
  const allowedBudgetKeySet = new Set<string>(TEAM_BUDGET_ALLOWED_KEYS);
  for (const oldKey of existingKeys) {
    if (protectedKeys.has(oldKey)) continue;
    if (!isAdmin && !allowedBudgetKeySet.has(oldKey)) continue;
    if (!(oldKey in serialized)) {
      payload[oldKey] = deleteField();
    }
  }

  return {
    payload,
    nextMeta: {
      serverCreatedAt: existingMeta?.serverCreatedAt,
      hasValidServerCreatedAt: Boolean(existingMeta?.hasValidServerCreatedAt || isAdmin),
      id: existingMeta?.id === docId || isAdmin ? docId : existingMeta?.id,
      workspaceId:
        existingMeta?.workspaceId === TEAM_WORKSPACE_ID || isAdmin
          ? TEAM_WORKSPACE_ID
          : existingMeta?.workspaceId,
      keys: Object.keys(serialized)
    }
  };
}

export function buildTeamBudgetRollupPayload(params: {
  budgetItem: BudgetItem;
  allCases: ProcurementCase[];
}): Record<string, unknown> {
  const rollup = computeBudgetSummary(params.budgetItem, params.allCases);
  return stripUndefinedDeep({
    totalBudget: rollup.totalBudget,
    committedAmount: rollup.committedAmount,
    contractSavings: rollup.contractSavings,
    reimbursedAmount: rollup.reimbursedAmount,
    remainingAvailable: rollup.remainingAvailable,
    commitRate: rollup.commitRate,
    executionRate: rollup.executionRate,
    linkedCaseCount: rollup.linkedCases.length,
    updatedAt: clampString(params.budgetItem.updatedAt, 60).trim() || new Date().toISOString(),
    serverUpdatedAt: serverTimestamp()
  });
}

export function serializeVisualDashboardForFirestore(
  summary: VisualDashboardSummary,
  existingServerCreatedAt?: unknown
): Record<string, unknown> {
  const finite = (val: unknown, fallback = 0): number => {
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  };
  const raw: Record<string, unknown> = {
    id: 'summary',
    workspaceId: TEAM_WORKSPACE_ID,
    totalCasesCount: Math.max(0, Math.round(finite(summary.totalCasesCount, 0))),
    totalBudgetCount: Math.max(0, Math.round(finite(summary.totalBudgetCount, 0))),
    totalApprovedBudget: Math.max(0, finite(summary.totalApprovedBudget, 0)),
    totalAvailableBudget: Math.max(0, finite(summary.totalAvailableBudget, 0)),
    totalCaseBudget: Math.max(0, finite(summary.totalCaseBudget, 0)),
    totalAwardAmount: Math.max(0, finite(summary.totalAwardAmount, 0)),
    totalContractSavings: finite(summary.totalContractSavings, 0),
    totalReimbursedAmount: Math.max(0, finite(summary.totalReimbursedAmount, 0)),
    totalRemainingAvailable: finite(summary.totalRemainingAvailable, 0),
    avgProgressPercentage: Math.min(100, Math.max(0, finite(summary.avgProgressPercentage, 0))),
    reimbursementRate: Math.max(0, finite(summary.reimbursementRate, 0)),
    stageDistribution: (summary.stageDistribution || []).filter(isPlainObject).slice(0, 10),
    categoryDistribution: (summary.categoryDistribution || []).filter(isPlainObject).slice(0, 10),
    accountTypeSummary: (summary.accountTypeSummary || []).filter(isPlainObject).slice(0, 5),
    updatedAt: clampString(summary.updatedAt, 60).trim() || new Date().toISOString(),
    serverCreatedAt: isFirestoreTimestamp(existingServerCreatedAt)
      ? existingServerCreatedAt
      : serverTimestamp(),
    serverUpdatedAt: serverTimestamp()
  };
  return stripUndefinedDeep(raw);
}

export function validateSerializedVisualDashboardPayload(
  data: Record<string, unknown>,
  workspaceId: string = TEAM_WORKSPACE_ID
): string[] {
  const errors: string[] = [];
  if (data.id !== 'summary') errors.push('invalid dashboard id');
  if (data.workspaceId !== workspaceId) errors.push('invalid workspaceId');
  if (
    typeof data.totalCasesCount !== 'number' ||
    !Number.isInteger(data.totalCasesCount) ||
    data.totalCasesCount < 0
  ) {
    errors.push('invalid totalCasesCount');
  }
  if (
    typeof data.totalBudgetCount !== 'number' ||
    !Number.isInteger(data.totalBudgetCount) ||
    data.totalBudgetCount < 0
  ) {
    errors.push('invalid totalBudgetCount');
  }
  for (const nonNegKey of [
    'totalApprovedBudget',
    'totalAvailableBudget',
    'totalCaseBudget',
    'totalAwardAmount',
    'totalReimbursedAmount',
    'reimbursementRate'
  ]) {
    if (
      typeof data[nonNegKey] !== 'number' ||
      !Number.isFinite(data[nonNegKey] as number) ||
      (data[nonNegKey] as number) < 0
    ) {
      errors.push(`invalid ${nonNegKey}`);
    }
  }
  if (
    typeof data.avgProgressPercentage !== 'number' ||
    !Number.isFinite(data.avgProgressPercentage) ||
    data.avgProgressPercentage < 0 ||
    data.avgProgressPercentage > 100
  ) {
    errors.push('invalid avgProgressPercentage');
  }
  if (
    !Array.isArray(data.stageDistribution) ||
    data.stageDistribution.length > 10 ||
    (data.stageDistribution.length > 0 && !isPlainObject(data.stageDistribution[0]))
  ) {
    errors.push('invalid stageDistribution');
  }
  if (
    !Array.isArray(data.categoryDistribution) ||
    data.categoryDistribution.length > 10 ||
    (data.categoryDistribution.length > 0 && !isPlainObject(data.categoryDistribution[0]))
  ) {
    errors.push('invalid categoryDistribution');
  }
  if (
    !Array.isArray(data.accountTypeSummary) ||
    data.accountTypeSummary.length > 5 ||
    (data.accountTypeSummary.length > 0 && !isPlainObject(data.accountTypeSummary[0]))
  ) {
    errors.push('invalid accountTypeSummary');
  }
  return errors;
}

export function serializeTeamHistoryForFirestore(h: CaseHistoryEntry): Record<string, unknown> {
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
      typeof h.budgetAmount === 'number' && Number.isFinite(h.budgetAmount) ? h.budgetAmount : 0,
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

export function validateSerializedWorkspaceRootPayload(
  data: Record<string, unknown>,
  workspaceId: string = TEAM_WORKSPACE_ID
): string[] {
  const errors: string[] = [];
  const validIdRegex = /^[a-zA-Z0-9_\-]+$/;
  if (typeof data.id !== 'string' || data.id !== workspaceId || !validIdRegex.test(data.id)) {
    errors.push('invalid workspace root id');
  }
  if (
    typeof data.workspaceId !== 'string' ||
    data.workspaceId !== workspaceId ||
    !validIdRegex.test(data.workspaceId)
  ) {
    errors.push('invalid workspaceId');
  }
  if (typeof data.name !== 'string' || data.name.length === 0 || data.name.length > 200) {
    errors.push('invalid workspace name');
  }
  if (
    typeof data.schemaVersion !== 'number' ||
    !Number.isInteger(data.schemaVersion) ||
    data.schemaVersion < 1 ||
    data.schemaVersion > 20
  ) {
    errors.push('invalid schemaVersion');
  }
  if (typeof data.initialized !== 'boolean') {
    errors.push('invalid initialized');
  }
  const allowed = new Set<string>(TEAM_WORKSPACE_ROOT_ALLOWED_KEYS);
  for (const k of Object.keys(data)) {
    if (!allowed.has(k)) errors.push(`unexpected key: ${k}`);
  }
  return errors;
}

export function validateSerializedTeamMetaPayload(
  data: Record<string, unknown>,
  workspaceId: string = TEAM_WORKSPACE_ID
): string[] {
  const errors: string[] = [];
  const validIdRegex = /^[a-zA-Z0-9_\-]+$/;
  if (
    typeof data.workspaceId !== 'string' ||
    data.workspaceId !== workspaceId ||
    !validIdRegex.test(data.workspaceId)
  ) {
    errors.push('invalid workspaceId');
  }
  if (typeof data.initialized !== 'boolean') {
    errors.push('invalid initialized');
  }
  if (
    'schemaVersion' in data &&
    (typeof data.schemaVersion !== 'number' ||
      !Number.isInteger(data.schemaVersion) ||
      data.schemaVersion < 1 ||
      data.schemaVersion > 20)
  ) {
    errors.push('invalid schemaVersion');
  }
  if (
    'sharedYearFolderIds' in data &&
    (!isPlainObject(data.sharedYearFolderIds) ||
      Object.keys(data.sharedYearFolderIds).length > 40)
  ) {
    errors.push('invalid sharedYearFolderIds');
  }
  const allowed = new Set<string>(TEAM_META_ALLOWED_KEYS);
  for (const k of Object.keys(data)) {
    if (!allowed.has(k)) errors.push(`unexpected key: ${k}`);
  }
  return errors;
}

export function validateSerializedTeamMemberPayload(
  data: Record<string, unknown>,
  workspaceId: string = TEAM_WORKSPACE_ID,
  memberId?: string
): string[] {
  const errors: string[] = [];
  const validIdRegex = /^[a-zA-Z0-9_\-]+$/;
  if (typeof data.id !== 'string' || !validIdRegex.test(data.id) || data.id.length > 128) {
    errors.push('invalid member id');
  } else if (memberId && data.id !== memberId) {
    errors.push('member id mismatch');
  }
  if (data.workspaceId !== workspaceId) errors.push('invalid workspaceId');
  if (typeof data.email !== 'string' || data.email.length < 3 || data.email.length > 200) {
    errors.push('invalid email');
  }
  if (
    typeof data.displayName !== 'string' ||
    data.displayName.length === 0 ||
    data.displayName.length > 120
  ) {
    errors.push('invalid displayName');
  }
  if (
    typeof data.role !== 'string' ||
    !['admin', 'handler', 'accountant', 'viewer'].includes(data.role)
  ) {
    errors.push('invalid role');
  }
  if (typeof data.status !== 'string' || !['active', 'disabled'].includes(data.status)) {
    errors.push('invalid status');
  }
  if (!isPlainObject(data.permissions)) {
    errors.push('invalid permissions');
  }
  const allowed = new Set<string>(TEAM_MEMBER_ALLOWED_KEYS);
  for (const k of Object.keys(data)) {
    if (!allowed.has(k)) errors.push(`unexpected key: ${k}`);
  }
  return errors;
}

export function validateSerializedTeamBudgetPayload(
  data: Record<string, unknown>,
  workspaceId: string = TEAM_WORKSPACE_ID,
  budgetId?: string
): string[] {
  const errors: string[] = [];
  const validIdRegex = /^[a-zA-Z0-9_\-]+$/;
  if (typeof data.id !== 'string' || !validIdRegex.test(data.id) || data.id.length > 128) {
    errors.push('invalid budget id');
  } else if (budgetId && data.id !== budgetId) {
    errors.push('budget id mismatch');
  }
  if (data.workspaceId !== workspaceId) errors.push('invalid workspaceId');
  if (
    typeof data.fiscalYear !== 'number' ||
    !Number.isInteger(data.fiscalYear) ||
    data.fiscalYear < 90 ||
    data.fiscalYear > 250
  ) {
    errors.push('invalid fiscalYear');
  }
  if (
    typeof data.budgetCode !== 'string' ||
    data.budgetCode.length === 0 ||
    data.budgetCode.length > 100
  ) {
    errors.push('invalid budgetCode');
  }
  if (
    typeof data.subjectName !== 'string' ||
    data.subjectName.length === 0 ||
    data.subjectName.length > 300
  ) {
    errors.push('invalid subjectName');
  }
  if (typeof data.accountType !== 'string' || !['經常門', '資本門'].includes(data.accountType)) {
    errors.push('invalid accountType');
  }
  if (
    typeof data.approvedAmount !== 'number' ||
    !Number.isFinite(data.approvedAmount) ||
    data.approvedAmount < 0
  ) {
    errors.push('invalid approvedAmount');
  }
  const allowed = new Set<string>(TEAM_BUDGET_ALLOWED_KEYS);
  for (const k of Object.keys(data)) {
    if (!allowed.has(k)) errors.push(`unexpected key: ${k}`);
  }
  return errors;
}

export function validateSerializedTeamHistoryPayload(
  data: Record<string, unknown>,
  workspaceId: string = TEAM_WORKSPACE_ID,
  historyId?: string
): string[] {
  const errors: string[] = [];
  const validIdRegex = /^[a-zA-Z0-9_\-]+$/;
  if (typeof data.id !== 'string' || !validIdRegex.test(data.id) || data.id.length > 128) {
    errors.push('invalid history id');
  } else if (historyId && data.id !== historyId) {
    errors.push('history id mismatch');
  }
  if (data.workspaceId !== workspaceId) errors.push('invalid workspaceId');
  if (
    typeof data.action !== 'string' ||
    !['deleted', 'created', 'updated'].includes(data.action)
  ) {
    errors.push('invalid action');
  }
  if (typeof data.fiscalYear !== 'number' || !Number.isInteger(data.fiscalYear)) {
    errors.push('invalid fiscalYear');
  }
  const allowed = new Set<string>(TEAM_HISTORY_ALLOWED_KEYS);
  for (const k of Object.keys(data)) {
    if (!allowed.has(k)) errors.push(`unexpected key: ${k}`);
  }
  return errors;
}

/** 計算不包含動態時間戳記與衍生彙算快取之業務指紋，避免遠端快照重算後產生無意義回寫迴圈 */
export function computeCaseFingerprint(c: ProcurementCase): string {
  const clone = { ...c };
  delete (clone as any).updatedAt;
  delete (clone as any).daysRemaining;
  delete (clone as any).ownerUid;
  delete (clone as any).workspaceId;
  delete (clone as any).serverCreatedAt;
  delete (clone as any).serverUpdatedAt;
  delete (clone as any).budgetCode;
  delete (clone as any).reimbursedAmount;
  delete (clone as any).reimbursementRate;
  return JSON.stringify(stripUndefinedDeep(clone));
}

export function computeBudgetFingerprint(b: BudgetItem): string {
  const clone = { ...b };
  delete (clone as any).updatedAt;
  delete (clone as any).ownerUid;
  delete (clone as any).workspaceId;
  delete (clone as any).serverCreatedAt;
  delete (clone as any).serverUpdatedAt;
  delete (clone as any).totalBudget;
  delete (clone as any).committedAmount;
  delete (clone as any).contractSavings;
  delete (clone as any).reimbursedAmount;
  delete (clone as any).remainingAvailable;
  delete (clone as any).commitRate;
  delete (clone as any).executionRate;
  delete (clone as any).linkedCaseCount;
  return JSON.stringify(stripUndefinedDeep(clone));
}

export function computeTimelineNodeFingerprint(caseId: string, node: TimelineNode): string {
  const clone = { caseId: sanitizeDocId(caseId), ...node };
  return JSON.stringify(stripUndefinedDeep(clone));
}

export function computePaymentFingerprint(
  caseId: string,
  inst: PerformancePaymentInstallment,
  caseFiscalYear?: number,
  budgetItemId?: string,
  budgetCode?: string,
  paymentFrequency?: string
): string {
  const clone = {
    caseId: sanitizeDocId(caseId),
    caseFiscalYear: caseFiscalYear || 116,
    budgetItemId: budgetItemId || '',
    budgetCode: budgetCode || '',
    paymentFrequency: paymentFrequency || 'once',
    ...inst
  };
  return JSON.stringify(stripUndefinedDeep(clone));
}

const NODE_ORDER_MAP = new Map<string, number>(
  STANDARD_NODES_CONFIG.map((n, idx) => [n.code, idx])
);

export function docDataToTimelineNode(data: Record<string, unknown>): TimelineNode {
  // 序列化超限時捨棄的靜態欄位在此由標準節點設定補回（見上方 keys 上限說明）
  const standard = STANDARD_NODES_CONFIG.find((n) => n.code === String(data.code || ''));
  return stripUndefinedDeep({
    code: String(data.code || ''),
    name: String(data.name || ''),
    stageId: (data.stageId as StageId) || 'stage_1_prep',
    stageName: String(data.stageName || ''),
    description:
      typeof data.description === 'string' && data.description
        ? data.description
        : standard?.description || '',
    legalReference:
      typeof data.legalReference === 'string' && data.legalReference
        ? data.legalReference
        : standard?.legalReference || '',
    isRequired: Boolean(data.isRequired),
    isEnabled: data.isEnabled !== false,
    targetDate: String(data.targetDate || ''),
    actualDate: typeof data.actualDate === 'string' ? data.actualDate : undefined,
    alertDaysAhead: typeof data.alertDaysAhead === 'number' ? data.alertDaysAhead : 7,
    status: (data.status as NodeStatus) || 'upcoming',
    notes: typeof data.notes === 'string' ? data.notes : undefined,
    driveSubfolderName:
      typeof data.driveSubfolderName === 'string' && data.driveSubfolderName
        ? data.driveSubfolderName
        : standard?.driveSubfolderName,
    driveUrl:
      typeof data.driveUrl === 'string'
        ? data.driveUrl
        : typeof data.driveMatchedFileUrl === 'string'
          ? data.driveMatchedFileUrl
          : undefined,
    driveMatchedFileName:
      typeof data.driveMatchedFileName === 'string' ? data.driveMatchedFileName : undefined,
    driveMatchedFileUrl:
      typeof data.driveMatchedFileUrl === 'string' ? data.driveMatchedFileUrl : undefined,
    driveVerifiedAt:
      typeof data.driveVerifiedAt === 'string' ? data.driveVerifiedAt : undefined,
    calendarEventId:
      typeof data.calendarEventId === 'string' ? data.calendarEventId : undefined
  }) as TimelineNode;
}

export function docDataToPaymentInstallment(
  data: Record<string, unknown>
): PerformancePaymentInstallment {
  return stripUndefinedDeep({
    id: String(data.installmentId || data.id || ''),
    periodIndex: typeof data.periodIndex === 'number' ? data.periodIndex : 1,
    periodLabel: String(data.periodLabel || ''),
    dueDate: String(data.dueDate || ''),
    plannedAmount: typeof data.plannedAmount === 'number' ? data.plannedAmount : 0,
    inspectionDate: typeof data.inspectionDate === 'string' ? data.inspectionDate : undefined,
    invoiceReceivedDate:
      typeof data.invoiceReceivedDate === 'string' ? data.invoiceReceivedDate : undefined,
    statutoryPayDeadline:
      typeof data.statutoryPayDeadline === 'string' ? data.statutoryPayDeadline : undefined,
    reimbursedDate: typeof data.reimbursedDate === 'string' ? data.reimbursedDate : undefined,
    reimbursedAmount: typeof data.reimbursedAmount === 'number' ? data.reimbursedAmount : 0,
    voucherNo: typeof data.voucherNo === 'string' ? data.voucherNo : undefined,
    status: (data.status as PerformancePaymentInstallment['status']) || 'scheduled',
    notes: typeof data.notes === 'string' ? data.notes : undefined
  }) as PerformancePaymentInstallment;
}

/**
 * 將雲端正規化集合（Case_Master + Case_Timeline + Payment_Reimbursement + Budget_Master）組裝還原為完整前端案件清單
 */
export function stitchCasesFromNormalizedMaps(params: {
  masterCaseMap: Map<string, ProcurementCase>;
  timelineByCaseMap: Map<string, Map<string, TimelineNode>>;
  paymentsByCaseMap: Map<string, Map<string, PerformancePaymentInstallment>>;
  budgetsMap?: Map<string, BudgetItem>;
}): ProcurementCase[] {
  const result: ProcurementCase[] = [];
  for (const [rawCaseId, master] of params.masterCaseMap.entries()) {
    const caseId = sanitizeDocId(rawCaseId);
    const timelineMap = params.timelineByCaseMap.get(caseId);
    const paymentMap = params.paymentsByCaseMap.get(caseId);

    // 2026-12-16 治本：節點以 Case_Timeline 為準；master.nodes 僅作
    // 舊文件尚未遷移（timelineMap 為空）時的過渡 fallback，新寫入不再內嵌。
    let stitchedNodes = master.nodes || [];
    if (timelineMap && timelineMap.size > 0) {
      const nodeByCode = new Map<string, TimelineNode>();
      stitchedNodes.forEach((n) => nodeByCode.set(n.code, n));
      timelineMap.forEach((n) => nodeByCode.set(n.code, n));
      stitchedNodes = Array.from(nodeByCode.values()).sort((a, b) => {
        const idxA = NODE_ORDER_MAP.get(a.code) ?? 999;
        const idxB = NODE_ORDER_MAP.get(b.code) ?? 999;
        return idxA - idxB;
      });
    }

    // 同上：分期以 Payment_Reimbursement 為準，內嵌僅過渡 fallback。
    let stitchedInstallments = master.installments;
    if (paymentMap && paymentMap.size > 0) {
      stitchedInstallments = Array.from(paymentMap.values()).sort(
        (a, b) => (a.periodIndex || 0) - (b.periodIndex || 0)
      );
    }

    const linkedBudget =
      master.budgetItemId && params.budgetsMap
        ? params.budgetsMap.get(sanitizeDocId(master.budgetItemId))
        : undefined;
    const budgetCode = linkedBudget?.budgetCode || master.budgetCode;
    const stats = computeCaseReimbursementStats({
      ...master,
      installments: stitchedInstallments
    });

    result.push(
      recalculateCase(
        {
          ...master,
          id: caseId,
          budgetCode,
          reimbursedAmount: stats.totalReimbursed,
          reimbursementRate: stats.reimbursementRate,
          nodes: stitchedNodes,
          installments: stitchedInstallments
        },
        { preserveUpdatedAt: true }
      )
    );
  }
  return result;
}

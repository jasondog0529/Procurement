/**
 * @file src/services/permissions.ts
 * @description 臺北市政府消防局指揮中心電信股 團隊工作區 RBAC 角色權限配置引擎。
 * 定義四大標準角色（系統管理員／股長、採購承辦人員、經費核銷／審核人員、唯讀檢視人員）之預設權限矩陣，
 * 並支援針對個別承辦人進行細部權限微調與案件歸屬判斷。
 */
import { User } from 'firebase/auth';
import { ProcurementCase } from '../types/procurement';

export const TEAM_WORKSPACE_ID = 'tfd_telecom_main';
export const BOOTSTRAP_ADMIN_EMAIL = 'jasondog83@gmail.com';

/** 對應 Google Sheet 6 總庫分頁與權限中心之 Firestore 集合命名 */
export const TEAM_COLLECTIONS = {
  META: 'Workspace_Meta',
  MEMBERS: 'Permission_Management',
  DASHBOARD: 'Visual_Dashboard',
  BUDGETS: 'Budget_Master',
  CASES: 'Case_Master',
  TIMELINE: 'Case_Timeline',
  PAYMENTS: 'Payment_Reimbursement',
  HISTORY: 'Case_History',
  PRESENCE: 'presence'
} as const;

/** 舊版團隊工作區集合命名（用於無痛自動遷移與向下相容讀取） */
export const LEGACY_TEAM_COLLECTIONS = {
  META: 'meta',
  MEMBERS: 'members',
  BUDGETS: 'budgets',
  CASES: 'cases',
  HISTORY: 'caseHistory'
} as const;

export type TeamRole = 'admin' | 'handler' | 'accountant' | 'viewer';

export interface RolePermissions {
  canCreateCase: boolean;       // 新增採購案件
  canEditOwnCases: boolean;     // 編輯自己建立或被指派之採購案、更新 22 節點與 Drive 檢核
  canEditAllCases: boolean;     // 編輯股內全部採購案件
  canDeleteCase: boolean;       // 刪除採購案件（含 Drive 資料夾垃圾桶與 Sheet 歷程）
  canManageBudgets: boolean;    // 新增、編輯、刪除、清冊匯入年度預算科目
  canManageBilling: boolean;    // 登記履約分期查驗、憑證與核銷撥付
  canExportWorkspace: boolean;  // 建立／同步 6 表 Google Sheet 總庫（含動態圖表）、GAS 與系統架構設定
  canManagePermissions: boolean;// 管理團隊成員與調整角色權限（僅系統管理員）
}

export interface WorkspaceMember {
  id: string;
  workspaceId: string;
  email: string;
  displayName: string;
  title?: string;
  role: TeamRole;
  status: 'active' | 'disabled';
  permissions: RolePermissions;
  createdAt: string;
  updatedAt: string;
  addedByEmail?: string;
}

export interface WorkspaceAccessState {
  status: 'local' | 'authorized' | 'uninvited' | 'disabled';
  role: TeamRole;
  permissions: RolePermissions;
  currentEmail: string;
  currentUid: string;
  currentName: string;
  member: WorkspaceMember | null;
}

export interface RolePresetMeta {
  role: TeamRole;
  label: string;
  shortLabel: string;
  description: string;
  badgeClass: string;
  permissions: RolePermissions;
}

export const ROLE_PRESET_MAP: Record<TeamRole, RolePresetMeta> = {
  admin: {
    role: 'admin',
    label: '系統管理員／股長',
    shortLabel: '管理員',
    description: '擁有完整權限：可增刪全部採購案、管理年度預算、執行核銷撥付、同步 Google Sheet 並指派承辦人員與調整權限。',
    badgeClass: 'bg-indigo-100 text-indigo-800 border-indigo-200',
    permissions: {
      canCreateCase: true,
      canEditOwnCases: true,
      canEditAllCases: true,
      canDeleteCase: true,
      canManageBudgets: true,
      canManageBilling: true,
      canExportWorkspace: true,
      canManagePermissions: true
    }
  },
  handler: {
    role: 'handler',
    label: '採購承辦人員',
    shortLabel: '承辦人',
    description: '可讀取團隊最新總控庫、新增採購案、協作編輯全股採購案件、操作 22 節點與 Drive 檔案檢核、登記履約分期並同步個人雲端鏡像；預設不可刪除案件或異動核定預算主檔。',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    permissions: {
      canCreateCase: true,
      canEditOwnCases: true,
      canEditAllCases: true,
      canDeleteCase: false,
      canManageBudgets: false,
      canManageBilling: true,
      canExportWorkspace: false,
      canManagePermissions: false
    }
  },
  accountant: {
    role: 'accountant',
    label: '經費核銷／審核人員',
    shortLabel: '經費核銷',
    description: '專責預算科目建置／清冊匯入、跨年度結轉、履約分期憑證核銷撥付與 6 表 Google Sheet 彙出；不可新增或刪除採購標案。',
    badgeClass: 'bg-amber-100 text-amber-800 border-amber-200',
    permissions: {
      canCreateCase: false,
      canEditOwnCases: false,
      canEditAllCases: false,
      canDeleteCase: false,
      canManageBudgets: true,
      canManageBilling: true,
      canExportWorkspace: true,
      canManagePermissions: false
    }
  },
  viewer: {
    role: 'viewer',
    label: '唯讀檢視人員',
    shortLabel: '唯讀',
    description: '僅可查閱 5 大階段看板、D3 甘特圖、預警雷達、預算執行率與匯出 CSV 報表，無法進行任何新增、編輯或刪除操作。',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
    permissions: {
      canCreateCase: false,
      canEditOwnCases: false,
      canEditAllCases: false,
      canDeleteCase: false,
      canManageBudgets: false,
      canManageBilling: false,
      canExportWorkspace: false,
      canManagePermissions: false
    }
  }
};

export const PERMISSION_FIELD_META: Array<{
  key: keyof RolePermissions;
  label: string;
  description: string;
}> = [
  {
    key: 'canCreateCase',
    label: '新增採購案',
    description: '可建立新採購案件並選擇綁定既有年度預算科目'
  },
  {
    key: 'canEditOwnCases',
    label: '編輯本人承辦案件',
    description: '可修改自己建立或被指派案件之資料、22 節點、推進階段及 Drive 檢核'
  },
  {
    key: 'canEditAllCases',
    label: '協作編輯全股案件',
    description: '可編輯所有同仁名下的採購案件（不僅限本人承辦案件）'
  },
  {
    key: 'canDeleteCase',
    label: '刪除採購案',
    description: '可刪除採購案並同步將 Drive 資料夾移至垃圾桶（建議僅管理員開啟）'
  },
  {
    key: 'canManageBudgets',
    label: '預算科目建置／編輯／刪除',
    description: '可新增、修改、刪除及清冊匯入年度預算科目額度'
  },
  {
    key: 'canManageBilling',
    label: '履約分期與核銷撥付',
    description: '可產生分期排程、登記憑證送達日與執行核銷撥付'
  },
  {
    key: 'canExportWorkspace',
    label: '總庫匯出與系統設定',
    description: '可同步建立 6 表 Google Sheet 總控庫（含動態圖表）、GAS 機器人與伺服器架構設定'
  }
];

export function normalizeEmail(email?: string | null): string {
  return String(email || '').trim().toLowerCase();
}

export function emailToMemberDocId(email: string): string {
  const cleaned = normalizeEmail(email)
    .replace(/[^a-z0-9_\-]/g, '_')
    .slice(0, 128);
  return cleaned || 'member';
}

export function cloneRolePermissions(role: TeamRole): RolePermissions {
  return { ...ROLE_PRESET_MAP[role].permissions };
}

export function createBootstrapAdminMember(user?: User | null): WorkspaceMember {
  const email = normalizeEmail(user?.email || BOOTSTRAP_ADMIN_EMAIL) || BOOTSTRAP_ADMIN_EMAIL;
  const now = new Date().toISOString();
  return {
    id: emailToMemberDocId(email),
    workspaceId: TEAM_WORKSPACE_ID,
    email,
    displayName: user?.displayName || '電信股系統管理員',
    title: '股長 / 系統管理員',
    role: 'admin',
    status: 'active',
    permissions: cloneRolePermissions('admin'),
    createdAt: now,
    updatedAt: now,
    addedByEmail: email
  };
}

export function resolveWorkspaceAccess(
  firebaseUser: User | null,
  member: WorkspaceMember | null
): WorkspaceAccessState {
  if (!firebaseUser) {
    // 離線／本機單機未登入模式：保有完整本機作業能力
    return {
      status: 'local',
      role: 'admin',
      permissions: cloneRolePermissions('admin'),
      currentEmail: '',
      currentUid: '',
      currentName: '本機單機模式',
      member: null
    };
  }

  const email = normalizeEmail(firebaseUser.email);
  const displayName = firebaseUser.displayName || email.split('@')[0] || 'Google 使用者';

  if (email === BOOTSTRAP_ADMIN_EMAIL && firebaseUser.emailVerified) {
    return {
      status: 'authorized',
      role: 'admin',
      permissions: cloneRolePermissions('admin'),
      currentEmail: email,
      currentUid: firebaseUser.uid,
      currentName: displayName,
      member: member || createBootstrapAdminMember(firebaseUser)
    };
  }

  if (!member) {
    return {
      status: 'uninvited',
      role: 'viewer',
      permissions: cloneRolePermissions('viewer'),
      currentEmail: email,
      currentUid: firebaseUser.uid,
      currentName: displayName,
      member: null
    };
  }

  if (member.status === 'disabled') {
    return {
      status: 'disabled',
      role: member.role,
      permissions: cloneRolePermissions('viewer'),
      currentEmail: email,
      currentUid: firebaseUser.uid,
      currentName: member.displayName || displayName,
      member
    };
  }

  const preset = cloneRolePermissions(member.role);
  const mergedPerms: RolePermissions = {
    ...preset,
    ...(member.permissions || {}),
    canEditAllCases:
      member.role === 'handler'
        ? true
        : Boolean(member.permissions?.canEditAllCases ?? preset.canEditAllCases),
    canManagePermissions: member.role === 'admin'
  };

  return {
    status: 'authorized',
    role: member.role,
    permissions: mergedPerms,
    currentEmail: email,
    currentUid: firebaseUser.uid,
    currentName: member.displayName || displayName,
    member
  };
}

export function isCaseOwnerOrAssignee(
  access: WorkspaceAccessState,
  caseItem?: ProcurementCase | null
): boolean {
  if (!caseItem || !access.currentEmail) return false;
  const email = normalizeEmail(access.currentEmail);
  const createdBy = normalizeEmail(caseItem.createdByEmail);
  const assignedTo = normalizeEmail(caseItem.assignedToEmail);
  return (createdBy !== '' && createdBy === email) || (assignedTo !== '' && assignedTo === email);
}

export function canUserEditCase(
  access: WorkspaceAccessState,
  caseItem?: ProcurementCase | null
): boolean {
  if (access.status === 'local') return true;
  if (access.status !== 'authorized') return false;
  if (access.role === 'admin' || access.permissions.canEditAllCases) return true;
  if (!access.permissions.canEditOwnCases || !caseItem) return false;
  // 若為舊案尚未標記建立者／承辦人，預設交由管理員指派；已標記本人為建立者或承辦人即可編修
  return isCaseOwnerOrAssignee(access, caseItem);
}

export function canUserEditBilling(
  access: WorkspaceAccessState,
  caseItem?: ProcurementCase | null
): boolean {
  if (access.status === 'local') return true;
  if (access.status !== 'authorized') return false;
  if (!access.permissions.canManageBilling) return false;
  if (access.role === 'admin' || access.role === 'accountant' || access.permissions.canEditAllCases) {
    return true;
  }
  return isCaseOwnerOrAssignee(access, caseItem);
}

export function canUserAssignHandler(access: WorkspaceAccessState): boolean {
  if (access.status === 'local') return true;
  if (access.status !== 'authorized') return false;
  return access.role === 'admin' || access.permissions.canEditAllCases;
}

/**
 * @file src/services/googleDriveService.ts
 * @description Google Drive API v3 目錄架構自動化與檔案查詢服務。
 * 負責建立「採購管理總目錄 / {會計年度}年度採購案 / 案號_案名 / 01~05五大階段子目錄」標準檔案樹，支援年度資料夾整併治理、多年度查核與異常還原。
 */
import {
  BudgetItem,
  ProcurementCase,
  ProcurementCategory,
  StageId
} from '../types/procurement';
import {
  extractFiscalYearFromCaseNumber,
  formatDate,
  formatDriveModifiedDate,
  generateDefaultNodes,
  recalculateCase,
  STAGES
} from './procurementDefaults';
import { BOOTSTRAP_ADMIN_EMAIL, normalizeEmail, TeamRole, WorkspaceMember } from './permissions';
import {
  extractSpreadsheetIdFromUrl,
  normalizeSheetCaseNumberText,
  parseBudgetMasterSheetRows,
  parseCaseMasterSheetRows,
  SheetCaseMasterRow
} from './googleSheetsService';

export interface DriveActorInfo {
  displayName?: string;
  emailAddress?: string;
}

export const SYSTEM_DATABASE_FOLDER_NAME = '📁 00_系統資料庫與歷程';
export const PERSONAL_DRIVE_ROOT_FOLDER_NAME = '📁 個人採購備份總目錄';

export function isSystemDatabaseFolderName(rawName: string): boolean {
  const clean = String(rawName || '').replace(/^📁\s*/, '').trim();
  return (
    clean === '00_系統資料庫與歷程' ||
    clean === '系統資料庫與歷程' ||
    clean === '系統資料庫' ||
    clean === '資料庫與歷程'
  );
}

export function isGeneratedSystemWorkspaceFile(fileName: string, mimeType?: string): boolean {
  if (mimeType === 'application/vnd.google-apps.folder') return false;
  const clean = String(fileName || '').replace(/^[📊📄📝📁]\s*/, '').trim();
  if (!clean) return false;
  if (clean === '採購與預算系統雲端同步檔.json') return true;
  if (mimeType === 'application/vnd.google-apps.spreadsheet' || !mimeType) {
    return (
      clean.startsWith('消防局電信股_') ||
      clean.includes('採購預算核銷總控庫') ||
      clean.includes('採購案件總控進度')
    );
  }
  return false;
}

export interface DriveFolderPermissionOptions {
  members?: Array<Pick<WorkspaceMember, 'email' | 'role' | 'status'>>;
  ownerOrAssigneeEmails?: string[];
  /** 當目前操作者為非管理員之團隊成員時，強制必須已有管理員共用總目錄 ID，絕不退回個人雲端硬碟建立資料夾 */
  requireSharedTeamRoot?: boolean;
  /** 各民國年度對應之單一正本年度資料夾 ID（由管理員統一建立／整併並存於團隊共用設定） */
  preferredYearFolderIds?: Record<string, string>;
}

export interface DriveFolderResult {
  rootFolderId: string;
  yearFolderId: string;
  caseFolderId: string;
  caseFolderUrl: string;
  subfolders: {
    [key: string]: {
      id: string;
      url: string;
    };
  };
  permissionsSynced?: {
    yearFolder: boolean;
    caseFolder: boolean;
    subfoldersCount: number;
    grantedEmails: string[];
  };
}

export interface DriveFileInfo {
  id: string;
  name: string;
  webViewLink: string;
}

export interface SetupSharedTeamDriveResult {
  rootFolderId: string;
  rootFolderUrl: string;
  canonicalYearFolderIds: Record<string, string>;
  sharedEmails: string[];
  skippedEmails: string[];
  failedMembers: Array<{ email: string; reason: string }>;
  yearFoldersSynced: number;
  caseFoldersSynced: number;
  sheetSynced: boolean;
  sheetSyncNote?: string;
  spreadsheetId?: string;
  spreadsheetUrl?: string;
}

function buildDriveApiError(status: number, prefix: string, apiMessage: string): Error {
  const lower = String(apiMessage || '').toLowerCase();
  if (
    status === 401 ||
    lower.includes('invalid authentication credentials') ||
    lower.includes('expected oauth 2 access token') ||
    lower.includes('unauthenticated')
  ) {
    return new Error(
      'GOOGLE_AUTH_EXPIRED: Google OAuth 授權憑證已過期或失效（單次登入約維持 1 小時），請重新授權 Google 帳號後再試。'
    );
  }
  if (
    status === 403 &&
    (lower.includes('insufficient authentication scopes') || lower.includes('insufficient'))
  ) {
    return new Error(
      'GOOGLE_SCOPE_MISSING: 目前授權缺少 Google Drive 存取權限，請重新登入並勾選全部 Google 授權項目。'
    );
  }
  return new Error(`${prefix}: ${apiMessage}`);
}

export function mapRoleToDrivePermission(role: TeamRole): 'reader' | 'writer' {
  return role === 'viewer' ? 'reader' : 'writer';
}

/**
 * 由管理員貼上的 Google Drive 資料夾網址或純 ID 擷取標準 Folder ID
 */
export function parseDriveFolderIdInput(urlOrId: string): string {
  const trimmed = String(urlOrId || '').trim();
  if (!trimmed) return '';
  const folderMatch = trimmed.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (folderMatch) return folderMatch[1];
  const idParamMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (idParamMatch) return idParamMatch[1];
  return trimmed;
}

/**
 * 依案件會計年度或案號推算對應之民國年度資料夾標籤（例如 "116"、"115"）
 */
export function resolveCaseYearFolderLabel(
  fiscalYear?: number,
  caseNumber?: string
): string {
  if (typeof fiscalYear === 'number' && Number.isFinite(fiscalYear) && fiscalYear > 0) {
    const roc = fiscalYear >= 1911 ? fiscalYear - 1911 : Math.round(fiscalYear);
    return String(roc);
  }
  const currentRoc = Math.max(115, new Date().getFullYear() - 1911);
  return String(extractFiscalYearFromCaseNumber(caseNumber, currentRoc));
}

/**
 * 依案件會計年度或案號推算個人 Google Drive 備份用之西元年度標籤（例如 115/116 年度採購均歸入 2026 年度備份），
 * 與團隊共用「📁 採購管理總目錄 / 📁 116年度採購案」明確區隔。
 */
export function resolvePersonalMirrorYearLabel(
  fiscalYear?: number,
  caseNumber?: string
): number {
  const roc = Number(resolveCaseYearFolderLabel(fiscalYear, caseNumber));
  if (!Number.isFinite(roc) || roc <= 0) {
    return Math.max(2026, new Date().getFullYear());
  }
  if (roc === 115 || roc === 116) {
    return 2026;
  }
  return roc >= 1911 ? roc : roc + 1911;
}

export interface SharedTeamYearFolderInfo {
  id: string;
  name: string;
  url: string;
  rocYear: string | null;
  parentIds: string[];
  canAddChildren: boolean;
  ownerEmail?: string;
}

function extractRocYearFromFolderName(folderName: string): string | null {
  const clean = String(folderName || '').replace(/^📁\s*/, '').trim();
  const m = clean.match(/^(\d{2,4})年度採購案$/);
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  return String(num >= 1911 ? num - 1911 : num);
}

/**
 * 查詢「與我共用 (sharedWithMe)」中由管理員共享的「📁 {年度}年度採購案」資料夾（例如「📁 116年度採購案」）。
 * 即便管理員僅共用年度子資料夾、未直接對外共用上層「📁 採購管理總目錄」，承辦人員依然可讀取並協作寫入。
 */
export async function findSharedTeamYearFoldersForNonAdmin(
  accessToken: string,
  preferredOwnerEmail?: string
): Promise<SharedTeamYearFolderInfo[]> {
  if (!accessToken) return [];
  const q = `mimeType = 'application/vnd.google-apps.folder' and name contains '年度採購案' and sharedWithMe = true and trashed = false`;
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=createdTime asc&pageSize=30&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink,parents,createdTime,owners(me,emailAddress),capabilities(canAddChildren))`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) {
    if (res.status === 401) {
      const err = await res.json().catch(() => ({}));
      throw buildDriveApiError(
        res.status,
        '搜尋團隊共用年度採購資料夾失敗',
        err.error?.message || res.statusText
      );
    }
    return [];
  }
  const data = await res.json();
  const preferredEmail = normalizeEmail(preferredOwnerEmail || BOOTSTRAP_ADMIN_EMAIL);
  const candidates: any[] = (data.files || []).filter(
    (f: any) =>
      (!Array.isArray(f.owners) || !f.owners.some((o: any) => o.me === true)) &&
      extractRocYearFromFolderName(f.name) !== null
  );

  candidates.sort((a, b) => {
    const aOwnerMatch =
      Array.isArray(a.owners) &&
      a.owners.some((o: any) => normalizeEmail(o.emailAddress) === preferredEmail);
    const bOwnerMatch =
      Array.isArray(b.owners) &&
      b.owners.some((o: any) => normalizeEmail(o.emailAddress) === preferredEmail);
    if (aOwnerMatch !== bOwnerMatch) return aOwnerMatch ? -1 : 1;
    const aWritable = a.capabilities?.canAddChildren !== false;
    const bWritable = b.capabilities?.canAddChildren !== false;
    if (aWritable !== bWritable) return aWritable ? -1 : 1;
    return 0;
  });

  return candidates.map((f) => ({
    id: f.id,
    name: f.name,
    url: f.webViewLink || `https://drive.google.com/drive/folders/${f.id}`,
    rocYear: extractRocYearFromFolderName(f.name),
    parentIds: Array.isArray(f.parents) ? f.parents : [],
    canAddChildren: f.capabilities?.canAddChildren !== false,
    ownerEmail: normalizeEmail(f.owners?.[0]?.emailAddress) || undefined
  }));
}

/**
 * 非管理員成員在 Workspace_Meta 尚未同步取得 sharedRootFolderId 時，
 * 主動查詢「與我共用 (sharedWithMe)」中由管理員共享的「📁 採購管理總目錄」，
 * 若管理員僅共用「📁 116年度採購案」，亦嘗試向上反查其可讀父層總目錄。
 */
export async function findSharedTeamRootForNonAdmin(
  accessToken: string,
  preferredOwnerEmail?: string
): Promise<{ id: string; url: string; canAddChildren?: boolean; ownerEmail?: string } | null> {
  if (!accessToken) return null;
  const q = `mimeType = 'application/vnd.google-apps.folder' and (name = '📁 採購管理總目錄' or name = '採購管理總目錄') and sharedWithMe = true and trashed = false`;
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=createdTime asc&pageSize=20&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink,createdTime,owners(me,emailAddress),capabilities(canAddChildren))`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) {
    if (res.status === 401) {
      const err = await res.json().catch(() => ({}));
      throw buildDriveApiError(res.status, '搜尋團隊共用 Google Drive 目錄失敗', err.error?.message || res.statusText);
    }
    return null;
  }
  const data = await res.json();
  const candidates: any[] = (data.files || []).filter(
    (f: any) => !Array.isArray(f.owners) || !f.owners.some((o: any) => o.me === true)
  );
  if (candidates.length > 0) {
    const preferredEmail = normalizeEmail(preferredOwnerEmail || BOOTSTRAP_ADMIN_EMAIL);
    candidates.sort((a, b) => {
      const aOwnerMatch = Array.isArray(a.owners) && a.owners.some((o: any) => normalizeEmail(o.emailAddress) === preferredEmail);
      const bOwnerMatch = Array.isArray(b.owners) && b.owners.some((o: any) => normalizeEmail(o.emailAddress) === preferredEmail);
      if (aOwnerMatch !== bOwnerMatch) return aOwnerMatch ? -1 : 1;
      const aWritable = a.capabilities?.canAddChildren !== false;
      const bWritable = b.capabilities?.canAddChildren !== false;
      if (aWritable !== bWritable) return aWritable ? -1 : 1;
      return 0;
    });

    const chosen = candidates[0];
    return {
      id: chosen.id,
      url: chosen.webViewLink || `https://drive.google.com/drive/folders/${chosen.id}`,
      canAddChildren: chosen.capabilities?.canAddChildren !== false,
      ownerEmail: normalizeEmail(chosen.owners?.[0]?.emailAddress) || undefined
    };
  }

  // 若未直接共享總目錄，嘗試從已共享的年度資料夾向上反查可讀的「採購管理總目錄」父層
  const sharedYearFolders = await findSharedTeamYearFoldersForNonAdmin(
    accessToken,
    preferredOwnerEmail
  ).catch(() => []);
  const seenParentIds = new Set<string>();
  for (const yf of sharedYearFolders) {
    for (const parentId of yf.parentIds) {
      if (!parentId || seenParentIds.has(parentId)) continue;
      seenParentIds.add(parentId);
      const pRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(parentId)}?fields=id,name,webViewLink,trashed,owners(me,emailAddress),capabilities(canAddChildren)&supportsAllDrives=true`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      ).catch(() => null);
      if (!pRes?.ok) continue;
      const pData = await pRes.json().catch(() => null);
      if (!pData?.id || pData.trashed) continue;
      const isOwnedByMe =
        Array.isArray(pData.owners) && pData.owners.some((o: any) => o.me === true);
      if (isOwnedByMe) continue;
      if (String(pData.name || '').includes('採購管理總目錄')) {
        return {
          id: pData.id,
          url: pData.webViewLink || `https://drive.google.com/drive/folders/${pData.id}`,
          canAddChildren: pData.capabilities?.canAddChildren !== false,
          ownerEmail: normalizeEmail(pData.owners?.[0]?.emailAddress) || undefined
        };
      }
    }
  }

  return null;
}

/**
 * 解析團隊「📁 採購管理總目錄」根資料夾：
 * - 若團隊已綁定管理員共用總目錄 ID（sharedRootFolderId），強制驗證並直接寫入管理員硬碟中的該目錄（絕不默默退回個人私有硬碟）。
 * - 若非管理員尚未取得綁定 ID 或該 ID 僅共用子年度夾，先嘗試從 sharedWithMe 自動探索管理員共用總目錄。
 */
export async function resolveProcurementRootFolder(
  accessToken: string,
  sharedRootFolderId?: string,
  options?: { requireSharedTeamRoot?: boolean; sharedDriveOwnerEmail?: string }
): Promise<{ id: string; url: string; isSharedTeamRoot: boolean; canAddChildren?: boolean }> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  const trimmedSharedId = sharedRootFolderId?.trim();
  if (options?.requireSharedTeamRoot && !trimmedSharedId) {
    const discovered = await findSharedTeamRootForNonAdmin(
      accessToken,
      options.sharedDriveOwnerEmail
    ).catch(() => null);
    if (discovered?.id) {
      return {
        id: discovered.id,
        url: discovered.url,
        isSharedTeamRoot: true,
        canAddChildren: discovered.canAddChildren
      };
    }
    throw new Error(
      'SHARED_DRIVE_NOT_CONFIGURED: 管理員尚未啟用團隊共用「📁 採購管理總目錄」綁定，為避免資料寫入您的個人雲端硬碟，系統已阻擋本次建立動作。請通知管理員於「權限管理」點擊「一鍵啟用／同步全體成員共用 Drive 寫入權限」後再試。'
    );
  }
  if (trimmedSharedId) {
    const checkRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(trimmedSharedId)}?fields=id,name,webViewLink,trashed,capabilities(canAddChildren)&supportsAllDrives=true`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!checkRes.ok) {
      const err = await checkRes.json().catch(() => ({}));
      const msg = err.error?.message || checkRes.statusText;
      if (checkRes.status === 401) {
        throw buildDriveApiError(checkRes.status, '存取團隊共用 Google Drive 目錄失敗', msg);
      }
      if (checkRes.status === 403 || checkRes.status === 404) {
        if (options?.requireSharedTeamRoot) {
          const discoveredFallback = await findSharedTeamRootForNonAdmin(
            accessToken,
            options.sharedDriveOwnerEmail
          ).catch(() => null);
          if (discoveredFallback?.id) {
            return {
              id: discoveredFallback.id,
              url: discoveredFallback.url,
              isSharedTeamRoot: true,
              canAddChildren: discoveredFallback.canAddChildren
            };
          }
        }
        throw new Error(
          '無法存取管理員指定之團隊共用 Google Drive「📁 採購管理總目錄」，請確認管理員已於「權限管理」為您的 Google 帳號啟用共用寫入權限。'
        );
      }
      throw buildDriveApiError(checkRes.status, '存取團隊共用 Google Drive 目錄失敗', msg);
    }

    const data = await checkRes.json();
    if (data.trashed) {
      throw new Error(
        '團隊共用 Google Drive「📁 採購管理總目錄」目前位於垃圾桶中，請管理員先還原或重新同步共用目錄。'
      );
    }

    return {
      id: data.id,
      url: data.webViewLink || `https://drive.google.com/drive/folders/${data.id}`,
      isSharedTeamRoot: true,
      canAddChildren: data.capabilities?.canAddChildren !== false
    };
  }

  const folder = await getOrCreateFolder('📁 採購管理總目錄', undefined, accessToken, {
    allowRootCreation: true
  });
  return {
    ...folder,
    isSharedTeamRoot: false,
    canAddChildren: true
  };
}

interface DrivePermissionItem {
  id: string;
  emailAddress?: string;
  role?: string;
  type?: string;
}

async function listFolderPermissions(
  folderId: string,
  accessToken: string
): Promise<DrivePermissionItem[]> {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}/permissions?fields=permissions(id,emailAddress,role,type)&supportsAllDrives=true`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw buildDriveApiError(
      res.status,
      '讀取 Google Drive 資料夾共用權限失敗',
      err.error?.message || res.statusText
    );
  }
  const data = await res.json();
  return data.permissions || [];
}

async function listChildFolders(
  parentId: string,
  accessToken: string
): Promise<
  Array<{
    id: string;
    name: string;
    webViewLink: string;
    createdTime?: string;
    modifiedTime?: string;
    capabilities?: { canAddChildren?: boolean };
  }>
> {
  const q = `mimeType = 'application/vnd.google-apps.folder' and '${parentId}' in parents and trashed = false`;
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=createdTime asc&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink,createdTime,modifiedTime,capabilities(canAddChildren))`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) {
    if (res.status === 401) {
      const err = await res.json().catch(() => ({}));
      throw buildDriveApiError(res.status, '讀取 Google Drive 子資料夾失敗', err.error?.message || res.statusText);
    }
    return [];
  }
  const data = await res.json();
  return (data.files || []).map((f: any) => ({
    id: f.id,
    name: f.name,
    webViewLink: f.webViewLink || `https://drive.google.com/drive/folders/${f.id}`,
    createdTime: typeof f.createdTime === 'string' ? f.createdTime : undefined,
    modifiedTime: typeof f.modifiedTime === 'string' ? f.modifiedTime : undefined,
    capabilities: f.capabilities
  }));
}

async function applyMemberPermissionToFolder(
  folderId: string,
  accessToken: string,
  member: Pick<WorkspaceMember, 'email' | 'role' | 'status'>,
  existingPermissions: DrivePermissionItem[]
): Promise<{ status: 'shared' | 'updated' | 'removed' | 'skipped' | 'failed'; reason?: string }> {
  const email = normalizeEmail(member.email);
  if (!email) return { status: 'skipped' };

  const existing = existingPermissions.find(
    (p) => p.type === 'user' && normalizeEmail(p.emailAddress) === email
  );

  if (existing?.role === 'owner') {
    return { status: 'skipped' };
  }

  if (member.status === 'disabled') {
    if (!existing) return { status: 'skipped' };
    const delRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}/permissions/${encodeURIComponent(existing.id)}?supportsAllDrives=true`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` }
      }
    );
    if (!delRes.ok) {
      const err = await delRes.json().catch(() => ({}));
      const msg = err.error?.message || delRes.statusText;
      if (delRes.status === 401) throw buildDriveApiError(delRes.status, '移除 Drive 權限失敗', msg);
      return { status: 'failed', reason: msg };
    }
    return { status: 'removed' };
  }

  const targetRole = mapRoleToDrivePermission(member.role);

  if (existing) {
    if (existing.role === targetRole) {
      return { status: 'skipped' };
    }
    const patchRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}/permissions/${encodeURIComponent(existing.id)}?supportsAllDrives=true`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ role: targetRole })
      }
    );
    if (!patchRes.ok) {
      const err = await patchRes.json().catch(() => ({}));
      const msg = err.error?.message || patchRes.statusText;
      if (patchRes.status === 401) throw buildDriveApiError(patchRes.status, '更新 Drive 權限失敗', msg);
      return { status: 'failed', reason: msg };
    }
    return { status: 'updated' };
  }

  const createPermission = async (sendNotificationEmail: boolean) =>
    fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}/permissions?sendNotificationEmail=${sendNotificationEmail ? 'true' : 'false'}&supportsAllDrives=true`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          type: 'user',
          role: targetRole,
          emailAddress: email
        })
      }
    );

  let createRes = await createPermission(false);
  if (!createRes.ok && createRes.status === 400) {
    createRes = await createPermission(true);
  }

  if (!createRes.ok) {
    const err = await createRes.json().catch(() => ({}));
    const msg = err.error?.message || createRes.statusText;
    if (createRes.status === 401) throw buildDriveApiError(createRes.status, '共用 Drive 目錄失敗', msg);
    return { status: 'failed', reason: msg };
  }

  return { status: 'shared' };
}

/**
 * 將團隊成員權限套用至單一 Drive 資源（資料夾或 Google Sheet），若無權限修改該特定子檔案時不中斷整體同步。
 */
async function syncMembersOnDriveResource(
  resourceId: string,
  accessToken: string,
  members: Array<Pick<WorkspaceMember, 'email' | 'role' | 'status'>>
): Promise<{
  ok: boolean;
  changedEmails: string[];
  failedMembers: Array<{ email: string; reason: string }>;
  errorReason?: string;
}> {
  let existingPermissions: DrivePermissionItem[];
  try {
    existingPermissions = await listFolderPermissions(resourceId, accessToken);
  } catch (err: any) {
    if (String(err?.message || '').includes('GOOGLE_AUTH_EXPIRED')) {
      throw err;
    }
    return {
      ok: false,
      changedEmails: [],
      failedMembers: [],
      errorReason: err?.message || '無權限讀取或管理此雲端資源'
    };
  }

  const changedEmails: string[] = [];
  const failedMembers: Array<{ email: string; reason: string }> = [];

  for (const member of members) {
    const normalized = normalizeEmail(member.email);
    if (!normalized) continue;
    const outcome = await applyMemberPermissionToFolder(
      resourceId,
      accessToken,
      member,
      existingPermissions
    );
    if (outcome.status === 'shared' || outcome.status === 'updated') {
      changedEmails.push(normalized);
    } else if (outcome.status === 'failed') {
      failedMembers.push({ email: normalized, reason: outcome.reason || '授權失敗' });
    }
  }

  return { ok: true, changedEmails, failedMembers };
}

function buildDrivePermissionTargets(
  options?: DriveFolderPermissionOptions
): Array<Pick<WorkspaceMember, 'email' | 'role' | 'status'>> {
  const byEmail = new Map<string, Pick<WorkspaceMember, 'email' | 'role' | 'status'>>();
  for (const m of options?.members || []) {
    const email = normalizeEmail(m.email);
    if (!email) continue;
    byEmail.set(email, { email, role: m.role, status: m.status });
  }
  for (const rawEmail of options?.ownerOrAssigneeEmails || []) {
    const email = normalizeEmail(rawEmail);
    if (!email || byEmail.has(email)) continue;
    byEmail.set(email, { email, role: 'handler', status: 'active' });
  }
  return Array.from(byEmail.values());
}

export async function syncDriveResourcePermissions(
  resourceId: string,
  accessToken: string,
  permissionOptions?: DriveFolderPermissionOptions
): Promise<{
  ok: boolean;
  changedEmails: string[];
  failedMembers: Array<{ email: string; reason: string }>;
  errorReason?: string;
}> {
  const targets = buildDrivePermissionTargets(permissionOptions);
  if (targets.length === 0) {
    return { ok: true, changedEmails: [], failedMembers: [] };
  }
  return syncMembersOnDriveResource(resourceId, accessToken, targets);
}

/**
 * 確保「📁 採購管理總目錄 / 📁 00_系統資料庫與歷程」存在，並同步團隊權限，
 * 用於集中收納系統產製之總控 Google Sheet（含視覺化儀表板）與雲端同步 JSON 資料庫。
 */
export async function ensureSystemDatabaseFolder(
  accessToken: string,
  sharedRootFolderId?: string,
  permissionOptions?: DriveFolderPermissionOptions
): Promise<{
  rootFolderId: string;
  rootFolderUrl: string;
  dbFolderId: string;
  dbFolderUrl: string;
}> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');
  const root = await resolveProcurementRootFolder(accessToken, sharedRootFolderId, {
    requireSharedTeamRoot: permissionOptions?.requireSharedTeamRoot
  });
  const dbFolder = await getOrCreateFolder(SYSTEM_DATABASE_FOLDER_NAME, root.id, accessToken, {
    requireWriteAccess: root.isSharedTeamRoot
  });
  const targets = buildDrivePermissionTargets(permissionOptions);
  if (targets.length > 0) {
    await syncMembersOnDriveResource(dbFolder.id, accessToken, targets);
  }
  return {
    rootFolderId: root.id,
    rootFolderUrl: root.url,
    dbFolderId: dbFolder.id,
    dbFolderUrl: dbFolder.url
  };
}

/**
 * 自動尋找團隊共用之「📊 消防局電信股_採購預算核銷總控庫」Google Sheet：
 * 依序搜尋「📁 00_系統資料庫與歷程」、共用「📁 採購管理總目錄」以及權限範圍內所有非垃圾桶試算表（取最新修改者）。
 */
export async function findSharedProcurementSpreadsheet(
  accessToken: string,
  sharedRootFolderId?: string,
  options?: {
    requireSharedTeamRoot?: boolean;
    preferredSpreadsheetId?: string;
  }
): Promise<{
  spreadsheetId: string;
  spreadsheetUrl: string;
  name: string;
  rootFolderId?: string;
  dbFolderId?: string;
} | null> {
  if (!accessToken) return null;
  let sheetFile: { id?: string; name?: string; webViewLink?: string } | undefined;
  let resolvedRootId = sharedRootFolderId?.trim() || undefined;
  let resolvedDbFolderId: string | undefined;

  if (options?.preferredSpreadsheetId?.trim()) {
    const preferredId = options.preferredSpreadsheetId.trim();
    const directRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(preferredId)}?fields=id,name,webViewLink,trashed&supportsAllDrives=true`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (directRes.status === 401) {
      const err = await directRes.json().catch(() => ({}));
      throw buildDriveApiError(
        directRes.status,
        '讀取管理員綁定總控 Google Sheet 失敗',
        err.error?.message || directRes.statusText
      );
    }
    if (directRes.ok) {
      const f = await directRes.json();
      if (f?.id && !f.trashed) {
        return {
          spreadsheetId: f.id,
          spreadsheetUrl:
            f.webViewLink || `https://docs.google.com/spreadsheets/d/${f.id}/edit`,
          name: f.name || '📊 消防局電信股_採購預算核銷總控庫',
          rootFolderId: resolvedRootId
        };
      }
    }
  }

  // 若非管理員且尚未指定 sharedRootFolderId，嘗試從 sharedWithMe 探索管理員共用總目錄
  if (!resolvedRootId && options?.requireSharedTeamRoot) {
    const sharedRoot = await findSharedTeamRootForNonAdmin(accessToken).catch(() => null);
    if (sharedRoot?.id) {
      resolvedRootId = sharedRoot.id;
    }
  }

  // 若未指定 sharedRootFolderId（且非強制僅用共用 Root），唯讀尋找「📁 採購管理總目錄」根資料夾
  if (!resolvedRootId && !options?.requireSharedTeamRoot) {
    const qRoot = `mimeType = 'application/vnd.google-apps.folder' and name contains '採購管理總目錄' and trashed = false`;
    const rootRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(qRoot)}&orderBy=createdTime asc&pageSize=10&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink)`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (rootRes.status === 401) {
      const err = await rootRes.json().catch(() => ({}));
      throw buildDriveApiError(
        rootRes.status,
        '搜尋採購管理總目錄失敗',
        err.error?.message || rootRes.statusText
      );
    }
    if (rootRes.ok) {
      const rootData = await rootRes.json();
      const candidateRoots: Array<{ id: string; name: string }> = rootData.files || [];
      for (const candidate of candidateRoots) {
        const children = await listChildFolders(candidate.id, accessToken).catch(() => []);
        const dbChild = children.find((f) => isSystemDatabaseFolderName(f.name));
        if (dbChild) {
          resolvedRootId = candidate.id;
          resolvedDbFolderId = dbChild.id;
          break;
        }
      }
      if (!resolvedRootId && candidateRoots[0]?.id) {
        resolvedRootId = candidateRoots[0].id;
      }
    }
  }

  if (resolvedRootId) {
    if (!resolvedDbFolderId) {
      const rootChildren = await listChildFolders(resolvedRootId, accessToken).catch(() => []);
      resolvedDbFolderId = rootChildren.find((f) => isSystemDatabaseFolderName(f.name))?.id;
    }
    if (resolvedDbFolderId) {
      const qDb = `mimeType = 'application/vnd.google-apps.spreadsheet' and '${resolvedDbFolderId}' in parents and name contains '採購預算核銷總控庫' and trashed = false`;
      const dbRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(qDb)}&orderBy=modifiedTime desc&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink)`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (dbRes.status === 401) {
        const err = await dbRes.json().catch(() => ({}));
        throw buildDriveApiError(dbRes.status, '搜尋總控 Google Sheet 失敗', err.error?.message || dbRes.statusText);
      }
      if (dbRes.ok) {
        const dbData = await dbRes.json();
        sheetFile = dbData.files?.[0];
      }
    }
    if (!sheetFile?.id) {
      const qShared = `mimeType = 'application/vnd.google-apps.spreadsheet' and '${resolvedRootId}' in parents and name contains '採購預算核銷總控庫' and trashed = false`;
      const sharedRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(qShared)}&orderBy=modifiedTime desc&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink)`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (sharedRes.ok) {
        const sharedData = await sharedRes.json();
        sheetFile = sharedData.files?.[0];
      }
    }
  }

  if (!sheetFile?.id && options?.requireSharedTeamRoot) {
    const qSharedSheet = `mimeType = 'application/vnd.google-apps.spreadsheet' and name contains '採購預算核銷總控庫' and sharedWithMe = true and trashed = false`;
    const sharedSheetRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(qSharedSheet)}&orderBy=modifiedTime desc&pageSize=10&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink,owners(me,emailAddress))`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (sharedSheetRes.ok) {
      const sharedSheetData = await sharedSheetRes.json();
      const nonSelfSheets = (sharedSheetData.files || []).filter(
        (f: any) => !Array.isArray(f.owners) || !f.owners.some((o: any) => o.me === true)
      );
      sheetFile = nonSelfSheets[0];
    }
  }

  if (!sheetFile?.id && !options?.requireSharedTeamRoot) {
    const q = `mimeType = 'application/vnd.google-apps.spreadsheet' and name contains '採購預算核銷總控庫' and trashed = false`;
    const searchRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=modifiedTime desc&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink)`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (searchRes.status === 401) {
      const err = await searchRes.json().catch(() => ({}));
      throw buildDriveApiError(searchRes.status, '搜尋總控 Google Sheet 失敗', err.error?.message || searchRes.statusText);
    }
    if (searchRes.ok) {
      const searchData = await searchRes.json();
      sheetFile = searchData.files?.[0];
    }
  }

  if (!sheetFile?.id) return null;
  const spreadsheetId = sheetFile.id;
  return {
    spreadsheetId,
    spreadsheetUrl:
      sheetFile.webViewLink || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
    name: sheetFile.name || '📊 消防局電信股_採購預算核銷總控庫',
    ...(resolvedRootId ? { rootFolderId: resolvedRootId } : {}),
    ...(resolvedDbFolderId ? { dbFolderId: resolvedDbFolderId } : {})
  };
}

/**
 * 針對單一團隊成員同步管理員「📁 採購管理總目錄」、系統資料庫與歷程子目錄、
 * 既有年度子資料夾（如 116年度採購案、115年度採購案）、案件資料夾、01～05 階段子目錄及綁定 Google Sheet 總控表之共用存取權限。
 */
export async function syncSingleMemberDriveAccess(
  accessToken: string,
  rootFolderId: string,
  member: Pick<WorkspaceMember, 'email' | 'role' | 'status'>,
  options?: { spreadsheetId?: string }
): Promise<{ status: 'shared' | 'updated' | 'removed' | 'skipped' | 'failed'; reason?: string }> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');
  const existingPermissions = await listFolderPermissions(rootFolderId, accessToken);
  const rootOutcome = await applyMemberPermissionToFolder(
    rootFolderId,
    accessToken,
    member,
    existingPermissions
  );

  let anyChildUpdated = false;
  try {
    const level1Folders = await listChildFolders(rootFolderId, accessToken);
    for (const f of level1Folders) {
      const fRes = await syncMembersOnDriveResource(f.id, accessToken, [member]);
      if (fRes.changedEmails.length > 0) anyChildUpdated = true;
      if (isSystemDatabaseFolderName(f.name)) {
        const dbFilesRes = await fetch(
          `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(`'${f.id}' in parents and mimeType != 'application/vnd.google-apps.folder' and trashed = false`)}&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name)`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (dbFilesRes.ok) {
          const dbFilesData = await dbFilesRes.json();
          for (const dbf of dbFilesData.files || []) {
            const dbfRes = await syncMembersOnDriveResource(dbf.id, accessToken, [member]);
            if (dbfRes.changedEmails.length > 0) anyChildUpdated = true;
          }
        }
        continue;
      }
      const level2Folders = await listChildFolders(f.id, accessToken);
      for (const cf of level2Folders) {
        const cfRes = await syncMembersOnDriveResource(cf.id, accessToken, [member]);
        if (cfRes.changedEmails.length > 0) anyChildUpdated = true;
        const stageSubfolders = await listChildFolders(cf.id, accessToken);
        for (const sf of stageSubfolders) {
          const sfRes = await syncMembersOnDriveResource(sf.id, accessToken, [member]);
          if (sfRes.changedEmails.length > 0) anyChildUpdated = true;
        }
      }
    }
    let targetSheetId = options?.spreadsheetId?.trim();
    if (!targetSheetId) {
      const discovered = await findSharedProcurementSpreadsheet(accessToken, rootFolderId).catch(
        () => null
      );
      targetSheetId = discovered?.spreadsheetId;
    }
    if (targetSheetId) {
      const sheetRes = await syncMembersOnDriveResource(
        targetSheetId,
        accessToken,
        [member]
      );
      if (sheetRes.changedEmails.length > 0) anyChildUpdated = true;
    }
  } catch (err: any) {
    if (String(err?.message || '').includes('GOOGLE_AUTH_EXPIRED')) {
      throw err;
    }
  }

  if (rootOutcome.status === 'skipped' && anyChildUpdated) {
    return { status: 'updated' };
  }
  return rootOutcome;
}

/**
 * 由管理員執行：於管理員 Google Drive 建立或鎖定「📁 採購管理總目錄」，
 * 並遞迴將寫入／檢視權限共用並升級至總目錄、所有年度子資料夾（如 📁 116年度採購案、115年度採購案）、
 * 既有案件資料夾與綁定的總控 Google Sheet，確保所有承辦人員可直接寫入管理員雲端硬碟。
 */
export async function setupSharedTeamDriveRoot(
  accessToken: string,
  members: Array<Pick<WorkspaceMember, 'email' | 'role' | 'status'>>,
  existingSharedRootFolderId?: string,
  options?: { spreadsheetId?: string; defaultFiscalYear?: number }
): Promise<SetupSharedTeamDriveResult> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  const normalizedExistingId = parseDriveFolderIdInput(existingSharedRootFolderId || '');
  let rootFolder: { id: string; url: string } | null = null;
  if (normalizedExistingId) {
    const checkRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(normalizedExistingId)}?fields=id,name,webViewLink,trashed,capabilities(canShare)&supportsAllDrives=true`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (checkRes.ok) {
      const data = await checkRes.json();
      if (!data.trashed && data.capabilities?.canShare !== false) {
        rootFolder = {
          id: data.id,
          url: data.webViewLink || `https://drive.google.com/drive/folders/${data.id}`
        };
      }
    } else if (checkRes.status === 401) {
      const err = await checkRes.json().catch(() => ({}));
      throw buildDriveApiError(
        checkRes.status,
        '檢查團隊共用 Google Drive 總目錄失敗',
        err.error?.message || checkRes.statusText
      );
    }
  }

  if (!rootFolder) {
    rootFolder = await getOrCreateFolder('📁 採購管理總目錄', undefined, accessToken, {
      allowRootCreation: true
    });
  }

  const existingPermissions = await listFolderPermissions(rootFolder.id, accessToken);
  const sharedEmailSet = new Set<string>();
  const skippedEmailSet = new Set<string>();
  const failedMap = new Map<string, string>();

  for (const member of members) {
    const normalized = normalizeEmail(member.email);
    if (!normalized) continue;
    const outcome = await applyMemberPermissionToFolder(
      rootFolder.id,
      accessToken,
      member,
      existingPermissions
    );
    if (outcome.status === 'shared' || outcome.status === 'updated') {
      sharedEmailSet.add(normalized);
    } else if (outcome.status === 'failed') {
      failedMap.set(normalized, outcome.reason || '授權失敗');
    } else {
      skippedEmailSet.add(normalized);
    }
  }

  // 同步既有的「年度採購案」子目錄與「📁 00_系統資料庫與歷程」子目錄
  let yearFoldersSynced = 0;
  let caseFoldersSynced = 0;
  const level1Folders = await listChildFolders(rootFolder.id, accessToken);
  const yearFolderRegex = /^(?:📁\s*)?\d{2,4}年度採購案$/;
  const yearFolders = level1Folders.filter((f) => yearFolderRegex.test(f.name.trim()));
  const dbFolders = level1Folders.filter((f) => isSystemDatabaseFolderName(f.name));
  const looseFolders = level1Folders.filter(
    (f) => !yearFolderRegex.test(f.name.trim()) && !isSystemDatabaseFolderName(f.name)
  );

  if (dbFolders.length === 0) {
    const createdDbFolder = await getOrCreateFolder(
      SYSTEM_DATABASE_FOLDER_NAME,
      rootFolder.id,
      accessToken
    );
    dbFolders.push({
      id: createdDbFolder.id,
      name: SYSTEM_DATABASE_FOLDER_NAME,
      webViewLink: createdDbFolder.url
    });
  }

  for (const dbf of dbFolders) {
    const dbOutcome = await syncMembersOnDriveResource(dbf.id, accessToken, members);
    if (dbOutcome.ok) {
      dbOutcome.changedEmails.forEach((email) => {
        sharedEmailSet.add(email);
        skippedEmailSet.delete(email);
      });
      dbOutcome.failedMembers.forEach((f) => {
        if (!failedMap.has(f.email)) failedMap.set(f.email, f.reason);
      });
    }
    try {
      const dbFilesRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(`'${dbf.id}' in parents and mimeType != 'application/vnd.google-apps.folder' and trashed = false`)}&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name)`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (dbFilesRes.ok) {
        const dbFilesData = await dbFilesRes.json();
        for (const file of dbFilesData.files || []) {
          const fOutcome = await syncMembersOnDriveResource(file.id, accessToken, members);
          if (fOutcome.ok) {
            fOutcome.changedEmails.forEach((email) => {
              sharedEmailSet.add(email);
              skippedEmailSet.delete(email);
            });
          }
        }
      }
    } catch {
      // non-fatal when listing files inside system db folder
    }
  }

  if (yearFolders.length === 0) {
    const fallbackRocYear =
      options?.defaultFiscalYear || Math.max(116, new Date().getFullYear() - 1911);
    const defaultName = `📁 ${fallbackRocYear}年度採購案`;
    const defaultYearFolder = await getOrCreateFolder(defaultName, rootFolder.id, accessToken);
    yearFolders.push({
      id: defaultYearFolder.id,
      name: defaultName,
      webViewLink: defaultYearFolder.url
    });
  }

  for (const yf of yearFolders) {
    const yrOutcome = await syncMembersOnDriveResource(yf.id, accessToken, members);
    if (yrOutcome.ok) {
      yearFoldersSynced += 1;
      yrOutcome.changedEmails.forEach((email) => {
        sharedEmailSet.add(email);
        skippedEmailSet.delete(email);
      });
      yrOutcome.failedMembers.forEach((f) => {
        if (!failedMap.has(f.email)) failedMap.set(f.email, f.reason);
      });
    }

    const caseFolders = await listChildFolders(yf.id, accessToken);
    for (const cf of caseFolders) {
      const cfOutcome = await syncMembersOnDriveResource(cf.id, accessToken, members);
      if (cfOutcome.ok) {
        caseFoldersSynced += 1;
        cfOutcome.changedEmails.forEach((email) => {
          sharedEmailSet.add(email);
          skippedEmailSet.delete(email);
        });
      }
      const stageSubfolders = await listChildFolders(cf.id, accessToken);
      for (const sf of stageSubfolders) {
        const sfOutcome = await syncMembersOnDriveResource(sf.id, accessToken, members);
        if (sfOutcome.ok) {
          sfOutcome.changedEmails.forEach((email) => {
            sharedEmailSet.add(email);
            skippedEmailSet.delete(email);
          });
        }
      }
    }
  }

  // 一併同步尚未歸入年度層（直屬於總目錄下）的既有案件資料夾權限
  for (const lf of looseFolders) {
    const lfOutcome = await syncMembersOnDriveResource(lf.id, accessToken, members);
    if (lfOutcome.ok) {
      caseFoldersSynced += 1;
      lfOutcome.changedEmails.forEach((email) => {
        sharedEmailSet.add(email);
        skippedEmailSet.delete(email);
      });
    }
    const stageSubfolders = await listChildFolders(lf.id, accessToken);
    for (const sf of stageSubfolders) {
      const sfOutcome = await syncMembersOnDriveResource(sf.id, accessToken, members);
      if (sfOutcome.ok) {
        sfOutcome.changedEmails.forEach((email) => {
          sharedEmailSet.add(email);
          skippedEmailSet.delete(email);
        });
      }
    }
  }

  // 若系統已綁定或雲端存在總控 Google Sheet，一併自動同步編輯／檢視權限
  let sheetSynced = false;
  let sheetSyncNote: string | undefined;
  let resolvedSheet = options?.spreadsheetId?.trim()
    ? {
        spreadsheetId: options.spreadsheetId.trim(),
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${options.spreadsheetId.trim()}/edit`,
        name: '📊 消防局電信股_採購預算核銷總控庫'
      }
    : null;
  if (!resolvedSheet) {
    resolvedSheet = await findSharedProcurementSpreadsheet(accessToken, rootFolder.id).catch(
      () => null
    );
  }
  const targetSheetId = resolvedSheet?.spreadsheetId;
  if (targetSheetId) {
    const sheetOutcome = await syncMembersOnDriveResource(targetSheetId, accessToken, members);
    if (sheetOutcome.ok) {
      sheetSynced = true;
      sheetOutcome.changedEmails.forEach((email) => {
        sharedEmailSet.add(email);
        skippedEmailSet.delete(email);
      });
    } else {
      sheetSyncNote = sheetOutcome.errorReason;
    }
  }

  // 記錄各年度正本標準資料夾 ID（供團隊成員直接寫入同一個資料夾）
  const canonicalYearFolderIds: Record<string, string> = {};
  const yearBuckets = new Map<string, Array<{ id: string; name: string; webViewLink: string; childCount: number }>>();
  for (const yf of yearFolders) {
    const ym = yf.name.trim().match(/^(?:📁\s*)?(\d{2,4})年度採購案$/);
    if (!ym) continue;
    const rawYr = Number(ym[1]);
    const rocYr = rawYr >= 1911 ? String(rawYr - 1911) : String(rawYr);
    const children = await listChildFolders(yf.id, accessToken);
    const list = yearBuckets.get(rocYr) || [];
    list.push({ ...yf, childCount: children.length });
    yearBuckets.set(rocYr, list);
  }
  for (const [rocYr, bucket] of yearBuckets.entries()) {
    bucket.sort((a, b) => b.childCount - a.childCount);
    if (bucket[0]?.id) {
      canonicalYearFolderIds[rocYr] = bucket[0].id;
    }
  }

  return {
    rootFolderId: rootFolder.id,
    rootFolderUrl: rootFolder.url,
    canonicalYearFolderIds,
    sharedEmails: Array.from(sharedEmailSet),
    skippedEmails: Array.from(skippedEmailSet).filter((e) => !sharedEmailSet.has(e)),
    failedMembers: Array.from(failedMap.entries()).map(([email, reason]) => ({ email, reason })),
    yearFoldersSynced,
    caseFoldersSynced,
    sheetSynced,
    sheetSyncNote,
    spreadsheetId: resolvedSheet?.spreadsheetId,
    spreadsheetUrl: resolvedSheet?.spreadsheetUrl
  };
}

const folderCreationLocks = new Map<string, Promise<{ id: string; url: string }>>();
const caseTreeCreationLocks = new Map<string, Promise<DriveFolderResult>>();

/**
 * Creates or finds a folder by name in Google Drive.
 * Deduplicates concurrent calls with an in-flight lock, tolerates missing/present `📁 ` prefix,
 * and orders by createdTime asc picking the writable copy that actually contains items.
 */
export async function getOrCreateFolder(
  name: string,
  parentId?: string,
  accessToken?: string,
  options?: { requireWriteAccess?: boolean; allowRootCreation?: boolean }
): Promise<{ id: string; url: string }> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');
  const resolvedParentId = parentId?.trim();
  if (!resolvedParentId && !options?.allowRootCreation) {
    throw new Error(`無法在 Google Drive 根目錄建立資料夾「${name}」：缺少上層父資料夾識別碼`);
  }

  const strippedName = name.replace(/^📁\s*/, '').trim();
  const lockKey = `${resolvedParentId || 'root'}::${strippedName || name.trim()}`;
  const existingLock = folderCreationLocks.get(lockKey);
  if (existingLock) {
    return existingLock;
  }

  const run = (async (): Promise<{ id: string; url: string }> => {
    const candidateNames = Array.from(
      new Set([name.trim(), strippedName, strippedName ? `📁 ${strippedName}` : ''].filter(Boolean))
    );
    const nameFilter =
      candidateNames.length === 1
        ? `name = '${candidateNames[0].replace(/'/g, "\\'")}'`
        : `(${candidateNames.map((n) => `name = '${n.replace(/'/g, "\\'")}'`).join(' or ')})`;

    // Search existing (ordered oldest first to maintain canonical folder continuity)
    let q = `mimeType = 'application/vnd.google-apps.folder' and ${nameFilter} and trashed = false`;
    if (resolvedParentId) {
      q += ` and '${resolvedParentId}' in parents`;
    } else {
      q += ` and 'root' in parents`;
    }

    const searchRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=createdTime asc&pageSize=25&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink,createdTime,capabilities(canAddChildren))`,
      {
        headers: { Authorization: `Bearer ${accessToken}` }
      }
    );

    if (!searchRes.ok) {
      const err = await searchRes.json().catch(() => ({}));
      throw buildDriveApiError(
        searchRes.status,
        '搜尋 Google Drive 資料夾失敗',
        err.error?.message || searchRes.statusText
      );
    }

    const searchData = await searchRes.json();
    if (searchData.files && searchData.files.length > 0) {
      const files: any[] = searchData.files;
      const writableCandidates = files.filter((f) => f.capabilities?.canAddChildren !== false);
      const pool = writableCandidates.length > 0 ? writableCandidates : files;
      let chosen = pool[0];

      // 若同名資料夾存在複數副本，優先挑選內部實際已有子檔案／子資料夾的那一個
      if (pool.length > 1) {
        let bestCount = -1;
        for (const candidate of pool) {
          try {
            const childCheckRes = await fetch(
              `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(`'${candidate.id}' in parents and trashed = false`)}&pageSize=20&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id)`,
              { headers: { Authorization: `Bearer ${accessToken}` } }
            );
            if (childCheckRes.ok) {
              const childData = await childCheckRes.json();
              const count = Array.isArray(childData.files) ? childData.files.length : 0;
              if (count > bestCount) {
                bestCount = count;
                chosen = candidate;
              }
            }
          } catch {
            // ignore probe errors
          }
        }
      }

      if (options?.requireWriteAccess && chosen.capabilities?.canAddChildren === false) {
        throw new Error(
          `您目前雖可查看共用資料夾「${name}」，但僅具「檢視（唯讀）」權限、無法在該資料夾內新增採購案子資料夾。請聯繫管理員於「權限管理」點擊「一鍵啟用／同步全體成員共用 Drive 寫入權限」，自動將「採購管理總目錄」與「${name}」同步升級為編輯者權限！`
        );
      }

      return {
        id: chosen.id,
        url: chosen.webViewLink || `https://drive.google.com/drive/folders/${chosen.id}`
      };
    }

    // Create new folder
    const metadata: any = {
      name,
      mimeType: 'application/vnd.google-apps.folder'
    };
    if (resolvedParentId) {
      metadata.parents = [resolvedParentId];
    }

    const createRes = await fetch(
      'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name,webViewLink',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(metadata)
      }
    );

    if (!createRes.ok) {
      const err = await createRes.json().catch(() => ({}));
      const apiMsg = err.error?.message || createRes.statusText;
      if (
        createRes.status === 403 &&
        !String(apiMsg).toLowerCase().includes('insufficient authentication scopes')
      ) {
        throw new Error(
          `無法在共用 Google Drive 建立資料夾「${name}」（權限不足：${apiMsg}）。請管理員於「權限管理」點擊「一鍵啟用／同步全體成員共用 Drive 寫入權限」後再試。`
        );
      }
      throw buildDriveApiError(createRes.status, '建立 Google Drive 資料夾失敗', apiMsg);
    }

    const createdData = await createRes.json();
    return {
      id: createdData.id,
      url: createdData.webViewLink || `https://drive.google.com/drive/folders/${createdData.id}`
    };
  })();

  folderCreationLocks.set(lockKey, run);
  try {
    return await run;
  } finally {
    if (folderCreationLocks.get(lockKey) === run) {
      folderCreationLocks.delete(lockKey);
    }
  }
}

/**
 * Searches for an existing file with the exact same title in a specific parent folder.
 * Prevents duplicate creation if the file is already present.
 */
export async function findFileInFolder(
  fileName: string,
  folderId: string,
  accessToken: string
): Promise<DriveFileInfo | null> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  const q = `name = '${fileName.replace(/'/g, "\\'")}' and '${folderId}' in parents and trashed = false`;
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink)`,
    {
      headers: { Authorization: `Bearer ${accessToken}` }
    }
  );

  if (!res.ok) {
    return null;
  }

  const data = await res.json();
  if (data.files && data.files.length > 0) {
    return {
      id: data.files[0].id,
      name: data.files[0].name,
      webViewLink: data.files[0].webViewLink || `https://docs.google.com/document/d/${data.files[0].id}/edit`
    };
  }

  return null;
}

/**
 * Automatically creates standardized procurement folder structure in Drive
 * (within sharedRootFolderId if configured for team centralization, otherwise user's Drive):
 * 📁 採購管理總目錄/
 *   📁 {會計年度}年度採購案/ (例如 📁 116年度採購案、📁 115年度採購案)
 *     📁 [案號]_[案名]/
 *       📁 01_需求簽核/
 *       📁 02_招標公告/
 *       📁 03_評選決標/
 *       📁 04_契約履約/
 *       📁 05_驗收結案/
 */
async function resolveCanonicalYearFolder(
  rootId: string,
  rocYearStr: string,
  accessToken: string,
  options?: { preferredYearFolderId?: string; requireWriteAccess?: boolean }
): Promise<{ id: string; url: string }> {
  const cleanYear = String(rocYearStr || '').trim() || '116';
  const targetName = `📁 ${cleanYear}年度採購案`;
  const lockKey = `canonical-year::${rootId}::${cleanYear}`;
  const existingLock = folderCreationLocks.get(lockKey);
  if (existingLock) {
    return existingLock;
  }

  const run = (async (): Promise<{ id: string; url: string }> => {
    // 1. 優先透過 Firestore 綁定的團隊唯一年度資料夾 ID 直接驗證存取（強一致性，不受 files.list 搜尋延遲影響）
    const preferredId = options?.preferredYearFolderId?.trim();
    if (preferredId) {
      const directRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(preferredId)}?fields=id,name,webViewLink,trashed,parents,capabilities(canAddChildren)&supportsAllDrives=true`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (directRes.status === 401) {
        const err = await directRes.json().catch(() => ({}));
        throw buildDriveApiError(
          directRes.status,
          `讀取共用年度資料夾「${targetName}」失敗`,
          err.error?.message || directRes.statusText
        );
      }
      if (directRes.ok) {
        const data = await directRes.json();
        const parents: string[] = Array.isArray(data.parents) ? data.parents : [];
        const belongsToRoot = parents.length === 0 || parents.includes(rootId);
        if (!data.trashed && belongsToRoot) {
          if (options?.requireWriteAccess && data.capabilities?.canAddChildren === false) {
            throw new Error(
              `您目前雖可查看共用資料夾「${targetName}」，但僅具「檢視（唯讀）」權限、無法在該資料夾內新增採購案子資料夾。請聯繫管理員於「權限管理」點擊「一鍵啟用／同步全體成員共用 Drive 寫入權限」！`
            );
          }
          return {
            id: data.id,
            url: data.webViewLink || `https://drive.google.com/drive/folders/${data.id}`
          };
        }
      }
    }

    // 2. 掃描總目錄下所有符合本民國年度的資料夾（含無 📁 前綴者），優先選取最多子資料夾／最舊且具寫入權限的正本
    const extractMatchingYearFolders = async () => {
      const siblings = await listChildFolders(rootId, accessToken);
      return siblings.filter((f) => {
        const m = f.name.trim().match(/^(?:📁\s*)?(\d{2,4})年度採購案$/);
        if (!m) return false;
        const num = Number(m[1]);
        const roc = num >= 1911 ? String(num - 1911) : String(num);
        return roc === cleanYear;
      });
    };

    const existingMatches = await extractMatchingYearFolders();
    if (existingMatches.length > 0) {
      const writable = existingMatches.filter((f) => f.capabilities?.canAddChildren !== false);
      const pool = writable.length > 0 ? writable : existingMatches;
      let chosen = pool[0];
      if (pool.length > 1) {
        let bestCount = -1;
        for (const candidate of pool) {
          const children = await listChildFolders(candidate.id, accessToken);
          if (children.length > bestCount) {
            bestCount = children.length;
            chosen = candidate;
          }
        }
      }
      if (options?.requireWriteAccess && chosen.capabilities?.canAddChildren === false) {
        throw new Error(
          `您目前雖可查看共用資料夾「${targetName}」，但僅具「檢視（唯讀）」權限、無法在該資料夾內新增採購案子資料夾。請聯繫管理員於「權限管理」點擊「一鍵啟用／同步全體成員共用 Drive 寫入權限」！`
        );
      }
      return {
        id: chosen.id,
        url: chosen.webViewLink || `https://drive.google.com/drive/folders/${chosen.id}`
      };
    }

    // 3. 若確實尚未存在該年度資料夾才建立，建立後立即覆核防止多人同毫秒並發建立雙份資料夾
    const created = await getOrCreateFolder(targetName, rootId, accessToken, {
      requireWriteAccess: options?.requireWriteAccess
    });

    await new Promise((resolve) => setTimeout(resolve, 350));
    try {
      const verifyMatches = await extractMatchingYearFolders();
      if (verifyMatches.length > 1) {
        const writable = verifyMatches.filter((f) => f.capabilities?.canAddChildren !== false);
        const pool = writable.length > 0 ? writable : verifyMatches;
        const winner = pool[0];
        if (winner && winner.id !== created.id) {
          // 確認我方剛建的資料夾為空夾後移除，統一歸入較早建立的正本
          const myChildren = await listChildFolders(created.id, accessToken);
          if (myChildren.length === 0) {
            await fetch(
              `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(created.id)}?supportsAllDrives=true&fields=id,trashed`,
              {
                method: 'PATCH',
                headers: {
                  Authorization: `Bearer ${accessToken}`,
                  'Content-Type': 'application/json'
                },
                body: JSON.stringify({ trashed: true })
              }
            ).catch(() => {});
          }
          return {
            id: winner.id,
            url: winner.webViewLink || `https://drive.google.com/drive/folders/${winner.id}`
          };
        }
      }
    } catch {
      // ignore non-fatal concurrent double-check failure
    }

    return created;
  })();

  folderCreationLocks.set(lockKey, run);
  try {
    return await run;
  } finally {
    if (folderCreationLocks.get(lockKey) === run) {
      folderCreationLocks.delete(lockKey);
    }
  }
}

export async function createProcurementDriveFolderTree(
  caseNumber: string,
  caseName: string,
  accessToken: string,
  yearStr?: string,
  sharedRootFolderId?: string,
  permissionOptions?: DriveFolderPermissionOptions
): Promise<DriveFolderResult> {
  const resolvedYearStr = yearStr?.trim()
    ? yearStr.trim()
    : resolveCaseYearFolderLabel(undefined, caseNumber);

  const treeLockKey = `${sharedRootFolderId?.trim() || 'auto'}::${resolvedYearStr}::${caseNumber.trim().toLowerCase() || caseName.trim().toLowerCase()}`;
  const existingTreeLock = caseTreeCreationLocks.get(treeLockKey);
  if (existingTreeLock) {
    return existingTreeLock;
  }

  const runTree = (async (): Promise<DriveFolderResult> => {
    // 1. Root folder (prioritize Admin's shared team root folder when configured; fallback to shared year folder when only year folder is shared; block personal fallback if required)
    let resolvedRootId = sharedRootFolderId?.trim() || '';
    let isSharedTeamContext = Boolean(permissionOptions?.requireSharedTeamRoot);
    let yearFolder: { id: string; url: string } | null = null;

    try {
      const root = await resolveProcurementRootFolder(accessToken, sharedRootFolderId, {
        requireSharedTeamRoot: permissionOptions?.requireSharedTeamRoot
      });
      if (root.isSharedTeamRoot && root.canAddChildren === false) {
        throw new Error(
          '您目前對管理員共用「📁 採購管理總目錄」僅有檢視（唯讀）權限，無法寫入建立新案件資料夾。請聯繫管理員於「權限管理」點擊「一鍵啟用／同步全體成員共用 Drive 寫入權限」。'
        );
      }
      resolvedRootId = root.id;
      isSharedTeamContext = isSharedTeamContext || root.isSharedTeamRoot;
      yearFolder = await resolveCanonicalYearFolder(
        root.id,
        resolvedYearStr,
        accessToken,
        {
          preferredYearFolderId: permissionOptions?.preferredYearFolderIds?.[resolvedYearStr],
          requireWriteAccess: isSharedTeamContext
        }
      );
    } catch (rootErr: any) {
      if (!permissionOptions?.requireSharedTeamRoot) {
        throw rootErr;
      }
      // 若管理員僅共用「📁 116年度採購案」（尚未直接共用上層總目錄），直接尋找該共用年度資料夾
      const sharedYearFolders = await findSharedTeamYearFoldersForNonAdmin(accessToken).catch(
        () => []
      );
      const preferredYearId = permissionOptions?.preferredYearFolderIds?.[resolvedYearStr];
      const matchedYear =
        (preferredYearId
          ? sharedYearFolders.find((yf) => yf.id === preferredYearId)
          : undefined) ||
        sharedYearFolders.find((yf) => yf.rocYear === resolvedYearStr) ||
        sharedYearFolders[0];
      if (!matchedYear) {
        throw rootErr;
      }
      if (!matchedYear.canAddChildren) {
        throw new Error(
          `您目前雖可查看管理員共用資料夾「${matchedYear.name}」，但僅具「檢視（唯讀）」權限、無法建立新案件資料夾。請聯繫管理員同步共用寫入權限！`
        );
      }
      yearFolder = { id: matchedYear.id, url: matchedYear.url };
      if (!resolvedRootId && matchedYear.parentIds[0]) {
        resolvedRootId = matchedYear.parentIds[0];
      }
      isSharedTeamContext = true;
    }

    // 3. Case folder: reuse any existing matching case folder inside yearFolder before creating a new one
    const cleanName = caseName.length > 30 ? caseName.substring(0, 30) : caseName;
    const caseFolderName = `📁 ${caseNumber}_${cleanName}`;
    let caseFolder: { id: string; url: string } | null = null;
    try {
      const existingYearChildren = await listChildFolders(yearFolder.id, accessToken);
      const normTargetNo = normalizeSheetCaseNumberText(caseNumber).trim().toLowerCase();
      const normTargetName = normalizeMatchText(caseName || '');
      const matchingExisting = existingYearChildren.filter((f) => {
        const parsed = parseCaseFolderTitle(f.name);
        const normFolderNo = normalizeSheetCaseNumberText(parsed.caseNumber).trim().toLowerCase();
        const normFolderName = normalizeMatchText(parsed.caseName || '');
        if (normTargetNo && normFolderNo && normFolderNo === normTargetNo) {
          if (
            normTargetName &&
            normFolderName &&
            normFolderName !== normTargetName &&
            !normFolderName.includes(normTargetName) &&
            !normTargetName.includes(normFolderName)
          ) {
            return false;
          }
          return true;
        }
        return matchesCaseFolderName(f.name, caseNumber, caseName);
      });
      if (matchingExisting.length > 0) {
        const writable = matchingExisting.filter((f) => f.capabilities?.canAddChildren !== false);
        const picked = writable[0] || matchingExisting[0];
        if (isSharedTeamContext && picked.capabilities?.canAddChildren === false) {
          throw new Error(
            `您目前雖可查看既有採購案資料夾「${picked.name}」，但僅具檢視權限。請管理員於「權限管理」點擊「一鍵啟用／同步全體成員共用 Drive 寫入權限」。`
          );
        }
        caseFolder = { id: picked.id, url: picked.webViewLink };
      }
    } catch (probeErr) {
      if (probeErr instanceof Error && probeErr.message.includes('僅具檢視權限')) {
        throw probeErr;
      }
    }

    if (!caseFolder) {
      caseFolder = await getOrCreateFolder(
        caseFolderName,
        yearFolder.id,
        accessToken,
        { requireWriteAccess: isSharedTeamContext }
      );
    }

    // 4. Standard 5 subfolders
    const subfolderNames = [
      '📁 01_需求簽核',
      '📁 02_招標公告',
      '📁 03_評選決標',
      '📁 04_契約履約',
      '📁 05_驗收結案'
    ];

    const subfolders: DriveFolderResult['subfolders'] = {};
    for (const subName of subfolderNames) {
      const key = subName.replace('📁 ', '');
      const folder = await getOrCreateFolder(subName, caseFolder.id, accessToken, {
        requireWriteAccess: isSharedTeamContext
      });
      subfolders[key] = folder;
    }

    // 5. 遞迴執行權限授予（permissions.create / patch）：包含「{年度}年度採購案」父資料夾、案件目錄與 01～05 子目錄，確保承辦人員擁有寫入權限
    const permissionTargets = buildDrivePermissionTargets(permissionOptions);
    let permissionsSynced: DriveFolderResult['permissionsSynced'];
    if (permissionTargets.length > 0) {
      const grantedEmailSet = new Set<string>();
      const yrRes = await syncMembersOnDriveResource(yearFolder.id, accessToken, permissionTargets);
      yrRes.changedEmails.forEach((e) => grantedEmailSet.add(e));

      const caseRes = await syncMembersOnDriveResource(caseFolder.id, accessToken, permissionTargets);
      caseRes.changedEmails.forEach((e) => grantedEmailSet.add(e));

      let subfoldersSyncedCount = 0;
      for (const sub of Object.values(subfolders)) {
        const subRes = await syncMembersOnDriveResource(sub.id, accessToken, permissionTargets);
        if (subRes.ok) subfoldersSyncedCount += 1;
        subRes.changedEmails.forEach((e) => grantedEmailSet.add(e));
      }

      permissionsSynced = {
        yearFolder: yrRes.ok,
        caseFolder: caseRes.ok,
        subfoldersCount: subfoldersSyncedCount,
        grantedEmails: Array.from(grantedEmailSet)
      };
    }

    return {
      rootFolderId: resolvedRootId,
      yearFolderId: yearFolder.id,
      caseFolderId: caseFolder.id,
      caseFolderUrl: caseFolder.url,
      subfolders,
      permissionsSynced
    };
  })();

  caseTreeCreationLocks.set(treeLockKey, runTree);
  try {
    return await runTree;
  } finally {
    if (caseTreeCreationLocks.get(treeLockKey) === runTree) {
      caseTreeCreationLocks.delete(treeLockKey);
    }
  }
}

/**
 * Ensures the target stage subfolder exists for a procurement case,
 * creating the case tree if not already initialized.
 * 
 * Subfolder keys:
 * - '01_需求簽核'
 * - '02_招標公告'
 * - '03_評選決標'
 * - '04_契約履約'
 * - '05_驗收結案'
 */
export async function ensureCaseSubfolder(
  caseNumber: string,
  caseName: string,
  subfolderKey: string,
  accessToken: string,
  existingCaseFolderId?: string,
  sharedRootFolderId?: string,
  permissionOptions?: DriveFolderPermissionOptions
): Promise<{
  caseFolderId: string;
  caseFolderUrl: string;
  subfolderId: string;
  subfolderUrl: string;
  subfolderName: string;
}> {
  let caseFolderId = existingCaseFolderId;
  let caseFolderUrl = '';

  if (caseFolderId) {
    const checkRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(caseFolderId)}?fields=id,webViewLink,trashed,parents,owners(me)&supportsAllDrives=true`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (checkRes.status === 401) {
      const err = await checkRes.json().catch(() => ({}));
      throw buildDriveApiError(
        checkRes.status,
        '確認案件 Google Drive 資料夾失敗',
        err.error?.message || checkRes.statusText
      );
    }
    if (checkRes.ok) {
      const f = await checkRes.json();
      if (!f.trashed) {
        let belongsToSharedRoot = true;
        const trimmedShared = sharedRootFolderId?.trim();
        const preferredYearIdSet = new Set(
          Object.values(permissionOptions?.preferredYearFolderIds || {}).filter(Boolean)
        );
        if (trimmedShared || preferredYearIdSet.size > 0) {
          const parents: string[] = Array.isArray(f.parents) ? f.parents : [];
          const directParentMatch =
            (trimmedShared && parents.includes(trimmedShared)) ||
            parents.some((pid) => preferredYearIdSet.has(pid));
          if (!directParentMatch) {
            if (parents[0]) {
              const parentRes = await fetch(
                `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(parents[0])}?fields=name,parents,owners(me)&supportsAllDrives=true`,
                { headers: { Authorization: `Bearer ${accessToken}` } }
              );
              if (parentRes.ok) {
                const parentData = await parentRes.json();
                const grandParents: string[] = Array.isArray(parentData.parents)
                  ? parentData.parents
                  : [];
                const parentIsSharedYear =
                  Boolean(permissionOptions?.requireSharedTeamRoot) &&
                  extractRocYearFromFolderName(parentData.name || '') !== null &&
                  (!Array.isArray(parentData.owners) ||
                    !parentData.owners.some((o: any) => o.me === true));
                belongsToSharedRoot =
                  (trimmedShared ? grandParents.includes(trimmedShared) : false) ||
                  parentIsSharedYear;
              } else {
                belongsToSharedRoot = false;
              }
            } else {
              belongsToSharedRoot = false;
            }
          }
        }
        if (belongsToSharedRoot) {
          caseFolderUrl = f.webViewLink || `https://drive.google.com/drive/folders/${caseFolderId}`;
        } else {
          caseFolderId = undefined;
        }
      } else {
        caseFolderId = undefined;
      }
    } else {
      // 403 / 404 (例如先前由其他同仁在私有硬碟建立、管理員無法存取)，改於管理員共用總目錄重建並連結
      caseFolderId = undefined;
    }
  }

  if (!caseFolderId) {
    const resolvedYearStr = resolveCaseYearFolderLabel(undefined, caseNumber);
    const tree = await createProcurementDriveFolderTree(
      caseNumber,
      caseName,
      accessToken,
      resolvedYearStr,
      sharedRootFolderId,
      permissionOptions
    );
    caseFolderId = tree.caseFolderId;
    caseFolderUrl = tree.caseFolderUrl;
    const sub = tree.subfolders[subfolderKey];
    if (sub) {
      return {
        caseFolderId,
        caseFolderUrl,
        subfolderId: sub.id,
        subfolderUrl: sub.url,
        subfolderName: `📁 ${subfolderKey}`
      };
    }
  }

  // If case folder ID exists, ensure the subfolder exists inside it
  const cleanKey = subfolderKey.startsWith('📁 ') ? subfolderKey : `📁 ${subfolderKey}`;
  const subfolder = await getOrCreateFolder(cleanKey, caseFolderId, accessToken, {
    requireWriteAccess: Boolean(sharedRootFolderId?.trim())
  });

  const permissionTargets = buildDrivePermissionTargets(permissionOptions);
  if (permissionTargets.length > 0) {
    await syncMembersOnDriveResource(caseFolderId, accessToken, permissionTargets);
    await syncMembersOnDriveResource(subfolder.id, accessToken, permissionTargets);
  }

  return {
    caseFolderId,
    caseFolderUrl: caseFolderUrl || `https://drive.google.com/drive/folders/${caseFolderId}`,
    subfolderId: subfolder.id,
    subfolderUrl: subfolder.url,
    subfolderName: cleanKey
  };
}

export const STAGE_TO_SUBFOLDER_KEY: Record<string, string> = {
  stage_1_prep: '01_需求簽核',
  stage_2_tender: '02_招標公告',
  stage_3_award: '03_評選決標',
  stage_4_execution: '04_契約履約',
  stage_5_acceptance: '05_驗收結案'
};

export type DriveListedFile = DriveFileInfo & {
  mimeType?: string;
  modifiedTime?: string;
  owners?: DriveActorInfo[];
  lastModifyingUser?: DriveActorInfo;
  sharingUser?: DriveActorInfo;
};

export interface DriveListedFolder {
  id: string;
  name: string;
  webViewLink: string;
  createdTime?: string;
  modifiedTime?: string;
  owners?: DriveActorInfo[];
  lastModifyingUser?: DriveActorInfo;
  sharingUser?: DriveActorInfo;
}

function mapDriveActorList(raw: unknown): DriveActorInfo[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const list = raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      displayName: typeof item.displayName === 'string' ? item.displayName.trim() : undefined,
      emailAddress: typeof item.emailAddress === 'string' ? item.emailAddress.trim() : undefined
    }))
    .filter((item) => Boolean(item.displayName || item.emailAddress));
  return list.length > 0 ? list : undefined;
}

function mapSingleDriveActor(raw: unknown): DriveActorInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rec = raw as Record<string, unknown>;
  const displayName = typeof rec.displayName === 'string' ? rec.displayName.trim() : undefined;
  const emailAddress = typeof rec.emailAddress === 'string' ? rec.emailAddress.trim() : undefined;
  if (!displayName && !emailAddress) return undefined;
  return { displayName, emailAddress };
}

/**
 * 列出案件主資料夾內所有子資料夾（不主動建立）。
 */
async function listCaseChildFolders(
  caseFolderId: string,
  accessToken: string
): Promise<DriveListedFolder[]> {
  const q = `mimeType = 'application/vnd.google-apps.folder' and '${caseFolderId}' in parents and trashed = false`;
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink,createdTime,modifiedTime,owners(displayName,emailAddress),lastModifyingUser(displayName,emailAddress),sharingUser(displayName,emailAddress))`,
    {
      headers: { Authorization: `Bearer ${accessToken}` }
    }
  );
  if (!res.ok) return [];
  const data = await res.json();
  return (data.files || []).map((f: any) => ({
    id: f.id,
    name: f.name,
    webViewLink: f.webViewLink || `https://drive.google.com/drive/folders/${f.id}`,
    createdTime: typeof f.createdTime === 'string' ? f.createdTime : undefined,
    modifiedTime: typeof f.modifiedTime === 'string' ? f.modifiedTime : undefined,
    owners: mapDriveActorList(f.owners),
    lastModifyingUser: mapSingleDriveActor(f.lastModifyingUser),
    sharingUser: mapSingleDriveActor(f.sharingUser)
  }));
}

const STAGE_NUMBER_KEYWORDS: Record<string, string[]> = {
  '1': ['需求', '簽核', '簽辦', '準備', '底價', '評選委員', '公開閱覽'],
  '2': ['招標', '公告', '開標', '釋疑', '投標'],
  '3': ['評選', '決標', '議價', '契約簽訂'],
  '4': ['履約', '契約', '計價', '估驗', '變更'],
  '5': ['驗收', '結案', '初驗', '結算', '保固']
};

function extractStageNumberFromFolderName(folderName: string): string | null {
  const clean = folderName.replace(/^📁\s*/, '').trim();
  const normalizedDigits = clean.replace(/[０-９]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
  );
  const m = normalizedDigits.match(/^0?([1-5])(?:[_\-.\s、]|[^\d]|$)/);
  return m ? m[1] : null;
}

/**
 * 依目標階段子資料夾識別碼，找出案件資料夾內所有符合該階段的子資料夾（依精準度排序）。
 * 同時支援：
 * - 標準命名：「📁 01_需求簽核」～「📁 05_驗收結案」
 * - 單碼或自訂階段命名：「1_準備階段」、「2_招標階段」、「02_招標階段」、「2.招標」、「3_決標階段」、「4_履約管理」、「5_驗收結案」等
 */
export function findMatchingSubfolders(
  childFolders: Array<{ id: string; name: string; webViewLink: string }>,
  subfolderKey: string
): Array<{ id: string; name: string; webViewLink: string }> {
  const normalizedTarget = subfolderKey.replace(/^📁\s*/, '').trim();
  const targetStageNum = extractStageNumberFromFolderName(normalizedTarget);

  const exactMatches: Array<{ id: string; name: string; webViewLink: string }> = [];
  const prefixMatches: Array<{ id: string; name: string; webViewLink: string }> = [];
  const keywordMatches: Array<{ id: string; name: string; webViewLink: string }> = [];
  const seen = new Set<string>();

  // 1. 精準匹配（含或不含 📁）
  for (const f of childFolders) {
    const clean = f.name.replace(/^📁\s*/, '').trim();
    if (clean === normalizedTarget) {
      exactMatches.push(f);
      seen.add(f.id);
    }
  }

  // 2. 同階段編號前綴匹配（支援 02_...、2_...、2. ...、2-... 等）
  if (targetStageNum) {
    for (const f of childFolders) {
      if (seen.has(f.id)) continue;
      const folderStageNum = extractStageNumberFromFolderName(f.name);
      if (folderStageNum === targetStageNum) {
        prefixMatches.push(f);
        seen.add(f.id);
      }
    }

    // 3. 階段關鍵詞匹配（僅限未帶有其他階段編號前綴之資料夾）
    const keywords = STAGE_NUMBER_KEYWORDS[targetStageNum] || [];
    for (const f of childFolders) {
      if (seen.has(f.id)) continue;
      const folderStageNum = extractStageNumberFromFolderName(f.name);
      if (folderStageNum && folderStageNum !== targetStageNum) continue;
      const clean = f.name.replace(/^📁\s*/, '').trim();
      if (keywords.some((kw) => clean.includes(kw))) {
        keywordMatches.push(f);
        seen.add(f.id);
      }
    }
  }

  return [...exactMatches, ...prefixMatches, ...keywordMatches];
}

export function findMatchingSubfolder(
  childFolders: Array<{ id: string; name: string; webViewLink: string }>,
  subfolderKey: string
): { id: string; name: string; webViewLink: string } | undefined {
  return findMatchingSubfolders(childFolders, subfolderKey)[0];
}

async function listFilesInFolderId(
  folderId: string,
  accessToken: string
): Promise<DriveListedFile[]> {
  const filesQuery = `'${folderId}' in parents and mimeType != 'application/vnd.google-apps.folder' and trashed = false`;
  const filesRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(filesQuery)}&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,mimeType,webViewLink,modifiedTime,owners(displayName,emailAddress),lastModifyingUser(displayName,emailAddress))&orderBy=modifiedTime desc`,
    {
      headers: { Authorization: `Bearer ${accessToken}` }
    }
  );
  if (!filesRes.ok) return [];
  const filesData = await filesRes.json();
  return (filesData.files || []).map((f: any) => ({
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    modifiedTime: f.modifiedTime,
    webViewLink: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`,
    owners: mapDriveActorList(f.owners),
    lastModifyingUser: mapSingleDriveActor(f.lastModifyingUser)
  }));
}

/**
 * Lists files inside a specific stage subfolder of a procurement case in Google Drive.
 * Aggregates files from all folders matching the stage prefix (e.g. '02_招標公告' and '2_招標階段').
 * Does NOT create folders if they don't exist yet.
 */
export async function listFilesInCaseSubfolder(
  caseFolderId: string,
  subfolderKey: string,
  accessToken: string
): Promise<{
  subfolderExists: boolean;
  subfolderName?: string;
  subfolderUrl?: string;
  files: DriveListedFile[];
}> {
  if (!accessToken || !caseFolderId) {
    return { subfolderExists: false, files: [] };
  }

  const childFolders = await listCaseChildFolders(caseFolderId, accessToken);
  const matchingFolders = findMatchingSubfolders(childFolders, subfolderKey);
  if (matchingFolders.length === 0) {
    return { subfolderExists: false, files: [] };
  }

  const fileLists = await Promise.all(
    matchingFolders.map((folder) => listFilesInFolderId(folder.id, accessToken))
  );
  const fileById = new Map<string, DriveListedFile>();
  fileLists.forEach((list) => {
    list.forEach((f) => {
      if (!fileById.has(f.id)) fileById.set(f.id, f);
    });
  });

  return {
    subfolderExists: true,
    subfolderName: matchingFolders.map((f) => f.name).join(' / '),
    subfolderUrl: matchingFolders[0].webViewLink,
    files: Array.from(fileById.values())
  };
}

export function matchesCaseFolderName(
  folderName: string,
  caseNumber: string,
  caseName?: string
): boolean {
  const clean = String(folderName || '').replace(/^📁\s*/, '').trim();
  if (!clean) return false;
  if (/^(?:\d{2,4})年度採購案$/.test(clean) || clean === '採購管理總目錄') {
    return false;
  }

  const trimmedNo = normalizeSheetCaseNumberText(caseNumber);
  const parsedFolderTitle = parseCaseFolderTitle(clean);
  const normParsedFolderNo = normalizeSheetCaseNumberText(parsedFolderTitle.caseNumber);
  if (trimmedNo) {
    if (
      clean === trimmedNo ||
      clean.startsWith(`${trimmedNo}_`) ||
      clean.startsWith(`${trimmedNo}-`) ||
      clean.startsWith(`${trimmedNo} `) ||
      clean.includes(`[${trimmedNo}]`) ||
      (normParsedFolderNo && normParsedFolderNo.toLowerCase() === trimmedNo.toLowerCase())
    ) {
      return true;
    }
    const normClean = normalizeMatchText(clean);
    const normNo = normalizeMatchText(trimmedNo);
    if (normNo && (normClean === normNo || normClean.startsWith(normNo))) {
      return true;
    }
  }

  if (caseName) {
    const normClean = normalizeMatchText(clean);
    const normCase = normalizeMatchText(caseName);
    if (normCase.length >= 6) {
      const head = normCase.slice(0, Math.min(12, normCase.length));
      if (
        normClean === normCase ||
        normClean.includes(head) ||
        (normClean.length >= 8 && normCase.includes(normClean))
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * 自動尋找指定採購案在 Google Drive「📁 採購管理總目錄」下或全雲端對應的案件資料夾（不主動建立資料夾）。
 */
export async function findProcurementCaseFolder(
  caseNumber: string,
  accessToken: string,
  existingFolderId?: string,
  caseName?: string,
  sharedRootFolderId?: string,
  options?: { requireSharedTeamRoot?: boolean }
): Promise<{ id: string; name: string; url: string } | null> {
  if (!accessToken) return null;

  // 1. 若案件已紀錄 driveRootFolderId，先確認該資料夾仍存在且未丟進垃圾桶
  if (existingFolderId) {
    const checkRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(existingFolderId)}?fields=id,name,webViewLink,trashed&supportsAllDrives=true`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (checkRes.ok) {
      const f = await checkRes.json();
      if (!f.trashed) {
        return {
          id: f.id,
          name: f.name,
          url: f.webViewLink || `https://drive.google.com/drive/folders/${f.id}`
        };
      }
    }
  }

  // 2. 尋找「📁 採購管理總目錄」（團隊非管理員嚴格鎖定管理員共用總目錄或共用年度採購案資料夾，絕不掃描個人硬碟）
  const candidateRoots: Array<{ id: string; name: string }> = [];
  if (sharedRootFolderId?.trim()) {
    candidateRoots.push({ id: sharedRootFolderId.trim(), name: '📁 採購管理總目錄' });
  } else if (options?.requireSharedTeamRoot) {
    const discoveredRoot = await findSharedTeamRootForNonAdmin(accessToken).catch(() => null);
    if (discoveredRoot?.id) {
      candidateRoots.push({ id: discoveredRoot.id, name: '📁 採購管理總目錄' });
    }
  }

  if (!options?.requireSharedTeamRoot) {
    const rootQuery = `mimeType = 'application/vnd.google-apps.folder' and (name = '📁 採購管理總目錄' or name = '採購管理總目錄') and trashed = false`;
    const rootRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(rootQuery)}&pageSize=20&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,parents)`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );

    if (rootRes.ok) {
      const rootData = await rootRes.json();
      const seenIds = new Set(candidateRoots.map((r) => r.id));
      for (const rf of rootData.files || []) {
        if (rf.id && !seenIds.has(rf.id)) {
          seenIds.add(rf.id);
          candidateRoots.push({ id: rf.id, name: rf.name });
        }
      }
    }
  }

  for (const rootFolder of candidateRoots) {
    let rootChildren: DriveListedFolder[] = [];
    try {
      rootChildren = await listCaseChildFolders(rootFolder.id, accessToken);
    } catch (err: any) {
      if (options?.requireSharedTeamRoot && !String(err?.message || '').includes('GOOGLE_AUTH_EXPIRED')) {
        continue;
      }
      throw err;
    }

    // 2a. 案件資料夾直接位於總目錄下（未經年度子夾）
    const directMatch = rootChildren.find((f) =>
      matchesCaseFolderName(f.name, caseNumber, caseName)
    );
    if (directMatch) {
      return {
        id: directMatch.id,
        name: directMatch.name,
        url: directMatch.webViewLink
      };
    }

    // 2b. 案件資料夾位於年度子資料夾內（例如 116年度採購案 / 2026年度採購案）
    const yearCandidates = rootChildren.filter((f) => !extractStageNumberFromFolderName(f.name));
    const nestedLists = await Promise.all(
      yearCandidates.map((yf) => listCaseChildFolders(yf.id, accessToken))
    );
    for (const childList of nestedLists) {
      const matched = childList.find((f) =>
        matchesCaseFolderName(f.name, caseNumber, caseName)
      );
      if (matched) {
        return {
          id: matched.id,
          name: matched.name,
          url: matched.webViewLink
        };
      }
    }
  }

  if (options?.requireSharedTeamRoot) {
    // 2c. 若管理員僅共用「📁 116年度採購案」等年度資料夾（未直接共用總目錄），從與我共用年度資料夾中查找
    const sharedYearFolders = await findSharedTeamYearFoldersForNonAdmin(accessToken).catch(
      () => []
    );
    for (const yf of sharedYearFolders) {
      const children = await listCaseChildFolders(yf.id, accessToken).catch(() => []);
      const matched = children.find((f) => matchesCaseFolderName(f.name, caseNumber, caseName));
      if (matched) {
        return {
          id: matched.id,
          name: matched.name,
          url: matched.webViewLink
        };
      }
    }
    return null;
  }

  // 3. 全雲端硬碟備援搜尋（僅管理員模式使用，處理手動建立於其他路徑之案件資料夾）
  const candidateQueries: string[] = [];
  if (caseNumber.trim()) {
    const escapedNo = caseNumber.trim().replace(/'/g, "\\'");
    candidateQueries.push(
      `mimeType = 'application/vnd.google-apps.folder' and trashed = false and name contains '${escapedNo}'`
    );
  }
  const trimmedName = (caseName || '').trim();
  if (trimmedName.length >= 6) {
    const head = trimmedName.slice(0, Math.min(10, trimmedName.length)).replace(/'/g, "\\'");
    candidateQueries.push(
      `mimeType = 'application/vnd.google-apps.folder' and trashed = false and name contains '${head}'`
    );
  }

  for (const q of candidateQueries) {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&pageSize=50&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink)`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!res.ok) continue;
    const data = await res.json();
    const matched = (data.files || []).find((f: any) =>
      matchesCaseFolderName(f.name, caseNumber, caseName)
    );
    if (matched) {
      return {
        id: matched.id,
        name: matched.name,
        url: matched.webViewLink || `https://drive.google.com/drive/folders/${matched.id}`
      };
    }
  }

  return null;
}

function normalizeMatchText(raw: string): string {
  return raw
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[－—–]/g, '-')
    .replace(/[\s_「」『』【】()（）,.，。、\-/／]/g, '')
    .toLowerCase();
}

/**
 * 從檔名中抽取所有節點代碼（例如 2-3、2.3、2_3、２－３ 等均正規化為 2-3）。
 * 排除 4 位數西元年日期如 2026-2-3 誤判。
 */
export function extractNodeCodesFromFileName(fileName: string): string[] {
  const withoutExt = fileName.replace(/\.[a-z0-9]{1,5}$/i, '');
  const normalized = withoutExt
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[－—–]/g, '-')
    .replace(/(^|[^\d])\d{3,4}[-._](?:0?[1-9]|1[0-2])[-._](?:0?[1-9]|[12]\d|3[01])(?!\d)/g, '$1 ');

  const codes: string[] = [];
  const regex = /(?:^|[^\d])([1-5])[-._]([1-9])(?!\d)/g;
  for (const m of normalized.matchAll(regex)) {
    codes.push(`${m[1]}-${m[2]}`);
  }
  return codes;
}

/**
 * 判斷 Google Drive 子資料夾內的檔名是否符合指定採購節點。
 * 例如：節點「2-3 廠商投標截止與開標審查」可匹配：
 * - 「2-3效商投標截止與開標審查.PDF」（即使含錯字，只要代碼符合即正確識別）
 * - 「2.3 開標審查紀錄.pdf」或「2_3廠商投標截止.docx」
 * - 「廠商投標截止與開標審查.pdf」
 * 若檔名明確含有其他節點代碼（例如 2-4），則不會誤判為 2-3。
 */
export function matchDriveFileToNode(
  fileName: string,
  node: { code: string; name: string },
  options?: { strict?: boolean }
): boolean {
  if (!fileName) return false;
  const normFile = normalizeMatchText(fileName);
  const normNodeName = normalizeMatchText(node.name);
  const nodeCode = node.code.trim();

  // 1. 檢查檔名是否直接帶有節點代碼（如 1-1、2-3、2.3、2_3）
  const extractedCodes = extractNodeCodesFromFileName(fileName);
  if (extractedCodes.includes(nodeCode)) {
    return true;
  }
  // 若檔名明確帶有其他節點代碼（例如 1-2...），不可誤判為 1-1
  if (extractedCodes.length > 0 && !extractedCodes.includes(nodeCode)) {
    return false;
  }

  // 2. 檢查是否包含完整節點名稱（去標點與空白後）
  if (normNodeName && normFile.includes(normNodeName)) {
    return true;
  }

  // 跨階段/根目錄備援搜尋時僅採嚴格匹配（須含明確節點代碼或完整節點名稱），避免誤觸其他階段檔名關鍵字
  if (options?.strict) {
    return false;
  }

  // 3. 檢查節點名稱前綴或拆詞關鍵詞（例如「需求簽辦與預算確認」->「需求簽辦與預算」、「需求簽辦」、「預算確認」）
  if (normNodeName.length >= 6 && normFile.includes(normNodeName.slice(0, 6))) {
    return true;
  }
  if (normNodeName.length >= 4 && normFile.includes(normNodeName.slice(0, 4))) {
    return true;
  }

  const segments = node.name
    .split(/[與及／/()（）]/)
    .map((s) => normalizeMatchText(s))
    .filter((s) => s.length >= 4);

  if (segments.some((seg) => normFile.includes(seg))) {
    return true;
  }

  return false;
}

export interface SingleNodeDriveVerifyResult {
  matched: boolean;
  caseFolderFound: boolean;
  caseFolderId?: string;
  caseFolderUrl?: string;
  subfolderFound: boolean;
  subfolderName?: string;
  subfolderUrl?: string;
  matchedFile?: DriveListedFile;
  filesInSubfolder: DriveListedFile[];
}

interface FolderBucket {
  stageKey: string;
  folders: Array<{ id: string; name: string; webViewLink: string }>;
  files: DriveListedFile[];
}

async function loadCaseDriveBuckets(
  caseFolderId: string,
  accessToken: string
): Promise<{
  childFolders: DriveListedFolder[];
  allFolderFiles: Array<{ folder: DriveListedFolder; files: DriveListedFile[] }>;
  rootFiles: DriveListedFile[];
}> {
  const [childFolders, rootFiles] = await Promise.all([
    listCaseChildFolders(caseFolderId, accessToken),
    listFilesInFolderId(caseFolderId, accessToken)
  ]);

  const allFolderFiles = await Promise.all(
    childFolders.map(async (folder) => ({
      folder,
      files: await listFilesInFolderId(folder.id, accessToken)
    }))
  );

  return { childFolders, allFolderFiles, rootFiles };
}

function findNodeMatchAcrossBuckets(
  node: { code: string; name: string; stageId: string; driveSubfolderName?: string },
  childFolders: Array<{ id: string; name: string; webViewLink: string }>,
  allFolderFiles: Array<{ folder: { id: string; name: string; webViewLink: string }; files: DriveListedFile[] }>,
  rootFiles: DriveListedFile[]
): {
  matchedFile?: DriveListedFile;
  subfolderFound: boolean;
  subfolderName?: string;
  subfolderUrl?: string;
  filesInPrimarySubfolder: DriveListedFile[];
} {
  const filesMap = new Map(allFolderFiles.map((entry) => [entry.folder.id, entry.files]));
  const primaryKey =
    node.driveSubfolderName || STAGE_TO_SUBFOLDER_KEY[node.stageId] || '01_需求簽核';
  const stageFallbackKey = STAGE_TO_SUBFOLDER_KEY[node.stageId] || primaryKey;

  const getBucket = (key: string): FolderBucket => {
    const matchedFolders = findMatchingSubfolders(childFolders, key);
    const dedup = new Map<string, DriveListedFile>();
    matchedFolders.forEach((f) => {
      (filesMap.get(f.id) || []).forEach((file) => {
        if (!dedup.has(file.id)) dedup.set(file.id, file);
      });
    });
    return {
      stageKey: key,
      folders: matchedFolders,
      files: Array.from(dedup.values())
    };
  };

  const primaryBucket = getBucket(primaryKey);
  const stageBucket =
    stageFallbackKey !== primaryKey ? getBucket(stageFallbackKey) : { stageKey: stageFallbackKey, folders: [], files: [] };

  // 1. 先檢核節點預設階段資料夾（含 02_招標公告、2_招標階段 等所有命名變體）
  const primaryHit = primaryBucket.files.find((f) => matchDriveFileToNode(f.name, node));
  if (primaryHit) {
    return {
      matchedFile: primaryHit,
      subfolderFound: true,
      subfolderName: primaryBucket.folders.map((f) => f.name).join(' / ') || primaryKey,
      subfolderUrl: primaryBucket.folders[0]?.webViewLink,
      filesInPrimarySubfolder: primaryBucket.files
    };
  }

  // 2. 若節點歸屬階段與 driveSubfolderName 跨階段（例如 2-4、2-5 位於 2. 招標階段但預設存 03_評選決標；3-4 位於 3. 決標階段但預設存 04_契約履約），再檢核所屬 UI 階段資料夾
  if (stageBucket.folders.length > 0) {
    const stageHit = stageBucket.files.find((f) => matchDriveFileToNode(f.name, node));
    if (stageHit) {
      return {
        matchedFile: stageHit,
        subfolderFound: true,
        subfolderName: stageBucket.folders.map((f) => f.name).join(' / ') || stageFallbackKey,
        subfolderUrl: stageBucket.folders[0]?.webViewLink,
        filesInPrimarySubfolder: stageBucket.files
      };
    }
  }

  // 3. 備援：檢查該案件內其他子資料夾或案件主目錄下是否放有明確標記節點代碼或完整節點名稱的檔案
  const searchedFolderIds = new Set([
    ...primaryBucket.folders.map((f) => f.id),
    ...stageBucket.folders.map((f) => f.id)
  ]);

  for (const entry of allFolderFiles) {
    if (searchedFolderIds.has(entry.folder.id)) continue;
    const hit = entry.files.find((f) => matchDriveFileToNode(f.name, node, { strict: true }));
    if (hit) {
      return {
        matchedFile: hit,
        subfolderFound: true,
        subfolderName: entry.folder.name,
        subfolderUrl: entry.folder.webViewLink,
        filesInPrimarySubfolder: entry.files
      };
    }
  }

  const rootHit = rootFiles.find((f) => matchDriveFileToNode(f.name, node, { strict: true }));
  if (rootHit) {
    return {
      matchedFile: rootHit,
      subfolderFound: true,
      subfolderName: '案件主目錄',
      subfolderUrl: undefined,
      filesInPrimarySubfolder: rootFiles
    };
  }

  const displayBucket = primaryBucket.folders.length > 0 ? primaryBucket : stageBucket;
  return {
    matchedFile: undefined,
    subfolderFound: displayBucket.folders.length > 0 || rootFiles.length > 0,
    subfolderName: displayBucket.folders.map((f) => f.name).join(' / ') || primaryKey,
    subfolderUrl: displayBucket.folders[0]?.webViewLink,
    filesInPrimarySubfolder: displayBucket.files
  };
}

/**
 * 檢查單一節點對應的 Google Drive 子資料夾中是否存在符合該節點名稱或代碼之檔案。
 * 同時支援「01_~05_」、「1_~5_」命名變體、跨階段節點（2-4、2-5、3-4）及主目錄備援查核。
 */
export async function verifySingleNodeInDrive(
  caseInfo: {
    caseNumber: string;
    caseName?: string;
    driveRootFolderId?: string;
  },
  node: {
    code: string;
    name: string;
    stageId: string;
    driveSubfolderName?: string;
  },
  accessToken: string,
  sharedRootFolderId?: string,
  options?: { requireSharedTeamRoot?: boolean }
): Promise<SingleNodeDriveVerifyResult> {
  const caseFolder = await findProcurementCaseFolder(
    caseInfo.caseNumber,
    accessToken,
    caseInfo.driveRootFolderId,
    caseInfo.caseName,
    sharedRootFolderId,
    options
  );
  if (!caseFolder) {
    return {
      matched: false,
      caseFolderFound: false,
      subfolderFound: false,
      filesInSubfolder: []
    };
  }

  const { childFolders, allFolderFiles, rootFiles } = await loadCaseDriveBuckets(
    caseFolder.id,
    accessToken
  );
  const resolved = findNodeMatchAcrossBuckets(node, childFolders, allFolderFiles, rootFiles);

  return {
    matched: Boolean(resolved.matchedFile),
    caseFolderFound: true,
    caseFolderId: caseFolder.id,
    caseFolderUrl: caseFolder.url,
    subfolderFound: resolved.subfolderFound,
    subfolderName: resolved.subfolderName,
    subfolderUrl: resolved.subfolderUrl || caseFolder.url,
    matchedFile: resolved.matchedFile,
    filesInSubfolder: resolved.filesInPrimarySubfolder
  };
}

export interface AllNodesDriveVerifyResult {
  caseFolderFound: boolean;
  caseFolderId?: string;
  caseFolderUrl?: string;
  verifiedCount: number;
  missingCount: number;
  nodeResults: Record<
    string,
    {
      matched: boolean;
      matchedFile?: DriveListedFile;
      subfolderName?: string;
      subfolderUrl?: string;
    }
  >;
}

/**
 * 一次檢查整件採購案所有啟用節點在 Google Drive 各階段子資料夾中的對應檔案狀態。
 */
export async function verifyCaseNodesWithDrive(
  caseInfo: {
    caseNumber: string;
    caseName?: string;
    driveRootFolderId?: string;
    nodes: Array<{
      code: string;
      name: string;
      stageId: string;
      isEnabled: boolean;
      driveSubfolderName?: string;
    }>;
  },
  accessToken: string,
  sharedRootFolderId?: string,
  options?: { requireSharedTeamRoot?: boolean }
): Promise<AllNodesDriveVerifyResult> {
  const caseFolder = await findProcurementCaseFolder(
    caseInfo.caseNumber,
    accessToken,
    caseInfo.driveRootFolderId,
    caseInfo.caseName,
    sharedRootFolderId,
    options
  );

  if (!caseFolder) {
    return {
      caseFolderFound: false,
      verifiedCount: 0,
      missingCount: caseInfo.nodes.filter((n) => n.isEnabled).length,
      nodeResults: {}
    };
  }

  const { childFolders, allFolderFiles, rootFiles } = await loadCaseDriveBuckets(
    caseFolder.id,
    accessToken
  );

  const nodeResults: AllNodesDriveVerifyResult['nodeResults'] = {};
  let verifiedCount = 0;
  let missingCount = 0;

  for (const node of caseInfo.nodes) {
    if (!node.isEnabled) continue;
    const resolved = findNodeMatchAcrossBuckets(node, childFolders, allFolderFiles, rootFiles);

    if (resolved.matchedFile) {
      verifiedCount++;
    } else {
      missingCount++;
    }
    nodeResults[node.code] = {
      matched: Boolean(resolved.matchedFile),
      matchedFile: resolved.matchedFile,
      subfolderName: resolved.subfolderName,
      subfolderUrl: resolved.subfolderUrl || caseFolder.url
    };
  }

  return {
    caseFolderFound: true,
    caseFolderId: caseFolder.id,
    caseFolderUrl: caseFolder.url,
    verifiedCount,
    missingCount,
    nodeResults
  };
}

export interface CloudSyncPayload {
  version: string;
  updatedAt: string;
  updatedBy?: string;
  casesCount: number;
  budgetsCount: number;
  cases: any[];
  budgets: any[];
}

const CLOUD_SYNC_FILENAME = '採購與預算系統雲端同步檔.json';

/**
 * 將目前所有採購案件與年度預算資料儲存（或更新覆寫）至 Google Drive「📁 採購管理總目錄 / 📁 00_系統資料庫與歷程」，
 * 讓透過 Google Sites 嵌入本系統的多位同仁能跨電腦同步最新進度；若舊版檔案尚在總目錄上一層，亦會自動搬移整併至系統資料庫子資料夾。
 */
export async function saveAppStateToDrive(
  cases: any[],
  budgets: any[],
  accessToken: string,
  userEmail?: string,
  sharedRootFolderId?: string,
  options?: {
    requireSharedTeamRoot?: boolean;
    permissionOptions?: DriveFolderPermissionOptions;
  }
): Promise<{
  fileId: string;
  fileUrl: string;
  updatedAt: string;
  isNew: boolean;
  rootFolderId: string;
  dbFolderId: string;
}> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  const dbInfo = await ensureSystemDatabaseFolder(accessToken, sharedRootFolderId, {
    ...options?.permissionOptions,
    requireSharedTeamRoot: options?.requireSharedTeamRoot
  });

  let existing = await findFileInFolder(CLOUD_SYNC_FILENAME, dbInfo.dbFolderId, accessToken);
  if (!existing) {
    const legacyExisting = await findFileInFolder(
      CLOUD_SYNC_FILENAME,
      dbInfo.rootFolderId,
      accessToken
    );
    if (legacyExisting) {
      try {
        await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(legacyExisting.id)}?addParents=${encodeURIComponent(dbInfo.dbFolderId)}&removeParents=${encodeURIComponent(dbInfo.rootFolderId)}&supportsAllDrives=true&fields=id,parents`,
          {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${accessToken}` }
          }
        );
      } catch {
        // non-fatal move attempt
      }
      existing = legacyExisting;
    }
  }

  const updatedAt = new Date().toISOString();

  const payload: CloudSyncPayload = {
    version: '2.0',
    updatedAt,
    updatedBy: userEmail,
    casesCount: cases.length,
    budgetsCount: budgets.length,
    cases,
    budgets
  };
  const jsonBody = JSON.stringify(payload, null, 2);

  if (existing) {
    const updateRes = await fetch(
      `https://www.googleapis.com/upload/drive/v3/files/${existing.id}?uploadType=media&supportsAllDrives=true&fields=id,name,webViewLink`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8'
        },
        body: jsonBody
      }
    );

    if (!updateRes.ok) {
      const err = await updateRes.json().catch(() => ({}));
      throw buildDriveApiError(
        updateRes.status,
        '更新雲端同步檔失敗',
        err.error?.message || updateRes.statusText
      );
    }

    const updated = await updateRes.json();
    if (options?.permissionOptions) {
      await syncDriveResourcePermissions(updated.id, accessToken, options.permissionOptions).catch(
        () => {}
      );
    }
    return {
      fileId: updated.id,
      fileUrl: updated.webViewLink || existing.webViewLink,
      updatedAt,
      isNew: false,
      rootFolderId: dbInfo.rootFolderId,
      dbFolderId: dbInfo.dbFolderId
    };
  }

  // 建立新 JSON 檔案 (multipart upload) 至 📁 00_系統資料庫與歷程
  const boundary = '-------gov_procurement_sync_boundary';
  const metadata = {
    name: CLOUD_SYNC_FILENAME,
    mimeType: 'application/json',
    parents: [dbInfo.dbFolderId]
  };
  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${jsonBody}\r\n` +
    `--${boundary}--`;

  const createRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,webViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`
      },
      body: multipartBody
    }
  );

  if (!createRes.ok) {
    const err = await createRes.json().catch(() => ({}));
    throw buildDriveApiError(
      createRes.status,
      '建立雲端同步檔失敗',
      err.error?.message || createRes.statusText
    );
  }

  const created = await createRes.json();
  if (options?.permissionOptions) {
    await syncDriveResourcePermissions(created.id, accessToken, options.permissionOptions).catch(
      () => {}
    );
  }
  return {
    fileId: created.id,
    fileUrl: created.webViewLink || `https://drive.google.com/file/d/${created.id}/view`,
    updatedAt,
    isNew: true,
    rootFolderId: dbInfo.rootFolderId,
    dbFolderId: dbInfo.dbFolderId
  };
}

/**
 * 從 Google Drive「📁 採購管理總目錄 / 📁 00_系統資料庫與歷程」（相容舊版總目錄根層）讀取最新「採購與預算系統雲端同步檔.json」。
 */
export async function loadAppStateFromDrive(
  accessToken: string,
  sharedRootFolderId?: string,
  options?: { requireSharedTeamRoot?: boolean }
): Promise<CloudSyncPayload | null> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  const root = await resolveProcurementRootFolder(accessToken, sharedRootFolderId, options);
  let existing: DriveFileInfo | null = null;
  const level1Folders = await listChildFolders(root.id, accessToken);
  const dbFolder = level1Folders.find((f) => isSystemDatabaseFolderName(f.name));
  if (dbFolder) {
    existing = await findFileInFolder(CLOUD_SYNC_FILENAME, dbFolder.id, accessToken);
  }
  if (!existing) {
    existing = await findFileInFolder(CLOUD_SYNC_FILENAME, root.id, accessToken);
  }
  if (!existing) {
    return null;
  }

  const downloadRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${existing.id}?alt=media&supportsAllDrives=true`,
    {
      headers: { Authorization: `Bearer ${accessToken}` }
    }
  );

  if (!downloadRes.ok) {
    const err = await downloadRes.json().catch(() => ({}));
    throw buildDriveApiError(
      downloadRes.status,
      '讀取雲端同步檔失敗',
      err.error?.message || downloadRes.statusText
    );
  }

  const data = await downloadRes.json();
  if (!data || !Array.isArray(data.cases) || !Array.isArray(data.budgets)) {
    throw new Error('雲端同步檔格式不正確，請重新備份。');
  }

  return data as CloudSyncPayload;
}

export interface TrashCaseFolderResult {
  deleted: boolean;
  alreadyMissing?: boolean;
  folderId?: string;
  folderName?: string;
  reason?: string;
}

/**
 * 刪除（移至 Google Drive 垃圾桶）指定採購案件的雲端硬碟資料夾及其內部所有子目錄與檔案。
 * 1. 若案件已紀錄 driveRootFolderId，直接將該資料夾標記為 trashed = true（保留30天可自垃圾桶救回，並立即自目錄樹移除）。
 * 2. 若未紀錄 ID（或該 ID 已失效），自動搜尋「📁 採購管理總目錄」下各年度資料夾中符合 `📁 ${caseNumber}_` 之目錄並一併清理。
 */
export async function trashProcurementCaseFolder(
  caseInfo: {
    caseNumber: string;
    caseName: string;
    driveRootFolderId?: string;
  },
  accessToken: string,
  sharedRootFolderId?: string,
  options?: { requireSharedTeamRoot?: boolean }
): Promise<TrashCaseFolderResult> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  const trashById = async (fileId: string): Promise<{ ok: boolean; status: number; name?: string; errorMessage?: string }> => {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=id,name,trashed`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ trashed: true })
      }
    );
    if (res.ok) {
      const data = await res.json();
      return { ok: true, status: res.status, name: data.name };
    }
    const err = await res.json().catch(() => ({}));
    return {
      ok: false,
      status: res.status,
      errorMessage: err.error?.message || res.statusText
    };
  };

  // 1. 優先透過已知的 driveRootFolderId 直接移至垃圾桶
  if (caseInfo.driveRootFolderId) {
    const directRes = await trashById(caseInfo.driveRootFolderId);
    if (directRes.ok) {
      return {
        deleted: true,
        folderId: caseInfo.driveRootFolderId,
        folderName: directRes.name || `${caseInfo.caseNumber}_${caseInfo.caseName}`
      };
    }
    // 若非 404（例如權限不足），直接回報錯誤；若 404 則續行名稱搜尋確認
    if (directRes.status !== 404) {
      throw buildDriveApiError(
        directRes.status,
        '刪除 Google Drive 資料夾失敗',
        directRes.errorMessage || '權限不足或操作異常'
      );
    }
  }

  // 2. 透過泛用案件搜尋機制尋找對應資料夾（含年度目錄與總目錄直屬；非管理員不掃描個人 Drive）
  const located = await findProcurementCaseFolder(
    caseInfo.caseNumber,
    accessToken,
    undefined,
    caseInfo.caseName,
    sharedRootFolderId,
    options
  );
  if (located) {
    const trashedRes = await trashById(located.id);
    if (!trashedRes.ok) {
      throw buildDriveApiError(
        trashedRes.status,
        `刪除 Google Drive 資料夾「${located.name}」失敗`,
        trashedRes.errorMessage || '權限不足或操作異常'
      );
    }
    return {
      deleted: true,
      folderId: located.id,
      folderName: located.name
    };
  }

  return {
    deleted: false,
    alreadyMissing: true,
    reason: '雲端硬碟中無對應案號資料夾（或先前已移除）'
  };
}

export function isStrayPersonalStageSubfolderName(rawName: string): boolean {
  const clean = String(rawName || '').replace(/^📁\s*/, '').trim();
  return /^0[1-5]_(?:需求簽核|需求簽辦|招標公告|招標審標|評選決標|決標簽約|契約履約|履約計價|驗收結案)(?:$|\s)/.test(
    clean
  );
}

export function isSystemOrYearFolderName(rawName: string): boolean {
  const clean = String(rawName || '').replace(/^📁\s*/, '').trim();
  if (!clean) return true;
  return (
    clean === '採購管理總目錄' ||
    clean === '個人採購備份總目錄' ||
    clean.startsWith('[已整併空夾]') ||
    isSystemDatabaseFolderName(clean) ||
    /^(?:\d{2,4})年度採購案$/.test(clean) ||
    /^0?[1-5][_\-.\s]/.test(clean)
  );
}

/**
 * 解析 Google Drive 案件資料夾名稱（例如 `📁 116-652411604_116年度無線電維護採購案`）
 * 抽出案號、採購名稱與會計年度。
 */
export function parseCaseFolderTitle(
  folderName: string,
  parentFolderName?: string
): { caseNumber: string; caseName: string; fiscalYear: number } {
  const clean = String(folderName || '').replace(/^📁\s*/, '').trim();
  let caseNumber = clean;
  let caseName = clean;

  const underscoreIdx = clean.indexOf('_');
  if (underscoreIdx > 0) {
    caseNumber = clean.slice(0, underscoreIdx).trim();
    caseName = clean.slice(underscoreIdx + 1).trim() || caseNumber;
  } else {
    const spaceMatch = clean.match(/^(\d{2,3}[-－][a-zA-Z0-9\-]+)\s+(.+)$/);
    if (spaceMatch) {
      caseNumber = spaceMatch[1].trim();
      caseName = spaceMatch[2].trim() || caseNumber;
    }
  }
  caseNumber = normalizeSheetCaseNumberText(caseNumber) || caseNumber;

  let fiscalYear = 116;
  const numYearMatch = caseNumber.match(/^(\d{2,3})(?:[-_]|$)/);
  if (numYearMatch) {
    const parsed = Number(numYearMatch[1]);
    if (parsed >= 90 && parsed <= 200) {
      fiscalYear = parsed;
    }
  } else if (parentFolderName) {
    const parentClean = parentFolderName.replace(/^📁\s*/, '').trim();
    const ym = parentClean.match(/(\d{2,4})年度/);
    if (ym) {
      const y = Number(ym[1]);
      fiscalYear = y >= 1911 ? y - 1911 : y;
    }
  }

  return { caseNumber, caseName, fiscalYear };
}

function extractFolderIdFromUrl(url?: string): string | undefined {
  if (!url) return undefined;
  const m = String(url).match(/\/folders\/([a-zA-Z0-9_-]+)/);
  return m ? m[1] : undefined;
}

async function tryReadLatestMasterSheet(
  accessToken: string,
  sharedRootFolderId?: string,
  options?: {
    requireSharedTeamRoot?: boolean;
    preferredSpreadsheetId?: string;
  }
): Promise<{
  spreadsheetId?: string;
  spreadsheetUrl?: string;
  rowsByCaseNumber: Map<string, SheetCaseMasterRow>;
  rowsByNormalizedKey: Map<string, SheetCaseMasterRow>;
  recoveredBudgets: BudgetItem[];
}> {
  const rowsByCaseNumber = new Map<string, SheetCaseMasterRow>();
  const rowsByNormalizedKey = new Map<string, SheetCaseMasterRow>();
  const recoveredBudgets: BudgetItem[] = [];
  try {
    const found = await findSharedProcurementSpreadsheet(accessToken, sharedRootFolderId, {
      requireSharedTeamRoot: options?.requireSharedTeamRoot,
      preferredSpreadsheetId: options?.preferredSpreadsheetId
    });
    if (!found) return { rowsByCaseNumber, rowsByNormalizedKey, recoveredBudgets };

    const { spreadsheetId, spreadsheetUrl } = found;

    const [valuesRes, budgetRes] = await Promise.all([
      fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/Case_Master!A1:V`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      ),
      fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/Budget_Master!A1:R`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      ).catch(() => null)
    ]);

    if (budgetRes && budgetRes.ok) {
      const budgetData = await budgetRes.json().catch(() => ({}));
      recoveredBudgets.push(...parseBudgetMasterSheetRows(budgetData.values || []));
    }

    if (!valuesRes.ok) {
      return { spreadsheetId, spreadsheetUrl, rowsByCaseNumber, rowsByNormalizedKey, recoveredBudgets };
    }
    const valuesData = await valuesRes.json();
    const { rows } = parseCaseMasterSheetRows(valuesData.values || []);
    for (const row of rows) {
      const canonicalNo = normalizeSheetCaseNumberText(row.caseNumber) || row.caseNumber;
      const normalizedRow = canonicalNo !== row.caseNumber ? { ...row, caseNumber: canonicalNo } : row;
      rowsByCaseNumber.set(normalizedRow.caseNumber, normalizedRow);
      const normLookup = normalizeSheetCaseNumberText(normalizedRow.caseNumber)
        .replace(/\s+/g, '')
        .toLowerCase();
      if (normLookup && !rowsByNormalizedKey.has(normLookup)) {
        rowsByNormalizedKey.set(normLookup, normalizedRow);
      }
    }

    return { spreadsheetId, spreadsheetUrl, rowsByCaseNumber, rowsByNormalizedKey, recoveredBudgets };
  } catch {
    return { rowsByCaseNumber, rowsByNormalizedKey, recoveredBudgets };
  }
}

export interface ResolveDriveCaseHandlerInput {
  sheetMeta?: { assignedToEmail?: string; assignedToName?: string };
  caseFolder?: {
    owners?: DriveActorInfo[];
    lastModifyingUser?: DriveActorInfo;
    sharingUser?: DriveActorInfo;
  };
  childFolders?: Array<{
    owners?: DriveActorInfo[];
    lastModifyingUser?: DriveActorInfo;
  }>;
  allFolderFiles?: Array<{ files: DriveListedFile[] }>;
  rootFiles?: DriveListedFile[];
  folderPermissions?: DrivePermissionItem[];
  teamMembers?: WorkspaceMember[];
  sharedDriveOwnerEmail?: string;
}

export interface DriveHandlerAttribution {
  assignedToEmail?: string;
  assignedToName?: string;
  source: 'sheet' | 'file' | 'subfolder' | 'case_folder' | 'permission' | 'admin_fallback' | 'none';
}

/**
 * 依據總控試算表、檔案擁有者／最後修改者、階段子資料夾、案件資料夾及非共用猜測性權限推斷真實承辦人員：
 * 優先尋找非系統管理員之真實協作承辦人，避免管理員整併或搬移資料夾後把全案承辦人誤蓋為管理員姓名。
 */
export function resolveDriveCaseHandlerAttribution(
  input: ResolveDriveCaseHandlerInput
): DriveHandlerAttribution {
  const adminEmail = normalizeEmail(input.sharedDriveOwnerEmail || BOOTSTRAP_ADMIN_EMAIL);
  const members = input.teamMembers || [];
  const memberByEmail = new Map<string, WorkspaceMember>();
  const membersByName = new Map<string, WorkspaceMember[]>();

  for (const m of members) {
    const email = normalizeEmail(m.email);
    if (email) memberByEmail.set(email, m);
    const nameKey = (m.displayName || '').trim().toLowerCase();
    if (nameKey) {
      const list = membersByName.get(nameKey) || [];
      list.push(m);
      membersByName.set(nameKey, list);
    }
  }

  const adminMember = memberByEmail.get(adminEmail);
  const adminNameKey = (adminMember?.displayName || '').trim().toLowerCase();

  const enrichActor = (emailRaw?: string, nameRaw?: string): { email?: string; name?: string } => {
    const cleanEmail = normalizeEmail(emailRaw);
    const cleanName = (nameRaw || '').trim();
    if (cleanEmail) {
      const member = memberByEmail.get(cleanEmail);
      return {
        email: cleanEmail,
        name: member?.displayName?.trim() || cleanName || cleanEmail.split('@')[0]
      };
    }
    if (cleanName) {
      const matchedList = membersByName.get(cleanName.toLowerCase()) || [];
      if (matchedList.length === 1) {
        return {
          email: normalizeEmail(matchedList[0].email),
          name: matchedList[0].displayName?.trim() || cleanName
        };
      }
      return { name: cleanName };
    }
    return {};
  };

  const isNonAdminActor = (resolved: { email?: string; name?: string }): boolean => {
    if (resolved.email) {
      return resolved.email !== adminEmail;
    }
    if (resolved.name) {
      const key = resolved.name.trim().toLowerCase();
      if (adminNameKey && key === adminNameKey) return false;
      return true;
    }
    return false;
  };

  const pickBestFromList = (
    actors: Array<DriveActorInfo | undefined>,
    requireNonAdmin: boolean
  ): { email?: string; name?: string } | null => {
    const enriched = actors
      .map((a) => enrichActor(a?.emailAddress, a?.displayName))
      .filter((a) => Boolean(a.email || a.name))
      .filter((a) => !requireNonAdmin || isNonAdminActor(a));
    if (enriched.length === 0) return null;
    // 優先匹配電信股團隊成員名單內的帳號
    const teamMatch = enriched.find((a) => a.email && memberByEmail.has(a.email));
    if (teamMatch) return teamMatch;
    return enriched.find((a) => Boolean(a.email)) || enriched[0];
  };

  // Pass 1 (Non-admin first across all authoritative Drive/Sheet sources)
  // Tier 1: Sheet Case_Master U/V
  const sheetActor = enrichActor(input.sheetMeta?.assignedToEmail, input.sheetMeta?.assignedToName);
  if ((sheetActor.email || sheetActor.name) && isNonAdminActor(sheetActor)) {
    return {
      assignedToEmail: sheetActor.email,
      assignedToName: sheetActor.name,
      source: 'sheet'
    };
  }

  // Tier 2: Files inside 01_~05_ or case root (owners & lastModifyingUser)
  const fileActors: DriveActorInfo[] = [];
  for (const bucket of input.allFolderFiles || []) {
    for (const f of bucket.files || []) {
      if (f.owners) fileActors.push(...f.owners);
      if (f.lastModifyingUser) fileActors.push(f.lastModifyingUser);
    }
  }
  for (const rf of input.rootFiles || []) {
    if (rf.owners) fileActors.push(...rf.owners);
    if (rf.lastModifyingUser) fileActors.push(rf.lastModifyingUser);
  }
  const nonAdminFileActor = pickBestFromList(fileActors, true);
  if (nonAdminFileActor) {
    return {
      assignedToEmail: nonAdminFileActor.email,
      assignedToName: nonAdminFileActor.name,
      source: 'file'
    };
  }

  // Tier 3: 01_~05_ child folders
  const childFolderActors: DriveActorInfo[] = [];
  for (const cf of input.childFolders || []) {
    if (cf.owners) childFolderActors.push(...cf.owners);
    if (cf.lastModifyingUser) childFolderActors.push(cf.lastModifyingUser);
  }
  const nonAdminChildActor = pickBestFromList(childFolderActors, true);
  if (nonAdminChildActor) {
    return {
      assignedToEmail: nonAdminChildActor.email,
      assignedToName: nonAdminChildActor.name,
      source: 'subfolder'
    };
  }

  // Tier 4: Case root folder owners / lastModifyingUser / sharingUser
  const caseFolderActors: Array<DriveActorInfo | undefined> = [
    ...(input.caseFolder?.owners || []),
    input.caseFolder?.lastModifyingUser,
    input.caseFolder?.sharingUser
  ];
  const nonAdminCaseFolderActor = pickBestFromList(caseFolderActors, true);
  if (nonAdminCaseFolderActor) {
    return {
      assignedToEmail: nonAdminCaseFolderActor.email,
      assignedToName: nonAdminCaseFolderActor.name,
      source: 'case_folder'
    };
  }

  // Tier 5: Folder permissions — only if unambiguous (non-admin owner OR single non-admin writer/organizer)
  const perms = (input.folderPermissions || []).filter(
    (p) => p.type === 'user' && normalizeEmail(p.emailAddress) && normalizeEmail(p.emailAddress) !== adminEmail
  );
  const nonAdminOwnerPerm = perms.find((p) => p.role === 'owner');
  if (nonAdminOwnerPerm?.emailAddress) {
    const resolved = enrichActor(nonAdminOwnerPerm.emailAddress);
    return {
      assignedToEmail: resolved.email,
      assignedToName: resolved.name,
      source: 'permission'
    };
  }
  const nonAdminWriters = perms.filter((p) => p.role === 'writer' || p.role === 'fileOrganizer' || p.role === 'organizer');
  if (nonAdminWriters.length === 1 && nonAdminWriters[0].emailAddress) {
    const resolved = enrichActor(nonAdminWriters[0].emailAddress);
    return {
      assignedToEmail: resolved.email,
      assignedToName: resolved.name,
      source: 'permission'
    };
  }

  // Tier 6: Admin / Sheet fallback if the case genuinely belongs to admin or no other owner exists
  if (sheetActor.email || sheetActor.name) {
    return {
      assignedToEmail: sheetActor.email,
      assignedToName: sheetActor.name,
      source: 'sheet'
    };
  }
  const fallbackActor = pickBestFromList([...fileActors, ...childFolderActors, ...caseFolderActors], false);
  if (fallbackActor) {
    return {
      assignedToEmail: fallbackActor.email,
      assignedToName: fallbackActor.name,
      source: 'admin_fallback'
    };
  }

  return { source: 'none' };
}

export interface DriveBackfillAssigneeItem {
  caseId: string;
  assignedToEmail?: string;
  assignedToName?: string;
  createdByEmail?: string;
  createdByName?: string;
}

export interface DriveRecoveryResult {
  recoveredCases: ProcurementCase[];
  recoveredBudgets?: BudgetItem[];
  backfillAssignees: DriveBackfillAssigneeItem[];
  matchedExistingCount: number;
  scannedFoldersCount: number;
  verifiedFilesCount: number;
  sheetFound: boolean;
  spreadsheetUrl?: string;
  folderTimingsByCaseId?: Record<string, string>;
  discoveredRootFolderId?: string;
  discoveredRootFolderUrl?: string;
}

/**
 * 掃描管理員共用「📁 採購管理總目錄」（含各年度採購案子資料夾）及團隊總控試算表，
 * 自動救回／讀取存在於團隊 Drive/Sheet、但尚未進入目前工作區／Firestore 的採購案件與預算項目。
 */
export async function recoverCasesFromDrive(
  accessToken: string,
  existingCases: ProcurementCase[],
  existingBudgets: BudgetItem[] = [],
  sharedRootFolderId?: string,
  options?: {
    requireSharedTeamRoot?: boolean;
    targetFiscalYear?: number;
    teamMembers?: WorkspaceMember[];
    sharedDriveOwnerEmail?: string;
    preferredSpreadsheetUrl?: string;
    preferredSpreadsheetId?: string;
  }
): Promise<DriveRecoveryResult> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  const resolvedPreferredSpreadsheetId =
    options?.preferredSpreadsheetId?.trim() ||
    extractSpreadsheetIdFromUrl(options?.preferredSpreadsheetUrl) ||
    undefined;

  let effectiveSharedRootId = sharedRootFolderId?.trim() || undefined;
  let discoveredRootFolderUrl: string | undefined;
  const sharedYearFolders = options?.requireSharedTeamRoot
    ? await findSharedTeamYearFoldersForNonAdmin(
        accessToken,
        options?.sharedDriveOwnerEmail
      ).catch(() => [])
    : [];

  if (options?.requireSharedTeamRoot && !effectiveSharedRootId) {
    const discoveredShared = await findSharedTeamRootForNonAdmin(
      accessToken,
      options?.sharedDriveOwnerEmail
    ).catch(() => null);
    if (discoveredShared?.id) {
      effectiveSharedRootId = discoveredShared.id;
      discoveredRootFolderUrl = discoveredShared.url;
    }
  }

  // 1. 先嘗試讀取團隊總控 Google Sheet（若存在可補齊金額、預算代碼、廠商與承辦人員等欄位）
  const sheetInfo = await tryReadLatestMasterSheet(accessToken, effectiveSharedRootId, {
    requireSharedTeamRoot: options?.requireSharedTeamRoot,
    preferredSpreadsheetId: resolvedPreferredSpreadsheetId
  });

  if (
    options?.requireSharedTeamRoot &&
    !effectiveSharedRootId &&
    sharedYearFolders.length === 0 &&
    !sheetInfo.spreadsheetId &&
    !resolvedPreferredSpreadsheetId
  ) {
    throw new Error(
      'SHARED_DRIVE_NOT_CONFIGURED: 管理員尚未啟用團隊共用「📁 採購管理總目錄」或「📁 116年度採購案」共用權限，請管理員先於「權限管理」同步共用目錄後再試。'
    );
  }

  // 2. 尋找「📁 採購管理總目錄」並掃描底下所有案件資料夾（非管理員僅讀取管理員共用總目錄或管理員共用的年度資料夾）
  const rootFolders: Array<{ id: string; name: string }> = [];
  if (effectiveSharedRootId) {
    try {
      const resolvedShared = await resolveProcurementRootFolder(accessToken, effectiveSharedRootId, {
        ...options,
        sharedDriveOwnerEmail: options?.sharedDriveOwnerEmail
      });
      rootFolders.push({ id: resolvedShared.id, name: '📁 採購管理總目錄' });
      discoveredRootFolderUrl = discoveredRootFolderUrl || resolvedShared.url;
    } catch (rootErr: any) {
      // 若上層「採購管理總目錄」未直接共用（403/404），但已有共用的「116年度採購案」或總控試算表，改以共用年度夾／總控表繼續掃描
      if (
        !options?.requireSharedTeamRoot ||
        (sharedYearFolders.length === 0 && !sheetInfo.spreadsheetId)
      ) {
        throw rootErr;
      }
      effectiveSharedRootId = undefined;
    }
  } else if (!options?.requireSharedTeamRoot) {
    const rootQuery = `mimeType = 'application/vnd.google-apps.folder' and (name = '📁 採購管理總目錄' or name = '採購管理總目錄') and trashed = false`;
    const rootRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(rootQuery)}&pageSize=20&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name)`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!rootRes.ok) {
      const err = await rootRes.json().catch(() => ({}));
      throw buildDriveApiError(
        rootRes.status,
        '掃描 Google Drive 目錄失敗',
        err.error?.message || rootRes.statusText
      );
    }

    const rootData = await rootRes.json();
    for (const rf of rootData.files || []) {
      rootFolders.push(rf);
    }
  }

  const discoveredFolders = new Map<
    string,
    DriveListedFolder & { parentName?: string }
  >();
  const scannedYearFolderIds = new Set<string>();

  for (const rootFolder of rootFolders) {
    const level1 = await listCaseChildFolders(rootFolder.id, accessToken);
    const yearFolders: DriveListedFolder[] = [];

    for (const f of level1) {
      if (isSystemOrYearFolderName(f.name)) {
        yearFolders.push(f);
      } else if (!discoveredFolders.has(f.id)) {
        discoveredFolders.set(f.id, { ...f, parentName: rootFolder.name });
      }
    }

    const nestedLists = await Promise.all(
      yearFolders.map(async (yf) => {
        scannedYearFolderIds.add(yf.id);
        return {
          yearName: yf.name,
          children: await listCaseChildFolders(yf.id, accessToken)
        };
      })
    );

    for (const group of nestedLists) {
      for (const cf of group.children) {
        if (!isSystemOrYearFolderName(cf.name) && !discoveredFolders.has(cf.id)) {
          discoveredFolders.set(cf.id, { ...cf, parentName: group.yearName });
        }
      }
    }
  }

  // 若管理員僅單獨分享年度資料夾（如「📁 116年度採購案」）而未分享總目錄，直接掃描該共用年度資料夾內的所有採購案
  if (sharedYearFolders.length > 0) {
    const unscannedYearFolders = sharedYearFolders.filter((yf) => !scannedYearFolderIds.has(yf.id));
    const sharedNested = await Promise.all(
      unscannedYearFolders.map(async (yf) => ({
        yearName: yf.name,
        children: await listCaseChildFolders(yf.id, accessToken).catch(() => [])
      }))
    );
    for (const group of sharedNested) {
      for (const cf of group.children) {
        if (!isSystemOrYearFolderName(cf.name) && !discoveredFolders.has(cf.id)) {
          discoveredFolders.set(cf.id, { ...cf, parentName: group.yearName });
        }
      }
    }
  }

  const normalizeCaseKey = (val?: string) =>
    normalizeSheetCaseNumberText(val)
      .replace(/\s+/g, '')
      .toLowerCase();

  const existingByFolderId = new Map<string, ProcurementCase>();
  const existingByNumberKey = new Map<string, ProcurementCase>();
  for (const ec of existingCases) {
    if (ec.driveRootFolderId) existingByFolderId.set(ec.driveRootFolderId, ec);
    const nk = normalizeCaseKey(ec.caseNumber);
    if (nk && !existingByNumberKey.has(nk)) existingByNumberKey.set(nk, ec);
  }

  const adminEmail = normalizeEmail(options?.sharedDriveOwnerEmail || BOOTSTRAP_ADMIN_EMAIL);
  const recoveredCases: ProcurementCase[] = [];
  const backfillAssignees: DriveBackfillAssigneeItem[] = [];
  const folderTimingsByCaseId: Record<string, string> = {};
  let matchedExistingCount = 0;
  let verifiedFilesCount = 0;
  const seenRecoveredNumbers = new Set<string>();
  const seenBackfillCaseIds = new Set<string>();
  const nowIso = new Date().toISOString();
  const todayStr = formatDate(new Date());

  // 3. 逐一重建尚未在目前工作區中的 Drive 案件資料夾，並主動回溯修正先前還原但承辦人誤植為管理員之案件
  for (const folder of discoveredFolders.values()) {
    const parsed = parseCaseFolderTitle(folder.name, folder.parentName);
    const sheetMeta =
      sheetInfo.rowsByCaseNumber.get(parsed.caseNumber) ||
      sheetInfo.rowsByNormalizedKey.get(normalizeCaseKey(parsed.caseNumber));
    const resolvedFiscalYear = sheetMeta?.fiscalYear || parsed.fiscalYear;
    if (
      typeof options?.targetFiscalYear === 'number' &&
      resolvedFiscalYear !== options.targetFiscalYear
    ) {
      continue;
    }

    const finalCaseNumber = sheetMeta?.caseNumber || parsed.caseNumber;
    const normalizedFinalKey = normalizeCaseKey(finalCaseNumber);
    const finalCaseName =
      sheetMeta?.caseName && sheetMeta.caseName.length >= parsed.caseName.length
        ? sheetMeta.caseName
        : parsed.caseName;

    const matchedExisting =
      existingByFolderId.get(folder.id) ||
      (normalizedFinalKey ? existingByNumberKey.get(normalizedFinalKey) : undefined);

    if (matchedExisting) {
      matchedExistingCount += 1;
      const currentAssignedEmail = normalizeEmail(matchedExisting.assignedToEmail);
      const isRecoveredPlaceholder = Boolean(
        matchedExisting.memo?.includes('自動掃描還原') ||
          !matchedExisting.assignedToEmail ||
          !matchedExisting.assignedToName
      );
      const needsBackfill =
        !seenBackfillCaseIds.has(matchedExisting.id) &&
        (!currentAssignedEmail ||
          !matchedExisting.assignedToName ||
          (isRecoveredPlaceholder && currentAssignedEmail === adminEmail));

      if (needsBackfill) {
        const quickAttr = resolveDriveCaseHandlerAttribution({
          sheetMeta,
          caseFolder: folder,
          teamMembers: options?.teamMembers,
          sharedDriveOwnerEmail: options?.sharedDriveOwnerEmail
        });
        let resolvedAttr = quickAttr;
        if (resolvedAttr.source === 'none' || resolvedAttr.source === 'admin_fallback') {
          const { childFolders, allFolderFiles, rootFiles } = await loadCaseDriveBuckets(
            folder.id,
            accessToken
          );
          let folderPermissions: DrivePermissionItem[] | undefined;
          const preliminary = resolveDriveCaseHandlerAttribution({
            sheetMeta,
            caseFolder: folder,
            childFolders,
            allFolderFiles,
            rootFiles,
            teamMembers: options?.teamMembers,
            sharedDriveOwnerEmail: options?.sharedDriveOwnerEmail
          });
          if (preliminary.source === 'none' || preliminary.source === 'admin_fallback') {
            folderPermissions = await listFolderPermissions(folder.id, accessToken).catch(
              () => undefined
            );
            resolvedAttr = resolveDriveCaseHandlerAttribution({
              sheetMeta,
              caseFolder: folder,
              childFolders,
              allFolderFiles,
              rootFiles,
              folderPermissions,
              teamMembers: options?.teamMembers,
              sharedDriveOwnerEmail: options?.sharedDriveOwnerEmail
            });
          } else {
            resolvedAttr = preliminary;
          }
        }

        const nextEmail = normalizeEmail(resolvedAttr.assignedToEmail);
        const nextName = resolvedAttr.assignedToName?.trim();
        const changedAssignee =
          (nextEmail && nextEmail !== currentAssignedEmail) ||
          (nextName && nextName !== (matchedExisting.assignedToName || '').trim());

        if (changedAssignee) {
          seenBackfillCaseIds.add(matchedExisting.id);
          backfillAssignees.push({
            caseId: matchedExisting.id,
            assignedToEmail: nextEmail || matchedExisting.assignedToEmail,
            assignedToName: nextName || matchedExisting.assignedToName,
            createdByEmail:
              isRecoveredPlaceholder && nextEmail ? nextEmail : matchedExisting.createdByEmail,
            createdByName:
              isRecoveredPlaceholder && nextName ? nextName : matchedExisting.createdByName
          });
        }
      }
      continue;
    }

    if (normalizedFinalKey && seenRecoveredNumbers.has(normalizedFinalKey)) {
      matchedExistingCount += 1;
      continue;
    }

    if (normalizedFinalKey) seenRecoveredNumbers.add(normalizedFinalKey);

    // 檢查 01~05 子資料夾內既有的上傳檔案，自動還原已完成節點與原承辦人歸屬
    const { childFolders, allFolderFiles, rootFiles } = await loadCaseDriveBuckets(
      folder.id,
      accessToken
    );

    let attribution = resolveDriveCaseHandlerAttribution({
      sheetMeta,
      caseFolder: folder,
      childFolders,
      allFolderFiles,
      rootFiles,
      teamMembers: options?.teamMembers,
      sharedDriveOwnerEmail: options?.sharedDriveOwnerEmail
    });
    if (attribution.source === 'none' || attribution.source === 'admin_fallback') {
      const folderPermissions = await listFolderPermissions(folder.id, accessToken).catch(
        () => undefined
      );
      if (folderPermissions) {
        attribution = resolveDriveCaseHandlerAttribution({
          sheetMeta,
          caseFolder: folder,
          childFolders,
          allFolderFiles,
          rootFiles,
          folderPermissions,
          teamMembers: options?.teamMembers,
          sharedDriveOwnerEmail: options?.sharedDriveOwnerEmail
        });
      }
    }

    const baseNodes = generateDefaultNodes(todayStr);
    let highestStageId: StageId = 'stage_1_prep';
    const stageOrder: StageId[] = STAGES.map((s) => s.id);

    const hydratedNodes = baseNodes.map((node) => {
      const resolved = findNodeMatchAcrossBuckets(node, childFolders, allFolderFiles, rootFiles);
      if (resolved.matchedFile) {
        verifiedFilesCount += 1;
        if (stageOrder.indexOf(node.stageId) > stageOrder.indexOf(highestStageId)) {
          highestStageId = node.stageId;
        }
        return {
          ...node,
          actualDate: formatDriveModifiedDate(resolved.matchedFile.modifiedTime),
          driveMatchedFileName: resolved.matchedFile.name,
          driveMatchedFileUrl: resolved.matchedFile.webViewLink,
          driveUrl: resolved.matchedFile.webViewLink,
          driveVerifiedAt: nowIso
        };
      }
      return node;
    });

    const effectiveBudgetPool =
      existingBudgets.length > 0 ? existingBudgets : sheetInfo.recoveredBudgets;

    const linkedBudget = sheetMeta?.budgetCode
      ? effectiveBudgetPool.find((b) => b.budgetCode === sheetMeta.budgetCode)
      : undefined;

    const stageDef = STAGES.find((s) => s.id === highestStageId) || STAGES[0];
    const cleanDocSuffix =
      finalCaseNumber
        .toLowerCase()
        .replace(/[^a-z0-9\-]/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 80) || 'rec';
    const folderHash = folder.id.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 12) || String(recoveredCases.length);
    const caseId = `case-${cleanDocSuffix}-${folderHash}`.slice(0, 128);

    const reconstructed = recalculateCase({
      id: caseId,
      caseNumber: finalCaseNumber,
      caseName: finalCaseName,
      category: sheetMeta?.category || '勞務',
      fiscalYear: resolvedFiscalYear,
      budgetItemId: linkedBudget?.id,
      budgetCode: sheetMeta?.budgetCode || linkedBudget?.budgetCode,
      budgetAmount: sheetMeta?.budgetAmount ?? 0,
      awardAmount: sheetMeta?.awardAmount,
      tenderMethod: sheetMeta?.tenderMethod || '公開招標',
      awardMethod: sheetMeta?.awardMethod || '最低標',
      contractorName: sheetMeta?.contractorName,
      contractorContact: sheetMeta?.contractorContact,
      driveRootFolderId: folder.id,
      driveRootFolderUrl: folder.webViewLink,
      spreadsheetId: sheetInfo.spreadsheetId,
      spreadsheetUrl: sheetInfo.spreadsheetUrl,
      assignedToEmail: attribution.assignedToEmail,
      assignedToName: attribution.assignedToName,
      createdByEmail: attribution.assignedToEmail,
      createdByName: attribution.assignedToName,
      currentStageId: stageDef.id,
      currentStageName: stageDef.name,
      progressPercentage: 0,
      nodes: hydratedNodes,
      createdAt: todayStr,
      updatedAt: nowIso,
      memo: sheetMeta
        ? '從 Google Drive 案件資料夾暨總控試算表自動掃描還原'
        : '從 Google Drive 案件資料夾自動掃描還原（請點「編輯」補填預算金額與綁定科目）'
    });

    const folderTiming = folder.modifiedTime || folder.createdTime;
    if (folderTiming) {
      folderTimingsByCaseId[reconstructed.id] = folderTiming;
    }
    recoveredCases.push(reconstructed);
  }

  // 4. 若總控 Google Sheet 中尚有未建立 Drive 資料夾之案件，也一併補回
  const effectiveSheetBudgetPool =
    existingBudgets.length > 0 ? existingBudgets : sheetInfo.recoveredBudgets;
  for (const sheetMeta of sheetInfo.rowsByCaseNumber.values()) {
    const resolvedSheetYear =
      sheetMeta.fiscalYear || extractFiscalYearFromCaseNumber(sheetMeta.caseNumber, 116);
    if (
      typeof options?.targetFiscalYear === 'number' &&
      resolvedSheetYear !== options.targetFiscalYear
    ) {
      continue;
    }
    const normalizedSheetKey = normalizeCaseKey(sheetMeta.caseNumber);
    const matchedExistingBySheet = normalizedSheetKey
      ? existingByNumberKey.get(normalizedSheetKey)
      : undefined;
    if (matchedExistingBySheet) {
      if (
        !seenBackfillCaseIds.has(matchedExistingBySheet.id) &&
        (sheetMeta.assignedToEmail || sheetMeta.assignedToName)
      ) {
        const sheetAttr = resolveDriveCaseHandlerAttribution({
          sheetMeta,
          teamMembers: options?.teamMembers,
          sharedDriveOwnerEmail: options?.sharedDriveOwnerEmail
        });
        const currentAssignedEmail = normalizeEmail(matchedExistingBySheet.assignedToEmail);
        const sheetAdminEmail = normalizeEmail(
          options?.sharedDriveOwnerEmail || BOOTSTRAP_ADMIN_EMAIL
        );
        const isRecoveredPlaceholder = Boolean(
          !currentAssignedEmail ||
            !matchedExistingBySheet.assignedToName?.trim() ||
            (matchedExistingBySheet.memo?.includes('自動掃描還原') &&
              currentAssignedEmail === sheetAdminEmail)
        );
        if (
          isRecoveredPlaceholder &&
          ((sheetAttr.assignedToEmail && sheetAttr.assignedToEmail !== currentAssignedEmail) ||
            (sheetAttr.assignedToName &&
              sheetAttr.assignedToName !== (matchedExistingBySheet.assignedToName || '').trim()))
        ) {
          seenBackfillCaseIds.add(matchedExistingBySheet.id);
          backfillAssignees.push({
            caseId: matchedExistingBySheet.id,
            assignedToEmail: sheetAttr.assignedToEmail || matchedExistingBySheet.assignedToEmail,
            assignedToName: sheetAttr.assignedToName || matchedExistingBySheet.assignedToName,
            createdByEmail:
              sheetAttr.assignedToEmail || matchedExistingBySheet.createdByEmail,
            createdByName: sheetAttr.assignedToName || matchedExistingBySheet.createdByName
          });
        }
      }
      continue;
    }
    if (normalizedSheetKey && seenRecoveredNumbers.has(normalizedSheetKey)) {
      continue;
    }
    if (normalizedSheetKey) seenRecoveredNumbers.add(normalizedSheetKey);
    const linkedBudget = sheetMeta.budgetCode
      ? effectiveSheetBudgetPool.find((b) => b.budgetCode === sheetMeta.budgetCode)
      : undefined;
    const cleanDocSuffix =
      sheetMeta.caseNumber
        .toLowerCase()
        .replace(/[^a-z0-9\-]/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 80) || 'rec';
    const folderIdFromUrl = extractFolderIdFromUrl(sheetMeta.driveRootFolderUrl);
    const sheetSuffix = folderIdFromUrl
      ? folderIdFromUrl.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 12)
      : `sheet-${recoveredCases.length}`;
    const sheetAttr = resolveDriveCaseHandlerAttribution({
      sheetMeta,
      teamMembers: options?.teamMembers,
      sharedDriveOwnerEmail: options?.sharedDriveOwnerEmail
    });
    const matchedStage =
      (sheetMeta.currentStageName
        ? STAGES.find((s) => s.name === sheetMeta.currentStageName)
        : undefined) || STAGES[0];

    const reconstructed = recalculateCase({
      id: `case-${cleanDocSuffix}-${sheetSuffix}`.slice(0, 128),
      caseNumber: sheetMeta.caseNumber,
      caseName: sheetMeta.caseName,
      category: sheetMeta.category || '勞務',
      fiscalYear: resolvedSheetYear,
      budgetItemId: linkedBudget?.id,
      budgetCode: sheetMeta.budgetCode || linkedBudget?.budgetCode,
      budgetAmount: sheetMeta.budgetAmount ?? 0,
      awardAmount: sheetMeta.awardAmount,
      tenderMethod: sheetMeta.tenderMethod || '公開招標',
      awardMethod: sheetMeta.awardMethod || '最低標',
      contractorName: sheetMeta.contractorName,
      contractorContact: sheetMeta.contractorContact,
      driveRootFolderId: folderIdFromUrl,
      driveRootFolderUrl: sheetMeta.driveRootFolderUrl,
      spreadsheetId: sheetInfo.spreadsheetId,
      spreadsheetUrl: sheetInfo.spreadsheetUrl,
      assignedToEmail: sheetAttr.assignedToEmail,
      assignedToName: sheetAttr.assignedToName,
      createdByEmail: sheetAttr.assignedToEmail,
      createdByName: sheetAttr.assignedToName,
      currentStageId: matchedStage.id,
      currentStageName: matchedStage.name,
      progressPercentage: 0,
      nodes: generateDefaultNodes(todayStr),
      createdAt: todayStr,
      updatedAt: nowIso,
      memo: '從 Google Sheets 總控試算表（Case_Master）自動掃描還原'
    });
    recoveredCases.push(reconstructed);
  }

  return {
    recoveredCases,
    recoveredBudgets: sheetInfo.recoveredBudgets,
    backfillAssignees,
    matchedExistingCount,
    scannedFoldersCount: discoveredFolders.size,
    verifiedFilesCount,
    sheetFound: sheetInfo.rowsByCaseNumber.size > 0 || sheetInfo.recoveredBudgets.length > 0,
    spreadsheetUrl: sheetInfo.spreadsheetUrl,
    folderTimingsByCaseId,
    discoveredRootFolderId: effectiveSharedRootId,
    discoveredRootFolderUrl
  };
}

export interface ConsolidateDriveYearFoldersResult {
  rootFolderId: string;
  systemDatabaseFolder: { folderName: string; folderId: string; folderUrl: string };
  canonicalYearFolders: Array<{ fiscalYear: number; folderName: string; folderId: string; folderUrl: string }>;
  canonicalYearFolderIds: Record<string, string>;
  movedCases: Array<{
    caseId?: string;
    caseNumber: string;
    folderId: string;
    folderName: string;
    fromFolderName: string;
    toYearFolderName: string;
  }>;
  movedSystemFiles: Array<{
    fileId: string;
    fileName: string;
    fromLocation: string;
  }>;
  deduplicatedCaseFolders: Array<{
    caseNumber: string;
    keptFolderId: string;
    keptFolderName: string;
    trashedDuplicateId: string;
    trashedDuplicateName: string;
  }>;
  trashedEmptyFolders: Array<{ id: string; name: string }>;
  updatedCaseFolders: Array<{ caseId: string; folderId: string; folderUrl: string }>;
  skippedMoves?: Array<{ caseNumber: string; folderName: string; reason: string }>;
}

/**
 * 依各採購案民國會計年度整理與整併 Google Drive 資料夾層級，並集中整理系統總控資料庫／試算表：
 * 1. 於「📁 採購管理總目錄」下建立或對齊「📁 00_系統資料庫與歷程」，自動將散落在「我的雲端硬碟」根目錄及總目錄直屬層之
 *    系統產製 Google Sheet（消防局電信股_*、採購預算核銷總控庫、採購案件總控進度）與雲端同步 JSON 集中收納並同步團隊權限。
 * 2. 掃描「📁 採購管理總目錄」底下所有同名／重複年度資料夾（如多個「📁 2026年度採購案」）以及散落在總目錄直屬上一層的案件資料夾。
 * 3. 依各案件自身歸屬年度（如 116、115）確保每年僅保留單一標準資料夾「📁 {年度}年度採購案」，將同年度案件搬移至同一層並同步寫入權限。
 * 4. 已搬空且完全無剩餘檔案／子資料夾的重複／舊版「2026年度採購案」資料夾自動移至垃圾桶清理。
 */
export async function consolidateDriveYearFolders(
  accessToken: string,
  sharedRootFolderId: string | undefined,
  cases: ProcurementCase[],
  permissionOptions?: DriveFolderPermissionOptions
): Promise<ConsolidateDriveYearFoldersResult> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  const root = await resolveProcurementRootFolder(accessToken, sharedRootFolderId, {
    requireSharedTeamRoot: permissionOptions?.requireSharedTeamRoot
  });

  const level1Folders = await listChildFolders(root.id, accessToken);
  const yearFolderRegex = /^(?:📁\s*)?(\d{2,4})年度採購案$/;

  const yearFolderGroups = new Map<string, Array<{ id: string; name: string; webViewLink: string }>>();
  const looseCaseFolders: Array<{
    id: string;
    name: string;
    webViewLink: string;
    currentParentId: string;
    currentParentName: string;
  }> = [];

  for (const f of level1Folders) {
    const clean = f.name.trim();
    if (yearFolderRegex.test(clean)) {
      const normalizedKey = clean.startsWith('📁') ? clean : `📁 ${clean}`;
      const list = yearFolderGroups.get(normalizedKey) || [];
      list.push(f);
      yearFolderGroups.set(normalizedKey, list);
    } else if (!isSystemOrYearFolderName(clean)) {
      looseCaseFolders.push({
        ...f,
        currentParentId: root.id,
        currentParentName: '📁 採購管理總目錄'
      });
    }
  }

  const allYearFolders = Array.from(yearFolderGroups.values()).flat();
  const discoveredCaseFolders: Array<{
    id: string;
    name: string;
    webViewLink: string;
    currentParentId: string;
    currentParentName: string;
  }> = [...looseCaseFolders];

  const childrenByYearFolderId = new Map<string, Array<{ id: string; name: string; webViewLink: string }>>();
  for (const yf of allYearFolders) {
    const children = await listChildFolders(yf.id, accessToken);
    childrenByYearFolderId.set(yf.id, children);
    for (const cf of children) {
      if (!isSystemOrYearFolderName(cf.name)) {
        discoveredCaseFolders.push({
          ...cf,
          currentParentId: yf.id,
          currentParentName: yf.name
        });
      }
    }
  }

  // 解析每一個案件資料夾的目標民國年度與對應之系統採購案
  const caseAssignments = discoveredCaseFolders.map((cf) => {
    const parsed = parseCaseFolderTitle(cf.name, cf.currentParentName);
    const matchedCase = cases.find(
      (c) =>
        (c.driveRootFolderId && c.driveRootFolderId === cf.id) ||
        matchesCaseFolderName(cf.name, c.caseNumber, c.caseName)
    );
    const rawYear =
      matchedCase?.fiscalYear ||
      parsed.fiscalYear ||
      extractFiscalYearFromCaseNumber(matchedCase?.caseNumber || cf.name, 116);
    const fiscalYear = rawYear >= 1911 ? rawYear - 1911 : rawYear;
    return {
      folder: cf,
      matchedCase,
      caseNumber: matchedCase?.caseNumber || parsed.caseNumber,
      fiscalYear
    };
  });

  // 為每一個涉及的民國年度選定（或建立）唯一的標準資料夾「📁 {年度}年度採購案」
  const neededYears = new Set<number>();
  caseAssignments.forEach((a) => neededYears.add(a.fiscalYear));
  // 也為既有的民國年度（2~3碼）保留其標準資料夾，合併重複副本
  for (const yf of allYearFolders) {
    const m = yf.name.trim().match(yearFolderRegex);
    if (m) {
      const yNum = Number(m[1]);
      if (yNum >= 90 && yNum <= 250) {
        neededYears.add(yNum);
      }
    }
  }

  const canonicalByYear = new Map<number, { id: string; name: string; url: string }>();
  for (const year of Array.from(neededYears).sort((a, b) => a - b)) {
    const targetName = `📁 ${year}年度採購案`;
    const candidates = (yearFolderGroups.get(targetName) || []).slice();
    if (candidates.length > 0) {
      // 挑選已有最多案件子目錄的資料夾為正本
      candidates.sort(
        (a, b) =>
          (childrenByYearFolderId.get(b.id)?.length || 0) -
          (childrenByYearFolderId.get(a.id)?.length || 0)
      );
      const primary = candidates[0];
      canonicalByYear.set(year, {
        id: primary.id,
        name: targetName,
        url: primary.webViewLink
      });
    } else {
      const created = await getOrCreateFolder(targetName, root.id, accessToken, {
        requireWriteAccess: true
      });
      canonicalByYear.set(year, {
        id: created.id,
        name: targetName,
        url: created.url
      });
    }
  }

  const permissionTargets = buildDrivePermissionTargets(permissionOptions);
  for (const canonical of canonicalByYear.values()) {
    if (permissionTargets.length > 0) {
      await syncMembersOnDriveResource(canonical.id, accessToken, permissionTargets);
    }
  }

  // 確保「📁 00_系統資料庫與歷程」資料夾存在，並將總控 Sheet／系統雲端同步檔從根目錄與總目錄直屬層整併搬入
  const dbFolder = await getOrCreateFolder(SYSTEM_DATABASE_FOLDER_NAME, root.id, accessToken, {
    requireWriteAccess: true
  });
  if (permissionTargets.length > 0) {
    await syncMembersOnDriveResource(dbFolder.id, accessToken, permissionTargets);
  }

  const movedSystemFiles: ConsolidateDriveYearFoldersResult['movedSystemFiles'] = [];
  const candidateFilesMap = new Map<
    string,
    { id: string; name: string; mimeType?: string; parents?: string[]; fromLocation: string }
  >();

  const collectSystemFileCandidates = async (parentFilter: string, locationLabel: string) => {
    try {
      const qFiles = `${parentFilter} and mimeType != 'application/vnd.google-apps.folder' and trashed = false`;
      const res = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(qFiles)}&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,mimeType,parents)`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (!res.ok) return;
      const data = await res.json();
      for (const f of data.files || []) {
        if (!f?.id || candidateFilesMap.has(f.id)) continue;
        if (!isGeneratedSystemWorkspaceFile(f.name, f.mimeType)) continue;
        candidateFilesMap.set(f.id, {
          id: f.id,
          name: f.name,
          mimeType: f.mimeType,
          parents: Array.isArray(f.parents) ? f.parents : undefined,
          fromLocation: locationLabel
        });
      }
    } catch {
      // ignore non-fatal scan failures
    }
  };

  await collectSystemFileCandidates(`'${root.id}' in parents`, '📁 採購管理總目錄');
  await collectSystemFileCandidates(`'root' in parents`, '我的雲端硬碟');

  for (const file of candidateFilesMap.values()) {
    if (file.parents?.includes(dbFolder.id)) continue;
    const removeParents = (file.parents || []).filter((p) => p && p !== dbFolder.id).join(',');
    const params = new URLSearchParams({
      addParents: dbFolder.id,
      supportsAllDrives: 'true',
      fields: 'id,name,parents'
    });
    if (removeParents) {
      params.set('removeParents', removeParents);
    }
    const moveRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?${params.toString()}`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${accessToken}` }
      }
    );
    if (moveRes.ok) {
      movedSystemFiles.push({
        fileId: file.id,
        fileName: file.name,
        fromLocation: file.fromLocation
      });
      if (permissionTargets.length > 0) {
        await syncMembersOnDriveResource(file.id, accessToken, permissionTargets).catch(() => {});
      }
    }
  }

  // 一併確保已存在於「📁 00_系統資料庫與歷程」內的系統檔案同步團隊權限
  if (permissionTargets.length > 0) {
    try {
      const existingDbRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(`'${dbFolder.id}' in parents and mimeType != 'application/vnd.google-apps.folder' and trashed = false`)}&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name)`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (existingDbRes.ok) {
        const existingDbData = await existingDbRes.json();
        for (const f of existingDbData.files || []) {
          await syncMembersOnDriveResource(f.id, accessToken, permissionTargets).catch(() => {});
        }
      }
    } catch {
      // non-fatal
    }
  }

  const movedCases: ConsolidateDriveYearFoldersResult['movedCases'] = [];
  const skippedMoves: NonNullable<ConsolidateDriveYearFoldersResult['skippedMoves']> = [];
  const updatedCaseFoldersMap = new Map<string, { caseId: string; folderId: string; folderUrl: string }>();

  for (const item of caseAssignments) {
    const canonical = canonicalByYear.get(item.fiscalYear);
    if (!canonical) continue;

    if (item.folder.currentParentId !== canonical.id) {
      let patchRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(item.folder.id)}?addParents=${encodeURIComponent(canonical.id)}&removeParents=${encodeURIComponent(item.folder.currentParentId)}&supportsAllDrives=true&fields=id,name,webViewLink,parents`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${accessToken}` }
        }
      );
      // 若來源重複年度夾為其他承辦人所建導致同時 removeParents 受限，退回先 addParents 掛入唯一正本資料夾並從來源父層嘗試解除
      if (!patchRes.ok && patchRes.status !== 401) {
        patchRes = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(item.folder.id)}?addParents=${encodeURIComponent(canonical.id)}&supportsAllDrives=true&fields=id,name,webViewLink,parents`,
          {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${accessToken}` }
          }
        );
      }
      if (!patchRes.ok) {
        const err = await patchRes.json().catch(() => ({}));
        const apiMsg = err.error?.message || patchRes.statusText;
        if (patchRes.status === 401) {
          throw buildDriveApiError(
            patchRes.status,
            `搬移採購案資料夾「${item.folder.name}」至「${canonical.name}」失敗`,
            apiMsg
          );
        }
        skippedMoves.push({
          caseNumber: item.caseNumber,
          folderName: item.folder.name,
          reason: apiMsg
        });
        continue;
      }
      const patched = await patchRes.json();
      const updatedUrl = patched.webViewLink || item.folder.webViewLink;
      movedCases.push({
        caseId: item.matchedCase?.id,
        caseNumber: item.caseNumber,
        folderId: item.folder.id,
        folderName: item.folder.name,
        fromFolderName: item.folder.currentParentName,
        toYearFolderName: canonical.name
      });

      if (permissionTargets.length > 0) {
        await syncMembersOnDriveResource(item.folder.id, accessToken, permissionTargets);
      }

      if (item.matchedCase) {
        updatedCaseFoldersMap.set(item.matchedCase.id, {
          caseId: item.matchedCase.id,
          folderId: item.folder.id,
          folderUrl: updatedUrl
        });
      }
    } else if (
      item.matchedCase &&
      (!item.matchedCase.driveRootFolderId || item.matchedCase.driveRootFolderId !== item.folder.id)
    ) {
      updatedCaseFoldersMap.set(item.matchedCase.id, {
        caseId: item.matchedCase.id,
        folderId: item.folder.id,
        folderUrl: item.folder.webViewLink
      });
    }
  }

  const deduplicatedCaseFolders: ConsolidateDriveYearFoldersResult['deduplicatedCaseFolders'] = [];
  const trashedEmptyFolders: Array<{ id: string; name: string }> = [];

  // 整併同一年度資料夾內重複建立的同案號案件資料夾（例如兩個「📁 116-08-01_TEST」）：保留有檔案／主綁定資料夾，搬移殘留檔案後清理空重複資料夾
  const listDirectDriveChildren = async (parentId: string) => {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(`'${parentId}' in parents and trashed = false`)}&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,mimeType,parents,webViewLink)`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!res.ok) return [] as Array<{ id: string; name: string; mimeType: string; parents?: string[]; webViewLink?: string }>;
    const data = await res.json();
    return Array.isArray(data.files) ? data.files : [];
  };

  const countFilesUnderCaseFolder = async (folderId: string): Promise<number> => {
    const children = await listDirectDriveChildren(folderId);
    let total = 0;
    for (const child of children) {
      if (child.mimeType === 'application/vnd.google-apps.folder') {
        const subChildren = await listDirectDriveChildren(child.id);
        total += subChildren.length;
      } else {
        total += 1;
      }
    }
    return total;
  };

  const moveDriveItem = async (fileId: string, fromParentId: string, toParentId: string) => {
    let patchRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?addParents=${encodeURIComponent(toParentId)}&removeParents=${encodeURIComponent(fromParentId)}&supportsAllDrives=true&fields=id,parents`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${accessToken}` }
      }
    );
    if (!patchRes.ok && patchRes.status !== 401) {
      patchRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?addParents=${encodeURIComponent(toParentId)}&supportsAllDrives=true&fields=id,parents`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${accessToken}` }
        }
      );
    }
    return patchRes.ok;
  };

  const trashDriveFolderIfEmpty = async (
    folderId: string,
    folderName: string,
    parentIdToDetach?: string
  ): Promise<boolean> => {
    const remaining = await listDirectDriveChildren(folderId);
    if (remaining.length > 0) return false;

    const trashRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}?supportsAllDrives=true&fields=id,trashed`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ trashed: true })
      }
    );
    if (trashRes.ok) {
      trashedEmptyFolders.push({ id: folderId, name: folderName });
      return true;
    }
    if (trashRes.status === 401) {
      const err = await trashRes.json().catch(() => ({}));
      throw buildDriveApiError(
        trashRes.status,
        `清理重複空資料夾「${folderName}」失敗`,
        err.error?.message || trashRes.statusText
      );
    }

    // Google Drive 規定非擁有者不可將他人建立的資料夾直接丟入垃圾桶（403）；
    // 絕對不可使用 removeParents 解除最後一個父層，否則會使同仁資料夾變成孤兒而掉回同仁自己的「我的雲端硬碟」根目錄！
    // 改為安全在原地加上 [已整併空夾] 標記，避免重複掃描也絕不污染同仁個人硬碟根目錄。
    void parentIdToDetach;
    if (!folderName.startsWith('[已整併空夾]')) {
      const renameRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}?supportsAllDrives=true&fields=id,name`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ name: `[已整併空夾] ${folderName.replace(/^📁\s*/, '')}` })
        }
      ).catch(() => null);
      if (renameRes?.ok) {
        trashedEmptyFolders.push({ id: folderId, name: `${folderName}（已標記空夾）` });
        return true;
      }
    }
    return false;
  };

  for (const [year, canonical] of canonicalByYear.entries()) {
    const foldersInYear = await listChildFolders(canonical.id, accessToken);
    const groupsByCaseKey = new Map<
      string,
      Array<{
        folder: { id: string; name: string; webViewLink: string };
        caseNumber: string;
        matchedCase?: ProcurementCase;
      }>
    >();

    for (const cf of foldersInYear) {
      if (isSystemOrYearFolderName(cf.name)) continue;
      const parsed = parseCaseFolderTitle(cf.name, canonical.name);
      const matchedCase = cases.find(
        (c) =>
          (c.driveRootFolderId && c.driveRootFolderId === cf.id) ||
          matchesCaseFolderName(cf.name, c.caseNumber, c.caseName)
      );
      const normParsedNo = normalizeSheetCaseNumberText(parsed.caseNumber).trim().toLowerCase();
      const normParsedName = normalizeMatchText(parsed.caseName || '');
      const key = matchedCase
        ? `${year}::case:${matchedCase.id}`
        : normParsedNo
          ? `${year}::${normParsedNo}::${normParsedName}`
          : '';
      if (!key) continue;
      const list = groupsByCaseKey.get(key) || [];
      list.push({
        folder: cf,
        caseNumber: matchedCase?.caseNumber || parsed.caseNumber || cf.name,
        matchedCase
      });
      groupsByCaseKey.set(key, list);
    }

    for (const group of groupsByCaseKey.values()) {
      if (group.length <= 1) continue;

      const scored = await Promise.all(
        group.map(async (entry, idx) => ({
          ...entry,
          idx,
          isBound: Boolean(entry.matchedCase?.driveRootFolderId === entry.folder.id),
          fileCount: await countFilesUnderCaseFolder(entry.folder.id)
        }))
      );

      scored.sort((a, b) => {
        if (a.fileCount !== b.fileCount) return b.fileCount - a.fileCount;
        if (a.isBound !== b.isBound) return a.isBound ? -1 : 1;
        return a.idx - b.idx;
      });

      const keeper = scored[0];
      const keeperSubfolders = await listChildFolders(keeper.folder.id, accessToken);
      const keeperSubMap = new Map<string, string>();
      keeperSubfolders.forEach((sf) => {
        keeperSubMap.set(sf.name.replace(/^📁\s*/, '').trim(), sf.id);
      });

      if (
        keeper.matchedCase &&
        (keeper.matchedCase.driveRootFolderId !== keeper.folder.id ||
          keeper.matchedCase.driveRootFolderUrl !== keeper.folder.webViewLink)
      ) {
        updatedCaseFoldersMap.set(keeper.matchedCase.id, {
          caseId: keeper.matchedCase.id,
          folderId: keeper.folder.id,
          folderUrl: keeper.folder.webViewLink
        });
      }

      for (const dup of scored.slice(1)) {
        const dupChildren = await listDirectDriveChildren(dup.folder.id);
        for (const child of dupChildren) {
          if (child.mimeType === 'application/vnd.google-apps.folder') {
            const cleanSubName = child.name.replace(/^📁\s*/, '').trim();
            const subItems = await listDirectDriveChildren(child.id);
            if (subItems.length > 0) {
              let targetSubId = keeperSubMap.get(cleanSubName);
              if (!targetSubId) {
                const ensuredSub = await getOrCreateFolder(child.name, keeper.folder.id, accessToken, {
                  requireWriteAccess: true
                });
                targetSubId = ensuredSub.id;
                keeperSubMap.set(cleanSubName, targetSubId);
              }
              for (const subItem of subItems) {
                await moveDriveItem(subItem.id, child.id, targetSubId);
              }
            }
            await trashDriveFolderIfEmpty(child.id, child.name);
          } else {
            await moveDriveItem(child.id, dup.folder.id, keeper.folder.id);
          }
        }

        const trashedDup = await trashDriveFolderIfEmpty(dup.folder.id, dup.folder.name);
        if (trashedDup) {
          deduplicatedCaseFolders.push({
            caseNumber: keeper.caseNumber,
            keptFolderId: keeper.folder.id,
            keptFolderName: keeper.folder.name,
            trashedDuplicateId: dup.folder.id,
            trashedDuplicateName: dup.folder.name
          });
        }
      }
    }
  }

  // 安全清理：所有非正本年度資料夾（含舊版/重複「📁 2026年度採購案」與同仁建立之重複「📁 116年度採購案」）在確認內容已全數清空後移除清理
  const canonicalIds = new Set(Array.from(canonicalByYear.values()).map((c) => c.id));

  for (const yf of allYearFolders) {
    if (canonicalIds.has(yf.id)) continue;
    await trashDriveFolderIfEmpty(yf.id, yf.name, root.id);
  }

  const canonicalYearFolderIds: Record<string, string> = {};
  for (const [fiscalYear, info] of canonicalByYear.entries()) {
    canonicalYearFolderIds[String(fiscalYear)] = info.id;
  }

  return {
    rootFolderId: root.id,
    systemDatabaseFolder: {
      folderName: SYSTEM_DATABASE_FOLDER_NAME,
      folderId: dbFolder.id,
      folderUrl: dbFolder.url
    },
    canonicalYearFolders: Array.from(canonicalByYear.entries()).map(([fiscalYear, info]) => ({
      fiscalYear,
      folderName: info.name,
      folderId: info.id,
      folderUrl: info.url
    })),
    canonicalYearFolderIds,
    movedCases,
    movedSystemFiles,
    deduplicatedCaseFolders,
    trashedEmptyFolders,
    updatedCaseFolders: Array.from(updatedCaseFoldersMap.values()),
    skippedMoves
  };
}

export interface PersonalDriveMirrorConsolidateResult {
  personalRootFolderId: string;
  personalRootFolderUrl: string;
  movedYearFoldersCount: number;
  movedCaseFoldersCount: number;
  mergedDuplicateCasesCount: number;
  trashedEmptyFoldersCount: number;
  mirroredCasesCount: number;
  mirroredSubfoldersCount: number;
}

async function listPersonalOwnedRootItems(
  parentId: string,
  accessToken: string
): Promise<
  Array<{
    id: string;
    name: string;
    mimeType: string;
    webViewLink: string;
    createdTime?: string;
    parents?: string[];
    isOwnedByMe: boolean;
  }>
> {
  const q = `'${parentId}' in parents and trashed = false`;
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=createdTime asc&pageSize=200&fields=files(id,name,mimeType,webViewLink,createdTime,parents,owners(me,emailAddress))`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) {
    if (res.status === 401) {
      const err = await res.json().catch(() => ({}));
      throw buildDriveApiError(res.status, '讀取個人雲端硬碟目錄失敗', err.error?.message || res.statusText);
    }
    return [];
  }
  const data = await res.json();
  return (data.files || []).map((f: any) => ({
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    webViewLink: f.webViewLink || `https://drive.google.com/drive/folders/${f.id}`,
    createdTime: typeof f.createdTime === 'string' ? f.createdTime : undefined,
    parents: Array.isArray(f.parents) ? f.parents : undefined,
    isOwnedByMe: Array.isArray(f.owners) ? f.owners.some((o: any) => o.me === true) : false
  }));
}

function normalizePersonalYearFromFolderTitle(name: string): number | null {
  const clean = String(name || '').replace(/^📁\s*/, '').trim();
  const match = clean.match(/^(\d{2,4})年度採購案$/);
  if (!match) return null;
  const raw = Number(match[1]);
  if (!Number.isFinite(raw) || raw <= 0) return null;
  if (raw === 115 || raw === 116) return 2026;
  return raw >= 1911 ? raw : raw + 1911;
}

/**
 * 整理並鏡像同步目前登入同仁的「我的雲端硬碟 / 📁 個人採購備份總目錄」個人備份結構（採西元年度，例如「📁 2026年度採購案」）：
 * 1. 僅處理 `owners.me === true`（本人擁有）的根目錄散落年度／案件資料夾，絕不異動管理員共用「📁 採購管理總目錄 / 📁 116年度採購案」或共用 `driveRootFolderId`。
 * 2. 將本人「我的雲端硬碟」中舊版「📁 採購管理總目錄」、根目錄重複「116年度採購案」「2026年度採購案」與散落案件統一收攏進唯一「📁 個人採購備份總目錄 / 📁 2026年度採購案」，合併重複案件後垃圾桶清理空資料夾。
 * 3. 為目前看板上的採購案件建立個人備份目錄（📁 個人採購備份總目錄 / 📁 {西元年度}年度採購案 / 📁 {案號}_{案名} / 01～05 子目錄）。
 */
export async function consolidatePersonalDriveRootFolders(
  accessToken: string,
  cases: ProcurementCase[],
  sharedRootFolderId?: string
): Promise<PersonalDriveMirrorConsolidateResult> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  const rootItems = await listPersonalOwnedRootItems('root', accessToken);
  const ownedRootItems = rootItems.filter(
    (item) =>
      item.isOwnedByMe &&
      item.mimeType === 'application/vnd.google-apps.folder' &&
      (!sharedRootFolderId || item.id !== sharedRootFolderId)
  );

  // 1. 找出或建立個人唯一的「📁 個人採購備份總目錄」（與團隊共用「📁 採購管理總目錄」明確區分）
  const personalRootCandidates = ownedRootItems.filter((f) => {
    const clean = f.name.replace(/^📁\s*/, '').trim();
    return clean === '個人採購備份總目錄';
  });
  const legacyOwnedTeamRootCandidates = ownedRootItems.filter((f) => {
    const clean = f.name.replace(/^📁\s*/, '').trim();
    return clean === '採購管理總目錄';
  });

  let personalRoot: { id: string; url: string };
  if (personalRootCandidates.length > 0) {
    personalRoot = {
      id: personalRootCandidates[0].id,
      url: personalRootCandidates[0].webViewLink
    };
  } else {
    const createRes = await fetch(
      'https://www.googleapis.com/drive/v3/files?fields=id,webViewLink',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          name: PERSONAL_DRIVE_ROOT_FOLDER_NAME,
          mimeType: 'application/vnd.google-apps.folder'
        })
      }
    );
    if (!createRes.ok) {
      const err = await createRes.json().catch(() => ({}));
      throw buildDriveApiError(
        createRes.status,
        `建立個人「${PERSONAL_DRIVE_ROOT_FOLDER_NAME}」失敗`,
        err.error?.message || createRes.statusText
      );
    }
    const created = await createRes.json();
    personalRoot = {
      id: created.id,
      url: created.webViewLink || `https://drive.google.com/drive/folders/${created.id}`
    };
  }

  let movedYearFoldersCount = 0;
  let movedCaseFoldersCount = 0;
  let mergedDuplicateCasesCount = 0;
  let trashedEmptyFoldersCount = 0;

  const moveItem = async (itemId: string, fromParentId: string, toParentId: string): Promise<boolean> => {
    let res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(itemId)}?addParents=${encodeURIComponent(toParentId)}&removeParents=${encodeURIComponent(fromParentId)}&fields=id,parents`,
      { method: 'PATCH', headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!res.ok && res.status !== 401) {
      res = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(itemId)}?addParents=${encodeURIComponent(toParentId)}&fields=id,parents`,
        { method: 'PATCH', headers: { Authorization: `Bearer ${accessToken}` } }
      );
    }
    return res.ok;
  };

  const trashIfEmptyOwned = async (folderId: string): Promise<boolean> => {
    const remaining = await listPersonalOwnedRootItems(folderId, accessToken);
    if (remaining.length > 0) return false;
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}?fields=id,trashed`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ trashed: true })
      }
    );
    if (res.ok) {
      trashedEmptyFoldersCount += 1;
      return true;
    }
    return false;
  };

  // 若本人名下在根目錄有複數個「個人採購備份總目錄」，將其子項目合併至第一個並清理空副本
  for (const extraRoot of personalRootCandidates.slice(1)) {
    const children = await listPersonalOwnedRootItems(extraRoot.id, accessToken);
    for (const child of children) {
      await moveItem(child.id, extraRoot.id, personalRoot.id);
    }
    await trashIfEmptyOwned(extraRoot.id);
  }

  // 若本人名下在「我的雲端硬碟」曾建立過個人版「採購管理總目錄」（且非團隊共用根目錄），將本人擁有的年度／案件資料夾搬入「個人採購備份總目錄」
  for (const legacyRoot of legacyOwnedTeamRootCandidates) {
    const children = await listPersonalOwnedRootItems(legacyRoot.id, accessToken);
    for (const child of children) {
      if (!child.isOwnedByMe) continue;
      if (isSystemDatabaseFolderName(child.name)) continue;
      await moveItem(child.id, legacyRoot.id, personalRoot.id);
    }
    await trashIfEmptyOwned(legacyRoot.id);
  }

  // 2. 收集「我的雲端硬碟」根目錄中的本人散落年度資料夾、散落採購案資料夾，並清理孤立的空白階段子資料夾（01_需求簽核～05_驗收結案）
  const looseYearFolders: Array<{ id: string; name: string; westernYear: number; parentId: string }> = [];
  const looseCaseFolders: Array<{ id: string; name: string; westernYear: number; parentId: string }> = [];

  for (const item of ownedRootItems) {
    if (item.id === personalRoot.id) continue;
    const clean = item.name.replace(/^📁\s*/, '').trim();
    if (clean === '採購管理總目錄' || clean === '個人採購備份總目錄') continue;

    if (isStrayPersonalStageSubfolderName(item.name)) {
      await trashIfEmptyOwned(item.id);
      continue;
    }

    const westernYear = normalizePersonalYearFromFolderTitle(item.name);
    if (westernYear !== null) {
      looseYearFolders.push({ id: item.id, name: item.name, westernYear, parentId: 'root' });
      continue;
    }

    const matchedKnownCase = cases.find((c) => matchesCaseFolderName(item.name, c.caseNumber, c.caseName));
    const looksLikeCaseFolder = Boolean(
      matchedKnownCase || /^\d{2,4}[-－][a-zA-Z0-9_\-]/.test(clean)
    );
    if (looksLikeCaseFolder) {
      const parsed = parseCaseFolderTitle(item.name);
      const caseWesternYear = matchedKnownCase
        ? resolvePersonalMirrorYearLabel(matchedKnownCase.fiscalYear, matchedKnownCase.caseNumber)
        : resolvePersonalMirrorYearLabel(parsed.fiscalYear, parsed.caseNumber);
      looseCaseFolders.push({
        id: item.id,
        name: item.name,
        westernYear: caseWesternYear,
        parentId: 'root'
      });
    }
  }

  // 檢查個人「📁 個人採購備份總目錄」裡面既有的年度／案件資料夾
  const insideRootItems = await listPersonalOwnedRootItems(personalRoot.id, accessToken);
  const ownedInsideFolders = insideRootItems.filter(
    (item) => item.isOwnedByMe && item.mimeType === 'application/vnd.google-apps.folder'
  );
  const yearPools = new Map<number, Array<{ id: string; name: string; webViewLink: string }>>();

  for (const item of ownedInsideFolders) {
    const westernYear = normalizePersonalYearFromFolderTitle(item.name);
    if (westernYear !== null) {
      const list = yearPools.get(westernYear) || [];
      list.push({ id: item.id, name: item.name, webViewLink: item.webViewLink });
      yearPools.set(westernYear, list);
      continue;
    }
    if (!isSystemOrYearFolderName(item.name)) {
      const matchedKnownCase = cases.find((c) => matchesCaseFolderName(item.name, c.caseNumber, c.caseName));
      const parsed = parseCaseFolderTitle(item.name);
      const caseWesternYear = matchedKnownCase
        ? resolvePersonalMirrorYearLabel(matchedKnownCase.fiscalYear, matchedKnownCase.caseNumber)
        : resolvePersonalMirrorYearLabel(parsed.fiscalYear, parsed.caseNumber);
      looseCaseFolders.push({
        id: item.id,
        name: item.name,
        westernYear: caseWesternYear,
        parentId: personalRoot.id
      });
    }
  }

  // 確定每個所需西元年度都有唯一正規「📁 {westernYear}年度採購案」（例如「📁 2026年度採購案」）於 personalRoot 下
  const neededYears = new Set<number>();
  for (const ly of looseYearFolders) neededYears.add(ly.westernYear);
  for (const lc of looseCaseFolders) neededYears.add(lc.westernYear);
  for (const y of yearPools.keys()) neededYears.add(y);
  for (const c of cases) {
    neededYears.add(resolvePersonalMirrorYearLabel(c.fiscalYear, c.caseNumber));
  }

  const canonicalPersonalYearFolders = new Map<number, { id: string; name: string }>();
  for (const yr of Array.from(neededYears).sort((a, b) => a - b)) {
    const expectedName = `📁 ${yr}年度採購案`;
    const existingInside = yearPools.get(yr) || [];
    let keeper = existingInside.find((f) => f.name === expectedName) || existingInside[0];
    if (!keeper) {
      const createdYear = await getOrCreateFolder(expectedName, personalRoot.id, accessToken);
      keeper = { id: createdYear.id, name: expectedName, webViewLink: createdYear.url };
    } else if (keeper.name !== expectedName) {
      await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(keeper.id)}?fields=id,name`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ name: expectedName })
        }
      ).catch(() => null);
      keeper.name = expectedName;
    }
    canonicalPersonalYearFolders.set(yr, { id: keeper.id, name: keeper.name });

    // 合併同年度在 personalRoot 內的重複年度資料夾
    for (const dupYear of existingInside) {
      if (dupYear.id === keeper.id) continue;
      const children = await listPersonalOwnedRootItems(dupYear.id, accessToken);
      for (const ch of children) {
        if (await moveItem(ch.id, dupYear.id, keeper.id)) {
          movedCaseFoldersCount += 1;
        }
      }
      await trashIfEmptyOwned(dupYear.id);
    }
  }

  // 將根目錄所有「116年度採購案」「2026年度採購案」內容搬進個人備份總目錄對應西元年度夾並清除空夾
  for (const ly of looseYearFolders) {
    const targetYear = canonicalPersonalYearFolders.get(ly.westernYear);
    if (!targetYear) continue;
    const children = await listPersonalOwnedRootItems(ly.id, accessToken);
    let movedSomething = false;
    for (const ch of children) {
      if (await moveItem(ch.id, ly.id, targetYear.id)) {
        movedCaseFoldersCount += 1;
        movedSomething = true;
      }
    }
    if (movedSomething || children.length === 0) {
      movedYearFoldersCount += 1;
      await trashIfEmptyOwned(ly.id);
    }
  }

  // 將根目錄／總目錄直屬散落案件搬入對應個人西元年度資料夾
  for (const lc of looseCaseFolders) {
    const targetYear = canonicalPersonalYearFolders.get(lc.westernYear);
    if (!targetYear) continue;
    if (await moveItem(lc.id, lc.parentId, targetYear.id)) {
      movedCaseFoldersCount += 1;
    }
  }

  // 合併個人年度資料夾中重複的同案號案件資料夾（例如 2 個 116-08-01_TEST）
  for (const [yr, targetYear] of canonicalPersonalYearFolders.entries()) {
    const items = await listPersonalOwnedRootItems(targetYear.id, accessToken);
    const folders = items.filter(
      (i) => i.isOwnedByMe && i.mimeType === 'application/vnd.google-apps.folder' && !isSystemOrYearFolderName(i.name)
    );
    const byCaseKey = new Map<string, typeof folders>();
    for (const f of folders) {
      const parsed = parseCaseFolderTitle(f.name, targetYear.name);
      const matched = cases.find((c) => matchesCaseFolderName(f.name, c.caseNumber, c.caseName));
      const normNo = normalizeSheetCaseNumberText(parsed.caseNumber).trim().toLowerCase();
      const normName = normalizeMatchText(parsed.caseName || '');
      const key = matched
        ? `case:${matched.id}`
        : normNo
          ? `${normNo}::${normName}`
          : '';
      if (!key) continue;
      const list = byCaseKey.get(key) || [];
      list.push(f);
      byCaseKey.set(key, list);
    }
    for (const group of byCaseKey.values()) {
      if (group.length <= 1) continue;
      const scored = await Promise.all(
        group.map(async (g, idx) => {
          const direct = await listPersonalOwnedRootItems(g.id, accessToken);
          let count = 0;
          for (const d of direct) {
            if (d.mimeType === 'application/vnd.google-apps.folder') {
              const sub = await listPersonalOwnedRootItems(d.id, accessToken);
              count += sub.length;
            } else {
              count += 1;
            }
          }
          return { g, idx, count };
        })
      );
      scored.sort((a, b) => (b.count !== a.count ? b.count - a.count : a.idx - b.idx));
      const keeper = scored[0].g;
      const keeperSubFolders = await listPersonalOwnedRootItems(keeper.id, accessToken);
      const keeperSubMap = new Map<string, string>();
      keeperSubFolders
        .filter((s) => s.mimeType === 'application/vnd.google-apps.folder')
        .forEach((s) => keeperSubMap.set(s.name.replace(/^📁\s*/, '').trim(), s.id));

      for (const dup of scored.slice(1)) {
        const dupChildren = await listPersonalOwnedRootItems(dup.g.id, accessToken);
        for (const ch of dupChildren) {
          if (ch.mimeType === 'application/vnd.google-apps.folder') {
            const cleanSub = ch.name.replace(/^📁\s*/, '').trim();
            const subItems = await listPersonalOwnedRootItems(ch.id, accessToken);
            if (subItems.length > 0) {
              let targetSubId = keeperSubMap.get(cleanSub);
              if (!targetSubId) {
                const createdSub = await getOrCreateFolder(ch.name, keeper.id, accessToken);
                targetSubId = createdSub.id;
                keeperSubMap.set(cleanSub, targetSubId);
              }
              for (const si of subItems) {
                await moveItem(si.id, ch.id, targetSubId);
              }
            }
            await trashIfEmptyOwned(ch.id);
          } else {
            await moveItem(ch.id, dup.g.id, keeper.id);
          }
        }
        if (await trashIfEmptyOwned(dup.g.id)) {
          mergedDuplicateCasesCount += 1;
        }
      }
    }
    void yr;
  }

  // 3. 將目前看板採購案件鏡像建立到個人「📁 個人採購備份總目錄 / 📁 {西元年度}年度採購案 / 📁 {案號}_{案名} / 01～05 子目錄」（不覆寫共用 driveRootFolderId）
  const mirrorStats = await syncCasesToPersonalDriveMirror(
    accessToken,
    cases,
    personalRoot.id,
    canonicalPersonalYearFolders
  );

  return {
    personalRootFolderId: personalRoot.id,
    personalRootFolderUrl: personalRoot.url,
    movedYearFoldersCount,
    movedCaseFoldersCount,
    mergedDuplicateCasesCount,
    trashedEmptyFoldersCount,
    mirroredCasesCount: mirrorStats.mirroredCasesCount,
    mirroredSubfoldersCount: mirrorStats.mirroredSubfoldersCount
  };
}

/**
 * 將系統看板中採購案件之資料夾樹（含 01～05 階段子目錄）同步鏡像至本人「我的雲端硬碟 / 📁 個人採購備份總目錄 / 📁 2026年度採購案」，
 * 與團隊共用「📁 採購管理總目錄 / 📁 116年度採購案」完全分離，且絕不異動團隊共用資料夾或共用綁定 ID。
 */
export async function syncCasesToPersonalDriveMirror(
  accessToken: string,
  cases: ProcurementCase[],
  explicitPersonalRootId?: string,
  knownYearFolders?: Map<number, { id: string; name: string }>,
  options?: { onlyIfPersonalRootExists?: boolean; excludeRootId?: string }
): Promise<{
  personalRootFolderId: string;
  mirroredCasesCount: number;
  mirroredSubfoldersCount: number;
}> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  let personalRootId = explicitPersonalRootId;
  let cachedRootItems: Awaited<ReturnType<typeof listPersonalOwnedRootItems>> | null = null;
  if (!personalRootId) {
    cachedRootItems = await listPersonalOwnedRootItems('root', accessToken);
    const ownedRoot = cachedRootItems.find(
      (f) =>
        f.isOwnedByMe &&
        f.mimeType === 'application/vnd.google-apps.folder' &&
        (!options?.excludeRootId || f.id !== options.excludeRootId) &&
        f.name.replace(/^📁\s*/, '').trim() === '個人採購備份總目錄'
    );
    if (ownedRoot) {
      personalRootId = ownedRoot.id;
    } else if (options?.onlyIfPersonalRootExists) {
      return {
        personalRootFolderId: '',
        mirroredCasesCount: 0,
        mirroredSubfoldersCount: 0
      };
    } else {
      const created = await getOrCreateFolder(PERSONAL_DRIVE_ROOT_FOLDER_NAME, undefined, accessToken, {
        allowRootCreation: true
      });
      personalRootId = created.id;
    }
  }
  if (!personalRootId) {
    throw new Error('無法取得個人「📁 個人採購備份總目錄」資料夾識別碼');
  }

  const yearFolderCache = new Map<number, string>();
  if (knownYearFolders) {
    for (const [yr, info] of knownYearFolders.entries()) {
      yearFolderCache.set(yr, info.id);
    }
  } else {
    const existingYears = await listPersonalOwnedRootItems(personalRootId, accessToken);
    for (const item of existingYears) {
      if (!item.isOwnedByMe || item.mimeType !== 'application/vnd.google-apps.folder') continue;
      const yr = normalizePersonalYearFromFolderTitle(item.name);
      if (yr !== null && !yearFolderCache.has(yr)) {
        yearFolderCache.set(yr, item.id);
      }
    }
  }

  // 自動整理「我的雲端硬碟」根目錄可能殘留的散落採購案夾與孤立空白階段夾（01～05），一律收攏回「📁 個人採購備份總目錄 / 📁 2026年度採購案」
  if (cachedRootItems && cachedRootItems.length > 0) {
    for (const rootItem of cachedRootItems) {
      if (
        !rootItem.isOwnedByMe ||
        rootItem.mimeType !== 'application/vnd.google-apps.folder' ||
        rootItem.id === personalRootId ||
        (options?.excludeRootId && rootItem.id === options.excludeRootId)
      ) {
        continue;
      }
      const cleanRootName = rootItem.name.replace(/^📁\s*/, '').trim();
      if (cleanRootName === '採購管理總目錄' || cleanRootName === '個人採購備份總目錄') continue;

      if (isStrayPersonalStageSubfolderName(rootItem.name)) {
        const subChildren = await listPersonalOwnedRootItems(rootItem.id, accessToken);
        if (subChildren.length === 0) {
          await fetch(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(rootItem.id)}?fields=id,trashed`,
            {
              method: 'PATCH',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({ trashed: true })
            }
          ).catch(() => {});
        }
        continue;
      }

      if (/^\d{2,4}[-－][a-zA-Z0-9_\-]/.test(cleanRootName) && !isSystemOrYearFolderName(rootItem.name)) {
        const parsedRootCase = parseCaseFolderTitle(rootItem.name);
        const targetWesternYear = resolvePersonalMirrorYearLabel(
          parsedRootCase.fiscalYear,
          parsedRootCase.caseNumber
        );
        let targetYearId = yearFolderCache.get(targetWesternYear);
        if (!targetYearId) {
          const ensuredYear = await getOrCreateFolder(
            `📁 ${targetWesternYear}年度採購案`,
            personalRootId,
            accessToken
          );
          targetYearId = ensuredYear.id;
          yearFolderCache.set(targetWesternYear, targetYearId);
        }
        const removeList = (rootItem.parents && rootItem.parents.length > 0
          ? rootItem.parents
          : ['root']
        )
          .filter((p) => p && p !== targetYearId)
          .join(',');
        let moveRes = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(rootItem.id)}?addParents=${encodeURIComponent(targetYearId)}${removeList ? `&removeParents=${encodeURIComponent(removeList)}` : ''}&fields=id,parents`,
          { method: 'PATCH', headers: { Authorization: `Bearer ${accessToken}` } }
        ).catch(() => null);
        if (moveRes && !moveRes.ok && moveRes.status !== 401) {
          await fetch(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(rootItem.id)}?addParents=${encodeURIComponent(targetYearId)}&fields=id,parents`,
            { method: 'PATCH', headers: { Authorization: `Bearer ${accessToken}` } }
          ).catch(() => {});
        }
      }
    }
  }

  const subfolderNames = [
    '📁 01_需求簽核',
    '📁 02_招標公告',
    '📁 03_評選決標',
    '📁 04_契約履約',
    '📁 05_驗收結案'
  ];

  let mirroredCasesCount = 0;
  let mirroredSubfoldersCount = 0;

  for (const c of cases) {
    const yr = resolvePersonalMirrorYearLabel(c.fiscalYear, c.caseNumber);
    let yearFolderId = yearFolderCache.get(yr);
    if (!yearFolderId) {
      const ensuredYear = await getOrCreateFolder(`📁 ${yr}年度採購案`, personalRootId, accessToken);
      yearFolderId = ensuredYear.id;
      yearFolderCache.set(yr, yearFolderId);
    }
    if (!yearFolderId) continue;

    const existingInYear = await listPersonalOwnedRootItems(yearFolderId, accessToken);
    const normTargetNo = normalizeSheetCaseNumberText(c.caseNumber).trim().toLowerCase();
    const normTargetName = normalizeMatchText(c.caseName || '');
    const ownedFoldersInYear = existingInYear.filter(
      (f) => f.isOwnedByMe && f.mimeType === 'application/vnd.google-apps.folder'
    );
    const existingCase =
      ownedFoldersInYear.find((f) => {
        const parsed = parseCaseFolderTitle(f.name);
        const normFolderNo = normalizeSheetCaseNumberText(parsed.caseNumber).trim().toLowerCase();
        const normFolderName = normalizeMatchText(parsed.caseName || '');
        return (
          normTargetNo &&
          normFolderNo === normTargetNo &&
          normTargetName &&
          (normFolderName === normTargetName ||
            normFolderName.includes(normTargetName) ||
            normTargetName.includes(normFolderName))
        );
      }) ||
      ownedFoldersInYear.find((f) => {
        const parsed = parseCaseFolderTitle(f.name);
        const normFolderName = normalizeMatchText(parsed.caseName || '');
        if (
          normTargetName &&
          normFolderName &&
          normFolderName !== normTargetName &&
          !normFolderName.includes(normTargetName) &&
          !normTargetName.includes(normFolderName)
        ) {
          return false;
        }
        return matchesCaseFolderName(f.name, c.caseNumber, c.caseName);
      });
    const cleanName = c.caseName.length > 30 ? c.caseName.substring(0, 30) : c.caseName;
    const caseFolder = existingCase
      ? { id: existingCase.id, url: existingCase.webViewLink }
      : await getOrCreateFolder(`📁 ${c.caseNumber}_${cleanName}`, yearFolderId, accessToken);
    if (!caseFolder?.id) continue;

    mirroredCasesCount += 1;
    const existingSubs = await listPersonalOwnedRootItems(caseFolder.id, accessToken);
    const existingSubNames = new Set(
      existingSubs
        .filter((s) => s.mimeType === 'application/vnd.google-apps.folder')
        .map((s) => s.name.replace(/^📁\s*/, '').trim())
    );
    for (const subName of subfolderNames) {
      const cleanSub = subName.replace(/^📁\s*/, '').trim();
      if (!existingSubNames.has(cleanSub)) {
        await getOrCreateFolder(subName, caseFolder.id, accessToken);
        mirroredSubfoldersCount += 1;
      }
    }
  }

  return {
    personalRootFolderId: personalRootId,
    mirroredCasesCount,
    mirroredSubfoldersCount
  };
}

/**
 * 掃描登入同仁個人「我的雲端硬碟」（僅限本人擁有 `owners.me === true` 之資料夾，含「個人採購備份總目錄」、個人「採購管理總目錄」及根目錄散落年度／案件夾），
 * 找出尚未納入團隊看板的個人採購案件，供承辦人一鍵匯入團隊工作區並建立共用目錄。
 */
export async function recoverPersonalDriveCases(
  accessToken: string,
  existingCases: ProcurementCase[],
  sharedRootFolderId?: string,
  actor?: { uid?: string; email?: string; name?: string }
): Promise<{
  recoveredCases: ProcurementCase[];
  scannedFoldersCount: number;
}> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  const rootItems = await listPersonalOwnedRootItems('root', accessToken);
  const ownedRootFolders = rootItems.filter(
    (item) =>
      item.isOwnedByMe &&
      item.mimeType === 'application/vnd.google-apps.folder' &&
      (!sharedRootFolderId || item.id !== sharedRootFolderId)
  );

  const discoveredFolders = new Map<
    string,
    { id: string; name: string; webViewLink: string; createdTime?: string; parentName?: string }
  >();

  const scanContainerFolder = async (folderId: string, folderName: string, depth: number) => {
    const children = await listPersonalOwnedRootItems(folderId, accessToken);
    for (const ch of children) {
      if (!ch.isOwnedByMe || ch.mimeType !== 'application/vnd.google-apps.folder') continue;
      if (sharedRootFolderId && ch.id === sharedRootFolderId) continue;
      if (isSystemDatabaseFolderName(ch.name)) continue;

      if (normalizePersonalYearFromFolderTitle(ch.name) !== null) {
        if (depth < 2) {
          await scanContainerFolder(ch.id, ch.name, depth + 1);
        }
        continue;
      }
      if (!isSystemOrYearFolderName(ch.name) && !discoveredFolders.has(ch.id)) {
        discoveredFolders.set(ch.id, {
          id: ch.id,
          name: ch.name,
          webViewLink: ch.webViewLink,
          createdTime: ch.createdTime,
          parentName: folderName
        });
      }
    }
  };

  for (const item of ownedRootFolders) {
    const clean = item.name.replace(/^📁\s*/, '').trim();
    if (clean === '個人採購備份總目錄' || clean === '採購管理總目錄') {
      await scanContainerFolder(item.id, item.name, 0);
      continue;
    }
    if (normalizePersonalYearFromFolderTitle(item.name) !== null) {
      await scanContainerFolder(item.id, item.name, 1);
      continue;
    }
    if (
      /^\d{2,4}[-－][a-zA-Z0-9_\-]/.test(clean) &&
      !isSystemOrYearFolderName(item.name) &&
      !discoveredFolders.has(item.id)
    ) {
      discoveredFolders.set(item.id, {
        id: item.id,
        name: item.name,
        webViewLink: item.webViewLink,
        createdTime: item.createdTime,
        parentName: '我的雲端硬碟'
      });
    }
  }

  const normalizeKey = (val?: string) =>
    normalizeSheetCaseNumberText(val)
      .replace(/\s+/g, '')
      .toLowerCase();

  const existingFolderIds = new Set(
    existingCases.map((c) => c.driveRootFolderId).filter(Boolean) as string[]
  );
  const existingCaseKeys = new Set(
    existingCases.map((c) => normalizeKey(c.caseNumber)).filter(Boolean)
  );

  const recoveredCases: ProcurementCase[] = [];
  const seenKeys = new Set<string>();
  const nowIso = new Date().toISOString();
  const todayStr = formatDate(new Date());
  const stageOrder: StageId[] = STAGES.map((s) => s.id);
  const actorEmail = normalizeEmail(actor?.email) || undefined;
  const actorName = actor?.name?.trim() || (actorEmail ? actorEmail.split('@')[0] : undefined);

  for (const folder of discoveredFolders.values()) {
    if (existingFolderIds.has(folder.id)) continue;
    const parsed = parseCaseFolderTitle(folder.name, folder.parentName);
    const key = normalizeKey(parsed.caseNumber);
    if ((key && existingCaseKeys.has(key)) || (key && seenKeys.has(key))) continue;
    if (key) seenKeys.add(key);

    const { childFolders, allFolderFiles, rootFiles } = await loadCaseDriveBuckets(
      folder.id,
      accessToken
    );
    const baseNodes = generateDefaultNodes(todayStr);
    let highestStageId: StageId = 'stage_1_prep';
    const hydratedNodes = baseNodes.map((node) => {
      const resolved = findNodeMatchAcrossBuckets(node, childFolders, allFolderFiles, rootFiles);
      if (resolved.matchedFile) {
        if (stageOrder.indexOf(node.stageId) > stageOrder.indexOf(highestStageId)) {
          highestStageId = node.stageId;
        }
        return {
          ...node,
          actualDate: formatDriveModifiedDate(resolved.matchedFile.modifiedTime),
          driveMatchedFileName: resolved.matchedFile.name,
          driveMatchedFileUrl: resolved.matchedFile.webViewLink,
          driveUrl: resolved.matchedFile.webViewLink,
          driveVerifiedAt: nowIso
        };
      }
      return node;
    });

    const stageDef = STAGES.find((s) => s.id === highestStageId) || STAGES[0];
    const cleanSuffix =
      parsed.caseNumber
        .toLowerCase()
        .replace(/[^a-z0-9\-]/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 80) || 'personal';
    const folderHash =
      folder.id.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 12) || String(recoveredCases.length);
    const rocFiscalYear =
      parsed.fiscalYear >= 1911
        ? parsed.fiscalYear === 2026
          ? 116
          : parsed.fiscalYear - 1911
        : parsed.fiscalYear;

    const reconstructed = recalculateCase({
      id: `case-${cleanSuffix}-${folderHash}`.slice(0, 128),
      caseNumber: parsed.caseNumber,
      caseName: parsed.caseName,
      category: '勞務',
      fiscalYear: rocFiscalYear,
      budgetAmount: 0,
      tenderMethod: '公開招標',
      awardMethod: '最低標',
      createdByUid: actor?.uid,
      createdByEmail: actorEmail,
      createdByName: actorName,
      assignedToEmail: actorEmail,
      assignedToName: actorName,
      currentStageId: stageDef.id,
      currentStageName: stageDef.name,
      progressPercentage: 0,
      nodes: hydratedNodes,
      createdAt: todayStr,
      updatedAt: nowIso,
      memo: '從個人 Google Drive 案件資料夾匯入至團隊工作區（請補填預算金額與綁定科目）'
    });

    recoveredCases.push(reconstructed);
  }

  return {
    recoveredCases,
    scannedFoldersCount: discoveredFolders.size
  };
}



// ─── 共用樹封存備份（每月備份／解除共用前備份／共用名單警示）───
// 原則：只在管理人手動觸發或開啟權限管理頁時執行，不背景輪詢。
// 複製品建立在管理人 My Drive，擁有者為管理人，承辦離職/誤刪可救回。

export const ARCHIVE_ROOT_FOLDER_NAME = '📁 採購管理封存';

export interface SharedTreeNode {
  id: string;
  name: string;
  mimeType: string;
  isFolder: boolean;
  ownerEmail: string;
  /** 相對共用根目錄的路徑（含自身名稱，以 / 分隔） */
  path: string;
  parentId: string;
}

export interface SharedTreeScan {
  nodes: SharedTreeNode[];
  folderCount: number;
  fileCount: number;
  /** 掃描用掉的 Drive API 呼叫數（每資料夾 1 次 list） */
  apiCalls: number;
}

async function listAllChildren(
  parentId: string,
  accessToken: string
): Promise<Array<{ id: string; name: string; mimeType: string; ownerEmail: string }>> {
  const items: Array<{ id: string; name: string; mimeType: string; ownerEmail: string }> = [];
  let pageToken = '';
  do {
    const q = `'${parentId}' in parents and trashed = false`;
    const url =
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}` +
      `&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true` +
      `&fields=nextPageToken,files(id,name,mimeType,owners(emailAddress))` +
      (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
    const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw buildDriveApiError(res.status, '掃描共用目錄失敗', err.error?.message || res.statusText);
    }
    const data = await res.json();
    for (const f of data.files || []) {
      items.push({
        id: f.id,
        name: f.name || '(未命名)',
        mimeType: f.mimeType || '',
        ownerEmail: normalizeEmail(f.owners?.[0]?.emailAddress)
      });
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return items;
}

/** BFS 掃描共用樹（每資料夾 1 次 list API）。 */
export async function scanSharedTree(
  accessToken: string,
  rootFolderId: string
): Promise<SharedTreeScan> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');
  const nodes: SharedTreeNode[] = [];
  let apiCalls = 0;
  const queue: Array<{ id: string; path: string }> = [{ id: rootFolderId, path: '' }];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = await listAllChildren(current.id, accessToken);
    apiCalls += 1;
    for (const child of children) {
      const isFolder = child.mimeType === 'application/vnd.google-apps.folder';
      const path = current.path ? `${current.path}/${child.name}` : child.name;
      nodes.push({
        id: child.id,
        name: child.name,
        mimeType: child.mimeType,
        isFolder,
        ownerEmail: child.ownerEmail,
        path,
        parentId: current.id
      });
      if (isFolder) queue.push({ id: child.id, path });
    }
  }
  return {
    nodes,
    folderCount: nodes.filter((n) => n.isFolder).length,
    fileCount: nodes.filter((n) => !n.isFolder).length,
    apiCalls
  };
}

export interface ArchiveResult {
  archiveFolderId: string;
  archiveFolderUrl: string;
  archiveLabel: string;
  /** 同名封存已存在，改用時間戳後綴另建 */
  usedTimestampSuffix: boolean;
  copiedFiles: number;
  createdFolders: number;
  failures: Array<{ path: string; reason: string }>;
  apiCalls: number;
}

async function createFolderDirect(
  name: string,
  parentId: string,
  accessToken: string
): Promise<{ id: string; url: string }> {
  const res = await fetch(
    'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name,webViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        name,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentId]
      })
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw buildDriveApiError(res.status, `建立封存資料夾「${name}」失敗`, err.error?.message || res.statusText);
  }
  const data = await res.json();
  return { id: data.id, url: data.webViewLink || `https://drive.google.com/drive/folders/${data.id}` };
}

async function copyFileDirect(
  fileId: string,
  name: string,
  parentId: string,
  accessToken: string
): Promise<void> {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/copy?supportsAllDrives=true&fields=id`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ name, parents: [parentId] })
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw buildDriveApiError(res.status, `複製檔案「${name}」失敗`, err.error?.message || res.statusText);
  }
}

/**
 * 把掃描結果複製到管理人 My Drive「📁 採購管理封存/{label}/」。
 * ownerEmailFilter 有值時只複製該成員擁有的項目（保留原路徑結構，祖先資料夾重建）。
 * 同名 label 已存在時自動加時間戳後綴另建，不混入舊封存。
 */
export async function archiveSharedTree(params: {
  accessToken: string;
  scan: SharedTreeScan;
  label: string;
  ownerEmailFilter?: string;
  onProgress?: (done: number, total: number, currentPath: string) => void;
}): Promise<ArchiveResult> {
  const { accessToken, scan, label } = params;
  const ownerFilter = params.ownerEmailFilter
    ? normalizeEmail(params.ownerEmailFilter)
    : '';
  let apiCalls = 0;

  const archiveRoot = await getOrCreateFolder(ARCHIVE_ROOT_FOLDER_NAME, undefined, accessToken, {
    allowRootCreation: true
  });
  apiCalls += 1;

  // 檢查同名封存是否已存在（1 次 list）
  const existingChildren = await listAllChildren(archiveRoot.id, accessToken);
  apiCalls += 1;
  let finalLabel = label;
  let usedTimestampSuffix = false;
  if (existingChildren.some((c) => c.name === label)) {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    finalLabel = `${label}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    usedTimestampSuffix = true;
  }
  const destRoot = await createFolderDirect(finalLabel, archiveRoot.id, accessToken);
  apiCalls += 1;

  const targets = ownerFilter
    ? scan.nodes.filter((n) => n.ownerEmail === ownerFilter)
    : scan.nodes;
  const targetIds = new Set(targets.map((n) => n.id));
  // 需要重建的資料夾：目標資料夾本身 + 目標項目的祖先資料夾（保留路徑）
  const folderPathToDestId = new Map<string, string>();
  folderPathToDestId.set('', destRoot.id);
  const failures: Array<{ path: string; reason: string }> = [];
  let copiedFiles = 0;
  let createdFolders = 0;

  const ensureDestFolder = async (folderPath: string): Promise<string> => {
    const cached = folderPathToDestId.get(folderPath);
    if (cached) return cached;
    const segments = folderPath.split('/');
    const parentPath = segments.slice(0, -1).join('/');
    const parentDestId = await ensureDestFolder(parentPath);
    const created = await createFolderDirect(segments[segments.length - 1], parentDestId, accessToken);
    apiCalls += 1;
    createdFolders += 1;
    folderPathToDestId.set(folderPath, created.id);
    return created.id;
  };

  const sorted = [...targets].sort((a, b) => a.path.localeCompare(b.path));
  let done = 0;
  for (const node of sorted) {
    done += 1;
    params.onProgress?.(done, sorted.length, node.path);
    try {
      if (node.isFolder) {
        await ensureDestFolder(node.path);
      } else {
        const parentPath = node.path.split('/').slice(0, -1).join('/');
        const destParentId = await ensureDestFolder(parentPath);
        await copyFileDirect(node.id, node.name, destParentId, accessToken);
        apiCalls += 1;
        copiedFiles += 1;
      }
    } catch (err: any) {
      if (String(err?.message || '').includes('GOOGLE_AUTH_EXPIRED')) throw err;
      failures.push({ path: node.path, reason: err?.message || '複製失敗' });
    }
  }
  void targetIds;

  return {
    archiveFolderId: destRoot.id,
    archiveFolderUrl: destRoot.url,
    archiveLabel: finalLabel,
    usedTimestampSuffix,
    copiedFiles,
    createdFolders,
    failures,
    apiCalls
  };
}

/** 讀共用根目錄 permissions（1 次 API），供共用名單變動警示比對。 */
export async function listSharedRootPermissions(
  accessToken: string,
  rootFolderId: string
): Promise<Array<{ email: string; role: string }>> {
  const perms = await listFolderPermissions(rootFolderId, accessToken);
  return perms
    .filter((p) => p.type === 'user' && p.emailAddress)
    .map((p) => ({ email: normalizeEmail(p.emailAddress), role: p.role || '' }));
}

/** 解除某成員在共用根目錄的共用權限（子層繼承權限一併失效）。回傳是否真的有移除。 */
export async function removeSharedRootPermission(
  accessToken: string,
  rootFolderId: string,
  email: string
): Promise<boolean> {
  const target = normalizeEmail(email);
  const perms = await listFolderPermissions(rootFolderId, accessToken);
  const existing = perms.find(
    (p) => p.type === 'user' && normalizeEmail(p.emailAddress) === target && p.role !== 'owner'
  );
  if (!existing) return false;
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(rootFolderId)}/permissions/${encodeURIComponent(existing.id)}?supportsAllDrives=true`,
    { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw buildDriveApiError(res.status, '解除 Drive 共用權限失敗', err.error?.message || res.statusText);
  }
  return true;
}

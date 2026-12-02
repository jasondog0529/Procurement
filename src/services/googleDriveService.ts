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
import { normalizeEmail, TeamRole, WorkspaceMember } from './permissions';

export const SYSTEM_DATABASE_FOLDER_NAME = '📁 00_系統資料庫與歷程';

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
  sharedEmails: string[];
  skippedEmails: string[];
  failedMembers: Array<{ email: string; reason: string }>;
  yearFoldersSynced: number;
  caseFoldersSynced: number;
  sheetSynced: boolean;
  sheetSyncNote?: string;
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
 * 解析團隊「📁 採購管理總目錄」根資料夾：
 * - 若團隊已綁定管理員共用總目錄 ID（sharedRootFolderId），強制驗證並直接寫入管理員硬碟中的該目錄（絕不默默退回個人私有硬碟）。
 * - 若尚未設定團隊共用總目錄，則於目前登入者雲端硬碟尋找或建立「📁 採購管理總目錄」。
 */
export async function resolveProcurementRootFolder(
  accessToken: string,
  sharedRootFolderId?: string,
  options?: { requireSharedTeamRoot?: boolean }
): Promise<{ id: string; url: string; isSharedTeamRoot: boolean; canAddChildren?: boolean }> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  const trimmedSharedId = sharedRootFolderId?.trim();
  if (options?.requireSharedTeamRoot && !trimmedSharedId) {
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

  const folder = await getOrCreateFolder('📁 採購管理總目錄', undefined, accessToken);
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
    capabilities?: { canAddChildren?: boolean };
  }>
> {
  const q = `mimeType = 'application/vnd.google-apps.folder' and '${parentId}' in parents and trashed = false`;
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=createdTime asc&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink,createdTime,capabilities(canAddChildren))`,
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
    if (options?.spreadsheetId?.trim()) {
      const sheetRes = await syncMembersOnDriveResource(
        options.spreadsheetId.trim(),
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
    rootFolder = await getOrCreateFolder('📁 採購管理總目錄', undefined, accessToken);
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

  // 若系統已綁定總控 Google Sheet，一併自動同步編輯／檢視權限
  let sheetSynced = false;
  let sheetSyncNote: string | undefined;
  const targetSheetId = options?.spreadsheetId?.trim();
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

  return {
    rootFolderId: rootFolder.id,
    rootFolderUrl: rootFolder.url,
    sharedEmails: Array.from(sharedEmailSet),
    skippedEmails: Array.from(skippedEmailSet).filter((e) => !sharedEmailSet.has(e)),
    failedMembers: Array.from(failedMap.entries()).map(([email, reason]) => ({ email, reason })),
    yearFoldersSynced,
    caseFoldersSynced,
    sheetSynced,
    sheetSyncNote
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
  options?: { requireWriteAccess?: boolean }
): Promise<{ id: string; url: string }> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  const strippedName = name.replace(/^📁\s*/, '').trim();
  const lockKey = `${parentId || 'root'}::${strippedName || name.trim()}`;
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
    if (parentId) {
      q += ` and '${parentId}' in parents`;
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
    if (parentId) {
      metadata.parents = [parentId];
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
    // 1. Root folder (prioritize Admin's shared team root folder when configured; block personal fallback if required)
    const root = await resolveProcurementRootFolder(accessToken, sharedRootFolderId, {
      requireSharedTeamRoot: permissionOptions?.requireSharedTeamRoot
    });
    if (root.isSharedTeamRoot && root.canAddChildren === false) {
      throw new Error(
        '您目前對管理員共用「📁 採購管理總目錄」僅有檢視（唯讀）權限，無法寫入建立新案件資料夾。請聯繫管理員於「權限管理」點擊「一鍵啟用／同步全體成員共用 Drive 寫入權限」。'
      );
    }

    // 2. Year folder (same fiscal year cases always share one canonical folder, e.g. 📁 116年度採購案)
    const yearFolder = await getOrCreateFolder(
      `📁 ${resolvedYearStr}年度採購案`,
      root.id,
      accessToken,
      { requireWriteAccess: root.isSharedTeamRoot }
    );

    // 3. Case folder: reuse any existing matching case folder inside yearFolder before creating a new one
    const cleanName = caseName.length > 30 ? caseName.substring(0, 30) : caseName;
    const caseFolderName = `📁 ${caseNumber}_${cleanName}`;
    let caseFolder: { id: string; url: string } | null = null;
    try {
      const existingYearChildren = await listChildFolders(yearFolder.id, accessToken);
      const matchingExisting = existingYearChildren.filter((f) => {
        const parsed = parseCaseFolderTitle(f.name);
        if (
          caseNumber.trim() &&
          parsed.caseNumber.trim().toLowerCase() === caseNumber.trim().toLowerCase()
        ) {
          return true;
        }
        return matchesCaseFolderName(f.name, caseNumber, caseName);
      });
      if (matchingExisting.length > 0) {
        const writable = matchingExisting.filter((f) => f.capabilities?.canAddChildren !== false);
        const picked = writable[0] || matchingExisting[0];
        if (root.isSharedTeamRoot && picked.capabilities?.canAddChildren === false) {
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
        { requireWriteAccess: root.isSharedTeamRoot }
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
        requireWriteAccess: root.isSharedTeamRoot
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
      rootFolderId: root.id,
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
  if (permissionOptions?.requireSharedTeamRoot && !sharedRootFolderId?.trim()) {
    throw new Error(
      'SHARED_DRIVE_NOT_CONFIGURED: 管理員尚未啟用團隊共用「📁 採購管理總目錄」綁定，為避免檔案落入個人雲端硬碟，系統已攔截本次建立動作。請通知管理員於「權限管理」點擊「一鍵啟用／同步全體成員共用 Drive 寫入權限」後再試。'
    );
  }

  let caseFolderId = existingCaseFolderId;
  let caseFolderUrl = '';

  if (caseFolderId) {
    const checkRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(caseFolderId)}?fields=id,webViewLink,trashed,parents&supportsAllDrives=true`,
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
        if (trimmedShared) {
          const parents: string[] = Array.isArray(f.parents) ? f.parents : [];
          if (!parents.includes(trimmedShared)) {
            if (parents[0]) {
              const parentRes = await fetch(
                `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(parents[0])}?fields=parents&supportsAllDrives=true`,
                { headers: { Authorization: `Bearer ${accessToken}` } }
              );
              if (parentRes.ok) {
                const parentData = await parentRes.json();
                const grandParents: string[] = Array.isArray(parentData.parents)
                  ? parentData.parents
                  : [];
                belongsToSharedRoot = grandParents.includes(trimmedShared);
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

export type DriveListedFile = DriveFileInfo & { mimeType?: string; modifiedTime?: string };

/**
 * 列出案件主資料夾內所有子資料夾（不主動建立）。
 */
async function listCaseChildFolders(
  caseFolderId: string,
  accessToken: string
): Promise<Array<{ id: string; name: string; webViewLink: string }>> {
  const q = `mimeType = 'application/vnd.google-apps.folder' and '${caseFolderId}' in parents and trashed = false`;
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink)`,
    {
      headers: { Authorization: `Bearer ${accessToken}` }
    }
  );
  if (!res.ok) return [];
  const data = await res.json();
  return (data.files || []).map((f: any) => ({
    id: f.id,
    name: f.name,
    webViewLink: f.webViewLink || `https://drive.google.com/drive/folders/${f.id}`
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
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(filesQuery)}&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,mimeType,webViewLink,modifiedTime)&orderBy=modifiedTime desc`,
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
    webViewLink: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`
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

  const trimmedNo = caseNumber.trim();
  if (trimmedNo) {
    if (
      clean === trimmedNo ||
      clean.startsWith(`${trimmedNo}_`) ||
      clean.startsWith(`${trimmedNo}-`) ||
      clean.startsWith(`${trimmedNo} `) ||
      clean.includes(`[${trimmedNo}]`)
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
  sharedRootFolderId?: string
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

  // 2. 尋找「📁 採購管理總目錄」或「採購管理總目錄」（優先團隊共用總目錄，其次全 Drive）
  const candidateRoots: Array<{ id: string; name: string }> = [];
  if (sharedRootFolderId?.trim()) {
    candidateRoots.push({ id: sharedRootFolderId.trim(), name: '📁 採購管理總目錄' });
  }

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

  for (const rootFolder of candidateRoots) {
    const rootChildren = await listCaseChildFolders(rootFolder.id, accessToken);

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

    // 2b. 案件資料夾位於年度子資料夾內（例如 2026年度採購案 / 116年度採購案）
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

  // 3. 全雲端硬碟備援搜尋（處理使用者手動建立於其他路徑、或僅以案名命名之案件資料夾）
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
  childFolders: Array<{ id: string; name: string; webViewLink: string }>;
  allFolderFiles: Array<{ folder: { id: string; name: string; webViewLink: string }; files: DriveListedFile[] }>;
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
  sharedRootFolderId?: string
): Promise<SingleNodeDriveVerifyResult> {
  const caseFolder = await findProcurementCaseFolder(
    caseInfo.caseNumber,
    accessToken,
    caseInfo.driveRootFolderId,
    caseInfo.caseName,
    sharedRootFolderId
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
  sharedRootFolderId?: string
): Promise<AllNodesDriveVerifyResult> {
  const caseFolder = await findProcurementCaseFolder(
    caseInfo.caseNumber,
    accessToken,
    caseInfo.driveRootFolderId,
    caseInfo.caseName,
    sharedRootFolderId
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
  sharedRootFolderId?: string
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

  // 2. 透過泛用案件搜尋機制尋找對應資料夾（含年度目錄、總目錄直屬與案名比對）
  const located = await findProcurementCaseFolder(
    caseInfo.caseNumber,
    accessToken,
    undefined,
    caseInfo.caseName,
    sharedRootFolderId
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

export function isSystemOrYearFolderName(rawName: string): boolean {
  const clean = String(rawName || '').replace(/^📁\s*/, '').trim();
  if (!clean) return true;
  return (
    clean === '採購管理總目錄' ||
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

interface SheetMasterRecoveryRow {
  fiscalYear?: number;
  budgetCode?: string;
  caseNumber: string;
  caseName: string;
  category?: ProcurementCategory;
  budgetAmount?: number;
  awardAmount?: number;
  contractorName?: string;
  contractorContact?: string;
  driveRootFolderUrl?: string;
  tenderMethod?: string;
  awardMethod?: string;
}

function parseNumericCell(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const cleaned = String(raw ?? '')
    .replace(/[,$\sNT元]/gi, '')
    .trim();
  if (!cleaned) return undefined;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : undefined;
}

function extractFolderIdFromUrl(url?: string): string | undefined {
  if (!url) return undefined;
  const m = String(url).match(/\/folders\/([a-zA-Z0-9_-]+)/);
  return m ? m[1] : undefined;
}

async function tryReadLatestMasterSheet(
  accessToken: string,
  sharedRootFolderId?: string
): Promise<{
  spreadsheetId?: string;
  spreadsheetUrl?: string;
  rowsByCaseNumber: Map<string, SheetMasterRecoveryRow>;
}> {
  const rowsByCaseNumber = new Map<string, SheetMasterRecoveryRow>();
  try {
    let sheetFile: { id?: string; name?: string; webViewLink?: string } | undefined;
    if (sharedRootFolderId?.trim()) {
      const rootChildren = await listChildFolders(sharedRootFolderId.trim(), accessToken).catch(
        () => []
      );
      const dbFolder = rootChildren.find((f) => isSystemDatabaseFolderName(f.name));
      if (dbFolder) {
        const qDb = `mimeType = 'application/vnd.google-apps.spreadsheet' and '${dbFolder.id}' in parents and name contains '採購預算核銷總控庫' and trashed = false`;
        const dbRes = await fetch(
          `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(qDb)}&orderBy=modifiedTime desc&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink)`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (dbRes.ok) {
          const dbData = await dbRes.json();
          sheetFile = dbData.files?.[0];
        }
      }
      if (!sheetFile?.id) {
        const qShared = `mimeType = 'application/vnd.google-apps.spreadsheet' and '${sharedRootFolderId.trim()}' in parents and name contains '採購預算核銷總控庫' and trashed = false`;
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
    if (!sheetFile?.id) {
      const q = `mimeType = 'application/vnd.google-apps.spreadsheet' and name contains '採購預算核銷總控庫' and trashed = false`;
      const searchRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=modifiedTime desc&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink)`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (!searchRes.ok) return { rowsByCaseNumber };
      const searchData = await searchRes.json();
      sheetFile = searchData.files?.[0];
    }
    if (!sheetFile?.id) return { rowsByCaseNumber };

    const spreadsheetId: string = sheetFile.id;
    const spreadsheetUrl: string =
      sheetFile.webViewLink || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

    const valuesRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/Case_Master!A2:T200`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!valuesRes.ok) return { spreadsheetId, spreadsheetUrl, rowsByCaseNumber };
    const valuesData = await valuesRes.json();
    const rows: any[][] = valuesData.values || [];

    for (const row of rows) {
      const caseNumber = String(row?.[2] || '').trim();
      const caseName = String(row?.[3] || '').trim();
      const stageCol = String(row?.[12] || '').trim();
      if (!caseNumber || stageCol.startsWith('已刪除')) continue;

      const rawCat = String(row?.[4] || '').trim();
      const category: ProcurementCategory =
        rawCat === '財物' || rawCat === '工程' ? rawCat : '勞務';
      const methodRaw = String(row?.[17] || '').trim();
      const [tenderPart, awardPart] = methodRaw.split('/').map((s) => s.trim());

      rowsByCaseNumber.set(caseNumber, {
        fiscalYear: parseNumericCell(row?.[0]),
        budgetCode: String(row?.[1] || '').trim() || undefined,
        caseNumber,
        caseName: caseName || caseNumber,
        category,
        budgetAmount: parseNumericCell(row?.[5]),
        awardAmount: parseNumericCell(row?.[6]),
        contractorName:
          String(row?.[9] || '').trim() && String(row?.[9] || '').trim() !== '未確定'
            ? String(row[9]).trim()
            : undefined,
        contractorContact: String(row?.[10] || '').trim() || undefined,
        driveRootFolderUrl: String(row?.[11] || '').trim() || undefined,
        tenderMethod: tenderPart || undefined,
        awardMethod: awardPart || undefined
      });
    }

    return { spreadsheetId, spreadsheetUrl, rowsByCaseNumber };
  } catch {
    return { rowsByCaseNumber };
  }
}

export interface DriveRecoveryResult {
  recoveredCases: ProcurementCase[];
  matchedExistingCount: number;
  scannedFoldersCount: number;
  verifiedFilesCount: number;
  sheetFound: boolean;
  spreadsheetUrl?: string;
}

/**
 * 掃描使用者 Google Drive「📁 採購管理總目錄」（含各年度採購案子資料夾）及既有總控試算表，
 * 自動救回僅存在於雲端硬碟資料夾、但尚未寫入目前工作區／Firestore 的採購案件（支援指定單一年度或全部年度跨年查核）。
 */
export async function recoverCasesFromDrive(
  accessToken: string,
  existingCases: ProcurementCase[],
  existingBudgets: BudgetItem[] = [],
  sharedRootFolderId?: string,
  options?: { requireSharedTeamRoot?: boolean; targetFiscalYear?: number }
): Promise<DriveRecoveryResult> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  if (options?.requireSharedTeamRoot && !sharedRootFolderId?.trim()) {
    throw new Error(
      'SHARED_DRIVE_NOT_CONFIGURED: 管理員尚未啟用團隊共用「📁 採購管理總目錄」綁定，請管理員先於「權限管理」啟用共用目錄後再從共用資料夾還原。'
    );
  }

  // 1. 先嘗試讀取最新總控 Google Sheet（若存在可補齊金額、預算代碼、廠商等欄位）
  const sheetInfo = await tryReadLatestMasterSheet(accessToken, sharedRootFolderId);

  // 2. 尋找「📁 採購管理總目錄」並掃描底下所有案件資料夾（優先團隊共用總目錄）
  const rootFolders: Array<{ id: string; name: string }> = [];
  if (sharedRootFolderId?.trim()) {
    const resolvedShared = await resolveProcurementRootFolder(accessToken, sharedRootFolderId, options);
    rootFolders.push({ id: resolvedShared.id, name: '📁 採購管理總目錄' });
  } else {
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
    { id: string; name: string; webViewLink: string; parentName?: string }
  >();

  for (const rootFolder of rootFolders) {
    const level1 = await listCaseChildFolders(rootFolder.id, accessToken);
    const yearFolders: Array<{ id: string; name: string }> = [];

    for (const f of level1) {
      if (isSystemOrYearFolderName(f.name)) {
        yearFolders.push(f);
      } else if (!discoveredFolders.has(f.id)) {
        discoveredFolders.set(f.id, { ...f, parentName: rootFolder.name });
      }
    }

    const nestedLists = await Promise.all(
      yearFolders.map(async (yf) => ({
        yearName: yf.name,
        children: await listCaseChildFolders(yf.id, accessToken)
      }))
    );

    for (const group of nestedLists) {
      for (const cf of group.children) {
        if (!isSystemOrYearFolderName(cf.name) && !discoveredFolders.has(cf.id)) {
          discoveredFolders.set(cf.id, { ...cf, parentName: group.yearName });
        }
      }
    }
  }

  const existingFolderIds = new Set(
    existingCases.map((c) => c.driveRootFolderId).filter((id): id is string => Boolean(id))
  );
  const existingCaseNumbers = new Set(
    existingCases.map((c) => c.caseNumber.trim()).filter(Boolean)
  );

  const recoveredCases: ProcurementCase[] = [];
  let matchedExistingCount = 0;
  let verifiedFilesCount = 0;
  const seenRecoveredNumbers = new Set<string>();
  const nowIso = new Date().toISOString();
  const todayStr = formatDate(new Date());

  // 3. 逐一重建尚未在目前工作區中的 Drive 案件資料夾
  for (const folder of discoveredFolders.values()) {
    const parsed = parseCaseFolderTitle(folder.name, folder.parentName);
    const sheetMeta = sheetInfo.rowsByCaseNumber.get(parsed.caseNumber);
    const resolvedFiscalYear = sheetMeta?.fiscalYear || parsed.fiscalYear;
    if (
      typeof options?.targetFiscalYear === 'number' &&
      resolvedFiscalYear !== options.targetFiscalYear
    ) {
      continue;
    }

    const finalCaseNumber = sheetMeta?.caseNumber || parsed.caseNumber;
    const finalCaseName =
      sheetMeta?.caseName && sheetMeta.caseName.length >= parsed.caseName.length
        ? sheetMeta.caseName
        : parsed.caseName;

    if (
      existingFolderIds.has(folder.id) ||
      existingCaseNumbers.has(finalCaseNumber) ||
      seenRecoveredNumbers.has(finalCaseNumber)
    ) {
      matchedExistingCount += 1;
      continue;
    }

    seenRecoveredNumbers.add(finalCaseNumber);

    // 檢查 01~05 子資料夾內既有的上傳檔案，自動還原已完成節點
    const { childFolders, allFolderFiles, rootFiles } = await loadCaseDriveBuckets(
      folder.id,
      accessToken
    );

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

    const linkedBudget = sheetMeta?.budgetCode
      ? existingBudgets.find((b) => b.budgetCode === sheetMeta.budgetCode)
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

    recoveredCases.push(reconstructed);
  }

  // 4. 若總控 Google Sheet 中尚有未建立 Drive 資料夾之案件，也一併補回
  for (const sheetMeta of sheetInfo.rowsByCaseNumber.values()) {
    const resolvedSheetYear =
      sheetMeta.fiscalYear || extractFiscalYearFromCaseNumber(sheetMeta.caseNumber, 116);
    if (
      typeof options?.targetFiscalYear === 'number' &&
      resolvedSheetYear !== options.targetFiscalYear
    ) {
      continue;
    }
    if (
      existingCaseNumbers.has(sheetMeta.caseNumber) ||
      seenRecoveredNumbers.has(sheetMeta.caseNumber)
    ) {
      continue;
    }
    seenRecoveredNumbers.add(sheetMeta.caseNumber);
    const linkedBudget = sheetMeta.budgetCode
      ? existingBudgets.find((b) => b.budgetCode === sheetMeta.budgetCode)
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

    const reconstructed = recalculateCase({
      id: `case-${cleanDocSuffix}-${sheetSuffix}`.slice(0, 128),
      caseNumber: sheetMeta.caseNumber,
      caseName: sheetMeta.caseName,
      category: sheetMeta.category || '勞務',
      fiscalYear: resolvedSheetYear,
      budgetItemId: linkedBudget?.id,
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
      currentStageId: 'stage_1_prep',
      currentStageName: '1. 準備/需求階段',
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
    matchedExistingCount,
    scannedFoldersCount: discoveredFolders.size,
    verifiedFilesCount,
    sheetFound: sheetInfo.rowsByCaseNumber.size > 0,
    spreadsheetUrl: sheetInfo.spreadsheetUrl
  };
}

export interface ConsolidateDriveYearFoldersResult {
  rootFolderId: string;
  systemDatabaseFolder: { folderName: string; folderId: string; folderUrl: string };
  canonicalYearFolders: Array<{ fiscalYear: number; folderName: string; folderId: string; folderUrl: string }>;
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
  const updatedCaseFoldersMap = new Map<string, { caseId: string; folderId: string; folderUrl: string }>();

  for (const item of caseAssignments) {
    const canonical = canonicalByYear.get(item.fiscalYear);
    if (!canonical) continue;

    if (item.folder.currentParentId !== canonical.id) {
      const patchRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(item.folder.id)}?addParents=${encodeURIComponent(canonical.id)}&removeParents=${encodeURIComponent(item.folder.currentParentId)}&supportsAllDrives=true&fields=id,name,webViewLink,parents`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${accessToken}` }
        }
      );
      if (!patchRes.ok) {
        const err = await patchRes.json().catch(() => ({}));
        throw buildDriveApiError(
          patchRes.status,
          `搬移採購案資料夾「${item.folder.name}」至「${canonical.name}」失敗`,
          err.error?.message || patchRes.statusText
        );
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
    const patchRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?addParents=${encodeURIComponent(toParentId)}&removeParents=${encodeURIComponent(fromParentId)}&supportsAllDrives=true&fields=id,parents`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${accessToken}` }
      }
    );
    return patchRes.ok;
  };

  const trashDriveFolderIfEmpty = async (folderId: string, folderName: string): Promise<boolean> => {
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
      const rawKey = (matchedCase?.caseNumber || parsed.caseNumber || cf.name.replace(/^📁\s*/, ''))
        .trim()
        .toLowerCase();
      if (!rawKey) continue;
      const key = `${year}::${rawKey}`;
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

      if (keeper.matchedCase) {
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

  // 安全清理：所有非正本年度資料夾（含舊版/重複「📁 2026年度採購案」）在確認內容已全數清空後移至垃圾桶
  const canonicalIds = new Set(Array.from(canonicalByYear.values()).map((c) => c.id));

  for (const yf of allYearFolders) {
    if (canonicalIds.has(yf.id)) continue;
    await trashDriveFolderIfEmpty(yf.id, yf.name);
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
    movedCases,
    movedSystemFiles,
    deduplicatedCaseFolders,
    trashedEmptyFolders,
    updatedCaseFolders: Array.from(updatedCaseFoldersMap.values())
  };
}



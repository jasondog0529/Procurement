/**
 * @file src/components/PermissionManagementModal.tsx
 * @description 團隊成員授權與 RBAC 角色細部權限管理中心。
 * 提供系統管理員新增承辦人員（依 Google Email）、切換四大預設角色（管理員／承辦人／經費核銷／唯讀）、
 * 微調個別成員之 7 項細部權限開關，並附完整角色功能矩陣總覽。
 */
import React, { useState } from 'react';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  cloneRolePermissions,
  normalizeEmail,
  PERMISSION_FIELD_META,
  ROLE_PRESET_MAP,
  RolePermissions,
  TeamRole,
  WorkspaceAccessState,
  WorkspaceMember
} from '../services/permissions';
import { TeamWorkspaceDriveConfig } from '../services/firestoreSync';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ExternalLink,
  FolderSync,
  Loader2,
  Lock,
  Shield,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  X
} from 'lucide-react';

interface PermissionManagementModalProps {
  isOpen: boolean;
  onClose: () => void;
  access: WorkspaceAccessState;
  members: WorkspaceMember[];
  sharedDriveConfig?: TeamWorkspaceDriveConfig | null;
  hasGoogleToken?: boolean;
  isSyncingSharedDrive?: boolean;
  isConsolidatingDriveFolders?: boolean;
  onSetupSharedTeamDrive?: (customFolderUrlOrId?: string) => Promise<void>;
  onConsolidateDriveFolders?: () => Promise<void>;
  onOpenUnifiedSyncCenter?: () => void;
  onSyncMemberDrive?: (member: WorkspaceMember) => Promise<void>;
  onSaveMember: (input: {
    email: string;
    displayName: string;
    title?: string;
    role: TeamRole;
    status?: 'active' | 'disabled';
    permissions?: RolePermissions;
  }) => Promise<void>;
  onRemoveMember: (memberId: string) => Promise<void>;
  onGoogleSignIn?: () => void;
  /** 上次封存備份時間（ISO），null 表示從未備份 */
  lastArchiveBackupAt?: string | null;
  isArchivingSharedDrive?: boolean;
  archiveProgressText?: string;
  onArchiveSharedDrive?: () => Promise<void>;
  /** 共用名單與系統成員差異（開頁時查一次），null 表示未查或無差異 */
  sharingDiff?: { missingInDrive: string[]; extraInDrive: string[] } | null;
}

const ROLE_ORDER: TeamRole[] = ['admin', 'handler', 'accountant', 'viewer'];

export const PermissionManagementModal: React.FC<PermissionManagementModalProps> = ({
  isOpen,
  onClose,
  access,
  members,
  sharedDriveConfig = null,
  hasGoogleToken = false,
  isSyncingSharedDrive = false,
  isConsolidatingDriveFolders = false,
  onSetupSharedTeamDrive,
  onConsolidateDriveFolders,
  onOpenUnifiedSyncCenter,
  onSyncMemberDrive,
  onSaveMember,
  onRemoveMember,
  onGoogleSignIn,
  lastArchiveBackupAt = null,
  isArchivingSharedDrive = false,
  archiveProgressText = '',
  onArchiveSharedDrive,
  sharingDiff = null
}) => {
  const [activeTab, setActiveTab] = useState<'members' | 'matrix'>(
    access.permissions.canManagePermissions ? 'members' : 'matrix'
  );
  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [newTitle, setNewTitle] = useState('採購承辦人');
  const [newRole, setNewRole] = useState<TeamRole>('handler');
  const [customRootInput, setCustomRootInput] = useState('');
  const [savingId, setSavingId] = useState<string | null>(null);
  const [formError, setFormError] = useState('');

  if (!isOpen) return null;

  const isAdmin = access.permissions.canManagePermissions && access.status === 'authorized';
  const currentPreset = ROLE_PRESET_MAP[access.role];

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    const email = normalizeEmail(newEmail);
    if (!email || !email.includes('@') || !email.includes('.')) {
      setFormError('請輸入正確的 Google 帳號電子郵件（例如 colleague@gmail.com）。');
      return;
    }

    setSavingId('__new__');
    try {
      await onSaveMember({
        email,
        displayName: newName.trim() || email.split('@')[0],
        title: newTitle.trim() || undefined,
        role: newRole,
        status: 'active',
        permissions: cloneRolePermissions(newRole)
      });
      setNewEmail('');
      setNewName('');
      setNewTitle('採購承辦人');
      setNewRole('handler');
    } catch (err: any) {
      setFormError(err?.message || '新增成員授權失敗，請稍後再試。');
    } finally {
      setSavingId(null);
    }
  };

  const handleChangeMemberRole = async (member: WorkspaceMember, nextRole: TeamRole) => {
    setSavingId(member.id);
    try {
      await onSaveMember({
        email: member.email,
        displayName: member.displayName,
        title: member.title,
        role: nextRole,
        status: member.status,
        permissions: cloneRolePermissions(nextRole)
      });
    } finally {
      setSavingId(null);
    }
  };

  const handleToggleMemberPermission = async (
    member: WorkspaceMember,
    permKey: keyof RolePermissions
  ) => {
    setSavingId(member.id);
    try {
      const nextPerms: RolePermissions = {
        ...member.permissions,
        [permKey]: !member.permissions[permKey]
      };
      // 若開啟「協作編輯全股案件」，同步開啟「編輯本人承辦案件」
      if (permKey === 'canEditAllCases' && nextPerms.canEditAllCases) {
        nextPerms.canEditOwnCases = true;
      }
      await onSaveMember({
        email: member.email,
        displayName: member.displayName,
        title: member.title,
        role: member.role,
        status: member.status,
        permissions: nextPerms
      });
    } finally {
      setSavingId(null);
    }
  };

  const handleToggleStatus = async (member: WorkspaceMember) => {
    setSavingId(member.id);
    try {
      await onSaveMember({
        email: member.email,
        displayName: member.displayName,
        title: member.title,
        role: member.role,
        status: member.status === 'active' ? 'disabled' : 'active',
        permissions: member.permissions
      });
    } finally {
      setSavingId(null);
    }
  };

  const handleSyncSingleDrive = async (member: WorkspaceMember) => {
    if (!onSyncMemberDrive) return;
    setSavingId(member.id);
    try {
      await onSyncMemberDrive(member);
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="bg-white rounded-2xl sm:rounded-3xl max-w-5xl w-full shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="p-4 sm:p-5 bg-linear-to-r from-slate-900 via-indigo-950 to-slate-900 text-white flex items-start sm:items-center justify-between gap-3 shrink-0">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div className="p-2.5 rounded-xl bg-white/10 shrink-0">
              <ShieldCheck className="w-5 h-5 text-indigo-300" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-bold text-base text-white">團隊成員與角色權限管理中心</h3>
                <span
                  className={`px-2 py-0.5 rounded-md text-[11px] font-bold border ${
                    access.status === 'local'
                      ? 'bg-slate-100 text-slate-700 border-slate-300'
                      : currentPreset.badgeClass
                  }`}
                >
                  {access.status === 'local'
                    ? '目前身分：本機預覽（尚未登入）'
                    : `目前身分：${currentPreset.label}`}
                </span>
              </div>
              <p className="text-xs text-indigo-200 mt-0.5">
                依「管理員 ‧ 採購承辦人 ‧ 經費核銷 ‧ 唯讀」分級控管，雲端資料庫與畫面操作同步強制驗證
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 hover:bg-white/10 rounded-xl text-white/80 hover:text-white transition-colors shrink-0"
            aria-label="關閉視窗"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Sub-tab bar */}
        <div className="px-4 sm:px-6 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
          <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-xl">
            <button
              type="button"
              onClick={() => setActiveTab('members')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold transition-colors ${
                activeTab === 'members'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>承辦人員授權與細部權限 ({members.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('matrix')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold transition-colors ${
                activeTab === 'matrix'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Shield className="w-3.5 h-3.5" />
              <span>預設權限分配說明表</span>
            </button>
          </div>

          <div className="text-[11px] text-slate-500">
            主管理員：<span className="font-mono font-bold text-slate-700">{BOOTSTRAP_ADMIN_EMAIL}</span>
          </div>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-5 flex-1 text-xs text-slate-800">
          {activeTab === 'members' ? (
            <>
              {!isAdmin ? (
                <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 flex flex-wrap items-center justify-between gap-3">
                  <div className="font-bold flex items-center gap-1.5 min-w-0 flex-1">
                    <Lock className="w-4 h-4 text-amber-700 shrink-0" />
                    <span>
                      {access.status === 'local'
                        ? '目前為「本機預覽模式（尚未登入 Google）」，請先登入 Google 帳號以自動同步電信股雲端資料庫並套用您的角色權限。'
                        : '僅系統管理員（股長）可新增或調整其他同仁權限；您可切換至上方「預設權限分配說明表」檢視各角色權限。'}
                    </span>
                  </div>
                  {access.status === 'local' && onGoogleSignIn && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onGoogleSignIn();
                      }}
                      className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs whitespace-nowrap shrink-0"
                    >
                      立即登入 Google 同步資料庫
                    </button>
                  )}
                </div>
              ) : (
                <>
                  {/* Centralized Team Shared Google Drive Root Setup */}
                  {onSetupSharedTeamDrive && (
                    <div
                      className={`p-4 rounded-2xl border space-y-2.5 ${
                        sharedDriveConfig?.sharedDriveRootFolderId
                          ? 'bg-emerald-50/70 border-emerald-200'
                          : 'bg-indigo-50/70 border-indigo-200'
                      }`}
                    >
                      <div className="flex flex-col gap-3">
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
                              <FolderSync className="w-4 h-4 text-indigo-600 shrink-0" />
                              <span>全體成員檔案統一集中至管理員 Google Drive</span>
                            </span>
                            {sharedDriveConfig?.sharedDriveRootFolderId ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                <CheckCircle2 className="w-3 h-3" />
                                已啟用團隊集中儲存（ID：{sharedDriveConfig.sharedDriveRootFolderId.slice(0, 8)}…）
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                                <AlertCircle className="w-3 h-3" />
                                尚未啟用集中儲存（將自動攔截非管理員私建）
                              </span>
                            )}
                            {hasGoogleToken ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-sky-100 text-sky-800 border border-sky-200">
                                Drive 授權已連線
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                                Drive 憑證尚未重新授權（新增成員時需授權後才派發硬碟權限）
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-700 leading-relaxed">
                            {sharedDriveConfig?.sharedDriveRootFolderId ? (
                              <>
                                目前全體同仁建立的「採購資料夾、Google Docs 公文、Forms 表單、Sheet 總控表」皆直接寫入管理員（
                                <strong className="font-mono">{sharedDriveConfig.sharedDriveOwnerEmail}</strong>
                                ）雲端硬碟內的共用總目錄（總控試算表與雲端同步 JSON 集中收納於 <strong>「📁 00_系統資料庫與歷程」</strong>）。點擊右側按鈕可將<strong>「📁 採購管理總目錄」、「📁 00_系統資料庫與歷程」、所有「年度採購案（如 116年度採購案、115年度採購案）」子資料夾與既有案件目錄</strong> 一併同步寫入權限給全體有效成員。
                              </>
                            ) : (
                              <>
                                點擊右側按鈕後，系統會鎖定管理員（
                                <strong className="font-mono">{BOOTSTRAP_ADMIN_EMAIL}</strong>
                                ）的「📁 採購管理總目錄」，並將編輯寫入權限同步套用至總目錄、「📁 00_系統資料庫與歷程」、所有年度子資料夾（如 116年度採購案）與總控 Google Sheet，之後所有人建檔皆直接集中存放於您的 Google 硬碟（未綁定前系統已強制阻擋新承辦人寫入個人私有硬碟）。
                              </>
                            )}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {!hasGoogleToken && onGoogleSignIn && (
                            <button
                              type="button"
                              onClick={onGoogleSignIn}
                              className="inline-flex items-center gap-1 px-3 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-bold text-xs transition-colors"
                            >
                              <span>重新授權 Google Drive</span>
                            </button>
                          )}
                          {sharedDriveConfig?.sharedDriveRootFolderUrl && (
                            <a
                              href={sharedDriveConfig.sharedDriveRootFolderUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-3 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 rounded-xl font-bold text-xs transition-colors"
                            >
                              <span>開啟共用總目錄</span>
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          )}
                          <button
                            type="button"
                            disabled={isSyncingSharedDrive || isConsolidatingDriveFolders}
                            onClick={() => void onSetupSharedTeamDrive(customRootInput.trim() || undefined)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs transition-colors disabled:opacity-50"
                          >
                            {isSyncingSharedDrive ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <FolderSync className="w-3.5 h-3.5" />
                            )}
                            <span>
                              {isSyncingSharedDrive
                                ? '正在授權共用 Google Drive...'
                                : '一鍵啟用／同步全體成員共用 Drive 寫入權限'}
                            </span>
                          </button>
                          {onConsolidateDriveFolders && (
                            <button
                              type="button"
                              disabled={isConsolidatingDriveFolders || isSyncingSharedDrive}
                              onClick={() => void onConsolidateDriveFolders()}
                              title="建立「📁 00_系統資料庫與歷程」收納散落的總控試算表與同步檔，並將散落在上一層或重複/舊版 2026 資料夾內的案件自動依案號年度整併至同一層「📁 116年度採購案 / 115年度採購案」"
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-bold text-xs transition-colors disabled:opacity-50"
                            >
                              {isConsolidatingDriveFolders ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <FolderSync className="w-3.5 h-3.5" />
                              )}
                              <span>
                                {isConsolidatingDriveFolders ? '整併目錄中...' : '整理／整併各年度 Drive 資料夾'}
                              </span>
                            </button>
                          )}
                          {onOpenUnifiedSyncCenter && (
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenUnifiedSyncCenter();
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold text-xs transition-colors"
                            >
                              <span>前往雲端 &amp; Drive 整合同步中心</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Optional Manual Root Folder URL / ID Binding */}
                      <div className="pt-2 border-t border-slate-200/70 flex flex-col sm:flex-row sm:items-center gap-2 text-[11px]">
                        <label className="font-semibold text-slate-700 whitespace-nowrap shrink-0">
                          指定既有總目錄網址或 ID（選填）：
                        </label>
                        <input
                          type="text"
                          value={customRootInput}
                          onChange={(e) => setCustomRootInput(e.target.value)}
                          placeholder="若要鎖定現有「採購管理總目錄」，請貼上 Drive 資料夾網址或 ID 後按上方同步"
                          className="flex-1 min-w-0 px-3 py-1.5 bg-white border border-slate-300 rounded-xl font-mono text-[11px] text-slate-800"
                        />
                      </div>
                    </div>
                  )}

                  {/* 封存備份與共用名單警示 */}
                  {onArchiveSharedDrive && (
                    <div className="p-4 rounded-2xl border border-slate-200 bg-slate-50/70 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-bold text-slate-900 text-sm">
                          共用目錄封存備份
                        </div>
                        <button
                          type="button"
                          disabled={isArchivingSharedDrive || !hasGoogleToken || !sharedDriveConfig?.sharedDriveRootFolderId}
                          onClick={() => void onArchiveSharedDrive()}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs transition-colors disabled:opacity-50"
                        >
                          {isArchivingSharedDrive ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <FolderSync className="w-3.5 h-3.5" />
                          )}
                          <span>{isArchivingSharedDrive ? '封存備份中...' : '封存備份共用目錄'}</span>
                        </button>
                      </div>
                      <p className="text-[11px] text-slate-600 leading-relaxed">
                        將共用總目錄整棵樹複製到您 My Drive 的「📁 採購管理封存／當月」，
                        複製品擁有者為管理人，承辦離職或誤刪可救回。執行前會先掃描並告知檔案數與預估 API 呼叫量，確認後才複製。
                      </p>
                      <div className="text-[11px] text-slate-600">
                        上次備份：
                        {lastArchiveBackupAt
                          ? new Date(lastArchiveBackupAt).toLocaleString('zh-TW')
                          : '尚無紀錄'}
                      </div>
                      {(!lastArchiveBackupAt ||
                        Date.now() - new Date(lastArchiveBackupAt).getTime() > 30 * 24 * 3600 * 1000) && (
                        <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-bold flex items-center gap-1.5">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {lastArchiveBackupAt
                              ? '距上次封存備份已超過 30 天，建議執行每月備份。'
                              : '尚未執行過封存備份，建議先備份一次。'}
                          </span>
                        </div>
                      )}
                      {isArchivingSharedDrive && archiveProgressText && (
                        <div className="text-[11px] font-mono text-slate-600 truncate">
                          {archiveProgressText}
                        </div>
                      )}
                      {sharingDiff &&
                        (sharingDiff.missingInDrive.length > 0 ||
                          sharingDiff.extraInDrive.length > 0) && (
                          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-[11px] space-y-1">
                            <div className="font-bold flex items-center gap-1.5">
                              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                              <span>共用名單與系統成員不一致</span>
                            </div>
                            {sharingDiff.missingInDrive.length > 0 && (
                              <div>
                                系統有成員但共用目錄沒有權限（可能被移除共用或尚未派發）：
                                <span className="font-mono">{sharingDiff.missingInDrive.join('、')}</span>
                              </div>
                            )}
                            {sharingDiff.extraInDrive.length > 0 && (
                              <div>
                                共用目錄有權限但不在系統名單：
                                <span className="font-mono">{sharingDiff.extraInDrive.join('、')}</span>
                              </div>
                            )}
                            <div>可按上方「一鍵啟用／同步」重新派發，或確認是否為離職/異動。</div>
                          </div>
                        )}
                    </div>
                  )}

                  {/* Add member form */}
                  <form
                    onSubmit={handleAddMember}
                    className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <div className="font-bold text-slate-900 flex items-center gap-1.5 text-sm">
                        <UserPlus className="w-4 h-4 text-indigo-600" />
                        <span>新增授權承辦人員 / 團隊成員</span>
                      </div>
                      <span className="text-[11px] text-slate-500">
                        同仁以該 Google 帳號登入後，立即自動同步股內案件並啟用對應權限
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                      <div className="sm:col-span-4">
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Google 帳號 Email *
                        </label>
                        <input
                          type="email"
                          required
                          value={newEmail}
                          onChange={(e) => setNewEmail(e.target.value)}
                          placeholder="例如：staff01@gmail.com"
                          className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono text-xs"
                        />
                      </div>

                      <div className="sm:col-span-3">
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          姓名 / 稱呼
                        </label>
                        <input
                          type="text"
                          value={newName}
                          onChange={(e) => setNewName(e.target.value)}
                          placeholder="例如：林承辦"
                          className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          職稱備註
                        </label>
                        <input
                          type="text"
                          value={newTitle}
                          onChange={(e) => setNewTitle(e.target.value)}
                          placeholder="電信股承辦人"
                          className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs"
                        />
                      </div>

                      <div className="sm:col-span-3">
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          預設角色權限
                        </label>
                        <select
                          value={newRole}
                          onChange={(e) => setNewRole(e.target.value as TeamRole)}
                          className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-bold text-slate-900"
                        >
                          {ROLE_ORDER.map((r) => (
                            <option key={r} value={r}>
                              {ROLE_PRESET_MAP[r].label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {formError && (
                      <div className="text-rose-700 font-semibold text-[11px]">{formError}</div>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <p className="text-[11px] text-slate-500">
                        {ROLE_PRESET_MAP[newRole].description}
                      </p>
                      <button
                        type="submit"
                        disabled={savingId === '__new__'}
                        className="inline-flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold whitespace-nowrap shrink-0 disabled:opacity-50"
                      >
                        {savingId === '__new__' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <UserCheck className="w-3.5 h-3.5" />
                        )}
                        <span>授權加入團隊</span>
                      </button>
                    </div>
                  </form>

                  {/* Member list */}
                  <div className="space-y-3">
                    {members.map((member) => {
                      const isPrimaryAdmin =
                        normalizeEmail(member.email) === BOOTSTRAP_ADMIN_EMAIL;
                      const isBusy = savingId === member.id;
                      const preset = ROLE_PRESET_MAP[member.role];

                      return (
                        <div
                          key={member.id}
                          className={`p-4 rounded-2xl border transition-all ${
                            member.status === 'disabled'
                              ? 'bg-slate-50 border-slate-200 opacity-65'
                              : 'bg-white border-slate-200 shadow-2xs'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
                            <div className="flex items-center gap-3 min-w-0">
                              <div className="w-9 h-9 rounded-full bg-indigo-100 text-indigo-800 flex items-center justify-center font-bold text-sm shrink-0">
                                {(member.displayName || member.email)[0]?.toUpperCase() || 'U'}
                              </div>
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-bold text-slate-900 text-sm">
                                    {member.displayName}
                                  </span>
                                  {member.title && (
                                    <span className="text-[11px] text-slate-500">
                                      ({member.title})
                                    </span>
                                  )}
                                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${preset.badgeClass}`}>
                                    {preset.label}
                                  </span>
                                  {isPrimaryAdmin && (
                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-900 text-white">
                                      主管理員 (受保護)
                                    </span>
                                  )}
                                  {member.status === 'disabled' && (
                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-700">
                                      已停用
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] font-mono text-slate-500 mt-0.5 truncate">
                                  {member.email}
                                </div>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              {isBusy && <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />}
                              <select
                                value={member.role}
                                disabled={isPrimaryAdmin || isBusy}
                                onChange={(e) =>
                                  handleChangeMemberRole(member, e.target.value as TeamRole)
                                }
                                className="px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-800 text-xs disabled:opacity-60"
                                title="切換角色預設權限"
                              >
                                {ROLE_ORDER.map((r) => (
                                  <option key={r} value={r}>
                                    {ROLE_PRESET_MAP[r].label}
                                  </option>
                                ))}
                              </select>

                              {!isPrimaryAdmin && (
                                <>
                                  {onSyncMemberDrive && member.status === 'active' && (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => void handleSyncSingleDrive(member)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl font-bold border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] transition-colors disabled:opacity-50"
                                      title="立即為此成員補發管理員共用 Drive 與年度資料夾寫入權限"
                                    >
                                      <FolderSync className="w-3 h-3" />
                                      <span>同步 Drive</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleToggleStatus(member)}
                                    className={`px-2.5 py-1.5 rounded-xl font-bold border text-[11px] transition-colors ${
                                      member.status === 'active'
                                        ? 'bg-white hover:bg-amber-50 border-slate-300 text-slate-700'
                                        : 'bg-emerald-600 hover:bg-emerald-700 border-emerald-600 text-white'
                                    }`}
                                  >
                                    {member.status === 'active' ? '暫時停用' : '恢復啟用'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => onRemoveMember(member.id)}
                                    className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition-colors"
                                    title="移除此成員授權"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>

                          {/* Fine-grained permission toggles */}
                          <div className="pt-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                            {PERMISSION_FIELD_META.map((perm) => {
                              const enabled = Boolean(member.permissions?.[perm.key]);
                              return (
                                <label
                                  key={perm.key}
                                  title={perm.description}
                                  className={`flex items-start gap-2 p-2 rounded-xl border text-[11px] cursor-pointer transition-colors ${
                                    enabled
                                      ? 'bg-indigo-50/70 border-indigo-200 text-slate-900'
                                      : 'bg-slate-50/60 border-slate-200 text-slate-500'
                                  } ${isPrimaryAdmin ? 'opacity-75 cursor-not-allowed' : ''}`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={enabled}
                                    disabled={isPrimaryAdmin || isBusy}
                                    onChange={() => handleToggleMemberPermission(member, perm.key)}
                                    className="w-3.5 h-3.5 mt-0.5 accent-indigo-600 rounded"
                                  />
                                  <div className="min-w-0">
                                    <div className="font-bold leading-tight">{perm.label}</div>
                                    <div className="text-[10px] text-slate-500 leading-snug mt-0.5">
                                      {perm.description}
                                    </div>
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </>
          ) : (
            /* Tab 2: Role Permission Matrix */
            <div className="space-y-4">
              <div className="p-4 bg-indigo-50/70 border border-indigo-200 rounded-2xl text-indigo-950 space-y-1">
                <div className="font-bold text-sm">政府採購實務建議權限配置原則</div>
                <p className="text-xs text-indigo-900/90 leading-relaxed">
                  採「<strong>權責分離 + 防誤刪保護</strong>」設計：承辦人員可自由新增採購案、綁定預算科目、更新 22 節點與執行 Drive 檢核；但「刪除採購案」與「修改核定預算主檔」預設保留給系統管理員或經費人員。如有個別調整需求，管理員可在左側頁籤針對單一承辦人勾選微調。
                </p>
              </div>

              <div className="border border-slate-200 rounded-2xl overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-700 font-bold">
                    <tr>
                      <th className="px-4 py-3 min-w-[200px]">功能模組與操作項目</th>
                      {ROLE_ORDER.map((r) => (
                        <th key={r} className="px-3 py-3 text-center whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${ROLE_PRESET_MAP[r].badgeClass}`}>
                            {ROLE_PRESET_MAP[r].label}
                          </span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {PERMISSION_FIELD_META.map((item) => (
                      <tr key={item.key} className="hover:bg-slate-50/80">
                        <td className="px-4 py-3">
                          <div className="font-bold text-slate-900">{item.label}</div>
                          <div className="text-[11px] text-slate-500">{item.description}</div>
                        </td>
                        {ROLE_ORDER.map((r) => {
                          const allowed = ROLE_PRESET_MAP[r].permissions[item.key];
                          return (
                            <td key={r} className="px-3 py-3 text-center">
                              {allowed ? (
                                <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-emerald-100 text-emerald-700">
                                  <Check className="w-3.5 h-3.5" />
                                </span>
                              ) : (
                                <span className="text-slate-300 font-bold">—</span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                    <tr className="hover:bg-slate-50/80">
                      <td className="px-4 py-3">
                        <div className="font-bold text-slate-900">團隊成員與權限管理</div>
                        <div className="text-[11px] text-slate-500">
                          新增／停用承辦人員、指派角色與檢視案件刪除稽核歷程
                        </div>
                      </td>
                      {ROLE_ORDER.map((r) => {
                        const allowed = ROLE_PRESET_MAP[r].permissions.canManagePermissions;
                        return (
                          <td key={r} className="px-3 py-3 text-center">
                            {allowed ? (
                              <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-emerald-100 text-emerald-700">
                                <Check className="w-3.5 h-3.5" />
                              </span>
                            ) : (
                              <span className="text-slate-300 font-bold">—</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                    <tr className="hover:bg-slate-50/80 bg-slate-50/40">
                      <td className="px-4 py-3">
                        <div className="font-bold text-slate-900">看板／甘特圖／預算執行率／CSV 匯出／法規試算</div>
                        <div className="text-[11px] text-slate-500">
                          全團隊透明進度查閱與法定期程試算
                        </div>
                      </td>
                      {ROLE_ORDER.map((r) => (
                        <td key={r} className="px-3 py-3 text-center">
                          <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-emerald-100 text-emerald-700">
                            <Check className="w-3.5 h-3.5" />
                          </span>
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <span className="text-[11px] text-slate-500">
            提示：如需調整各角色預設分配，可直接於管理介面微調個別成員勾選項目，或告知欲調整之項目。
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-800 transition-colors"
          >
            關閉
          </button>
        </div>
      </div>
    </div>
  );
};

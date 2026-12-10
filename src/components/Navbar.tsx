/**
 * @file src/components/Navbar.tsx
 * @description 頂部導覽列與 Google Workspace 帳號登入狀態列。
 * 整合八大核心功能頁籤切換（看板、D3甘特圖、22節點清單、預算與核銷總控、案件總庫、期限雷達、法規試算、GAS推播機器人）。
 */
import React, { useEffect, useRef, useState } from 'react';
import { 
  FolderKanban, 
  CalendarRange, 
  TableProperties, 
  BellRing, 
  Calculator, 
  Bot, 
  Plus, 
  LogOut,
  Sparkles,
  ShieldCheck,
  Cloud,
  Wallet,
  Globe,
  ExternalLink,
  Server,
  Users,
  RefreshCw,
  Pencil,
  Save
} from 'lucide-react';
import { User } from 'firebase/auth';
import { PWAInstallButton } from './PWAInstallButton';
import { ROLE_PRESET_MAP, WorkspaceAccessState } from '../services/permissions';
import { WorkspacePresence } from '../services/firestoreSync';
import { CloudSyncMode } from '../services/repository/DataRepository';

export type NavTab = 'kanban' | 'table' | 'gantt' | 'timeline' | 'budget' | 'radar' | 'calculator' | 'bot';

const TAB_DISPLAY_LABELS: Record<string, string> = {
  kanban: '5大階段看板',
  table: '總庫視覺化報表',
  gantt: 'D3時程甘特圖',
  timeline: '22節點檢核',
  budget: '預算與核銷',
  radar: '期限預警雷達',
  calculator: '採購法規試算',
  bot: 'GAS 推播機器人'
};

const COLLABORATOR_RING_STYLES = [
  { ring: 'ring-indigo-500', bg: 'bg-indigo-600', dot: 'bg-indigo-500' },
  { ring: 'ring-emerald-500', bg: 'bg-emerald-600', dot: 'bg-emerald-500' },
  { ring: 'ring-amber-500', bg: 'bg-amber-600', dot: 'bg-amber-500' },
  { ring: 'ring-rose-500', bg: 'bg-rose-600', dot: 'bg-rose-500' },
  { ring: 'ring-sky-500', bg: 'bg-sky-600', dot: 'bg-sky-500' },
  { ring: 'ring-violet-500', bg: 'bg-violet-600', dot: 'bg-violet-500' }
];

function getCollaboratorColor(key: string) {
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return COLLABORATOR_RING_STYLES[hash % COLLABORATOR_RING_STYLES.length];
}

interface NavbarProps {
  currentTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onOpenNewCase: () => void;
  onOpenWorkspaceHub: () => void;
  onOpenSitesDeploy: () => void;
  onOpenServerMigration: () => void;
  onOpenPermissions?: () => void;
  access?: WorkspaceAccessState;
  storageEngineMode?: 'local' | 'remote_api';
  isSitesEmbedMode?: boolean;
  user: User | null;
  firebaseUser?: User | null;
  isLoggingIn: boolean;
  isCloudSyncing?: boolean;
  onGoogleSignIn: () => void;
  onGoogleSignOut: () => void;
  onForceCloudSync?: () => void;
  pendingDirtyCount?: number;
  hasSyncError?: boolean;
  syncMode?: CloudSyncMode;
  onlineCollaborators?: WorkspacePresence[];
  currentUid?: string;
  urgentCount: number;
  totalCases: number;
}

export const Navbar: React.FC<NavbarProps> = ({
  currentTab,
  onSelectTab,
  onOpenNewCase,
  onOpenWorkspaceHub,
  onOpenSitesDeploy,
  onOpenServerMigration,
  onOpenPermissions,
  access,
  storageEngineMode = 'local',
  isSitesEmbedMode = false,
  user,
  firebaseUser = null,
  isLoggingIn,
  isCloudSyncing = false,
  onGoogleSignIn,
  onGoogleSignOut,
  onForceCloudSync,
  pendingDirtyCount = 0,
  hasSyncError = false,
  syncMode = 'manual_commit',
  onlineCollaborators = [],
  currentUid,
  urgentCount,
  totalCases
}) => {
  const [isPresencePopoverOpen, setIsPresencePopoverOpen] = useState(false);
  const presenceBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isPresencePopoverOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (presenceBoxRef.current && !presenceBoxRef.current.contains(e.target as Node)) {
        setIsPresencePopoverOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsPresencePopoverOpen(false);
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isPresencePopoverOpen]);

  const canCreateCase = access ? access.permissions.canCreateCase : true;
  const canExportWorkspace = access ? access.permissions.canExportWorkspace : true;
  const canManagePermissions = access ? access.permissions.canManagePermissions : false;
  const rolePreset = access ? ROLE_PRESET_MAP[access.role] : null;
  const isMultiCollaborators = onlineCollaborators.length >= 2;
  const activeEditorsCount = onlineCollaborators.filter((u) => u.isEditing).length;
  const visibleCollaborators = onlineCollaborators.slice(0, 4);
  const extraCollaboratorsCount = Math.max(0, onlineCollaborators.length - visibleCollaborators.length);
  const standaloneHref =
    typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`
      : '/';

  return (
    <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-200/80 shadow-xs">
      {isSitesEmbedMode && (
        <div className="bg-slate-900 text-slate-200 text-[11px] px-4 py-1.5 flex items-center justify-between gap-3">
          <span>
            Google Sites 嵌入模式運行中 ‧ 若組織網路或瀏覽器阻擋 Google 登入彈窗，請改用右側獨立視窗開啟
          </span>
          <a
            href={standaloneHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-bold text-sky-300 hover:text-sky-200 whitespace-nowrap"
          >
            <span>在新分頁開啟完整版</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      )}
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-14 sm:h-16 gap-2 sm:gap-4">
          
          {/* Logo & Title */}
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
            <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-xl bg-linear-to-tr from-indigo-600 to-sky-500 flex items-center justify-center text-white shadow-md shadow-indigo-100 shrink-0">
              <ShieldCheck className="w-5 h-5 sm:w-6 sm:h-6" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-extrabold text-slate-900 text-sm sm:text-lg tracking-tight truncate">
                  政府採購與預算核銷專案管理
                </span>
                <span className="hidden md:inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200/60 shrink-0">
                  臺北市消防局 ‧ 指揮中心電信股
                </span>
              </div>
              <p className="text-xs text-slate-500 hidden sm:block truncate">
                預算 ➔ 採購 ➔ 履約核銷三層串接 ‧ 22關鍵節點控管 ‧ Google Workspace 自動化
              </p>
            </div>
          </div>

          {/* Right Action buttons: Live Collaborators, Google Auth & New Case */}
          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            {/* Google Sheets-style Live Collaborators Avatar Stack */}
            {onlineCollaborators.length > 0 && (
              <div ref={presenceBoxRef} className="relative">
                <button
                  type="button"
                  onClick={() => setIsPresencePopoverOpen((prev) => !prev)}
                  title={
                    isMultiCollaborators
                      ? `目前共 ${onlineCollaborators.length} 位團隊成員同時線上協作，點擊查看各自檢視／編輯位置`
                      : '目前僅您 1 人在線（當第 2 位同仁開啟系統時將顯示同時協作頭像）'
                  }
                  className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-xl border transition-all ${
                    isMultiCollaborators
                      ? activeEditorsCount > 0
                        ? 'bg-amber-50/95 hover:bg-amber-100 border-amber-300 text-amber-950 shadow-xs'
                        : 'bg-emerald-50/95 hover:bg-emerald-100 border-emerald-300 text-emerald-950 shadow-xs'
                      : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                  }`}
                >
                  <div className="flex items-center -space-x-2">
                    {visibleCollaborators.map((collab) => {
                      const style = getCollaboratorColor(collab.email || collab.uid);
                      const initial = (collab.displayName || collab.email || '員').trim().charAt(0).toUpperCase();
                      return (
                        <div
                          key={collab.id}
                          className={`relative w-6 h-6 sm:w-7 sm:h-7 rounded-full ring-2 ${style.ring} bg-white flex items-center justify-center shrink-0`}
                        >
                          {collab.photoURL ? (
                            <img
                              src={collab.photoURL}
                              alt={collab.displayName}
                              className="w-full h-full rounded-full object-cover"
                            />
                          ) : (
                            <span
                              className={`w-full h-full rounded-full ${style.bg} text-white font-bold text-[10px] sm:text-[11px] flex items-center justify-center`}
                            >
                              {initial}
                            </span>
                          )}
                          <span
                            className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-white ${
                              collab.isEditing ? 'bg-amber-500' : 'bg-emerald-500'
                            }`}
                          />
                        </div>
                      );
                    })}
                    {extraCollaboratorsCount > 0 && (
                      <div className="w-6 h-6 sm:w-7 sm:h-7 rounded-full ring-2 ring-white bg-slate-700 text-white font-bold text-[10px] flex items-center justify-center shrink-0">
                        +{extraCollaboratorsCount}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1 text-[11px] font-bold whitespace-nowrap">
                    {isMultiCollaborators && activeEditorsCount > 0 && (
                      <Pencil className="w-3 h-3 text-amber-600 animate-pulse shrink-0" />
                    )}
                    <span className="hidden xl:inline">
                      {isMultiCollaborators
                        ? activeEditorsCount > 0
                          ? `${onlineCollaborators.length} 人協作中`
                          : `${onlineCollaborators.length} 人同步檢視`
                        : '1 人在線'}
                    </span>
                    <span className="xl:hidden">{onlineCollaborators.length}</span>
                  </div>
                </button>

                {isPresencePopoverOpen && (
                  <div className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-1.5rem)] bg-white rounded-2xl shadow-xl border border-slate-200 p-3.5 z-50 text-xs">
                    <div className="flex items-center justify-between gap-2 pb-2 mb-2 border-b border-slate-100">
                      <div className="font-bold text-slate-900 flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                        <span>目前線上協作成員 ({onlineCollaborators.length})</span>
                      </div>
                      <span className="text-[10px] text-slate-500">每 25 秒即時更新</span>
                    </div>

                    <div className="space-y-2 max-h-72 overflow-y-auto">
                      {onlineCollaborators.map((collab) => {
                        const style = getCollaboratorColor(collab.email || collab.uid);
                        const initial = (collab.displayName || collab.email || '員').trim().charAt(0).toUpperCase();
                        const collabRole = ROLE_PRESET_MAP[collab.role];
                        const tabLabel = TAB_DISPLAY_LABELS[collab.currentTab] || collab.currentTab;
                        const isSelf = Boolean(currentUid && collab.uid === currentUid);

                        return (
                          <div
                            key={collab.id}
                            className={`p-2 rounded-xl border flex items-start gap-2.5 ${
                              isSelf
                                ? 'bg-indigo-50/50 border-indigo-200/70'
                                : collab.isEditing
                                ? 'bg-amber-50/60 border-amber-200/80'
                                : 'bg-slate-50/80 border-slate-200/70'
                            }`}
                          >
                            <div
                              className={`relative w-8 h-8 rounded-full ring-2 ${style.ring} bg-white flex items-center justify-center shrink-0 mt-0.5`}
                            >
                              {collab.photoURL ? (
                                <img
                                  src={collab.photoURL}
                                  alt={collab.displayName}
                                  className="w-full h-full rounded-full object-cover"
                                />
                              ) : (
                                <span
                                  className={`w-full h-full rounded-full ${style.bg} text-white font-bold text-xs flex items-center justify-center`}
                                >
                                  {initial}
                                </span>
                              )}
                            </div>

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-bold text-slate-900 truncate">
                                  {collab.displayName}
                                </span>
                                {isSelf && (
                                  <span className="px-1.5 py-0.2 rounded bg-indigo-100 text-indigo-800 text-[10px] font-bold">
                                    本人
                                  </span>
                                )}
                                {collabRole && (
                                  <span className={`px-1.5 py-0.2 rounded text-[10px] font-bold border ${collabRole.badgeClass}`}>
                                    {collabRole.shortLabel}
                                  </span>
                                )}
                                <span
                                  className={`ml-auto px-1.5 py-0.2 rounded text-[10px] font-bold ${
                                    collab.isEditing
                                      ? 'bg-amber-100 text-amber-800'
                                      : 'bg-emerald-100 text-emerald-800'
                                  }`}
                                >
                                  {collab.isEditing ? '編輯中' : '檢視中'}
                                </span>
                              </div>
                              <div className="text-[10px] font-mono text-slate-500 truncate mt-0.5">
                                {collab.email}
                              </div>
                              <div className="text-[11px] text-slate-700 mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                <span>畫面：{tabLabel}</span>
                                {collab.activeCaseNumber && (
                                  <span className="font-semibold text-indigo-700 truncate">
                                    標案：{collab.activeCaseNumber}
                                    {collab.activeCaseName ? ` ${collab.activeCaseName}` : ''}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Google Workspace Connection status / Auth */}
            {user ? (
              <div className="flex items-center gap-1.5 sm:gap-2 bg-emerald-50/80 border border-emerald-200/80 rounded-xl px-2 sm:px-2.5 py-1.5 text-xs text-emerald-800">
                <div className="relative">
                  {user.photoURL ? (
                    <img 
                      src={user.photoURL} 
                      alt={user.displayName || 'Google User'} 
                      className="w-6 h-6 rounded-full border border-emerald-300"
                    />
                  ) : (
                    <div className="w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center font-bold text-[10px]">
                      G
                    </div>
                  )}
                </div>
                <div className="hidden lg:block text-left">
                  <div className="font-semibold text-slate-800 leading-tight">
                    {user.displayName || '已連線 Google'}
                  </div>
                  <div className="text-[10px] text-emerald-700 flex items-center gap-1">
                    <Cloud className="w-2.5 h-2.5" /> Workspace 已授權
                  </div>
                </div>
                {onForceCloudSync && (
                  <button
                    type="button"
                    onClick={onForceCloudSync}
                    disabled={isCloudSyncing}
                    title={
                      syncMode === 'manual_commit'
                        ? '立即執行「變更存儲」並同步團隊雲端資料庫 (Firestore)'
                        : '立即雙向強制同步雲端資料庫 (Firestore)'
                    }
                    className="p-1 hover:bg-emerald-100 rounded-lg text-emerald-700 transition-colors disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isCloudSyncing ? 'animate-spin' : ''}`} />
                  </button>
                )}
                <button
                  onClick={onGoogleSignOut}
                  title="登出 Google 帳號"
                  className="p-1 hover:bg-emerald-100 rounded-lg text-emerald-700 transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : firebaseUser ? (
              <div className="flex items-center gap-1.5 sm:gap-2">
                <div
                  className="flex items-center gap-1.5 bg-sky-50/90 border border-sky-200/80 rounded-xl px-2 py-1 text-xs text-sky-900"
                  title={`已自動同步雲端進度（${firebaseUser.email || firebaseUser.displayName || 'Google 帳號'}）；點擊右側按鈕可授權 Drive / Sheets`}
                >
                  {firebaseUser.photoURL ? (
                    <img
                      src={firebaseUser.photoURL}
                      alt={firebaseUser.displayName || 'Google User'}
                      className="w-5 h-5 sm:w-6 sm:h-6 rounded-full border border-sky-300"
                    />
                  ) : (
                    <div className="w-5 h-5 sm:w-6 sm:h-6 rounded-full bg-sky-600 text-white flex items-center justify-center font-bold text-[10px]">
                      G
                    </div>
                  )}
                  <div className="hidden lg:block text-left">
                    <div className="font-semibold text-slate-800 leading-tight text-[11px]">
                      {firebaseUser.displayName || '已連線 Google'}
                    </div>
                    <div className="text-[10px] text-sky-700 flex items-center gap-1">
                      <Cloud className="w-2.5 h-2.5" />{' '}
                      {syncMode === 'manual_commit' ? '手動變更存儲模式' : '雲端自動同步中'}
                    </div>
                  </div>
                  <span className="lg:hidden text-[10px] font-bold text-sky-800 hidden sm:inline">
                    {syncMode === 'manual_commit' ? '手動存儲' : '雲端已同步'}
                  </span>
                  {onForceCloudSync && (
                    <button
                      type="button"
                      onClick={onForceCloudSync}
                      disabled={isCloudSyncing}
                      title={
                        syncMode === 'manual_commit'
                          ? '立即執行「變更存儲」並同步團隊雲端資料庫 (Firestore)'
                          : '立即雙向強制同步雲端資料庫 (Firestore)'
                      }
                      className="p-1 hover:bg-sky-100 rounded-lg text-sky-700 transition-colors disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isCloudSyncing ? 'animate-spin' : ''}`} />
                    </button>
                  )}
                  <button
                    onClick={onGoogleSignOut}
                    title="登出 Google 帳號"
                    className="p-1 hover:bg-sky-100 rounded-lg text-sky-700 transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                  </button>
                </div>
                <button
                  onClick={onGoogleSignIn}
                  disabled={isLoggingIn}
                  className="gsi-material-button text-xs h-8 sm:h-9 px-2! sm:px-2.5!"
                  title="授權存取 Google Drive、Sheets、Calendar、Docs 及 Forms"
                >
                  <div className="gsi-material-button-state"></div>
                  <div className="gsi-material-button-content-wrapper">
                    <div className="gsi-material-button-icon">
                      <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" style={{ display: 'block' }}>
                        <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"></path>
                        <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"></path>
                        <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"></path>
                        <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"></path>
                        <path fill="none" d="M0 0h48v48H0z"></path>
                      </svg>
                    </div>
                    <span className="gsi-material-button-contents hidden sm:inline">
                      {isLoggingIn ? '連線中...' : '授權 Drive'}
                    </span>
                    <span className="gsi-material-button-contents sm:hidden text-[11px] font-bold">
                      {isLoggingIn ? '...' : '授權'}
                    </span>
                  </div>
                </button>
              </div>
            ) : (
              /* Official Google Sign In Button */
              <button 
                onClick={onGoogleSignIn}
                disabled={isLoggingIn}
                className="gsi-material-button text-xs h-8 sm:h-9 px-2! sm:px-3!"
                title="登入 Google 帳號以啟用 Drive、Sheets、Calendar、Docs 及 Forms 自動整合"
              >
                <div className="gsi-material-button-state"></div>
                <div className="gsi-material-button-content-wrapper">
                  <div className="gsi-material-button-icon">
                    <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" style={{ display: 'block' }}>
                      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"></path>
                      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"></path>
                      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"></path>
                      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"></path>
                      <path fill="none" d="M0 0h48v48H0z"></path>
                    </svg>
                  </div>
                  <span className="gsi-material-button-contents hidden sm:inline">
                    {isLoggingIn ? '連線中...' : 'Sign in with Google'}
                  </span>
                  <span className="gsi-material-button-contents sm:hidden text-[11px] font-bold">
                    {isLoggingIn ? '...' : '登入'}
                  </span>
                </div>
              </button>
            )}

            {/* PWA In-App Install Button (iOS / Android) */}
            <PWAInstallButton />

            {/* Modular Architecture & Self-Hosted Server Migration */}
            {canExportWorkspace && (
              <button
                onClick={onOpenServerMigration}
                className="hidden md:inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/80 rounded-xl transition-all"
                title="檢視模組化架構、切換本機／自架伺服器儲存引擎與 iOS/Android App 打包設定"
              >
                <Server className="w-3.5 h-3.5 text-emerald-600" />
                <span className="hidden lg:inline">
                  {storageEngineMode === 'remote_api' ? '自架伺服器連線中' : '模組與伺服器'}
                </span>
              </button>
            )}

            {/* Google Sites Deploy Button */}
            {canExportWorkspace && (
              <button
                onClick={onOpenSitesDeploy}
                className="hidden lg:inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200/80 rounded-xl transition-all"
                title="將本系統部署嵌入 Google Sites 協作平台，或進行 Drive 團隊資料同步"
              >
                <Globe className="w-3.5 h-3.5 text-sky-600" />
                <span className="hidden xl:inline">Google Sites 部署</span>
              </button>
            )}

            {/* Team RBAC Role Badge & Permission Management Center */}
            {onOpenPermissions && (
              <button
                onClick={onOpenPermissions}
                className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 text-xs font-semibold text-indigo-900 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200/80 rounded-xl transition-all whitespace-nowrap"
                title={
                  canManagePermissions
                    ? '開啟團隊成員與角色權限管理中心（新增承辦人員／調整權限）'
                    : '檢視目前登入角色與各職務權限分配表'
                }
              >
                <Users className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                {access && access.status !== 'local' && rolePreset && (
                  <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold border ${rolePreset.badgeClass}`}>
                    {access.status === 'uninvited'
                      ? '未授權'
                      : access.status === 'disabled'
                      ? '已停用'
                      : rolePreset.shortLabel}
                  </span>
                )}
                <span className="hidden sm:inline">
                  {canManagePermissions ? '權限管理' : '權限'}
                </span>
              </button>
            )}

            {/* Workspace Hub action button */}
            <button
              onClick={onOpenWorkspaceHub}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-xl transition-all"
              title="Google Workspace 同步中心 (Drive / Sheets / Calendar / Docs / Forms)"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-500" />
              <span className="hidden sm:inline">Workspace 中心</span>
            </button>

            {/* Explicit Save & Cloud Sync Button */}
            {onForceCloudSync && (firebaseUser || pendingDirtyCount > 0 || hasSyncError) && (
              <button
                type="button"
                onClick={onForceCloudSync}
                disabled={isCloudSyncing}
                title={
                  syncMode === 'manual_commit'
                    ? '立即執行「變更存儲」，以目前本機最終編修結果覆寫寫入團隊雲端資料庫'
                    : '立即執行變更存儲並雙向同步至團隊雲端資料庫'
                }
                className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 text-xs font-bold rounded-xl shadow-xs transition-all whitespace-nowrap disabled:opacity-60 ${
                  pendingDirtyCount > 0 || hasSyncError
                    ? 'bg-amber-500 hover:bg-amber-600 text-white border border-amber-600'
                    : 'bg-emerald-600 hover:bg-emerald-700 text-white border border-emerald-700'
                }`}
              >
                <Save className={`w-3.5 h-3.5 shrink-0 ${isCloudSyncing ? 'animate-pulse' : ''}`} />
                <span>
                  {isCloudSyncing
                    ? '存儲中...'
                    : pendingDirtyCount > 0
                    ? `變更存儲 (${pendingDirtyCount})`
                    : hasSyncError
                    ? '重試存儲'
                    : '變更存儲'}
                </span>
              </button>
            )}

            {/* New Case Button */}
            {canCreateCase && (
              <button
                onClick={onOpenNewCase}
                className="inline-flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3.5 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl shadow-xs hover:shadow-md hover:shadow-indigo-100 transition-all focus:ring-4 focus:ring-indigo-100 whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                <span className="hidden sm:inline">新增採購案</span>
                <span className="sm:hidden">新增</span>
              </button>
            )}
          </div>
        </div>

        {/* Navigation Tabs Bar (8 tabs, merged table+analytics placed before Gantt, md+ wraps cleanly so nothing clips) */}
        <div className="flex md:flex-wrap items-center gap-1 overflow-x-auto md:overflow-visible py-1.5 -mb-px border-t border-slate-100 scrollbar-none text-xs">
          
          <button
            onClick={() => onSelectTab('kanban')}
            className={`flex items-center gap-1.5 px-2.5 lg:px-3 py-1.5 rounded-xl font-semibold transition-all whitespace-nowrap shrink-0 ${
              currentTab === 'kanban'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
            }`}
          >
            <FolderKanban className="w-3.5 h-3.5" />
            <span>5大階段看板</span>
            <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono tabular-nums ${
              currentTab === 'kanban' ? 'bg-indigo-700 text-white' : 'bg-slate-200 text-slate-700'
            }`}>
              {totalCases}
            </span>
          </button>

          {canExportWorkspace && (
            <button
              onClick={() => onSelectTab('table')}
              className={`flex items-center gap-1.5 px-2.5 lg:px-3 py-1.5 rounded-xl font-semibold transition-all whitespace-nowrap shrink-0 ${
                currentTab === 'table'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <TableProperties className="w-3.5 h-3.5" />
              <span>總庫視覺化報表 (Sheet)</span>
            </button>
          )}

          <button
            onClick={() => onSelectTab('gantt')}
            className={`flex items-center gap-1.5 px-2.5 lg:px-3 py-1.5 rounded-xl font-semibold transition-all whitespace-nowrap shrink-0 ${
              currentTab === 'gantt'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
            }`}
          >
            <CalendarRange className="w-3.5 h-3.5 text-amber-500" />
            <span>D3 時程甘特圖</span>
          </button>

          <button
            onClick={() => onSelectTab('timeline')}
            className={`flex items-center gap-1.5 px-2.5 lg:px-3 py-1.5 rounded-xl font-semibold transition-all whitespace-nowrap shrink-0 ${
              currentTab === 'timeline'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
            }`}
          >
            <CalendarRange className="w-3.5 h-3.5" />
            <span>22節點檢核</span>
          </button>

          <button
            onClick={() => onSelectTab('budget')}
            className={`flex items-center gap-1.5 px-2.5 lg:px-3 py-1.5 rounded-xl font-semibold transition-all whitespace-nowrap shrink-0 ${
              currentTab === 'budget'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
            }`}
          >
            <Wallet className="w-3.5 h-3.5" />
            <span>預算與核銷</span>
          </button>

          <button
            onClick={() => onSelectTab('radar')}
            className={`flex items-center gap-1.5 px-2.5 lg:px-3 py-1.5 rounded-xl font-semibold transition-all whitespace-nowrap shrink-0 ${
              currentTab === 'radar'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
            }`}
          >
            <BellRing className="w-3.5 h-3.5" />
            <span>期限預警雷達</span>
            {urgentCount > 0 && (
              <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold font-mono tabular-nums ${
                currentTab === 'radar' ? 'bg-rose-500 text-white' : 'bg-rose-100 text-rose-700'
              }`}>
                {urgentCount}
              </span>
            )}
          </button>

          <button
            onClick={() => onSelectTab('calculator')}
            className={`flex items-center gap-1.5 px-2.5 lg:px-3 py-1.5 rounded-xl font-semibold transition-all whitespace-nowrap shrink-0 ${
              currentTab === 'calculator'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
            }`}
          >
            <Calculator className="w-3.5 h-3.5" />
            <span>採購法規試算</span>
          </button>

          {canExportWorkspace && (
            <button
              onClick={() => onSelectTab('bot')}
              className={`flex items-center gap-1.5 px-2.5 lg:px-3 py-1.5 rounded-xl font-semibold transition-all whitespace-nowrap shrink-0 ${
                currentTab === 'bot'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <Bot className="w-3.5 h-3.5" />
              <span>GAS / LINE 機器人</span>
            </button>
          )}

        </div>
      </div>
    </header>
  );
};

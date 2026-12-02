/**
 * @file src/App.tsx
 * @description 臺北市政府消防局 救災救護指揮中心 電信股「預算 ➔ 採購 ➔ 核銷」跨平台專案管理系統主控元件。
 * 採用四層解耦架構：
 * 1. 儲存引擎抽象層（IDataRepository：LocalStorage / 自架後端 REST API 無痛切換）
 * 2. 業務領域模組 Hooks（useProcurementStore、useBudgetStore）
 * 3. Google Workspace 五大雲端服務與 Google Sites 部署同步層
 * 4. 跨平台 PWA（iOS / Android 離線安裝、行動底部導覽列）與八大桌面視圖協調器
 */
import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  BudgetItem,
  CaseHistoryEntry,
  FollowOnExpansionInfo,
  PerformancePaymentInstallment,
  ProcurementCase,
  StageDefinition,
  StageId,
  TimelineNode
} from './types/procurement';
import {
  extractFiscalYearFromCaseNumber,
  formatDate,
  formatDriveModifiedDate,
  STAGES
} from './services/procurementDefaults';
import { computeCaseReimbursementStats } from './services/budgetDefaults';
import {
  clearPendingDirtyCaseIds,
  createRepository,
  HealthCheckResult,
  loadPendingDirtyCaseIds,
  loadServerConfig,
  markLocalDefaultsSeeded,
  saveServerConfig,
  ServerConnectionConfig,
  subscribePendingDirtyCaseIds
} from './services/repository/DataRepository';
import { useProcurementStore } from './hooks/useProcurementStore';
import { useBudgetStore } from './hooks/useBudgetStore';
import { 
  initAuth, 
  googleSignIn, 
  logout, 
  getCachedAccessToken,
  getAccessTokenExpiresAt,
  clearCachedAccessToken,
  isGoogleAuthExpiredError,
  cancelPendingGoogleSignIn,
  detectBrowserAuthEnvironment,
  GoogleAuthError
} from './services/firebaseAuth';
import {
  buildSyncConsentItems,
  CloudSyncDiagnostics,
  fetchSharedTeamDriveMeta,
  FirestoreWorkspaceSyncSession,
  getQuotaUpgradeUrl,
  reconcileByLatestTimestamp,
  removeTeamMember,
  saveSharedTeamDriveMeta,
  startFirestoreWorkspaceSync,
  SyncConsentItem,
  TeamWorkspaceDriveConfig,
  upsertTeamMember,
  WorkspacePresence
} from './services/firestoreSync';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  canUserEditBilling,
  canUserEditCase,
  normalizeEmail,
  resolveWorkspaceAccess,
  WorkspaceAccessState,
  WorkspaceMember
} from './services/permissions';
import {
  consolidateDriveYearFolders,
  createProcurementDriveFolderTree,
  ensureSystemDatabaseFolder,
  loadAppStateFromDrive,
  parseDriveFolderIdInput,
  recoverCasesFromDrive,
  resolveCaseYearFolderLabel,
  resolveProcurementRootFolder,
  saveAppStateToDrive,
  setupSharedTeamDriveRoot,
  syncDriveResourcePermissions,
  syncSingleMemberDriveAccess,
  SYSTEM_DATABASE_FOLDER_NAME,
  trashProcurementCaseFolder,
  verifyCaseNodesWithDrive,
  verifySingleNodeInDrive
} from './services/googleDriveService';
import {
  createProcurementSpreadsheet,
  extractSpreadsheetIdFromUrl,
  recordCaseDeletionInSheet
} from './services/googleSheetsService';
import { syncCaseToCalendar } from './services/googleCalendarService';
import { createProcurementDoc, DocTemplateType } from './services/googleDocsService';
import { createProcurementVendorForm } from './services/googleFormsService';
import { createBackupJsonString } from './services/googleSitesDeployGenerator';

import { Navbar, NavTab } from './components/Navbar';
import { MobileBottomNav } from './components/MobileBottomNav';
import { OfflineIndicator } from './components/OfflineIndicator';
import { KanbanView } from './components/KanbanView';
import { GanttChartView } from './components/GanttChartView';
import { TimelineView } from './components/TimelineView';
import { BudgetManagementView } from './components/BudgetManagementView';
import { MasterTableView } from './components/MasterTableView';
import { AlertRadarView } from './components/AlertRadarView';
import { StatutoryCalculatorModal, CalculatorTab } from './components/StatutoryCalculatorModal';
import { GasGeneratorModal } from './components/GasGeneratorModal';
import { GoogleWorkspaceModal } from './components/GoogleWorkspaceModal';
import { DeployTab, GoogleSitesDeployModal } from './components/GoogleSitesDeployModal';
import { ServerMigrationModal } from './components/ServerMigrationModal';
import { NewCaseModal } from './components/NewCaseModal';
import { BudgetItemFormModal } from './components/BudgetItemFormModal';
import { BudgetImportModal } from './components/BudgetImportModal';
import { CaseDetailModal } from './components/CaseDetailModal';
import { ConfirmActionModal } from './components/ConfirmActionModal';
import { StageTransitionModal } from './components/StageTransitionModal';
import { GoogleAuthGuideModal } from './components/GoogleAuthGuideModal';
import { PermissionManagementModal } from './components/PermissionManagementModal';
import { SyncConsentModal, SyncConsentMode } from './components/SyncConsentModal';
import { User } from 'firebase/auth';

export default function App() {
  // 0. 可抽換儲存引擎組態（本機 PWA 離線儲存 ⇄ 自架後端 REST API）
  const [serverConfig, setServerConfig] = useState<ServerConnectionConfig>(() => loadServerConfig());
  const repository = useMemo(() => createRepository(serverConfig), [serverConfig]);

  // 1. 採購案件業務模組 Store
  const {
    cases,
    caseHistory,
    localMutationSeq,
    setCaseHistory,
    reloadCasesFromRepository,
    updateNode,
    applyCaseNodesBatch,
    applyBulkCaseNodesBatch,
    transitionStage,
    saveCase,
    deleteCase,
    appendCaseHistory,
    updateCaseBilling,
    updateSingleInstallment,
    unbindBudgetFromCases,
    attachDriveFolderToCase,
    bulkUpdateCaseFolders,
    updateCaseFollowOn,
    attachSpreadsheetToAllCases,
    replaceAllCases
  } = useProcurementStore(repository);

  // 2. 年度預算業務模組 Store
  const {
    budgets,
    localBudgetMutationSeq,
    selectedBudgetYear,
    setSelectedBudgetYear,
    reloadBudgetsFromRepository,
    saveBudgetItem,
    importBudgetItems,
    deleteBudgetItem,
    batchDeleteBudgetItems,
    replaceAllBudgets
  } = useBudgetStore(repository);

  // 3. 頁籤與詳情檢視狀態
  const [currentTab, setCurrentTab] = useState<NavTab>('kanban');
  const [selectedCaseId, setSelectedCaseId] = useState<string>(cases[0]?.id || '');
  const [activeDetailCaseId, setActiveDetailCaseId] = useState<string | null>(null);
  const [detailInitialTab, setDetailInitialTab] = useState<'overview' | 'billing' | 'expansion'>('overview');

  // 4. Google Workspace OAuth 驗證狀態與行動瀏覽器偵測
  const [user, setUser] = useState<User | null>(null);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [showLoginStuckHint, setShowLoginStuckHint] = useState(false);
  const [authGuideState, setAuthGuideState] = useState<{
    isOpen: boolean;
    errorMessage?: string;
  }>({ isOpen: false });
  const [dismissInAppBanner, setDismissInAppBanner] = useState(false);
  const [dismissLoginPromptBanner, setDismissLoginPromptBanner] = useState(false);
  const browserAuthEnv = useMemo(() => detectBrowserAuthEnvironment(), []);

  // 5. Workspace 同步執行狀態
  const [isProcessing, setIsProcessing] = useState(false);
  const [isCloudSyncing, setIsCloudSyncing] = useState(false);
  const [isDriveVerifying, setIsDriveVerifying] = useState(false);
  const [verifyingNodeCode, setVerifyingNodeCode] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [createdSheetUrl, setCreatedSheetUrl] = useState<string>(() => {
    return repository.loadSnapshotSync().sheetUrl;
  });

  const [lastDriveSyncAt, setLastDriveSyncAt] = useState<string>(() => {
    return repository.loadSnapshotSync().lastDriveSyncAt;
  });

  // 偵測是否透過 Google Sites (?embed=sites 或來自 sites.google.com iframe) 嵌入運行
  const isSitesEmbedMode =
    typeof window !== 'undefined' &&
    (new URLSearchParams(window.location.search).get('embed') === 'sites' ||
      document.referrer.includes('sites.google.com'));

  // 6. 浮動提示訊息 Toast
  const [toast, setToast] = useState<{
    message: string;
    type: 'success' | 'info' | 'error';
    actionUrl?: string;
    actionLabel?: string;
    onActionClick?: () => void;
  } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 7. 各功能彈跳視窗開關狀態
  const [isNewCaseOpen, setIsNewCaseOpen] = useState(false);
  const [editingCase, setEditingCase] = useState<ProcurementCase | null>(null);
  const [prefillBudgetForNewCase, setPrefillBudgetForNewCase] = useState<BudgetItem | null>(null);
  const [prefillCaseForNewCase, setPrefillCaseForNewCase] = useState<ProcurementCase | null>(null);
  const [prefillCaseMode, setPrefillCaseMode] = useState<'carryover' | 'follow_on' | null>(null);
  const [isBudgetFormOpen, setIsBudgetFormOpen] = useState(false);
  const [editingBudget, setEditingBudget] = useState<BudgetItem | null>(null);
  const [isBudgetImportOpen, setIsBudgetImportOpen] = useState(false);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [isCalculatorOpen, setIsCalculatorOpen] = useState(false);
  const [calculatorInitialTab, setCalculatorInitialTab] = useState<CalculatorTab>('level');
  const [isGasModalOpen, setIsGasModalOpen] = useState(false);
  const [isWorkspaceHubOpen, setIsWorkspaceHubOpen] = useState(false);
  const [isSitesDeployOpen, setIsSitesDeployOpen] = useState(false);
  const [sitesDeployInitialTab, setSitesDeployInitialTab] = useState<DeployTab>('embed');
  const [isServerMigrationOpen, setIsServerMigrationOpen] = useState(false);
  const [isPermissionsModalOpen, setIsPermissionsModalOpen] = useState(false);

  // 7-B. 團隊共用工作區 RBAC 權限與成員清單狀態
  const [workspaceAccess, setWorkspaceAccess] = useState<WorkspaceAccessState>(() =>
    resolveWorkspaceAccess(null, null)
  );
  const [teamMembers, setTeamMembers] = useState<WorkspaceMember[]>([]);
  const [onlineCollaborators, setOnlineCollaborators] = useState<WorkspacePresence[]>([]);
  const [cloudSyncDiagnostics, setCloudSyncDiagnostics] = useState<CloudSyncDiagnostics | null>(null);
  const [pendingDirtyIds, setPendingDirtyIds] = useState<Set<string>>(() =>
    loadPendingDirtyCaseIds()
  );
  const [sharedDriveConfig, setSharedDriveConfig] = useState<TeamWorkspaceDriveConfig | null>(null);
  const [isSyncingSharedDrive, setIsSyncingSharedDrive] = useState(false);
  const [isConsolidatingDriveFolders, setIsConsolidatingDriveFolders] = useState(false);
  const [syncConsentState, setSyncConsentState] = useState<{
    isOpen: boolean;
    mode: SyncConsentMode;
    items: SyncConsentItem[];
  }>({
    isOpen: false,
    mode: 'hydration_conflict',
    items: []
  });
  const pendingDirtyCount = pendingDirtyIds.size;
  const pendingDirtyIdsRef = useRef(pendingDirtyIds);
  pendingDirtyIdsRef.current = pendingDirtyIds;
  const syncConsentItemsCountRef = useRef(0);
  syncConsentItemsCountRef.current = syncConsentState.isOpen ? syncConsentState.items.length : 0;

  useEffect(() => {
    return subscribePendingDirtyCaseIds(setPendingDirtyIds);
  }, []);

  // 8. 破壞性操作／Google API 寫入前強制確認對話框狀態
  const [confirmConfig, setConfirmConfig] = useState<{
    isOpen: boolean;
    title: string;
    description: string;
    details?: string[];
    confirmLabel?: string;
    isDestructive?: boolean;
    onConfirm: () => Promise<void> | void;
  }>({
    isOpen: false,
    title: '',
    description: '',
    onConfirm: () => {}
  });

  // 9. 看板階段推進／退回檢核視窗狀態
  const [stageTransition, setStageTransition] = useState<{
    isOpen: boolean;
    direction: 'forward' | 'backward';
    caseItem: ProcurementCase | null;
    targetStage: StageDefinition | null;
  }>({
    isOpen: false,
    direction: 'forward',
    caseItem: null,
    targetStage: null
  });

  const syncSessionRef = useRef<FirestoreWorkspaceSyncSession | null>(null);
  const isApplyingRemoteRef = useRef(false);
  const hasPendingOutgoingSyncRef = useRef(false);
  const lastSyncErrorWasPermissionRef = useRef(false);
  const lastToastDedupRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  const outgoingFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const driveCreationInFlightRef = useRef<Set<string>>(new Set());
  const prevCaseMutationSeqRef = useRef(localMutationSeq);
  const prevBudgetMutationSeqRef = useRef(localBudgetMutationSeq);
  const prevMetaSyncRef = useRef({ createdSheetUrl, lastDriveSyncAt });
  const latestSnapshotRef = useRef({
    cases,
    budgets,
    caseHistory,
    sheetUrl: createdSheetUrl,
    lastDriveSyncAt
  });
  latestSnapshotRef.current = {
    cases,
    budgets,
    caseHistory,
    sheetUrl: createdSheetUrl,
    lastDriveSyncAt
  };

  const flushOutgoingSyncRef = useRef<() => Promise<void>>(async () => {});
  flushOutgoingSyncRef.current = async () => {
    if (outgoingFlushTimerRef.current) {
      clearTimeout(outgoingFlushTimerRef.current);
      outgoingFlushTimerRef.current = null;
    }
    if (!syncSessionRef.current || isApplyingRemoteRef.current) {
      return;
    }
    try {
      const res = await syncSessionRef.current.pushDiff(latestSnapshotRef.current);
      if (!res?.error) {
        hasPendingOutgoingSyncRef.current = false;
        lastSyncErrorWasPermissionRef.current = false;
      } else if (res.error === 'DEFERRED_NOT_READY') {
        hasPendingOutgoingSyncRef.current = true;
      } else if (
        res.isPermissionBlocked ||
        res.error.toLowerCase().includes('missing or insufficient permissions') ||
        res.error.toLowerCase().includes('permission-denied')
      ) {
        hasPendingOutgoingSyncRef.current = false;
        lastSyncErrorWasPermissionRef.current = true;
      } else {
        hasPendingOutgoingSyncRef.current = true;
      }
    } catch {
      hasPendingOutgoingSyncRef.current = true;
    }
  };

  const scheduleOutgoingSync = (delayMs: number) => {
    hasPendingOutgoingSyncRef.current = true;
    lastSyncErrorWasPermissionRef.current = false;
    if (outgoingFlushTimerRef.current) {
      clearTimeout(outgoingFlushTimerRef.current);
    }
    if (!syncSessionRef.current || isApplyingRemoteRef.current) {
      return;
    }
    outgoingFlushTimerRef.current = setTimeout(() => {
      outgoingFlushTimerRef.current = null;
      void flushOutgoingSyncRef.current();
    }, delayMs);
  };

  // 若啟用自架伺服器遠端 API 模式，啟動或切換時自動從遠端拉取最新快照
  useEffect(() => {
    if (repository.mode !== 'remote_api') return;
    void (async () => {
      const snap = await repository.loadSnapshot();
      replaceAllCases(snap.cases);
      replaceAllBudgets(snap.budgets);
      setCaseHistory(snap.caseHistory || []);
      if (snap.sheetUrl) setCreatedSheetUrl(snap.sheetUrl);
      if (snap.lastDriveSyncAt) setLastDriveSyncAt(snap.lastDriveSyncAt);
    })();
  }, [repository]);

  // 初始化 Firebase Google Auth 監聽器
  useEffect(() => {
    const unsubscribe = initAuth(
      (authUser, token) => {
        setUser(authUser);
        setAccessToken(token);
      },
      () => {
        setUser(null);
        setAccessToken(null);
      },
      (fbUser) => {
        setFirebaseUser(fbUser);
      }
    );
    return () => unsubscribe();
  }, []);

  // Google OAuth 2.0 存取憑證約 1 小時自動逾時；到期時主動清除已失效狀態，避免誤用過期憑證呼叫 Sheets / Drive API
  useEffect(() => {
    if (!accessToken) return;
    const expiresAt = getAccessTokenExpiresAt();
    if (!expiresAt) return;
    const remainingMs = Math.max(0, expiresAt - Date.now());
    const timer = setTimeout(() => {
      clearCachedAccessToken();
      setAccessToken(null);
      setUser(null);
    }, remainingMs);
    return () => clearTimeout(timer);
  }, [accessToken]);

  // 登入 Google 後自動啟用 Cloud Firestore 跨裝置即時雙向同步（桌機 ⇄ 手機）
  useEffect(() => {
    if (!firebaseUser || !firebaseUser.emailVerified) {
      if (syncSessionRef.current) {
        syncSessionRef.current.dispose();
        syncSessionRef.current = null;
      }
      setWorkspaceAccess(resolveWorkspaceAccess(null, null));
      setTeamMembers([]);
      setOnlineCollaborators([]);
      setCloudSyncDiagnostics(null);
      setSharedDriveConfig(null);
      setSyncConsentState({ isOpen: false, mode: 'hydration_conflict', items: [] });
      return;
    }

    let cancelled = false;
    let releaseTimer: ReturnType<typeof setTimeout> | null = null;

    const markRemoteApplying = () => {
      isApplyingRemoteRef.current = true;
      if (releaseTimer) clearTimeout(releaseTimer);
      releaseTimer = setTimeout(() => {
        isApplyingRemoteRef.current = false;
        if (hasPendingOutgoingSyncRef.current && syncSessionRef.current) {
          scheduleOutgoingSync(0);
        }
      }, 150);
    };

    void startFirestoreWorkspaceSync(
      firebaseUser,
      () => latestSnapshotRef.current,
      {
        onAccessStateChanged: (nextAccess) => {
          if (cancelled) return;
          setWorkspaceAccess(nextAccess);
        },
        onMembersSnapshot: (members) => {
          if (cancelled) return;
          setTeamMembers(members);
        },
        onPresenceSnapshot: (collaborators) => {
          if (cancelled) return;
          setOnlineCollaborators(collaborators);
        },
        onDiagnosticsChanged: (diag) => {
          if (cancelled) return;
          setCloudSyncDiagnostics(diag);
        },
        onHydratedFromCloud: ({
          seededFromLocal,
          casesCount,
          budgetsCount,
          mergedLocalCases,
          pendingConsentCount
        }) => {
          if (cancelled) return;
          if (seededFromLocal) {
            showToast(
              '已將本機進度自動建立至雲端同步庫，之後登入其他裝置皆會自動同步。',
              'success'
            );
          } else if (pendingConsentCount && pendingConsentCount > 0) {
            showToast(
              `已先從雲端載入最新進度（${casesCount} 件採購案），另有 ${pendingConsentCount} 件本機變更請先確認是否同意上傳。`,
              'info'
            );
          } else if (mergedLocalCases && mergedLocalCases > 0) {
            showToast(
              `已從雲端同步共 ${casesCount} 件採購案，並自動將本機 ${mergedLocalCases} 件自建案件上傳至團隊資料庫！`,
              'success'
            );
          } else {
            showToast(
              `已自動從雲端同步最新進度（${casesCount} 件採購案、${budgetsCount} 筆預算）！`,
              'success'
            );
          }
        },
        onSyncConsentRequired: (items) => {
          if (cancelled || items.length === 0) return;
          setSyncConsentState({
            isOpen: true,
            mode: 'hydration_conflict',
            items
          });
        },
        onCasesSnapshot: (remoteCases) => {
          if (cancelled) return;
          markRemoteApplying();
          markLocalDefaultsSeeded();
          const migrated = replaceAllCases(remoteCases);
          setSelectedCaseId((prev) =>
            migrated.some((c) => c.id === prev) ? prev : migrated[0]?.id || ''
          );
        },
        onBudgetsSnapshot: (remoteBudgets) => {
          if (cancelled) return;
          markRemoteApplying();
          markLocalDefaultsSeeded();
          replaceAllBudgets(remoteBudgets);
          setSelectedBudgetYear((prevYear) => {
            if (remoteBudgets.some((b) => b.fiscalYear === prevYear)) return prevYear;
            return remoteBudgets[0]?.fiscalYear ?? prevYear;
          });
        },
        onHistorySnapshot: (remoteHistory) => {
          if (cancelled) return;
          markRemoteApplying();
          setCaseHistory(remoteHistory);
        },
        onMetaSnapshot: (meta) => {
          if (cancelled) return;
          markRemoteApplying();
          prevMetaSyncRef.current = {
            createdSheetUrl: meta.sheetUrl,
            lastDriveSyncAt: meta.lastDriveSyncAt
          };
          setCreatedSheetUrl(meta.sheetUrl);
          setLastDriveSyncAt(meta.lastDriveSyncAt);
          if (meta.sharedDriveRootFolderId) {
            setSharedDriveConfig({
              sharedDriveRootFolderId: meta.sharedDriveRootFolderId,
              sharedDriveRootFolderUrl:
                meta.sharedDriveRootFolderUrl ||
                `https://drive.google.com/drive/folders/${meta.sharedDriveRootFolderId}`,
              sharedDriveOwnerEmail: meta.sharedDriveOwnerEmail || BOOTSTRAP_ADMIN_EMAIL
            });
          } else {
            setSharedDriveConfig(null);
          }
          void repository.saveMeta({
            sheetUrl: meta.sheetUrl,
            lastDriveSyncAt: meta.lastDriveSyncAt
          });
        },
        onSyncError: (message, isQuota) => {
          if (cancelled) return;
          showToast(
            message,
            'error',
            isQuota ? { url: getQuotaUpgradeUrl(), label: '升級雲端額度' } : undefined
          );
        }
      }
    ).then((session) => {
      if (cancelled) {
        session.dispose();
        return;
      }
      syncSessionRef.current = session;
      if (hasPendingOutgoingSyncRef.current) {
        scheduleOutgoingSync(0);
      }
    }).catch((err: unknown) => {
      if (cancelled) return;
      const msg = err instanceof Error ? err.message : String(err);
      setCloudSyncDiagnostics((prev) => ({
        status: 'error',
        workspaceId: prev?.workspaceId || 'tfd_telecom_main',
        accessStatus: prev?.accessStatus || workspaceAccess.status,
        accessRole: prev?.accessRole || workspaceAccess.role,
        cloudCasesCount: prev?.cloudCasesCount || 0,
        cloudBudgetsCount: prev?.cloudBudgetsCount || 0,
        metaInitialized: prev?.metaInitialized ?? null,
        lastSuccessAt: prev?.lastSuccessAt || '',
        lastError: msg
      }));
      showToast(`雲端同步初始化異常：${msg}`, 'error');
    });

    return () => {
      cancelled = true;
      if (releaseTimer) clearTimeout(releaseTimer);
      if (syncSessionRef.current) {
        syncSessionRef.current.dispose();
        syncSessionRef.current = null;
      }
    };
  }, [firebaseUser?.uid, firebaseUser?.emailVerified]);

  // 本機任何實質編修（指派承辦人/階段推進/新增/編輯/刪除/核銷/預算異動）立即或防抖差異上傳至 Firestore
  useEffect(() => {
    const caseChanged = localMutationSeq !== prevCaseMutationSeqRef.current;
    const budgetChanged = localBudgetMutationSeq !== prevBudgetMutationSeqRef.current;
    const metaChanged =
      createdSheetUrl !== prevMetaSyncRef.current.createdSheetUrl ||
      lastDriveSyncAt !== prevMetaSyncRef.current.lastDriveSyncAt;

    if (caseChanged) {
      prevCaseMutationSeqRef.current = localMutationSeq;
      scheduleOutgoingSync(0);
      return;
    }

    if (budgetChanged) {
      prevBudgetMutationSeqRef.current = localBudgetMutationSeq;
      scheduleOutgoingSync(200);
      return;
    }

    if (metaChanged) {
      prevMetaSyncRef.current = { createdSheetUrl, lastDriveSyncAt };
      if (!isApplyingRemoteRef.current) {
        scheduleOutgoingSync(200);
      }
    }
  }, [localMutationSeq, localBudgetMutationSeq, createdSheetUrl, lastDriveSyncAt]);

  // 步驟 3 防呆機制：頁面關閉／重整／切換分頁前檢查未同步異動並主動沖刷或提示確認
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const flushIfNeeded = () => {
      if (lastSyncErrorWasPermissionRef.current) {
        return;
      }
      if (
        (hasPendingOutgoingSyncRef.current || outgoingFlushTimerRef.current) &&
        syncSessionRef.current
      ) {
        void flushOutgoingSyncRef.current();
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushIfNeeded();
      }
    };
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      const hasUnsyncedWork =
        pendingDirtyIdsRef.current.size > 0 ||
        hasPendingOutgoingSyncRef.current ||
        Boolean(outgoingFlushTimerRef.current) ||
        syncConsentItemsCountRef.current > 0;
      if (!hasUnsyncedWork) return;
      flushIfNeeded();
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('pagehide', flushIfNeeded);
    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushIfNeeded);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // 權限防護：採購承辦人員／唯讀帳號若處於受限頁籤（如總庫視覺化報表或 GAS 機器人），自動導回看板
  useEffect(() => {
    if (
      workspaceAccess.status === 'authorized' &&
      !workspaceAccess.permissions.canExportWorkspace &&
      (currentTab === 'table' || currentTab === 'bot')
    ) {
      setCurrentTab('kanban');
    }
  }, [workspaceAccess.status, workspaceAccess.permissions.canExportWorkspace, currentTab]);

  // 更新目前使用者即時協作位置與編輯狀態（供右上角 Google Sheets 風格同時在線圖示顯示）
  useEffect(() => {
    if (!syncSessionRef.current || workspaceAccess.status !== 'authorized') return;
    const focusedCase =
      editingCase ||
      (isDetailOpen && activeDetailCaseId
        ? cases.find((c) => c.id === activeDetailCaseId) || null
        : null) ||
      (stageTransition.isOpen ? stageTransition.caseItem : null);
    const isEditingNow = Boolean(
      isNewCaseOpen || isBudgetFormOpen || stageTransition.isOpen || isDetailOpen
    );

    void syncSessionRef.current.updatePresence({
      currentTab,
      activeCaseNumber: focusedCase?.caseNumber,
      activeCaseName: focusedCase?.caseName,
      isEditing: isEditingNow
    });
  }, [
    workspaceAccess.status,
    currentTab,
    isNewCaseOpen,
    editingCase,
    isDetailOpen,
    activeDetailCaseId,
    isBudgetFormOpen,
    stageTransition.isOpen,
    stageTransition.caseItem,
    cases
  ]);

  const showToast = (
    message: string,
    type: 'success' | 'info' | 'error' = 'success',
    action?: { url?: string; label: string; onClick?: () => void }
  ) => {
    const now = Date.now();
    const dedupKey = `${type}::${message}`;
    if (
      type === 'error' &&
      lastToastDedupRef.current.key === dedupKey &&
      now - lastToastDedupRef.current.at < 4000
    ) {
      return;
    }
    lastToastDedupRef.current = { key: dedupKey, at: now };
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setToast({
      message,
      type,
      actionUrl: action?.url,
      actionLabel: action?.label,
      onActionClick: action?.onClick
    });
    toastTimerRef.current = setTimeout(() => setToast(null), action ? 10000 : 4500);
  };

  const openCaseDetailModal = (
    caseItem: ProcurementCase,
    tab: 'overview' | 'billing' | 'expansion' = 'overview'
  ) => {
    setActiveDetailCaseId(caseItem.id);
    setDetailInitialTab(tab);
    setIsDetailOpen(true);
  };

  // 若登入視窗超過 6 秒仍未返回，顯示不阻斷操作之「取消重設／新分頁開啟」提示，避免手機端畫面看似卡死
  useEffect(() => {
    if (!isLoggingIn) {
      setShowLoginStuckHint(false);
      return;
    }
    const timer = setTimeout(() => {
      setShowLoginStuckHint(true);
    }, 6000);
    return () => clearTimeout(timer);
  }, [isLoggingIn]);

  // Google Sign-In 登入處理（不可在 googleSignIn 前使用 await，以保留 iOS Safari 同步手勢權限）
  const executeGoogleSignIn = (options?: {
    forcePopup?: boolean;
    forceConsent?: boolean;
  }): Promise<string | null> => {
    if (!options?.forcePopup && browserAuthEnv.isInAppBrowser) {
      setAuthGuideState({
        isOpen: true,
        errorMessage: `目前為「${browserAuthEnv.inAppAppName}」，Google 會阻擋內建瀏覽器登入，請改用 Safari / Chrome 開啟後再登入。`
      });
      return Promise.resolve(null);
    }

    setIsLoggingIn(true);
    setShowLoginStuckHint(false);

    return googleSignIn({ forceConsent: options?.forceConsent })
      .then((res) => {
        if (res) {
          setUser(res.user);
          setAccessToken(res.accessToken);
          showToast(
            `歡迎回來，${res.user.displayName || '採購同仁'}！Google Workspace 授權已啟用。`,
            'success'
          );
          return res.accessToken || null;
        }
        return null;
      })
      .catch((err: any) => {
        const message = err?.message || '授權已取消';
        showToast(`登入 Google 失敗: ${message}`, 'error');
        if (err instanceof GoogleAuthError && err.shouldShowBrowserGuide) {
          setAuthGuideState({ isOpen: true, errorMessage: message });
        }
        return null;
      })
      .finally(() => {
        setIsLoggingIn(false);
        setShowLoginStuckHint(false);
      });
  };

  const handleGoogleSignIn = () => {
    void executeGoogleSignIn();
  };

  const handleForceCloudSync = async () => {
    if (!firebaseUser) {
      handleGoogleSignIn();
      return;
    }
    if (!syncSessionRef.current) {
      showToast('團隊雲端同步連線尚未就緒，請稍候或確認帳號權限狀態。', 'info');
      return;
    }
    setIsCloudSyncing(true);
    lastSyncErrorWasPermissionRef.current = false;
    try {
      const res = await syncSessionRef.current.forceSyncNow(latestSnapshotRef.current);
      if (res.error) {
        if (
          res.error.toLowerCase().includes('missing or insufficient permissions') ||
          res.error.toLowerCase().includes('permission-denied')
        ) {
          lastSyncErrorWasPermissionRef.current = true;
        }
        showToast(`雲端雙向同步失敗：${res.error}`, 'error');
      } else {
        hasPendingOutgoingSyncRef.current = false;
        lastSyncErrorWasPermissionRef.current = false;
        showToast(
          `已完成雙向同步（上傳 ${res.uploadedCases} 件異動／${res.uploadedBudgets} 筆預算，目前團隊雲端共 ${res.cloudCases} 件採購案、${res.cloudBudgets} 筆預算）！`,
          'success'
        );
      }
    } catch (err: any) {
      showToast(`雲端雙向同步失敗：${err?.message || '請確認網路連線'}`, 'error');
    } finally {
      setIsCloudSyncing(false);
    }
  };

  const handleDiscardPendingAndPullFromCloud = () => {
    if (!firebaseUser) {
      handleGoogleSignIn();
      return;
    }
    if (!syncSessionRef.current) {
      showToast('團隊雲端同步連線尚未就緒，請稍候再試。', 'info');
      return;
    }
    setConfirmConfig({
      isOpen: true,
      title: '改以雲端最新資料覆蓋本機暫存',
      description:
        pendingDirtyCount > 0
          ? `本機尚有 ${pendingDirtyCount} 件尚未同步至團隊雲端的異動暫存。執行後將捨棄尚未成功寫入雲端的本機暫存，並直接拉取團隊雲端最新完整進度覆蓋本機畫面；確定要執行嗎？`
          : '即將清除本機暫存狀態並直接向團隊雲端重新拉取最新採購案件、承辦人歸屬與預算進度，確定要執行嗎？',
      confirmLabel: '確認覆蓋並拉取雲端最新資料',
      isDestructive: true,
      onConfirm: async () => {
        setConfirmConfig((prev) => ({ ...prev, isOpen: false }));
        if (!syncSessionRef.current) return;
        setIsCloudSyncing(true);
        try {
          const res = await syncSessionRef.current.discardLocalAndPullFromCloud();
          if (res.error) {
            showToast(`拉取雲端最新資料失敗：${res.error}`, 'error');
          } else {
            hasPendingOutgoingSyncRef.current = false;
            lastSyncErrorWasPermissionRef.current = false;
            showToast(
              `已從雲端重新載入最新進度（共 ${res.cloudCases} 件採購案、${res.cloudBudgets} 筆預算）！`,
              'success'
            );
          }
        } catch (err: any) {
          showToast(`拉取雲端最新資料失敗：${err?.message || '請確認網路連線'}`, 'error');
        } finally {
          setIsCloudSyncing(false);
        }
      }
    });
  };

  const handleCancelPendingSignIn = () => {
    cancelPendingGoogleSignIn();
    setIsLoggingIn(false);
    setShowLoginStuckHint(false);
  };

    const executeActualSignOut = async () => {
      if (outgoingFlushTimerRef.current) {
        clearTimeout(outgoingFlushTimerRef.current);
        outgoingFlushTimerRef.current = null;
      }
      hasPendingOutgoingSyncRef.current = false;
      lastSyncErrorWasPermissionRef.current = false;
      setSyncConsentState({ isOpen: false, mode: 'hydration_conflict', items: [] });
      await logout();
      setUser(null);
      setAccessToken(null);
      setFirebaseUser(null);
      setWorkspaceAccess(resolveWorkspaceAccess(null, null));
      setTeamMembers([]);
      setOnlineCollaborators([]);
      setCloudSyncDiagnostics(null);
      setSharedDriveConfig(null);
      showToast('已登出 Google 帳號。', 'info');
    };

    const handleApproveSyncConsent = async (approvedCaseIds: string[]) => {
      if (!syncSessionRef.current) return;
      const approvedSet = new Set(approvedCaseIds);
      const approvedCases = syncConsentState.items
        .filter((item) => approvedSet.has(item.caseId))
        .map((item) => item.localCase);
      const discardedIds = syncConsentState.items
        .filter((item) => !approvedSet.has(item.caseId))
        .map((item) => item.caseId);

      setIsCloudSyncing(true);
      try {
        const res = await syncSessionRef.current.commitApprovedLocalCases(
          approvedCases,
          discardedIds
        );
        if (res.error) {
          showToast(`部分變更上傳失敗：${res.error}`, 'error');
          return;
        }
        hasPendingOutgoingSyncRef.current = false;
        setSyncConsentState({ isOpen: false, mode: 'hydration_conflict', items: [] });
        showToast(
          `已依承辦人同意上傳 ${res.uploadedCases} 件變更至團隊雲端（其餘已採用雲端最新資料）！`,
          'success'
        );
      } catch (err: any) {
        showToast(`上傳核准變更失敗：${err?.message || '請確認網路連線'}`, 'error');
      } finally {
        setIsCloudSyncing(false);
      }
    };

    const handleDiscardConsentUseCloud = async () => {
      if (!syncSessionRef.current) return;
      setIsCloudSyncing(true);
      try {
        const res = await syncSessionRef.current.discardLocalAndPullFromCloud();
        if (res.error) {
          showToast(`拉取雲端最新資料失敗：${res.error}`, 'error');
          return;
        }
        hasPendingOutgoingSyncRef.current = false;
        setSyncConsentState({ isOpen: false, mode: 'hydration_conflict', items: [] });
        showToast(
          `已改以雲端最新資料為準（共 ${res.cloudCases} 件採購案），並捨棄本機暫存！`,
          'success'
        );
      } catch (err: any) {
        showToast(`拉取雲端最新資料失敗：${err?.message || '請確認網路連線'}`, 'error');
      } finally {
        setIsCloudSyncing(false);
      }
    };

    const handleLeaveUploadAndSignOut = async () => {
      if (!syncSessionRef.current) {
        await executeActualSignOut();
        return;
      }
      setIsCloudSyncing(true);
      try {
        if (outgoingFlushTimerRef.current) {
          clearTimeout(outgoingFlushTimerRef.current);
          outgoingFlushTimerRef.current = null;
        }
        if (syncConsentState.mode === 'leave_guard' && syncConsentState.items.length > 0) {
          const res = await syncSessionRef.current.commitApprovedLocalCases(
            syncConsentState.items.map((i) => i.localCase),
            []
          );
          if (res.error || res.failedCases > 0) {
            showToast(
              `登出前上傳失敗，請先確認網路或權限再離開（${res.error || '部分案件寫入失敗'}）。`,
              'error'
            );
            return;
          }
        } else {
          const pushRes = await syncSessionRef.current.pushDiff(latestSnapshotRef.current);
          if (pushRes.error) {
            showToast(`登出前上傳失敗：${pushRes.error}`, 'error');
            return;
          }
        }
        await executeActualSignOut();
      } catch (err: any) {
        showToast(`登出前上傳失敗：${err?.message || '請確認網路連線'}`, 'error');
      } finally {
        setIsCloudSyncing(false);
      }
    };

    const handleLeaveDiscardAndSignOut = async () => {
      setIsCloudSyncing(true);
      try {
        if (syncSessionRef.current) {
          await syncSessionRef.current.discardLocalAndPullFromCloud();
        } else {
          clearPendingDirtyCaseIds();
        }
        await executeActualSignOut();
      } finally {
        setIsCloudSyncing(false);
      }
    };

    const handleGoogleSignOut = async () => {
      const hasUnsyncedChanges =
        pendingDirtyCount > 0 ||
        hasPendingOutgoingSyncRef.current ||
        Boolean(outgoingFlushTimerRef.current) ||
        cloudSyncDiagnostics?.status === 'error' ||
        (syncConsentState.isOpen && syncConsentState.items.length > 0);

      if (hasUnsyncedChanges) {
        let previewItems = syncConsentState.items;
        if (previewItems.length === 0 && pendingDirtyIds.size > 0) {
          const dirtyCases = latestSnapshotRef.current.cases.filter((c) =>
            pendingDirtyIds.has(c.id)
          );
          previewItems = buildSyncConsentItems({
            casesToUpload: dirtyCases,
            cloudCases: []
          });
        }
        setSyncConsentState({
          isOpen: true,
          mode: 'leave_guard',
          items: previewItems
        });
        return;
      }
      await executeActualSignOut();
    };

    const ensurePermission = (allowed: boolean, reason: string): boolean => {
      if (allowed) return true;
      showToast(reason, 'error');
      return false;
    };

    // 同步檢查未逾時的記憶體 OAuth Access Token；若已逾時或尚未授權，立即清除舊狀態並同步發起彈窗授權
    const requireToken = async (): Promise<string | null> => {
      const token = getCachedAccessToken();
      if (!token) {
        if (user || accessToken) {
          setUser(null);
          setAccessToken(null);
        }
        return await executeGoogleSignIn();
      }
      return token;
    };

    // 統一處理 Google Workspace API（Sheets / Drive / Docs / Calendar / Forms）授權失效錯誤
    const handleWorkspaceApiError = (actionLabel: string, err: unknown) => {
      const rawMsg = err instanceof Error ? err.message : String(err || '未知錯誤');
      if (isGoogleAuthExpiredError(err)) {
        clearCachedAccessToken();
        setAccessToken(null);
        setUser(null);
        const isScopeMissing = rawMsg.includes('GOOGLE_SCOPE_MISSING');
        showToast(
          isScopeMissing
            ? `${actionLabel}失敗：目前授權未包含必要權限（例如試算表），請點擊右側按鈕重新授權並勾選全部存取項目。`
            : `${actionLabel}失敗：Google Workspace 授權憑證已過期或失效（單次授權約維持 1 小時），請點擊右側按鈕重新授權後再試。`,
          'error',
          {
            label: '立即重新授權 Google',
            onClick: () => {
              setToast(null);
              void executeGoogleSignIn({ forceConsent: true });
            }
          }
        );
        return;
      }
      const cleanMsg = rawMsg.replace(/^(GOOGLE_AUTH_EXPIRED|GOOGLE_SCOPE_MISSING):\s*/i, '');
      showToast(`${actionLabel}失敗: ${cleanMsg}`, 'error');
    };

    const sharedDriveRootId = sharedDriveConfig?.sharedDriveRootFolderId || undefined;

    /** 即時確認團隊共用 Google Drive 總目錄 ID（優先取 state，若尚未載入則向 Firestore 伺服器即時查核一次） */
    const resolveEffectiveSharedDriveRootId = async (): Promise<{
      rootId?: string;
      config: TeamWorkspaceDriveConfig | null;
    }> => {
      if (sharedDriveConfig?.sharedDriveRootFolderId) {
        return {
          rootId: sharedDriveConfig.sharedDriveRootFolderId,
          config: sharedDriveConfig
        };
      }
      if (firebaseUser && workspaceAccess.status === 'authorized') {
        try {
          const freshConfig = await fetchSharedTeamDriveMeta();
          if (freshConfig?.sharedDriveRootFolderId) {
            setSharedDriveConfig(freshConfig);
            return {
              rootId: freshConfig.sharedDriveRootFolderId,
              config: freshConfig
            };
          }
        } catch (err) {
          console.warn('重新讀取團隊共用 Drive 設定失敗:', err);
        }
      }
      return { rootId: undefined, config: sharedDriveConfig };
    };

    /** 建立／寫入 Google Drive 前的防呆檢核：非管理員團隊成員若未綁定共用總目錄，絕不退回寫入個人硬碟 */
    const ensureTeamDriveTargetReady = async (
      actionLabel: string
    ): Promise<{
      ok: boolean;
      sharedRootId?: string;
      requireSharedTeamRoot: boolean;
      ownerEmail: string;
    }> => {
      const { rootId, config } = await resolveEffectiveSharedDriveRootId();
      const isTeamNonAdmin =
        workspaceAccess.status === 'authorized' && workspaceAccess.role !== 'admin';

      if (isTeamNonAdmin && !rootId) {
        showToast(
          `無法執行「${actionLabel}」：管理員（${BOOTSTRAP_ADMIN_EMAIL}）尚未啟用「團隊共用 Google Drive 總目錄」綁定！為避免檔案落入您的個人雲端硬碟，系統已自動攔截；請管理員開啟「權限管理」點擊「一鍵啟用／同步全體成員共用 Drive 寫入權限」（若您使用公開網址，請確認管理員已 Publish 最新版本）。`,
          'error'
        );
        return {
          ok: false,
          sharedRootId: undefined,
          requireSharedTeamRoot: true,
          ownerEmail: BOOTSTRAP_ADMIN_EMAIL
        };
      }

      return {
        ok: true,
        sharedRootId: rootId,
        requireSharedTeamRoot: isTeamNonAdmin,
        ownerEmail: config?.sharedDriveOwnerEmail || BOOTSTRAP_ADMIN_EMAIL
      };
    };

    const buildTeamDrivePermissionOptions = (
      caseLike?: Pick<ProcurementCase, 'createdByEmail' | 'assignedToEmail'>,
      ownerEmailOverride?: string,
      requireSharedTeamRoot?: boolean
    ) => ({
      members: teamMembers,
      ownerOrAssigneeEmails: [
        ownerEmailOverride || sharedDriveConfig?.sharedDriveOwnerEmail || BOOTSTRAP_ADMIN_EMAIL,
        caseLike?.createdByEmail || '',
        caseLike?.assignedToEmail || ''
      ].filter(Boolean),
      requireSharedTeamRoot
    });

    /** 當管理員成功於自己硬碟建立／存取「📁 採購管理總目錄」且團隊尚未綁定時，自動鎖定並同步全體成員寫入權限 */
    const autoBindAdminSharedRootIfNeeded = async (
      rootFolderId: string,
      token: string,
      overrideMembers?: WorkspaceMember[]
    ) => {
      if (
        workspaceAccess.status !== 'authorized' ||
        workspaceAccess.role !== 'admin' ||
        sharedDriveConfig?.sharedDriveRootFolderId
      ) {
        return;
      }
      try {
        const linkedSheetId =
          extractSpreadsheetIdFromUrl(createdSheetUrl) ||
          cases.find((c) => c.spreadsheetId)?.spreadsheetId ||
          undefined;
        const activeMembers = overrideMembers || teamMembers;
        const res = await setupSharedTeamDriveRoot(
          token,
          activeMembers,
          rootFolderId,
          { spreadsheetId: linkedSheetId }
        );
        const ownerEmail = normalizeEmail(
          user?.email || firebaseUser?.email || BOOTSTRAP_ADMIN_EMAIL
        );
        const nextConfig: TeamWorkspaceDriveConfig = {
          sharedDriveRootFolderId: res.rootFolderId,
          sharedDriveRootFolderUrl: res.rootFolderUrl,
          sharedDriveOwnerEmail: ownerEmail
        };
        await saveSharedTeamDriveMeta(nextConfig);
        setSharedDriveConfig(nextConfig);
      } catch (err) {
        console.warn('自動綁定管理員共用 Drive 總目錄失敗:', err);
      }
    };

    // 0-B. 管理員一鍵設定全體團隊成員共用「📁 採購管理總目錄」，並遞迴同步年度子資料夾（如 116年度採購案、115年度採購案）與總控 Google Sheet 寫入權限
    const handleSetupSharedTeamDrive = async (customFolderUrlOrId?: string) => {
      if (
        !ensurePermission(
          workspaceAccess.role === 'admin' && workspaceAccess.status === 'authorized',
          '僅系統管理員可啟用並同步團隊共用 Google Drive 總目錄。'
        )
      ) {
        return;
      }
      const activeToken = await requireToken();
      if (!activeToken) return;

      const linkedSheetId =
        extractSpreadsheetIdFromUrl(createdSheetUrl) ||
        cases.find((c) => c.spreadsheetId)?.spreadsheetId ||
        undefined;

      setIsSyncingSharedDrive(true);
      try {
        const parsedCustomRootId = parseDriveFolderIdInput(customFolderUrlOrId || '');
        const { rootId: existingRootId } = await resolveEffectiveSharedDriveRootId();
        const targetRootId = parsedCustomRootId || existingRootId;
        const res = await setupSharedTeamDriveRoot(
          activeToken,
          teamMembers,
          targetRootId,
          { spreadsheetId: linkedSheetId }
        );
        const ownerEmail = normalizeEmail(
          user?.email || firebaseUser?.email || BOOTSTRAP_ADMIN_EMAIL
        );
        const nextConfig: TeamWorkspaceDriveConfig = {
          sharedDriveRootFolderId: res.rootFolderId,
          sharedDriveRootFolderUrl: res.rootFolderUrl,
          sharedDriveOwnerEmail: ownerEmail
        };
        await saveSharedTeamDriveMeta(nextConfig);
        setSharedDriveConfig(nextConfig);

        const detailParts: string[] = [];
        if (res.yearFoldersSynced > 0) detailParts.push(`${res.yearFoldersSynced} 個年度資料夾`);
        if (res.caseFoldersSynced > 0) detailParts.push(`${res.caseFoldersSynced} 個既有案件目錄`);
        if (res.sheetSynced) detailParts.push('總控 Google Sheet');
        const detailText = detailParts.length > 0 ? `（含 ${detailParts.join('、')}）` : '';

        const failNote =
          res.failedMembers.length > 0
            ? `；另有 ${res.failedMembers.length} 位帳號共用失敗：${res.failedMembers.map((f) => `${f.email}`).join('、')}`
            : '';
        showToast(
          `已同步共用 Google Drive「採購管理總目錄」寫入權限${detailText}，共更新 ${res.sharedEmails.length} 位成員權限，全隊建檔將集中至 ${ownerEmail} 硬碟${failNote}！`,
          res.failedMembers.length > 0 ? 'info' : 'success',
          { url: res.rootFolderUrl, label: '開啟共用總目錄' }
        );
      } catch (err: any) {
        handleWorkspaceApiError('設定團隊共用 Google Drive', err);
      } finally {
        setIsSyncingSharedDrive(false);
      }
    };

    // 0-C. 管理員一鍵整理／整併各年度 Google Drive 資料夾（將散落上一層或重複 2026年度資料夾內案件，依民國會計年度集中至同一層並安全清理空副本）
    const handleConsolidateDriveFolders = async () => {
      if (
        !ensurePermission(
          workspaceAccess.role === 'admin' && workspaceAccess.status === 'authorized',
          '僅系統管理員可執行 Google Drive 各年度資料夾整理與整併。'
        )
      ) {
        return;
      }
      const token = await requireToken();
      if (!token) return;

      setConfirmConfig({
        isOpen: true,
        title: '整理／整併 Google Drive 各年度採購案與系統資料庫資料夾',
        description:
          `將掃描「我的雲端硬碟」根目錄及團隊共用「📁 採購管理總目錄」下所有系統產製總控 Sheet、雲端同步檔與散落／重複年度資料夾，依「${SYSTEM_DATABASE_FOLDER_NAME}」與民國會計年度分層整併並同步全隊寫入權限。`,
        details: [
          `自動建立「📁 採購管理總目錄 / ${SYSTEM_DATABASE_FOLDER_NAME}」，將根目錄或總目錄散落的「消防局電信股_* 總控庫」Sheet 與「採購與預算系統雲端同步檔.json」統一歸位收納`,
          '依案號／會計年度自動對齊至標準「📁 {年度}年度採購案」資料夾並無痛搬移上一層或重複資料夾內案件（保留 01~05 內部檔案）',
          '僅在確認舊副本或重複「2026年度採購案」資料夾已完全搬空後，才安全移至垃圾桶'
        ],
        confirmLabel: '開始整理／整併資料夾',
        onConfirm: async () => {
          const activeToken = await requireToken();
          if (!activeToken) return;
          setConfirmConfig((prev) => ({ ...prev, isOpen: false }));
          setIsConsolidatingDriveFolders(true);
          setIsProcessing(true);
          setStatusMessage('正在依民國會計年度與系統資料庫子資料夾整理 Google Drive...');
          try {
            const { rootId, config } = await resolveEffectiveSharedDriveRootId();
            const res = await consolidateDriveYearFolders(
              activeToken,
              rootId,
              cases,
              buildTeamDrivePermissionOptions(undefined, config?.sharedDriveOwnerEmail, false)
            );
            if (res.updatedCaseFolders.length > 0) {
              bulkUpdateCaseFolders(res.updatedCaseFolders);
            }
            await autoBindAdminSharedRootIfNeeded(res.rootFolderId, activeToken);

            const yearNames = res.canonicalYearFolders.map((y) => y.folderName).join('、') || '無年度子夾';
            const rootUrl = `https://drive.google.com/drive/folders/${res.rootFolderId}`;
            const dedupNote =
              res.deduplicatedCaseFolders.length > 0
                ? `合併重複案件資料夾 ${res.deduplicatedCaseFolders.length} 組、`
                : '';
            showToast(
              `Drive 目錄整併完成！已建立「${res.systemDatabaseFolder.folderName}」並收納 ${res.movedSystemFiles.length} 份總控表／同步檔，對齊年度：${yearNames}（${dedupNote}搬移案件 ${res.movedCases.length} 件、更新 ${res.updatedCaseFolders.length} 筆系統連結、清理 ${res.trashedEmptyFolders.length} 個空白重複資料夾）。`,
              'success',
              { url: rootUrl, label: '檢視總目錄結構' }
            );
          } catch (err: any) {
            handleWorkspaceApiError('整理／整併 Google Drive 年度資料夾', err);
          } finally {
            setIsConsolidatingDriveFolders(false);
            setIsProcessing(false);
            setStatusMessage('');
          }
        }
      });
    };

    /** 針對單一成員立即補發／同步管理員共用 Drive 與年度子資料夾寫入權限 */
    const handleSyncMemberDrive = async (member: WorkspaceMember) => {
      if (
        !ensurePermission(
          workspaceAccess.role === 'admin' && workspaceAccess.status === 'authorized',
          '僅系統管理員可同步成員共用 Google Drive 寫入權限。'
        )
      ) {
        return;
      }
      const activeToken = await requireToken();
      if (!activeToken) return;

      const linkedSheetId =
        extractSpreadsheetIdFromUrl(createdSheetUrl) ||
        cases.find((c) => c.spreadsheetId)?.spreadsheetId ||
        undefined;

      try {
        const { rootId } = await resolveEffectiveSharedDriveRootId();
        if (!rootId) {
          const setupRes = await setupSharedTeamDriveRoot(
            activeToken,
            teamMembers,
            undefined,
            { spreadsheetId: linkedSheetId }
          );
          const ownerEmail = normalizeEmail(
            user?.email || firebaseUser?.email || BOOTSTRAP_ADMIN_EMAIL
          );
          const nextConfig: TeamWorkspaceDriveConfig = {
            sharedDriveRootFolderId: setupRes.rootFolderId,
            sharedDriveRootFolderUrl: setupRes.rootFolderUrl,
            sharedDriveOwnerEmail: ownerEmail
          };
          await saveSharedTeamDriveMeta(nextConfig);
          setSharedDriveConfig(nextConfig);

          const failed = setupRes.failedMembers.find(
            (f) => normalizeEmail(f.email) === normalizeEmail(member.email)
          );
          if (failed) {
            showToast(
              `共用總目錄已鎖定，但「${member.displayName}（${member.email}）」Drive 權限派發失敗：${failed.reason}`,
              'error'
            );
            return;
          }
          showToast(
            `已鎖定管理員共用總目錄並同步「${member.displayName}（${member.email}）」的 Drive 寫入權限！`,
            'success',
            { url: setupRes.rootFolderUrl, label: '開啟共用總目錄' }
          );
          return;
        }

        const outcome = await syncSingleMemberDriveAccess(
          activeToken,
          rootId,
          member,
          { spreadsheetId: linkedSheetId }
        );
        if (outcome.status === 'failed') {
          showToast(
            `同步「${member.displayName}（${member.email}）」Drive 權限失敗：${outcome.reason || '請確認該 Email 為有效 Google 帳號'}`,
            'error'
          );
        } else if (outcome.status === 'skipped') {
          showToast(
            `「${member.displayName}（${member.email}）」已擁有管理員共用 Drive 完整權限。`,
            'info'
          );
        } else {
          showToast(
            `已同步「${member.displayName}（${member.email}）」之共用 Drive、各年度採購案資料夾及總控表權限！`,
            'success'
          );
        }
      } catch (err: any) {
        handleWorkspaceApiError(`同步 ${member.email} Google Drive 權限`, err);
      }
    };

  // 1. 更新單一流程節點日期或啟用狀態
  const handleUpdateNode = (caseId: string, nodeCode: string, patch: Partial<TimelineNode>) => {
    const targetCase = cases.find(c => c.id === caseId);
    if (
      !ensurePermission(
        canUserEditCase(workspaceAccess, targetCase),
        '您目前的角色或權限僅可檢視／編修本人承辦案件，無法修改此案節點。'
      )
    ) {
      return;
    }
    updateNode(caseId, nodeCode, patch);
    showToast(`節點 ${nodeCode} 更新完成`, 'info');
  };

  // 1-B. 檢核 Google Drive 資料夾內是否已有對應檔案，方才認定節點已完成
  const handleVerifyAndCompleteNode = async (caseItem: ProcurementCase, node: TimelineNode) => {
    if (
      !ensurePermission(
        canUserEditCase(workspaceAccess, caseItem),
        '您目前沒有此採購案之節點編輯與 Drive 檢核權限。'
      )
    ) {
      return;
    }
    const token = await requireToken();
    if (!token) return;

    setVerifyingNodeCode(node.code);
    try {
      const { rootId } = await resolveEffectiveSharedDriveRootId();
      const res = await verifySingleNodeInDrive(caseItem, node, token, rootId);

      if (!res.caseFolderFound) {
        showToast(
          `尚未在 Google Drive 找到案號「${caseItem.caseNumber}」資料夾，請先建立雲端目錄並放入「${node.code}${node.name}」檔案後再檢核。`,
          'error'
        );
        return;
      }

      if (res.caseFolderId && res.caseFolderUrl && !caseItem.driveRootFolderId) {
        attachDriveFolderToCase(caseItem.id, res.caseFolderId, res.caseFolderUrl);
      }

      if (!res.subfolderFound) {
        showToast(
          `案號資料夾中尚無「${res.subfolderName || node.driveSubfolderName}」子目錄，請先建立並放入檔案。`,
          'error',
          res.caseFolderUrl ? { url: res.caseFolderUrl, label: '開啟案件資料夾' } : undefined
        );
        return;
      }

      if (!res.matched || !res.matchedFile) {
        showToast(
          `資料夾「${res.subfolderName}」內尚未查得「${node.code}」或「${node.name}」相關檔案（例如檔名可改為：${node.code}${node.name.slice(0, 6)}），資料夾內需有該檔案方可算已完成。`,
          'error',
          res.subfolderUrl ? { url: res.subfolderUrl, label: '開啟資料夾檢查/上傳' } : undefined
        );
        return;
      }

      const fileDate = formatDriveModifiedDate(res.matchedFile.modifiedTime);

      updateNode(caseItem.id, node.code, {
        actualDate: node.actualDate || fileDate,
        driveMatchedFileName: res.matchedFile.name,
        driveMatchedFileUrl: res.matchedFile.webViewLink,
        driveUrl: res.matchedFile.webViewLink,
        driveVerifiedAt: new Date().toISOString()
      });

      showToast(
        `✅ 已於「${res.subfolderName}」核對檔案「${res.matchedFile.name}」，節點 ${node.code} 已認定為完成！`,
        'success',
        { url: res.matchedFile.webViewLink, label: '檢視檔案' }
      );
    } catch (err: any) {
      handleWorkspaceApiError('檢查 Google Drive 檔案', err);
    } finally {
      setVerifyingNodeCode(null);
    }
  };

  // 1-C. 整案 22 節點一鍵比對 Google Drive 01~05 子資料夾，同步完成狀態（無檔案者不認定完成）
  const handleSyncAllNodesFromDrive = async (caseItem: ProcurementCase) => {
    if (
      !ensurePermission(
        canUserEditCase(workspaceAccess, caseItem),
        '您目前沒有此採購案之全案 Drive 同步檢核權限。'
      )
    ) {
      return;
    }
    const token = await requireToken();
    if (!token) return;

    setIsDriveVerifying(true);
    try {
      const { rootId } = await resolveEffectiveSharedDriveRootId();
      const res = await verifyCaseNodesWithDrive(caseItem, token, rootId);
      if (!res.caseFolderFound) {
        showToast(
          `雲端硬碟「📁 採購管理總目錄」尚未找到「${caseItem.caseNumber}」資料夾，請先點擊建立 Drive 標準目錄。`,
          'error'
        );
        return;
      }

      const nowIso = new Date().toISOString();
      const todayStr = formatDate(new Date());

      const updatedNodes: TimelineNode[] = caseItem.nodes.map((node) => {
        if (!node.isEnabled) return node;
        const result = res.nodeResults[node.code];
        if (result?.matched && result.matchedFile) {
          const fileDate = formatDriveModifiedDate(result.matchedFile.modifiedTime);
          return {
            ...node,
            actualDate: node.actualDate || fileDate,
            driveMatchedFileName: result.matchedFile.name,
            driveMatchedFileUrl: result.matchedFile.webViewLink,
            driveUrl: result.matchedFile.webViewLink,
            driveVerifiedAt: nowIso
          };
        }
        return {
          ...node,
          actualDate: undefined,
          driveMatchedFileName: undefined,
          driveMatchedFileUrl: undefined,
          driveVerifiedAt: nowIso
        };
      });

      applyCaseNodesBatch(caseItem.id, updatedNodes, res.caseFolderId, res.caseFolderUrl);

      showToast(
        `已完成 Google Drive 資料夾檔案核對：共有 ${res.verifiedCount} 個節點備齊檔案（已完成），${res.missingCount} 個節點尚缺對應檔案。`,
        res.verifiedCount > 0 ? 'success' : 'info',
        res.caseFolderUrl ? { url: res.caseFolderUrl, label: '開啟 Drive 目錄' } : undefined
      );
    } catch (err: any) {
      handleWorkspaceApiError('同步檢核 Google Drive', err);
    } finally {
      setIsDriveVerifying(false);
    }
  };

  // 1-D. 一鍵批次比對「具編修權限之採購案件」的 Google Drive 01~05 資料夾檔案，一次更新節點完成狀態
  const handleSyncAllCasesFromDrive = async () => {
    if (cases.length === 0) {
      showToast('目前尚無任何採購案件可供檢核。', 'info');
      return;
    }

    const editableCases = cases.filter(c => canUserEditCase(workspaceAccess, c));
    if (editableCases.length === 0) {
      showToast(
        '您目前沒有可編修的採購案件可供 Drive 同步檢核（可由管理員指派承辦人或調整權限）。',
        'error'
      );
      return;
    }

    const token = await requireToken();
    if (!token) return;

    setIsDriveVerifying(true);
    setIsProcessing(true);
    setStatusMessage(`正在批次比對 ${editableCases.length} 件可編修採購案之 Google Drive 資料夾檔案...`);

    try {
      const nowIso = new Date().toISOString();

      let checkedCasesCount = 0;
      let missingFolderCases = 0;
      let failedCases = 0;
      let totalVerifiedNodes = 0;
      let totalMissingNodes = 0;

      const bulkUpdates: Array<{
        caseId: string;
        updatedNodes: TimelineNode[];
        folderId?: string;
        folderUrl?: string;
      }> = [];

      const { rootId: effectiveRootId } = await resolveEffectiveSharedDriveRootId();

      // 以每批 3 件並行檢核，兼顧速度與 Google Drive API 速率限制
      const batchSize = 3;
      for (let i = 0; i < editableCases.length; i += batchSize) {
        const chunk = editableCases.slice(i, i + batchSize);
        setStatusMessage(
          `正在檢核 Google Drive 雲端檔案（${Math.min(i + chunk.length, editableCases.length)} / ${editableCases.length} 件採購案）...`
        );

        const chunkResults = await Promise.all(
          chunk.map(async (caseItem) => {
            try {
              const res = await verifyCaseNodesWithDrive(caseItem, token, effectiveRootId);
              return { caseItem, res, error: null as Error | null };
            } catch (err: any) {
              return { caseItem, res: null, error: err as Error };
            }
          })
        );

        for (const { caseItem, res, error } of chunkResults) {
          if (error || !res) {
            failedCases++;
            continue;
          }
          if (!res.caseFolderFound) {
            missingFolderCases++;
            continue;
          }

          checkedCasesCount++;
          totalVerifiedNodes += res.verifiedCount;
          totalMissingNodes += res.missingCount;

          const updatedNodes: TimelineNode[] = caseItem.nodes.map((node) => {
            if (!node.isEnabled) return node;
            const result = res.nodeResults[node.code];
            if (result?.matched && result.matchedFile) {
              const fileDate = formatDriveModifiedDate(result.matchedFile.modifiedTime);
              return {
                ...node,
                actualDate: node.actualDate || fileDate,
                driveMatchedFileName: result.matchedFile.name,
                driveMatchedFileUrl: result.matchedFile.webViewLink,
                driveUrl: result.matchedFile.webViewLink,
                driveVerifiedAt: nowIso
              };
            }
            return {
              ...node,
              actualDate: undefined,
              driveMatchedFileName: undefined,
              driveMatchedFileUrl: undefined,
              driveVerifiedAt: nowIso
            };
          });

          bulkUpdates.push({
            caseId: caseItem.id,
            updatedNodes,
            folderId: res.caseFolderId,
            folderUrl: res.caseFolderUrl
          });
        }
      }

      if (bulkUpdates.length > 0) {
        applyBulkCaseNodesBatch(bulkUpdates);
      }

      if (checkedCasesCount === 0 && failedCases === 0) {
        showToast(
          `尚未在 Google Drive「📁 採購管理總目錄」查得任何案件資料夾（共 ${missingFolderCases} 件尚未建立雲端目錄）。`,
          'info'
        );
      } else {
        const extraNotes: string[] = [];
        if (missingFolderCases > 0) extraNotes.push(`${missingFolderCases} 件尚未建立 Drive 目錄`);
        if (failedCases > 0) extraNotes.push(`${failedCases} 件讀取異常`);
        const suffix = extraNotes.length > 0 ? `（${extraNotes.join('、')}）` : '';

        showToast(
          `全案 Drive 檔案檢核完成：已核對 ${checkedCasesCount} 件採購案，共 ${totalVerifiedNodes} 個節點備齊檔案（已完成）、${totalMissingNodes} 個節點尚缺檔案${suffix}。`,
          totalVerifiedNodes > 0 ? 'success' : 'info'
        );
      }
    } catch (err: any) {
      handleWorkspaceApiError('批次檢核 Google Drive', err);
    } finally {
      setIsDriveVerifying(false);
      setIsProcessing(false);
      setStatusMessage('');
    }
  };

  // 2. 開啟看板階段推進／退回檢核彈窗
  const handleOpenStageTransition = (
    caseItem: ProcurementCase,
    targetStageId: StageId,
    direction: 'forward' | 'backward'
  ) => {
    if (
      !ensurePermission(
        canUserEditCase(workspaceAccess, caseItem),
        '您目前沒有變更此採購案階段之權限。'
      )
    ) {
      return;
    }
    const targetStage = STAGES.find(s => s.id === targetStageId);
    if (!targetStage) return;

    setStageTransition({
      isOpen: true,
      direction,
      caseItem,
      targetStage
    });
  };

  // 確認執行階段推進或退回
  const handleConfirmStageTransition = ({
    caseId,
    targetStageId,
    markCurrentNodesComplete,
    verifiedMatches,
    transitionNote
  }: {
    caseId: string;
    targetStageId: StageId;
    markCurrentNodesComplete: boolean;
    verifiedMatches?: Record<string, { name: string; webViewLink: string; modifiedTime?: string }>;
    transitionNote?: string;
  }) => {
    const targetStageDef = transitionStage({
      caseId,
      targetStageId,
      direction: stageTransition.direction,
      markCurrentNodesComplete,
      verifiedMatches,
      transitionNote
    });
    if (!targetStageDef) return;

    setStageTransition(prev => ({ ...prev, isOpen: false }));
    const actionLabel = stageTransition.direction === 'backward' ? '已退回至' : '已推進至';
    const offlineSyncHint = !firebaseUser ? '（尚未登入 Google，目前僅暫存本機）' : '';
    showToast(
      `採購案${actionLabel}「${targetStageDef.name}」${offlineSyncHint}`,
      stageTransition.direction === 'backward' ? 'info' : 'success'
    );
  };

  // 3. 儲存新增或編輯之採購案（新案勾選同步建檔時，一併於共用 Google Drive 建立 01～05 標準目錄）
  const handleSaveCase = async (
    newOrUpdatedCase: ProcurementCase,
    options?: { autoCreateDriveFolder?: boolean }
  ) => {
    const isExisting = cases.some(c => c.id === newOrUpdatedCase.id);
    if (isExisting) {
      if (
        !ensurePermission(
          canUserEditCase(workspaceAccess, newOrUpdatedCase),
          '您目前沒有編輯此採購案之權限。'
        )
      ) {
        return;
      }
    } else if (
      !ensurePermission(
        workspaceAccess.permissions.canCreateCase,
        '您目前的權限角色無法新增採購案件。'
      )
    ) {
      return;
    }
    saveCase(newOrUpdatedCase);
    setSelectedCaseId(newOrUpdatedCase.id);

    if (!isExisting && options?.autoCreateDriveFolder && !newOrUpdatedCase.driveRootFolderId) {
      const lockKey = `case-tree::${newOrUpdatedCase.id}`;
      if (driveCreationInFlightRef.current.has(lockKey)) {
        return;
      }
      driveCreationInFlightRef.current.add(lockKey);
      try {
        const driveTarget = await ensureTeamDriveTargetReady('建立共用 Google Drive 採購目錄');
        if (!driveTarget.ok) {
          return;
        }
        const token = await requireToken();
        if (!token) {
          showToast(
            `採購標案「${newOrUpdatedCase.caseName}」已儲存！如需同步建立共用 Drive 資料夾，請授權 Google 後於看板點擊「建立雲端目錄」。`,
            'info'
          );
          return;
        }
        setIsProcessing(true);
        setStatusMessage(`正在於共用 Google Drive 建立「${newOrUpdatedCase.caseNumber}」標準採購目錄...`);
        const yearLabel = resolveCaseYearFolderLabel(
          newOrUpdatedCase.fiscalYear,
          newOrUpdatedCase.caseNumber
        );
        const res = await createProcurementDriveFolderTree(
          newOrUpdatedCase.caseNumber,
          newOrUpdatedCase.caseName,
          token,
          yearLabel,
          driveTarget.sharedRootId,
          buildTeamDrivePermissionOptions(
            newOrUpdatedCase,
            driveTarget.ownerEmail,
            driveTarget.requireSharedTeamRoot
          )
        );
        attachDriveFolderToCase(newOrUpdatedCase.id, res.caseFolderId, res.caseFolderUrl);
        await autoBindAdminSharedRootIfNeeded(res.rootFolderId, token);
        showToast(
          `已建立「${newOrUpdatedCase.caseName}」並同步完成共用 Google Drive 標準採購資料夾！`,
          'success',
          { url: res.caseFolderUrl, label: '開啟 Drive 資料夾' }
        );
      } catch (err: any) {
        handleWorkspaceApiError('儲存案件並建立共用 Drive 資料夾', err);
      } finally {
        driveCreationInFlightRef.current.delete(lockKey);
        setIsProcessing(false);
        setStatusMessage('');
      }
      return;
    }

    const offlineSyncHint = !firebaseUser ? '（尚未登入 Google，目前僅暫存本機）' : '';
    showToast(`採購標案「${newOrUpdatedCase.caseName}」已儲存並連動預算額度${offlineSyncHint}！`, 'success');
  };

  // 4. 更新採購案之履約付款週期與分期核銷明細（即時同步預算使用率）
  const handleUpdateCaseBilling = (
    caseId: string,
    patch: Partial<Pick<ProcurementCase, 'paymentFrequency' | 'contractStartDate' | 'contractEndDate' | 'installments'>>
  ) => {
    const targetCase = cases.find(c => c.id === caseId);
    if (
      !ensurePermission(
        canUserEditBilling(workspaceAccess, targetCase),
        '您目前沒有修改履約分期與核銷明細之權限。'
      )
    ) {
      return;
    }
    updateCaseBilling(caseId, patch);
    showToast('履約分期計價已更新，並即時同步預算實支使用率', 'info');
  };

  // 更新單筆分期核銷狀態（從預算與核銷總控列表一鍵核銷使用）
  const handleUpdateSingleInstallment = (
    caseId: string,
    installmentId: string,
    patch: Partial<PerformancePaymentInstallment>
  ) => {
    const targetCase = cases.find(c => c.id === caseId);
    if (
      !ensurePermission(
        canUserEditBilling(workspaceAccess, targetCase),
        '您目前沒有執行核銷撥付之權限。'
      )
    ) {
      return;
    }
    updateSingleInstallment(caseId, installmentId, patch);
    showToast('已完成本期核銷撥付並更新年度預算執行率！', 'success');
  };

  // 4-B. 更新採購案「驗收後後續擴充」設定與 6 階段擴充期程（採購法第22條第1項第7款）
  const handleUpdateCaseFollowOn = (caseId: string, info: FollowOnExpansionInfo) => {
    const targetCase = cases.find(c => c.id === caseId);
    if (
      !ensurePermission(
        canUserEditCase(workspaceAccess, targetCase),
        '您目前沒有修改此採購案後續擴充設定與期程之權限。'
      )
    ) {
      return;
    }
    updateCaseFollowOn(caseId, info);
    showToast('已更新驗收後後續擴充設定與擴充期程！', 'success');
  };

  // 4-C. 開啟「代入上年度未履約完成採購案件」挑選建案流程
  const handleOpenCarryoverPicker = () => {
    if (
      !ensurePermission(
        workspaceAccess.permissions.canCreateCase,
        '您目前的權限角色無法新增或代入跨年度採購案件。'
      )
    ) {
      return;
    }
    setEditingCase(null);
    setPrefillBudgetForNewCase(null);
    setPrefillCaseForNewCase(null);
    setPrefillCaseMode('carryover');
    setIsNewCaseOpen(true);
  };

  // 4-D. 依既有案件驗收後保留之後續擴充權利，一鍵衍生建立新年度後續擴充採購子案
  const handleCreateFollowOnChild = (parentCase: ProcurementCase) => {
    if (
      !ensurePermission(
        workspaceAccess.permissions.canCreateCase,
        '您目前的權限角色無法衍生建立後續擴充採購案件。'
      )
    ) {
      return;
    }
    setIsDetailOpen(false);
    setEditingCase(null);
    setPrefillBudgetForNewCase(null);
    setPrefillCaseForNewCase(parentCase);
    setPrefillCaseMode('follow_on');
    setIsNewCaseOpen(true);
  };

  // 5. 刪除採購案（附確認視窗，並同步將 Google Drive 資料夾移至垃圾桶＋於 Google Sheets 留下 Case_History 歷程）
  const handleDeleteCase = async (caseId: string) => {
    if (
      !ensurePermission(
        workspaceAccess.permissions.canDeleteCase,
        '僅系統管理員或具刪除權限者可刪除採購標案。'
      )
    ) {
      return;
    }
    const targetCase = cases.find(c => c.id === caseId);
    if (!targetCase) return;

    const linkedBudget = budgets.find(b => b.id === targetCase.budgetItemId);
    const billingStats = computeCaseReimbursementStats(targetCase);
    const effectiveSpreadsheetId =
      targetCase.spreadsheetId ||
      cases.find(c => c.spreadsheetId)?.spreadsheetId ||
      extractSpreadsheetIdFromUrl(createdSheetUrl);
    const liveToken = getCachedAccessToken() || accessToken;

    const details: string[] = [
      `本機與預算連動：移除標案主檔並釋放「${linkedBudget?.budgetCode || '未綁定科目'}」佔用額度`
    ];

    if (liveToken) {
      details.push(
        `Google Drive 同步清理：將「${targetCase.caseNumber}_${targetCase.caseName.substring(0, 18)}」資料夾及內部子目錄移至垃圾桶`
      );
      details.push(
        effectiveSpreadsheetId
          ? 'Google Sheets 留存歷程：寫入【Case_History】刪除稽核紀錄，並於【Case_Master】標記已刪除狀態'
          : '刪除歷程留存：寫入本機刪除歷程（下次匯出 Google Sheets 時自動帶入【Case_History】）'
      );
    } else {
      details.push(
        '⚠️ 目前尚未登入 Google 帳號：直接確認僅會刪除本機資料與暫存歷程，無法同步清理 Drive 資料夾或寫入 Google Sheets！建議先登入 Google 再刪除。'
      );
    }

    setConfirmConfig({
      isOpen: true,
      title: '刪除採購標案確認（連動雲端硬碟與歷程）',
      description: `確定要刪除標案「${targetCase.caseNumber} - ${targetCase.caseName}」嗎？此動作會移除該案件並釋放預算動支額度，同時處理 Google 雲端資料夾與試算表歷程。`,
      details,
      isDestructive: true,
      confirmLabel: liveToken ? '確認刪除並同步雲端' : '僅刪除本機資料',
      onConfirm: async () => {
        setIsProcessing(true);
        setStatusMessage('正在刪除案件、清理 Google Drive 資料夾並寫入 Google Sheet 歷程...');
        const token = getCachedAccessToken() || accessToken;

        let driveCleanupStatus = '尚未登入 Google（僅刪除本機）';
        let driveDeleted = false;
        let sheetLogged = false;
        let sheetUrlToOpen: string | undefined;
        let cloudErrorMsg = '';

        try {
          // 1. 若已登入 Google，同步將對應 Google Drive 資料夾移至垃圾桶
          if (token) {
            try {
              const { rootId: effectiveRootId } = await resolveEffectiveSharedDriveRootId();
              const driveRes = await trashProcurementCaseFolder(
                {
                  caseNumber: targetCase.caseNumber,
                  caseName: targetCase.caseName,
                  driveRootFolderId: targetCase.driveRootFolderId
                },
                token,
                effectiveRootId
              );
              if (driveRes.deleted) {
                driveDeleted = true;
                driveCleanupStatus = `已移至 Drive 垃圾桶 (${driveRes.folderName || targetCase.caseNumber})`;
              } else {
                driveCleanupStatus = driveRes.reason || '雲端硬碟無對應資料夾';
              }
            } catch (driveErr: any) {
              driveCleanupStatus = `Drive 清理失敗: ${driveErr.message}`;
              cloudErrorMsg += `Drive 資料夾刪除失敗（${driveErr.message}）；`;
            }
          }

          // 2. 組合歷程稽核快照
          const now = new Date();
          const rocDateTime = `${formatDate(now)} ${now.toTimeString().slice(0, 8)}`;
          const historyEntry: CaseHistoryEntry = {
            id: `hist-${Date.now()}`,
            timestamp: now.toISOString(),
            rocDateTime,
            action: 'deleted',
            fiscalYear: targetCase.fiscalYear || 115,
            budgetCode: linkedBudget?.budgetCode || '未綁定',
            caseNumber: targetCase.caseNumber,
            caseName: targetCase.caseName,
            category: targetCase.category,
            budgetAmount: targetCase.budgetAmount,
            awardAmount: targetCase.awardAmount,
            reimbursedAmount: billingStats.totalReimbursed,
            lastStageName: targetCase.currentStageName,
            contractorName: targetCase.contractorName,
            driveCleanupStatus,
            operatorEmail: user?.email || undefined,
            note: `原預算 NT$ ${targetCase.budgetAmount.toLocaleString()} / 已核銷 ${billingStats.reimbursementRate}%`
          };

          // 3. 若已登入 Google 且有總控試算表，寫入 Case_History 並標記 Case_Master
          if (token && effectiveSpreadsheetId) {
            try {
              const sheetRes = await recordCaseDeletionInSheet(effectiveSpreadsheetId, historyEntry, token);
              sheetLogged = sheetRes.historyAppended;
              sheetUrlToOpen = sheetRes.spreadsheetUrl;
            } catch (sheetErr: any) {
              cloudErrorMsg += `Sheet 歷程寫入失敗（${sheetErr.message}）`;
            }
          }

          // 4. 保留本機刪除歷程並移除本機案件主檔
          appendCaseHistory(historyEntry);
          deleteCase(caseId);

          if (activeDetailCaseId === caseId) {
            setIsDetailOpen(false);
            setActiveDetailCaseId(null);
          }
          if (selectedCaseId === caseId) {
            const remaining = cases.filter(c => c.id !== caseId);
            setSelectedCaseId(remaining[0]?.id || '');
          }

          setConfirmConfig(prev => ({ ...prev, isOpen: false }));

          if (cloudErrorMsg) {
            showToast(`已刪除本機案件 ${targetCase.caseNumber}，但雲端同步部分異常：${cloudErrorMsg}`, 'error');
          } else if (token) {
            const summaryParts = [
              `已刪除案件 ${targetCase.caseNumber}`,
              driveDeleted ? 'Drive 資料夾已移至垃圾桶' : '雲端無殘留資料夾',
              sheetLogged ? 'Sheet 已寫入 Case_History 歷程' : '已記錄於本機歷程'
            ];
            showToast(
              summaryParts.join(' · '),
              'success',
              sheetUrlToOpen ? { url: sheetUrlToOpen, label: '檢視 Sheet 歷程' } : undefined
            );
          } else {
            showToast(`已刪除本機案件 ${targetCase.caseNumber}（尚未登入 Google，已保留本機刪除歷程）`, 'info');
          }
        } finally {
          setIsProcessing(false);
          setStatusMessage('');
        }
      }
    });
  };

  // 6. 新增／更新預算項目
  const handleSaveBudgetItem = (item: BudgetItem) => {
    if (
      !ensurePermission(
        workspaceAccess.permissions.canManageBudgets,
        '您目前的權限角色無法新增或編輯年度預算科目。'
      )
    ) {
      return;
    }
    saveBudgetItem(item);
    showToast(`預算科目「${item.budgetCode} ${item.subjectName}」已儲存！`, 'success');
  };

  // 批次匯入／結轉預算項目（Upsert）
  const handleImportBudgetItems = (imported: BudgetItem[]) => {
    if (
      !ensurePermission(
        workspaceAccess.permissions.canManageBudgets,
        '您目前的權限角色無法批次匯入年度預算科目。'
      )
    ) {
      return;
    }
    importBudgetItems(imported);
    showToast(`已成功匯入／更新 ${imported.length} 筆年度預算項目！`, 'success');
  };

  // 刪除預算項目
  const handleDeleteBudgetItem = (budgetId: string) => {
    if (
      !ensurePermission(
        workspaceAccess.permissions.canManageBudgets,
        '您目前的權限角色無法刪除年度預算科目。'
      )
    ) {
      return;
    }
    const target = budgets.find(b => b.id === budgetId);
    if (!target) return;
    const linkedCount = cases.filter(c => c.budgetItemId === budgetId).length;

    setConfirmConfig({
      isOpen: true,
      title: '刪除年度預算項目確認',
      description: `確定要刪除「${target.budgetCode} - ${target.subjectName}」嗎？${
        linkedCount > 0 ? `目前有 ${linkedCount} 件採購案綁定此科目，刪除後將解除綁定。` : ''
      }`,
      isDestructive: true,
      confirmLabel: '確認刪除',
      onConfirm: () => {
        deleteBudgetItem(budgetId);
        if (linkedCount > 0) {
          unbindBudgetFromCases(budgetId);
        }
        setConfirmConfig(prev => ({ ...prev, isOpen: false }));
        showToast(`已刪除預算項目 ${target.budgetCode}`, 'info');
      }
    });
  };

  // 批次刪除多個選取之預算項目（同步解除採購案綁定）
  const handleBatchDeleteBudgets = (budgetIds: string[]) => {
    if (
      !ensurePermission(
        workspaceAccess.permissions.canManageBudgets,
        '您目前的權限角色無法批次刪除年度預算科目。'
      )
    ) {
      return;
    }
    if (budgetIds.length === 0) return;
    const idSet = new Set(budgetIds);
    const affectedCases = cases.filter(c => c.budgetItemId && idSet.has(c.budgetItemId));

    setConfirmConfig({
      isOpen: true,
      title: `批次刪除 ${budgetIds.length} 筆年度預算項目`,
      description: `確定要刪除勾選的 ${budgetIds.length} 筆預算項目嗎？${
        affectedCases.length > 0
          ? `其中共有 ${affectedCases.length} 件採購案綁定這些科目，刪除後將自動解除綁定（之後仍可透過「PDF 清冊 / 匯入預算」一鍵重新建置）。`
          : '刪除後如須復原，仍可隨時透過「PDF 清冊 / 匯入預算」重新建置。'
      }`,
      isDestructive: true,
      confirmLabel: `確認刪除 ${budgetIds.length} 筆`,
      onConfirm: () => {
        batchDeleteBudgetItems(budgetIds);
        budgetIds.forEach(bid => unbindBudgetFromCases(bid));
        setConfirmConfig(prev => ({ ...prev, isOpen: false }));
        showToast(`已批次刪除 ${budgetIds.length} 筆預算項目`, 'info');
      }
    });
  };

  // 7. Google Drive：建立標準採購目錄樹
  const handleCreateDriveFolder = async (caseItem: ProcurementCase) => {
    if (
      !ensurePermission(
        canUserEditCase(workspaceAccess, caseItem),
        '您目前沒有為此採購案建立 Google Drive 目錄之權限。'
      )
    ) {
      return;
    }
    const preCheck = await ensureTeamDriveTargetReady('建立 Google Drive 採購目錄');
    if (!preCheck.ok) return;

    const token = await requireToken();
    if (!token) return;

    const targetOwnerNotice = preCheck.sharedRootId
      ? `團隊共用管理員（${preCheck.ownerEmail}）的 Google 雲端硬碟「📁 採購管理總目錄」`
      : '管理員的 Google 雲端硬碟';

    const folderYearLabel = resolveCaseYearFolderLabel(caseItem.fiscalYear, caseItem.caseNumber);

    const lockKey = `case-tree::${caseItem.id}`;
    if (driveCreationInFlightRef.current.has(lockKey)) {
      return;
    }

    setConfirmConfig({
      isOpen: true,
      title: '在 Google Drive 建立標準採購目錄結構',
      description: `將為標案「${caseItem.caseNumber}」在 ${targetOwnerNotice} 建立標準 5 大子資料夾：`,
      details: [
        `📁 採購管理總目錄/${folderYearLabel}年度採購案/${caseItem.caseNumber}_${caseItem.caseName.substring(0, 20)}/`,
        '📁 01_需求簽核 (詢價單、規格書、底價簽)',
        '📁 02_招標公告 (公告公報截圖、投標須知)',
        '📁 03_評選決標 (評選會議紀錄、決標紀錄)',
        '📁 04_契約履約 (合約書、保證金收據)',
        '📁 05_驗收結案 (竣工報告、驗收紀錄、結算證明書)'
      ],
      confirmLabel: '確認在雲端硬碟建立',
      onConfirm: async () => {
        if (driveCreationInFlightRef.current.has(lockKey)) {
          return;
        }
        driveCreationInFlightRef.current.add(lockKey);
        try {
          const driveTarget = await ensureTeamDriveTargetReady('建立 Google Drive 採購目錄');
          if (!driveTarget.ok) {
            setConfirmConfig(prev => ({ ...prev, isOpen: false }));
            return;
          }
          const activeToken = await requireToken();
          if (!activeToken) return;
          setConfirmConfig(prev => ({ ...prev, isOpen: false }));
          setIsProcessing(true);
          setStatusMessage('正在共用 Google Drive 建立標準採購目錄結構...');
          const res = await createProcurementDriveFolderTree(
            caseItem.caseNumber,
            caseItem.caseName,
            activeToken,
            folderYearLabel,
            driveTarget.sharedRootId,
            buildTeamDrivePermissionOptions(
              caseItem,
              driveTarget.ownerEmail,
              driveTarget.requireSharedTeamRoot
            )
          );

          attachDriveFolderToCase(caseItem.id, res.caseFolderId, res.caseFolderUrl);
          await autoBindAdminSharedRootIfNeeded(res.rootFolderId, activeToken);

          showToast('Google Drive 共用採購資料夾結構建立成功！', 'success', {
            url: res.caseFolderUrl,
            label: '開啟 Drive 資料夾'
          });
        } catch (e: any) {
          handleWorkspaceApiError('建立 Google Drive 資料夾', e);
        } finally {
          driveCreationInFlightRef.current.delete(lockKey);
          setIsProcessing(false);
          setStatusMessage('');
        }
      }
    });
  };

  // 8. Google Sheets：建立並同步六工作表採購預算與動態視覺化總控庫
  const handleExportGoogleSheet = async () => {
    if (
      !ensurePermission(
        workspaceAccess.permissions.canExportWorkspace,
        '您目前的權限角色無法建立／同步 6 表 Google Sheet 總控庫。'
      )
    ) {
      return;
    }
    const preCheck = await ensureTeamDriveTargetReady('建立 Google Sheet 總控庫');
    if (!preCheck.ok) return;

    const token = await requireToken();
    if (!token) return;

    setConfirmConfig({
      isOpen: true,
      title: '在 Google 雲端建立/同步採購預算與動態圖表總控庫',
      description: `將在團隊共用「📁 採購管理總目錄 / ${SYSTEM_DATABASE_FOLDER_NAME}」建立整合試算表，包含完整六個工作表（首頁即為動態視覺化儀表板）：`,
      details: [
        '表 1：【Visual_Dashboard 動態視覺化儀表板】（公式自動彙總並繪製階段、類別與門別圖表）',
        '表 2：【Case_Master 案件主檔】（含歸屬預算代碼、決標額與累計核銷執行率）',
        '表 3：【Case_Timeline 時程細節】（所有案件之 22 個關鍵節點、法定依據與期限）',
        '表 4：【Budget_Master 年度預算總表】（核定額度、去年度對照、動支率與實支使用率）',
        '表 5：【Payment_Reimbursement 履約核銷明細】（按月/季分期請款與15日撥付期限控管）',
        `表 6：【Case_History 採購異動與刪除歷程】（已記錄 ${caseHistory.length} 筆歷史刪除紀錄）`
      ],
      confirmLabel: '建立 Google Sheet (含視覺化圖表)',
      onConfirm: async () => {
        const driveTarget = await ensureTeamDriveTargetReady('建立 Google Sheet 總控庫');
        if (!driveTarget.ok) {
          setConfirmConfig(prev => ({ ...prev, isOpen: false }));
          return;
        }
        const activeToken = await requireToken();
        if (!activeToken) return;
        setConfirmConfig(prev => ({ ...prev, isOpen: false }));
        setIsProcessing(true);
        setStatusMessage('正在透過 Sheets API 建立六工作表並歸檔至系統資料庫子目錄...');
        try {
          const permOptions = buildTeamDrivePermissionOptions(
            undefined,
            driveTarget.ownerEmail,
            driveTarget.requireSharedTeamRoot
          );
          const dbInfo = await ensureSystemDatabaseFolder(
            activeToken,
            driveTarget.sharedRootId,
            permOptions
          );
          const res = await createProcurementSpreadsheet(
            cases,
            activeToken,
            dbInfo.dbFolderId,
            budgets,
            caseHistory
          );
          await syncDriveResourcePermissions(res.spreadsheetId, activeToken, permOptions).catch(
            () => {}
          );
          setCreatedSheetUrl(res.spreadsheetUrl);
          await repository.saveMeta({ sheetUrl: res.spreadsheetUrl });
          const editableIds = new Set(
            cases.filter((c) => canUserEditCase(workspaceAccess, c)).map((c) => c.id)
          );
          attachSpreadsheetToAllCases(res.spreadsheetId, res.spreadsheetUrl, editableIds);
          await autoBindAdminSharedRootIfNeeded(dbInfo.rootFolderId, activeToken);

          showToast(
            `採購預算與視覺化圖表六表總控 Google Sheet 已建立並存放於「${SYSTEM_DATABASE_FOLDER_NAME}」！`,
            'success',
            {
              url: res.spreadsheetUrl,
              label: '立即開啟 Google Sheet'
            }
          );
        } catch (e: any) {
          handleWorkspaceApiError('建立 Google Sheet', e);
        } finally {
          setIsProcessing(false);
          setStatusMessage('');
        }
      }
    });
  };

  // 9. Google Calendar：同步法定期程至日曆
  const handleSyncCalendar = async (caseItem: ProcurementCase) => {
    if (
      !ensurePermission(
        canUserEditCase(workspaceAccess, caseItem),
        '您目前沒有同步此採購案至 Google Calendar 之權限。'
      )
    ) {
      return;
    }
    const token = await requireToken();
    if (!token) return;

    setConfirmConfig({
      isOpen: true,
      title: '同步法定期程至 Google Calendar',
      description: `將為標案「${caseItem.caseNumber}」所有進行中之關鍵節點建立 Google 日曆活動，並設定 7 日前與 1 日前自動提醒通知。`,
      details: [
        '活動標題：【採購案法定期程】案號 - 節點名稱',
        '包含法定條文依據、廠商資訊及預算金額說明',
        '自動設定彈出式與電子郵件提醒'
      ],
      confirmLabel: '確認同步至行事曆',
      onConfirm: async () => {
        const activeToken = await requireToken();
        if (!activeToken) return;
        setConfirmConfig(prev => ({ ...prev, isOpen: false }));
        setIsProcessing(true);
        setStatusMessage('正在寫入 Google Calendar 行事曆事件...');
        try {
          const res = await syncCaseToCalendar(caseItem, activeToken);
          showToast(`已成功將 ${res.syncedCount} 個法定節點期程同步至 Google Calendar！`, 'success');
        } catch (e: any) {
          handleWorkspaceApiError('同步 Google Calendar', e);
        } finally {
          setIsProcessing(false);
          setStatusMessage('');
        }
      }
    });
  };

  // 10. Google Docs：自動產製簽陳或紀錄並歸檔至對應階段資料夾（具防重複檢查）
  const handleCreateDocMemo = async (caseItem: ProcurementCase, templateType: DocTemplateType = 'procurement_memo') => {
    if (
      !ensurePermission(
        canUserEditCase(workspaceAccess, caseItem),
        '您目前沒有為此採購案產製 Google Docs 公文簽陳之權限。'
      )
    ) {
      return;
    }
    const preCheck = await ensureTeamDriveTargetReady('產製 Google Docs 文件並歸檔');
    if (!preCheck.ok) return;

    const token = await requireToken();
    if (!token) return;

    const templateLabels: Record<DocTemplateType, string> = {
      procurement_memo: '採購需求核定簽陳',
      price_floor_memo: '底價核定簽陳單',
      acceptance_record: '正式驗收紀錄表',
      settlement_certificate: '結算驗收證明書草稿'
    };

    const targetSubfolderMap: Record<DocTemplateType, string> = {
      procurement_memo: '📁 01_需求簽核',
      price_floor_memo: '📁 01_需求簽核',
      acceptance_record: '📁 05_驗收結案',
      settlement_certificate: '📁 05_驗收結案'
    };

    const targetSubfolderName = targetSubfolderMap[templateType] || '📁 01_需求簽核';

    setConfirmConfig({
      isOpen: true,
      title: `在 Google Docs 產生「${templateLabels[templateType]}」`,
      description: `將根據標案「${caseItem.caseNumber}」資料，自動存放於團隊共用硬碟對應的階段資料夾【${targetSubfolderName}】中。`,
      details: [
        `標案名稱：${caseItem.caseName}`,
        `目標存放資料夾：${targetSubfolderName}`,
        '自動檢查機制：若該資料夾中已存在同名檔案，將直接開啟既有文件，不會重複建立'
      ],
      confirmLabel: '確認產生文件',
      onConfirm: async () => {
        const driveTarget = await ensureTeamDriveTargetReady('產製 Google Docs 文件並歸檔');
        if (!driveTarget.ok) {
          setConfirmConfig(prev => ({ ...prev, isOpen: false }));
          return;
        }
        const activeToken = await requireToken();
        if (!activeToken) return;
        setConfirmConfig(prev => ({ ...prev, isOpen: false }));
        setIsProcessing(true);
        setStatusMessage(`正在產生文件並存放於「${targetSubfolderName}」...`);
        try {
          const res = await createProcurementDoc(
            caseItem,
            templateType,
            activeToken,
            undefined,
            driveTarget.sharedRootId,
            buildTeamDrivePermissionOptions(
              caseItem,
              driveTarget.ownerEmail,
              driveTarget.requireSharedTeamRoot
            )
          );

          if (res.alreadyExists) {
            showToast(
              `該資料夾（${res.targetSubfolderName}）已有同名檔案，未重複建立。`,
              'info',
              { url: res.documentUrl, label: '開啟既有文件' }
            );
          } else {
            showToast(
              `已成功建立「${res.title}」，並歸檔於「${res.targetSubfolderName}」！`,
              'success',
              { url: res.documentUrl, label: '立即開啟文件' }
            );
          }

          if (res.caseFolderId && (!caseItem.driveRootFolderId || caseItem.driveRootFolderId !== res.caseFolderId)) {
            attachDriveFolderToCase(
              caseItem.id,
              res.caseFolderId,
              res.caseFolderUrl || `https://drive.google.com/drive/folders/${res.caseFolderId}`
            );
          }
          if (!driveTarget.sharedRootId && workspaceAccess.role === 'admin') {
            const resolvedRoot = await resolveProcurementRootFolder(activeToken);
            await autoBindAdminSharedRootIfNeeded(resolvedRoot.id, activeToken);
          }
        } catch (e: any) {
          handleWorkspaceApiError('建立 Google Doc', e);
        } finally {
          setIsProcessing(false);
          setStatusMessage('');
        }
      }
    });
  };

  // 11. Google Forms：產生廠商里程碑提報表單並歸檔於 04_契約履約
  const handleCreateVendorForm = async (caseItem: ProcurementCase) => {
    if (
      !ensurePermission(
        canUserEditCase(workspaceAccess, caseItem),
        '您目前沒有為此採購案建立 Google Form 表單之權限。'
      )
    ) {
      return;
    }
    const preCheck = await ensureTeamDriveTargetReady('建立 Google Form 廠商報驗表單');
    if (!preCheck.ok) return;

    const token = await requireToken();
    if (!token) return;

    setConfirmConfig({
      isOpen: true,
      title: '在 Google Forms 建立廠商里程碑提報表單',
      description: `將為標案「${caseItem.caseNumber}」產生專屬的 Google Form，並自動存放於團隊共用硬碟「📁 04_契約履約」資料夾中。`,
      details: [
        `標案名稱：${caseItem.caseName}`,
        '目標存放資料夾：📁 04_契約履約',
        '自動防重機制：若該資料夾中已存在同名表單，將直接開啟既有表單'
      ],
      confirmLabel: '確認建立表單',
      onConfirm: async () => {
        const driveTarget = await ensureTeamDriveTargetReady('建立 Google Form 廠商報驗表單');
        if (!driveTarget.ok) {
          setConfirmConfig(prev => ({ ...prev, isOpen: false }));
          return;
        }
        const activeToken = await requireToken();
        if (!activeToken) return;
        setConfirmConfig(prev => ({ ...prev, isOpen: false }));
        setIsProcessing(true);
        setStatusMessage('正在呼叫 Google Forms API 建立表單...');
        try {
          const res = await createProcurementVendorForm(
            caseItem,
            activeToken,
            driveTarget.sharedRootId,
            buildTeamDrivePermissionOptions(
              caseItem,
              driveTarget.ownerEmail,
              driveTarget.requireSharedTeamRoot
            )
          );
          if (res.alreadyExists) {
            showToast(
              `該資料夾（${res.targetSubfolderName}）已有同名表單，未重複建立。`,
              'info',
              { url: res.responderUri, label: '開啟既有表單' }
            );
          } else {
            showToast(
              `廠商提報表單「${res.title}」已建立並歸檔於「${res.targetSubfolderName}」！`,
              'success',
              { url: res.responderUri, label: '開啟表單連結' }
            );
          }

          if (res.caseFolderId && (!caseItem.driveRootFolderId || caseItem.driveRootFolderId !== res.caseFolderId)) {
            attachDriveFolderToCase(
              caseItem.id,
              res.caseFolderId,
              res.caseFolderUrl || `https://drive.google.com/drive/folders/${res.caseFolderId}`
            );
          }
          if (!driveTarget.sharedRootId && workspaceAccess.role === 'admin') {
            const resolvedRoot = await resolveProcurementRootFolder(activeToken);
            await autoBindAdminSharedRootIfNeeded(resolvedRoot.id, activeToken);
          }
        } catch (e: any) {
          handleWorkspaceApiError('建立 Google Form', e);
        } finally {
          setIsProcessing(false);
          setStatusMessage('');
        }
      }
    });
  };

  // 12. Google Sites 協作同步：儲存目前進度至 Google Drive（須經使用者明確確認）
  const handleSaveStateToDrive = async () => {
    if (
      !ensurePermission(
        workspaceAccess.permissions.canExportWorkspace,
        '您目前的權限角色無法上傳覆寫全庫雲端快照。'
      )
    ) {
      return;
    }
    const preCheck = await ensureTeamDriveTargetReady('上傳覆寫雲端同步檔');
    if (!preCheck.ok) return;

    const token = await requireToken();
    if (!token) return;

    setConfirmConfig({
      isOpen: true,
      title: '儲存系統最新進度至 Google Drive',
      description:
        `將於團隊共用 Google Drive「📁 採購管理總目錄 / ${SYSTEM_DATABASE_FOLDER_NAME}」建立或覆寫「採購與預算系統雲端同步檔.json」，供 Google Sites 嵌入端與股內同仁同步讀取。`,
      details: [
        `採購案件數：${cases.length} 件`,
        `年度預算項目數：${budgets.length} 筆`,
        '若雲端已存在同名同步檔，將會更新覆寫為目前畫面最新進度並自動歸檔至系統資料庫子資料夾'
      ],
      confirmLabel: '確認上傳覆寫至 Drive',
      onConfirm: async () => {
        const driveTarget = await ensureTeamDriveTargetReady('上傳覆寫雲端同步檔');
        if (!driveTarget.ok) {
          setConfirmConfig(prev => ({ ...prev, isOpen: false }));
          return;
        }
        const activeToken = await requireToken();
        if (!activeToken) return;
        setConfirmConfig(prev => ({ ...prev, isOpen: false }));
        setIsProcessing(true);
        setStatusMessage('正在上傳採購與預算同步檔至 Google Drive...');
        try {
          const res = await saveAppStateToDrive(
            cases,
            budgets,
            activeToken,
            user?.email || undefined,
            driveTarget.sharedRootId,
            {
              requireSharedTeamRoot: driveTarget.requireSharedTeamRoot,
              permissionOptions: buildTeamDrivePermissionOptions(
                undefined,
                driveTarget.ownerEmail,
                driveTarget.requireSharedTeamRoot
              )
            }
          );
          await autoBindAdminSharedRootIfNeeded(res.rootFolderId, activeToken);
          setLastDriveSyncAt(res.updatedAt);
          await repository.saveMeta({ lastDriveSyncAt: res.updatedAt });
          showToast(
            res.isNew ? '已建立雲端同步檔並完成備份！' : '已將最新進度更新同步至 Google Drive！',
            'success',
            { url: res.fileUrl, label: '在 Drive 檢視' }
          );
        } catch (e: any) {
          handleWorkspaceApiError('同步至 Google Drive', e);
        } finally {
          setIsProcessing(false);
          setStatusMessage('');
        }
      }
    });
  };

  // 13. Google Sites 協作同步：從 Google Drive 快照依最新更新時間合併進度（不覆蓋較新雲端案件）
  const handleLoadStateFromDrive = async () => {
    if (
      !ensurePermission(
        workspaceAccess.permissions.canExportWorkspace,
        '您目前的權限角色無法載入合併 Drive 快照資料。'
      )
    ) {
      return;
    }
    const preCheck = await ensureTeamDriveTargetReady('從 Google Drive 載入雲端同步檔');
    if (!preCheck.ok) return;

    const token = await requireToken();
    if (!token) return;

    setConfirmConfig({
      isOpen: true,
      title: '從 Google Drive 快照合併最新資料 (.json)',
      description:
        `將讀取 Google Drive「📁 採購管理總目錄 / ${SYSTEM_DATABASE_FOLDER_NAME} / 採購與預算系統雲端同步檔.json」，並逐案比對 updatedAt 時間戳記：僅合併「新增」或「比目前系統更新」的案件，確保不會誤覆蓋雲端較新進度。`,
      details: [
        '平時登入 Google 後系統已自動同步團隊 Firestore 最新進度',
        '資料比對原則：以更新時間（updatedAt）最新為主，保留團隊雲端較新的承辦人指派與階段紀錄'
      ],
      confirmLabel: '確認依最新時間比對合併',
      isDestructive: false,
      onConfirm: async () => {
        const driveTarget = await ensureTeamDriveTargetReady('從 Google Drive 載入雲端同步檔');
        if (!driveTarget.ok) {
          setConfirmConfig(prev => ({ ...prev, isOpen: false }));
          return;
        }
        const activeToken = await requireToken();
        if (!activeToken) return;
        setConfirmConfig(prev => ({ ...prev, isOpen: false }));
        setIsProcessing(true);
        setStatusMessage('正在從 Google Drive 讀取雲端快照並比對更新時間...');
        try {
          const payload = await loadAppStateFromDrive(
            activeToken,
            driveTarget.sharedRootId,
            { requireSharedTeamRoot: driveTarget.requireSharedTeamRoot }
          );
          if (!payload) {
            showToast('雲端尚未找到「採購與預算系統雲端同步檔.json」，請先執行一次匯出快照或改用「從 Drive 案件資料夾掃描還原」。', 'info');
            return;
          }
          const reconciled = reconcileByLatestTimestamp(
            latestSnapshotRef.current.cases,
            payload.cases as ProcurementCase[],
            latestSnapshotRef.current.budgets,
            payload.budgets as BudgetItem[]
          );
          const migratedCases = replaceAllCases(reconciled.mergedCases, {
            markDirty: true
          });
          const loadedBudgets = reconciled.mergedBudgets;
          replaceAllBudgets(loadedBudgets, { markDirty: true });
          if (migratedCases[0]) setSelectedCaseId(migratedCases[0].id);
          setLastDriveSyncAt(payload.updatedAt);
          await repository.saveMeta({ lastDriveSyncAt: payload.updatedAt });
          const mergeSummary = `新增 ${reconciled.addedFromIncomingCount} 件、更新 ${reconciled.updatedFromIncomingCount} 件、保留雲端較新 ${reconciled.preservedNewerCurrentCount} 件`;
          if (syncSessionRef.current) {
            const syncRes = await syncSessionRef.current.forceSyncNow({
              cases: migratedCases,
              budgets: loadedBudgets,
              caseHistory: latestSnapshotRef.current.caseHistory,
              sheetUrl: latestSnapshotRef.current.sheetUrl,
              lastDriveSyncAt: payload.updatedAt
            });
            if (syncRes.error) {
              showToast(
                `已完成 Drive 時間戳記比對合併（${mergeSummary}），但寫入團隊 Firestore 失敗：${syncRes.error}`,
                'error'
              );
            } else if (migratedCases.length === 0) {
              showToast(
                `Drive 同步檔內僅含 0 件採購案、${loadedBudgets.length} 筆預算。若您的案件資料夾仍在「採購管理總目錄」，請點擊下方「從 Google Drive 案件資料夾／總控表掃描還原案件」救回！`,
                'info'
              );
            } else {
              showToast(
                `已完成 Drive 合併（${mergeSummary}），並同步至團隊 Firestore（共 ${syncRes.cloudCases} 件）！`,
                'success'
              );
            }
          } else {
            showToast(
              `已完成 Drive 快照合併（${mergeSummary}，合計 ${migratedCases.length} 件採購案）！`,
              'success'
            );
          }
        } catch (e: any) {
          handleWorkspaceApiError('從 Google Drive 載入', e);
        } finally {
          setIsProcessing(false);
          setStatusMessage('');
        }
      }
    });
  };

  // 13-B. 從 Google Drive「採購管理總目錄」案件資料夾與「採購預算核銷總控庫」Sheet 掃描還原／跨年度查核遺失案件
  const handleRecoverCasesFromDrive = async (targetFiscalYear?: number) => {
    if (
      !ensurePermission(
        workspaceAccess.permissions.canCreateCase,
        '您目前的權限角色無法掃描還原／查核跨年度採購案件。'
      )
    ) {
      return;
    }
    const driveTarget = await ensureTeamDriveTargetReady('從 Google Drive 掃描查核／還原案件');
    if (!driveTarget.ok) return;

    const token = await requireToken();
    if (!token) return;

    const yearText = typeof targetFiscalYear === 'number' ? `（${targetFiscalYear} 年度）` : '（全年度跨年查核）';
    setIsProcessing(true);
    setStatusMessage(`正在掃描 Google Drive「採購管理總目錄」${yearText}案件資料夾與總控試算表...`);
    try {
      const res = await recoverCasesFromDrive(
        token,
        cases,
        budgets,
        driveTarget.sharedRootId,
        { requireSharedTeamRoot: driveTarget.requireSharedTeamRoot, targetFiscalYear }
      );
      if (res.spreadsheetUrl && !createdSheetUrl) {
        setCreatedSheetUrl(res.spreadsheetUrl);
        await repository.saveMeta({ sheetUrl: res.spreadsheetUrl });
      }

      if (res.recoveredCases.length === 0) {
        showToast(
          `已掃描 ${res.scannedFoldersCount} 個 Drive 案件資料夾${yearText}，該年度案件皆已同步於系統清單中（或 Drive 尚無其他年度案件）。`,
          'info'
        );
        return;
      }

      const ownerUid = firebaseUser?.uid || user?.uid;
      const ownerEmail = normalizeEmail(firebaseUser?.email || user?.email);
      const ownerName = firebaseUser?.displayName || user?.displayName || undefined;

      const stampedRecovered = res.recoveredCases.map((c) => ({
        ...c,
        createdByUid: c.createdByUid || ownerUid,
        createdByEmail: c.createdByEmail || ownerEmail || undefined,
        createdByName: c.createdByName || ownerName
      }));

      const mergedCases = replaceAllCases([...cases, ...stampedRecovered], {
        markDirty: true
      });
      if (!selectedCaseId || !mergedCases.some((c) => c.id === selectedCaseId)) {
        if (stampedRecovered[0]) setSelectedCaseId(stampedRecovered[0].id);
      }

      const needsBudgetFill = stampedRecovered.some((c) => c.budgetAmount === 0);
      const syncMsgParts = [
        `已從 Google Drive 掃描救回 ${stampedRecovered.length} 件採購案`,
        res.verifiedFilesCount > 0 ? `並自動核對還原 ${res.verifiedFilesCount} 項節點檔案` : '',
        res.sheetFound ? '（已比對總控試算表還原金額與廠商）' : ''
      ].filter(Boolean);

      if (syncSessionRef.current) {
        const syncRes = await syncSessionRef.current.forceSyncNow({
          cases: mergedCases,
          budgets,
          caseHistory: latestSnapshotRef.current.caseHistory,
          sheetUrl: res.spreadsheetUrl || latestSnapshotRef.current.sheetUrl,
          lastDriveSyncAt: latestSnapshotRef.current.lastDriveSyncAt
        });
        if (syncRes.error) {
          showToast(
            `${syncMsgParts.join('')}，但自動上傳團隊 Firestore 失敗：${syncRes.error}`,
            'error'
          );
          return;
        }
      }

      showToast(
        needsBudgetFill
          ? `${syncMsgParts.join('')}！請點擊各案「編輯」補填預算金額與綁定科目，並建議順便「上傳覆寫同步檔」。`
          : `${syncMsgParts.join('')}，並已同步寫入團隊雲端資料庫！`,
        'success'
      );
    } catch (e: any) {
      handleWorkspaceApiError('從 Google Drive 資料夾掃描還原', e);
    } finally {
      setIsProcessing(false);
      setStatusMessage('');
    }
  };

  // 14. 本機 JSON 完整備份下載與匯入還原
  const handleDownloadJsonBackup = () => {
    const jsonText = createBackupJsonString(cases, budgets);
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `消防局電信股_採購預算系統備份_${formatDate(new Date())}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast('已下載系統完整備份檔 (.json)', 'success');
  };

  const handleImportJsonBackup = (importedCases: ProcurementCase[], importedBudgets: BudgetItem[]) => {
    if (
      !ensurePermission(
        workspaceAccess.permissions.canExportWorkspace,
        '您目前的權限角色無法還原合併全庫 JSON 備份。'
      )
    ) {
      return;
    }
    setConfirmConfig({
      isOpen: true,
      title: '確認匯入並依最新時間合併 JSON 備份檔',
      description: `即將比對備份檔中的 ${importedCases.length} 件採購案與 ${importedBudgets.length} 筆預算科目（以最新更新時間為主，不會覆蓋雲端較新案件），是否確定執行？`,
      confirmLabel: '確認合併還原資料',
      isDestructive: false,
      onConfirm: async () => {
        const reconciled = reconcileByLatestTimestamp(
          latestSnapshotRef.current.cases,
          importedCases,
          latestSnapshotRef.current.budgets,
          importedBudgets
        );
        const migrated = replaceAllCases(reconciled.mergedCases, { markDirty: true });
        replaceAllBudgets(reconciled.mergedBudgets, { markDirty: true });
        if (migrated[0]) setSelectedCaseId(migrated[0].id);
        setConfirmConfig(prev => ({ ...prev, isOpen: false }));
        setIsSitesDeployOpen(false);
        const mergeSummary = `新增 ${reconciled.addedFromIncomingCount} 件、更新 ${reconciled.updatedFromIncomingCount} 件、保留較新 ${reconciled.preservedNewerCurrentCount} 件`;
        if (syncSessionRef.current) {
          const syncRes = await syncSessionRef.current.forceSyncNow({
            cases: migrated,
            budgets: reconciled.mergedBudgets,
            caseHistory: latestSnapshotRef.current.caseHistory,
            sheetUrl: latestSnapshotRef.current.sheetUrl,
            lastDriveSyncAt: latestSnapshotRef.current.lastDriveSyncAt
          });
          if (syncRes.error) {
            showToast(
              `已本機合併（${mergeSummary}），但雲端同步失敗：${syncRes.error}`,
              'error'
            );
            return;
          }
        }
        showToast(`已成功合併還原備份資料（${mergeSummary}，共 ${migrated.length} 件採購案）！`, 'success');
      }
    });
  };

  // 15. 儲存引擎與自架伺服器移植管理（LocalStorage PWA ⇄ 自架 REST API）
  const handleTestServerConnection = async (
    candidateConfig: ServerConnectionConfig
  ): Promise<HealthCheckResult> => {
    const candidateRepo = createRepository(candidateConfig);
    return candidateRepo.healthCheck();
  };

  const handleApplyServerConfig = async (
    nextConfig: ServerConnectionConfig
  ): Promise<HealthCheckResult> => {
    const nextRepo = createRepository(nextConfig);
    const health = await nextRepo.healthCheck();
    saveServerConfig(nextConfig);
    setServerConfig(nextConfig);

    if (nextConfig.engineMode === 'remote_api' && health.ok) {
      await reloadCasesFromRepository();
      await reloadBudgetsFromRepository();
      showToast('已切換為自架伺服器 REST API 模式並完成資料同步！', 'success');
    } else if (nextConfig.engineMode === 'local') {
      showToast('已切換為本機離線 PWA 儲存模式。', 'info');
    } else {
      showToast('已儲存伺服器組態（目前無法連線遠端伺服器，暫由本機緩衝運作）。', 'info');
    }
    return health;
  };

  // 收集系統內既有及常見民國會計年度清單（供跨年度查核選單使用）
  const availableFiscalYears = useMemo(() => {
    const yearSet = new Set<number>([114, 115, 116, 117, selectedBudgetYear]);
    cases.forEach((c) => {
      yearSet.add(c.fiscalYear || extractFiscalYearFromCaseNumber(c.caseNumber, 116));
    });
    budgets.forEach((b) => {
      if (b.fiscalYear) yearSet.add(b.fiscalYear);
    });
    return Array.from(yearSet).sort((a, b) => b - a);
  }, [cases, budgets, selectedBudgetYear]);

  // 計算緊急案件數（逾期或 7 天內到期）
  const urgentCount = cases.filter(c => {
    const d = c.daysRemaining;
    return d !== undefined && d <= 7;
  }).length;

  // 由即時 cases 陣列取得詳情／階段推進物件，確保任何編修與節點變更立即反映在彈窗中
  const activeCaseForDetail = activeDetailCaseId
    ? cases.find(c => c.id === activeDetailCaseId) || null
    : null;
  const activeCaseForStageTransition = stageTransition.caseItem
    ? cases.find(c => c.id === stageTransition.caseItem!.id) || stageTransition.caseItem
    : null;

  return (
    <div className="min-h-screen bg-slate-100/70 text-slate-800 flex flex-col font-sans overflow-x-clip">
      <Navbar
        currentTab={currentTab}
        onSelectTab={(tab) => {
          if (tab === 'calculator') setCalculatorInitialTab('level');
          setCurrentTab(tab);
        }}
        onOpenNewCase={() => {
          if (
            !ensurePermission(
              workspaceAccess.permissions.canCreateCase,
              '您目前的權限角色無法新增採購案件（請聯繫股長／管理員調整權限）。'
            )
          ) {
            return;
          }
          setEditingCase(null);
          setPrefillBudgetForNewCase(null);
          setPrefillCaseForNewCase(null);
          setPrefillCaseMode(null);
          setIsNewCaseOpen(true);
        }}
        onOpenWorkspaceHub={() => setIsWorkspaceHubOpen(true)}
        onOpenSitesDeploy={() => {
          if (
            !ensurePermission(
              workspaceAccess.permissions.canExportWorkspace,
              '您目前的權限角色無法開啟 Google Sites 部署設定。'
            )
          ) {
            return;
          }
          setSitesDeployInitialTab('embed');
          setIsSitesDeployOpen(true);
        }}
        onOpenServerMigration={() => {
          if (
            !ensurePermission(
              workspaceAccess.permissions.canExportWorkspace,
              '您目前的權限角色無法變更系統儲存架構設定。'
            )
          ) {
            return;
          }
          setIsServerMigrationOpen(true);
        }}
        onOpenPermissions={() => setIsPermissionsModalOpen(true)}
        access={workspaceAccess}
        storageEngineMode={serverConfig.engineMode}
        isSitesEmbedMode={isSitesEmbedMode}
        user={user}
        firebaseUser={firebaseUser}
        isLoggingIn={isLoggingIn}
        isCloudSyncing={isCloudSyncing}
        onGoogleSignIn={handleGoogleSignIn}
        onGoogleSignOut={handleGoogleSignOut}
        onForceCloudSync={handleForceCloudSync}
        onlineCollaborators={onlineCollaborators}
        currentUid={firebaseUser?.uid}
        urgentCount={urgentCount}
        totalCases={cases.length}
      />

      {(workspaceAccess.status === 'uninvited' || workspaceAccess.status === 'disabled') && (
        <div className="bg-rose-50 border-b border-rose-200 px-3 sm:px-6 py-2.5 text-xs text-rose-900">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
            <span>
              {workspaceAccess.status === 'disabled' ? (
                <>
                  目前登入帳號（<strong>{workspaceAccess.currentEmail}</strong>）已被管理員停用工作區權限，僅保留本機查閱畫面，無法同步寫入團隊雲端庫。
                </>
              ) : (
                <>
                  目前登入帳號（<strong>{workspaceAccess.currentEmail}</strong>）尚未加入電信股團隊授權名單，無法同步讀取或寫入共用雲端庫；請聯繫系統管理員（<strong>{BOOTSTRAP_ADMIN_EMAIL}</strong>）於「權限管理」加入您的 Google Email。
                </>
              )}
            </span>
            <button
              type="button"
              onClick={() => setIsPermissionsModalOpen(true)}
              className="px-3 py-1 rounded-lg bg-rose-700 hover:bg-rose-800 text-white font-bold text-[11px] shrink-0"
            >
              檢視權限分配說明
            </button>
          </div>
        </div>
      )}

      {firebaseUser?.emailVerified &&
        workspaceAccess.status === 'authorized' &&
        (cloudSyncDiagnostics?.status === 'error' || pendingDirtyCount > 0) && (
          <div className="bg-amber-50 border-b border-amber-300 px-3 sm:px-6 py-2.5 text-xs text-amber-950">
            <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2.5">
              <div className="space-y-0.5 min-w-0">
                <div className="font-bold text-amber-900">
                  {cloudSyncDiagnostics?.status === 'error'
                    ? '團隊雲端同步發生異常，部分變更暫存於本機尚未送達其他裝置'
                    : `本機尚有 ${pendingDirtyCount} 件採購案件修改尚未完成雲端同步`}
                </div>
                <div className="text-[11px] text-amber-800 break-all">
                  {cloudSyncDiagnostics?.lastError
                    ? `原因：${cloudSyncDiagnostics.lastError}${
                        cloudSyncDiagnostics.lastErrorPath
                          ? `（路徑：${cloudSyncDiagnostics.lastErrorPath}）`
                          : ''
                      }`
                    : '為避免與其他同仁的雲端資料產生落差，請點擊右側按鈕立即重試上傳或改以雲端最新進度覆蓋。'}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleForceCloudSync}
                  disabled={isCloudSyncing}
                  className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] transition-colors disabled:opacity-50"
                >
                  {isCloudSyncing ? '同步中...' : '立即重試同步至雲端'}
                </button>
                <button
                  type="button"
                  onClick={handleDiscardPendingAndPullFromCloud}
                  disabled={isCloudSyncing}
                  className="px-3 py-1.5 rounded-lg bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 font-bold text-[11px] transition-colors disabled:opacity-50"
                >
                  改以雲端最新資料覆蓋本機暫存
                </button>
              </div>
            </div>
          </div>
        )}

      {browserAuthEnv.isInAppBrowser && !user && !dismissInAppBanner && (
        <div className="bg-amber-50 border-b border-amber-200 px-3 sm:px-6 py-2 text-xs text-amber-900">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
            <span>
              偵測到使用「<strong>{browserAuthEnv.inAppAppName}</strong>」開啟：離線查閱與編修皆可正常使用；若需登入 Google 雲端，請改用 Safari / Chrome 開啟。
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setAuthGuideState({ isOpen: true })}
                className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px]"
              >
                查看切換步驟
              </button>
              <button
                type="button"
                onClick={() => setDismissInAppBanner(true)}
                className="px-2 py-1 text-[11px] font-semibold text-amber-700 hover:text-amber-900"
              >
                關閉
              </button>
            </div>
          </div>
        </div>
      )}

      {isLoggingIn && showLoginStuckHint && (
        <div className="fixed top-16 sm:top-20 left-3 right-3 sm:left-auto sm:right-5 sm:max-w-md z-50">
          <div className="bg-slate-900 text-white rounded-2xl shadow-xl border border-slate-700 p-3.5 text-xs space-y-2.5">
            <div className="font-bold text-amber-300">
              正在等候 Google 授權視窗回應...
            </div>
            <p className="text-slate-200 text-[11px] leading-relaxed">
              若畫面停住未彈出登入頁，可能是手機分享頁框或瀏覽器阻擋了彈窗，可點此取消或改在獨立新分頁開啟。
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  handleCancelPendingSignIn();
                  setAuthGuideState({
                    isOpen: true,
                    errorMessage: 'Google 登入彈窗等待時間過長，建議改用 Safari / Chrome 獨立新分頁開啟。'
                  });
                }}
                className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-[11px]"
              >
                切換為新分頁開啟指引
              </button>
              <button
                type="button"
                onClick={handleCancelPendingSignIn}
                className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white font-semibold text-[11px]"
              >
                取消登入等待
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-20 md:bottom-5 left-3 right-3 sm:left-auto sm:right-5 sm:max-w-md z-50 animate-in slide-in-from-bottom duration-200">
          <div
            className={`px-4 py-3 rounded-2xl shadow-xl border text-xs font-semibold flex flex-wrap items-center justify-between gap-2.5 ${
              toast.type === 'success'
                ? 'bg-emerald-800 text-white border-emerald-700'
                : toast.type === 'error'
                ? 'bg-rose-800 text-white border-rose-700'
                : 'bg-slate-900 text-white border-slate-800'
            }`}
          >
            <span>{toast.message}</span>
            {toast.onActionClick ? (
              <button
                type="button"
                onClick={toast.onActionClick}
                className="px-2.5 py-1 rounded-lg bg-white text-slate-900 hover:bg-slate-100 font-bold whitespace-nowrap shadow-xs"
              >
                {toast.actionLabel || '重新授權'}
              </button>
            ) : toast.actionUrl ? (
              <a
                href={toast.actionUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2.5 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-white font-bold underline whitespace-nowrap"
              >
                {toast.actionLabel || '開啟連結'}
              </a>
            ) : null}
          </div>
        </div>
      )}

      <OfflineIndicator />

      {!firebaseUser && !dismissLoginPromptBanner && (
        <div className="bg-indigo-50 border-b border-indigo-200 px-3 sm:px-6 py-2.5 text-xs text-indigo-950">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2.5">
            <span>
              新開啟的無痕視窗／不同裝置尚未連線團隊雲端；點擊右側<strong>「登入 Google 自動同步」</strong>後系統即會自動拉取團隊最新案件、承辦歸屬與預算進度，無須手動至備份區載入。
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={isLoggingIn}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px] transition-colors disabled:opacity-50"
              >
                {isLoggingIn ? '登入中...' : '登入 Google 同步資料庫'}
              </button>
              <button
                type="button"
                onClick={() => setDismissLoginPromptBanner(true)}
                className="px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:text-indigo-900"
              >
                暫時以本機預覽
              </button>
            </div>
          </div>
        </div>
      )}

      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 lg:px-8 pt-4 sm:pt-6 pb-24 md:pb-6 min-w-0">
        {currentTab === 'kanban' && (
          <KanbanView
            cases={cases}
            budgets={budgets}
            canCreateCase={workspaceAccess.permissions.canCreateCase}
            canEditCase={(c) => canUserEditCase(workspaceAccess, c)}
            canDeleteCase={workspaceAccess.permissions.canDeleteCase}
            canExportWorkspace={workspaceAccess.permissions.canExportWorkspace}
            canEditAllCases={workspaceAccess.permissions.canEditAllCases}
            onSelectCase={(c) => openCaseDetailModal(c, 'overview')}
            onDeleteCase={handleDeleteCase}
            onAdvanceStage={(caseItem, nextStageId) => handleOpenStageTransition(caseItem, nextStageId, 'forward')}
            onRevertStage={(caseItem, prevStageId) => handleOpenStageTransition(caseItem, prevStageId, 'backward')}
            onCreateDriveFolder={handleCreateDriveFolder}
            onSyncCalendar={handleSyncCalendar}
            onSyncAllCasesFromDrive={handleSyncAllCasesFromDrive}
            onImportCarryoverCase={handleOpenCarryoverPicker}
            onAuditOtherYearCases={handleRecoverCasesFromDrive}
            isSyncingDrive={isDriveVerifying}
          />
        )}

        {workspaceAccess.permissions.canExportWorkspace && currentTab === 'table' && (
          <MasterTableView
            cases={cases}
            budgets={budgets}
            createdSheetUrl={createdSheetUrl}
            canCreateCase={workspaceAccess.permissions.canCreateCase}
            canEditCase={(c) => canUserEditCase(workspaceAccess, c)}
            canDeleteCase={workspaceAccess.permissions.canDeleteCase}
            canExportWorkspace={workspaceAccess.permissions.canExportWorkspace}
            onSelectCase={(c, tab) => openCaseDetailModal(c, tab || 'overview')}
            onEditCase={(c) => {
              if (
                !ensurePermission(
                  canUserEditCase(workspaceAccess, c),
                  '您目前沒有編輯此採購案之權限。'
                )
              ) {
                return;
              }
              setPrefillCaseForNewCase(null);
              setPrefillCaseMode(null);
              setEditingCase(c);
              setIsNewCaseOpen(true);
            }}
            onDeleteCase={handleDeleteCase}
            onExportGoogleSheet={handleExportGoogleSheet}
            onImportCarryoverCase={handleOpenCarryoverPicker}
            onAuditOtherYearCases={handleRecoverCasesFromDrive}
            isSheetExporting={isProcessing}
          />
        )}

        {currentTab === 'gantt' && (
          <GanttChartView
            cases={cases}
            selectedCaseId={selectedCaseId}
            onSelectCaseId={setSelectedCaseId}
            onUpdateNode={handleUpdateNode}
            onSelectCaseDetail={(c) => openCaseDetailModal(c, 'overview')}
          />
        )}

        {currentTab === 'timeline' && (
          <TimelineView
            cases={cases}
            selectedCaseId={selectedCaseId}
            canEditCase={(c) => canUserEditCase(workspaceAccess, c)}
            onSelectCaseId={setSelectedCaseId}
            onUpdateNode={handleUpdateNode}
            onApplyRecommendedNodes={(caseId, updatedNodes) => {
              const targetCase = cases.find(c => c.id === caseId);
              if (
                !ensurePermission(
                  canUserEditCase(workspaceAccess, targetCase),
                  '您目前沒有調整此採購案 22 節點開關之權限。'
                )
              ) {
                return;
              }
              applyCaseNodesBatch(caseId, updatedNodes);
              showToast('已依採購法上下位條件完成 22 節點開關建議調整（仍可隨時手動切換個別節點）。', 'success');
            }}
            onVerifyCompleteNode={handleVerifyAndCompleteNode}
            onSyncAllNodesFromDrive={handleSyncAllNodesFromDrive}
            isSyncingDrive={isDriveVerifying}
            verifyingNodeCode={verifyingNodeCode}
            onGenerateDocForNode={(c, node) => {
              const tpl: DocTemplateType =
                node.code === '1-4'
                  ? 'price_floor_memo'
                  : node.code === '5-4'
                  ? 'acceptance_record'
                  : node.code === '5-5'
                  ? 'settlement_certificate'
                  : 'procurement_memo';
              handleCreateDocMemo(c, tpl);
            }}
            onSyncCalendarNode={(c) => handleSyncCalendar(c)}
          />
        )}

        {currentTab === 'budget' && (
          <BudgetManagementView
            budgets={budgets}
            cases={cases}
            selectedYear={selectedBudgetYear}
            canManageBudgets={workspaceAccess.permissions.canManageBudgets}
            canCreateCase={workspaceAccess.permissions.canCreateCase}
            canManageBilling={(c) => canUserEditBilling(workspaceAccess, c)}
            canExportWorkspace={workspaceAccess.permissions.canExportWorkspace}
            onSelectYear={setSelectedBudgetYear}
            onOpenNewBudget={() => {
              if (
                !ensurePermission(
                  workspaceAccess.permissions.canManageBudgets,
                  '您目前的權限角色無法新增年度預算科目。'
                )
              ) {
                return;
              }
              setEditingBudget(null);
              setIsBudgetFormOpen(true);
            }}
            onEditBudget={(item) => {
              if (
                !ensurePermission(
                  workspaceAccess.permissions.canManageBudgets,
                  '您目前的權限角色無法編輯年度預算科目。'
                )
              ) {
                return;
              }
              setEditingBudget(item);
              setIsBudgetFormOpen(true);
            }}
            onDeleteBudget={handleDeleteBudgetItem}
            onBatchDeleteBudgets={handleBatchDeleteBudgets}
            onCreateCaseFromBudget={(budget) => {
              if (
                !ensurePermission(
                  workspaceAccess.permissions.canCreateCase,
                  '您目前的權限角色無法新增採購案件。'
                )
              ) {
                return;
              }
              setEditingCase(null);
              setPrefillBudgetForNewCase(budget);
              setPrefillCaseForNewCase(null);
              setPrefillCaseMode(null);
              setIsNewCaseOpen(true);
            }}
            onOpenImportModal={() => {
              if (
                !ensurePermission(
                  workspaceAccess.permissions.canManageBudgets,
                  '您目前的權限角色無法匯入年度預算清冊。'
                )
              ) {
                return;
              }
              setIsBudgetImportOpen(true);
            }}
            onOpenCaseDetail={(c, tab) => openCaseDetailModal(c, tab || 'billing')}
            onUpdateInstallment={handleUpdateSingleInstallment}
            onExportGoogleSheet={handleExportGoogleSheet}
            isSheetExporting={isProcessing}
            onOpenStatutoryModal={() => {
              setCalculatorInitialTab('budget');
              setIsCalculatorOpen(true);
            }}
          />
        )}

        {currentTab === 'radar' && (
          <AlertRadarView
            cases={cases}
            onSelectCase={(c) => openCaseDetailModal(c, 'overview')}
            onOpenGasModal={() => setIsGasModalOpen(true)}
            canSyncCalendar={cases.some(c => canUserEditCase(workspaceAccess, c))}
            canExportWorkspace={workspaceAccess.permissions.canExportWorkspace}
            onSyncAllCalendar={() => {
              const target = cases.find(c => canUserEditCase(workspaceAccess, c)) || cases[0];
              if (target) handleSyncCalendar(target);
            }}
          />
        )}

        {currentTab === 'calculator' && (
          <div className="bg-white p-4 sm:p-6 rounded-3xl border border-slate-200/90 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">政府採購與預算法規試算小助手</h3>
                <p className="text-xs text-slate-500">
                  採購級距界定 ‧ 等標期扣減計算 ‧ 驗收法定天數推算 ‧ 預算法流用與核銷規定
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCalculatorInitialTab('level');
                  setIsCalculatorOpen(true);
                }}
                className="px-3.5 py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 transition-colors"
              >
                開啟全螢幕試算器
              </button>
            </div>
            <div className="text-xs text-slate-600">
              點擊上方按鈕可隨時依案件預算、收件日及核銷規定進行法定期程試算。
            </div>
          </div>
        )}

        {workspaceAccess.permissions.canExportWorkspace && currentTab === 'bot' && (
          <div className="bg-white p-4 sm:p-6 rounded-3xl border border-slate-200/90 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">Google Apps Script (GAS) 採購期程推播機器人</h3>
                <p className="text-xs text-slate-500">
                  免架伺服器 ‧ 讀取 Google Sheet 總庫 ‧ 每日 09:00 Telegram / LINE 自動警示
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsGasModalOpen(true)}
                className="px-3.5 py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 transition-colors"
              >
                產生並自訂 GAS 代碼
              </button>
            </div>
            <div className="text-xs text-slate-600">
              已支援 Telegram Bot API 及 LINE Messaging API，可直接複製代碼貼入 Google Sheet 的 Apps Script 編輯器中運行。
            </div>
          </div>
        )}
      </main>

      {/* Modals */}
      <NewCaseModal
        isOpen={isNewCaseOpen}
        onClose={() => {
          setIsNewCaseOpen(false);
          setEditingCase(null);
          setPrefillBudgetForNewCase(null);
          setPrefillCaseForNewCase(null);
          setPrefillCaseMode(null);
        }}
        onSaveCase={handleSaveCase}
        editingCase={editingCase}
        prefillBudget={prefillBudgetForNewCase}
        prefillFromCase={prefillCaseForNewCase}
        prefillMode={prefillCaseMode}
        defaultFiscalYear={selectedBudgetYear}
        budgets={budgets}
        allCases={cases}
        teamMembers={teamMembers}
        currentAccess={workspaceAccess}
        sharedDriveOwnerEmail={sharedDriveConfig?.sharedDriveOwnerEmail}
        hasGoogleToken={Boolean(accessToken)}
      />

      <BudgetItemFormModal
        isOpen={isBudgetFormOpen}
        onClose={() => {
          setIsBudgetFormOpen(false);
          setEditingBudget(null);
        }}
        onSave={handleSaveBudgetItem}
        editingItem={editingBudget}
        defaultFiscalYear={selectedBudgetYear}
      />

      <BudgetImportModal
        isOpen={isBudgetImportOpen}
        onClose={() => setIsBudgetImportOpen(false)}
        targetYear={selectedBudgetYear}
        existingBudgets={budgets}
        onImportBudgets={handleImportBudgetItems}
      />

      <CaseDetailModal
        isOpen={isDetailOpen}
        onClose={() => {
          setIsDetailOpen(false);
          setActiveDetailCaseId(null);
        }}
        caseItem={activeCaseForDetail}
        initialTab={detailInitialTab}
        budgets={budgets}
        allCases={cases}
        canEditCase={activeCaseForDetail ? canUserEditCase(workspaceAccess, activeCaseForDetail) : true}
        canDeleteCase={workspaceAccess.permissions.canDeleteCase}
        canManageBilling={activeCaseForDetail ? canUserEditBilling(workspaceAccess, activeCaseForDetail) : true}
        onEditCase={(c) => {
          if (
            !ensurePermission(
              canUserEditCase(workspaceAccess, c),
              '您目前沒有編輯此採購案之權限。'
            )
          ) {
            return;
          }
          setIsDetailOpen(false);
          setPrefillCaseForNewCase(null);
          setPrefillCaseMode(null);
          setEditingCase(c);
          setIsNewCaseOpen(true);
        }}
        onDeleteCase={handleDeleteCase}
        onCreateDriveFolder={handleCreateDriveFolder}
        onSyncCalendar={handleSyncCalendar}
        onCreateDocMemo={(c) => handleCreateDocMemo(c, 'procurement_memo')}
        onCreateVendorForm={handleCreateVendorForm}
        onAdvanceStage={(caseItem, nextStageId) => handleOpenStageTransition(caseItem, nextStageId, 'forward')}
        onRevertStage={(caseItem, prevStageId) => handleOpenStageTransition(caseItem, prevStageId, 'backward')}
        onSyncAllNodesFromDrive={handleSyncAllNodesFromDrive}
        isSyncingDrive={isDriveVerifying}
        onUpdateCaseBilling={handleUpdateCaseBilling}
        onUpdateFollowOnExpansion={handleUpdateCaseFollowOn}
        onCreateFollowOnChild={handleCreateFollowOnChild}
      />

      <GoogleWorkspaceModal
        isOpen={isWorkspaceHubOpen}
        onClose={() => setIsWorkspaceHubOpen(false)}
        user={user}
        cases={cases}
        selectedCase={cases.find(c => c.id === selectedCaseId)}
        onGoogleSignIn={handleGoogleSignIn}
        onCreateDriveFolders={handleCreateDriveFolder}
        onSyncAllCasesFromDrive={handleSyncAllCasesFromDrive}
        onCreateGoogleSheet={handleExportGoogleSheet}
        onSyncCalendar={handleSyncCalendar}
        onCreateDocMemo={handleCreateDocMemo}
        onCreateVendorForm={handleCreateVendorForm}
        onOpenSitesDeploy={
          workspaceAccess.permissions.canExportWorkspace
            ? () => {
                setSitesDeployInitialTab('sync');
                setIsSitesDeployOpen(true);
              }
            : undefined
        }
        isProcessing={isProcessing}
        isSyncingDrive={isDriveVerifying}
        activeStatusMessage={statusMessage}
        createdSpreadsheetUrl={createdSheetUrl}
        canExportWorkspace={workspaceAccess.permissions.canExportWorkspace}
        canEditCase={(c) => canUserEditCase(workspaceAccess, c)}
      />

      <GoogleSitesDeployModal
        isOpen={isSitesDeployOpen}
        initialTab={sitesDeployInitialTab}
        onClose={() => setIsSitesDeployOpen(false)}
        user={user}
        firebaseUser={firebaseUser}
        onGoogleSignIn={handleGoogleSignIn}
        spreadsheetId={cases[0]?.spreadsheetId || ''}
        onSaveStateToDrive={handleSaveStateToDrive}
        onLoadStateFromDrive={handleLoadStateFromDrive}
        onRecoverCasesFromDrive={handleRecoverCasesFromDrive}
        onConsolidateDriveFolders={handleConsolidateDriveFolders}
        onSetupSharedTeamDrive={handleSetupSharedTeamDrive}
        onForceCloudSync={handleForceCloudSync}
        onDownloadJsonBackup={handleDownloadJsonBackup}
        onImportJsonBackup={handleImportJsonBackup}
        isSyncing={isProcessing}
        isCloudSyncing={isCloudSyncing}
        isSyncingSharedDrive={isSyncingSharedDrive}
        isConsolidatingDriveFolders={isConsolidatingDriveFolders}
        hasGoogleToken={Boolean(accessToken)}
        canManagePermissions={workspaceAccess.permissions.canManagePermissions}
        cloudSyncDiagnostics={cloudSyncDiagnostics}
        sharedDriveConfig={sharedDriveConfig}
        lastDriveSyncAt={lastDriveSyncAt}
        pendingDirtyCount={pendingDirtyCount}
        casesCount={cases.length}
        budgetsCount={budgets.length}
        availableFiscalYears={availableFiscalYears}
      />

      <StatutoryCalculatorModal
        isOpen={isCalculatorOpen || currentTab === 'calculator'}
        initialTab={calculatorInitialTab}
        onClose={() => {
          setIsCalculatorOpen(false);
          if (currentTab === 'calculator') setCurrentTab('kanban');
        }}
      />

      <GasGeneratorModal
        isOpen={workspaceAccess.permissions.canExportWorkspace && (isGasModalOpen || currentTab === 'bot')}
        onClose={() => {
          setIsGasModalOpen(false);
          if (currentTab === 'bot') setCurrentTab('kanban');
        }}
        spreadsheetId={cases[0]?.spreadsheetId || ''}
      />

      <ConfirmActionModal
        isOpen={confirmConfig.isOpen}
        title={confirmConfig.title}
        description={confirmConfig.description}
        details={confirmConfig.details}
        confirmLabel={confirmConfig.confirmLabel}
        isDestructive={confirmConfig.isDestructive}
        isLoading={isProcessing}
        onConfirm={confirmConfig.onConfirm}
        onClose={() => setConfirmConfig(prev => ({ ...prev, isOpen: false }))}
      />

      <StageTransitionModal
        isOpen={stageTransition.isOpen}
        direction={stageTransition.direction}
        caseItem={activeCaseForStageTransition}
        targetStage={stageTransition.targetStage}
        accessToken={accessToken}
        sharedDriveRootFolderId={sharedDriveRootId}
        onClose={() => setStageTransition(prev => ({ ...prev, isOpen: false }))}
        onConfirm={handleConfirmStageTransition}
        onCreateDriveFolder={handleCreateDriveFolder}
      />

      <ServerMigrationModal
        isOpen={isServerMigrationOpen}
        onClose={() => setIsServerMigrationOpen(false)}
        config={serverConfig}
        onApplyServerConfig={handleApplyServerConfig}
        onTestConnection={handleTestServerConnection}
        casesCount={cases.length}
        budgetsCount={budgets.length}
      />

      <GoogleAuthGuideModal
        isOpen={authGuideState.isOpen}
        onClose={() => setAuthGuideState({ isOpen: false })}
        env={browserAuthEnv}
        errorMessage={authGuideState.errorMessage}
        onRetrySignIn={() => executeGoogleSignIn({ forcePopup: true })}
      />

      <PermissionManagementModal
        isOpen={isPermissionsModalOpen}
        onClose={() => setIsPermissionsModalOpen(false)}
        access={workspaceAccess}
        members={teamMembers}
        sharedDriveConfig={sharedDriveConfig}
        hasGoogleToken={Boolean(accessToken)}
        isSyncingSharedDrive={isSyncingSharedDrive}
        isConsolidatingDriveFolders={isConsolidatingDriveFolders}
        onSetupSharedTeamDrive={handleSetupSharedTeamDrive}
        onConsolidateDriveFolders={handleConsolidateDriveFolders}
        onOpenUnifiedSyncCenter={() => {
          setSitesDeployInitialTab('sync');
          setIsSitesDeployOpen(true);
        }}
        onSyncMemberDrive={handleSyncMemberDrive}
        onSaveMember={async (input) => {
          const saved = await upsertTeamMember(input, workspaceAccess.currentEmail);
          const mergedMembers = [
            ...teamMembers.filter((m) => normalizeEmail(m.email) !== normalizeEmail(saved.email)),
            saved
          ];
          const liveToken = getCachedAccessToken();
          const linkedSheetId =
            extractSpreadsheetIdFromUrl(createdSheetUrl) ||
            cases.find((c) => c.spreadsheetId)?.spreadsheetId ||
            undefined;

          if (!liveToken) {
            showToast(
              `已儲存「${saved.displayName}（${saved.email}）」之系統名單權限，但目前本機尚未取得 Google Drive 授權憑證，因此「尚未派發」共用資料夾寫入權限！`,
              'info',
              {
                label: '立即授權並同步共用 Drive',
                onClick: () => {
                  setToast(null);
                  void handleSetupSharedTeamDrive();
                }
              }
            );
            return;
          }

          try {
            const { rootId: existingRootId } = await resolveEffectiveSharedDriveRootId();
            if (!existingRootId) {
              const setupRes = await setupSharedTeamDriveRoot(
                liveToken,
                mergedMembers,
                undefined,
                { spreadsheetId: linkedSheetId }
              );
              const ownerEmail = normalizeEmail(
                user?.email || firebaseUser?.email || BOOTSTRAP_ADMIN_EMAIL
              );
              const nextConfig: TeamWorkspaceDriveConfig = {
                sharedDriveRootFolderId: setupRes.rootFolderId,
                sharedDriveRootFolderUrl: setupRes.rootFolderUrl,
                sharedDriveOwnerEmail: ownerEmail
              };
              await saveSharedTeamDriveMeta(nextConfig);
              setSharedDriveConfig(nextConfig);

              const failedSelf = setupRes.failedMembers.find(
                (f) => normalizeEmail(f.email) === normalizeEmail(saved.email)
              );
              if (failedSelf) {
                showToast(
                  `已儲存「${saved.displayName}」團隊名單，並已鎖定共用總目錄，但該帳號 Drive 權限派發失敗：${failedSelf.reason}`,
                  'error'
                );
              } else {
                showToast(
                  `已儲存「${saved.displayName}（${saved.email}）」團隊權限，並自動鎖定管理員共用總目錄及派發全年度資料夾寫入權限！`,
                  'success',
                  { url: setupRes.rootFolderUrl, label: '開啟共用總目錄' }
                );
              }
              return;
            }

            const syncOutcome = await syncSingleMemberDriveAccess(
              liveToken,
              existingRootId,
              saved,
              { spreadsheetId: linkedSheetId }
            );
            if (syncOutcome.status === 'failed') {
              showToast(
                `已儲存「${saved.displayName}」團隊名單，但 Google Drive 寫入權限派發失敗（${syncOutcome.reason || '請確認為有效 Google 帳號'}）！`,
                'error'
              );
            } else {
              const driveSyncNote =
                syncOutcome.status === 'shared' || syncOutcome.status === 'updated'
                  ? '（已同步共用 Drive 與各年度採購案資料夾寫入權限）'
                  : syncOutcome.status === 'removed'
                    ? '（已移除共用 Drive 權限）'
                    : '（共用 Drive 權限已就緒）';
              showToast(
                `已更新「${saved.displayName}（${saved.email}）」之團隊授權與權限${driveSyncNote}！`,
                'success'
              );
            }
          } catch (syncErr: any) {
            handleWorkspaceApiError(
              `已更新團隊名單，但同步 ${saved.email} 共用 Drive 權限`,
              syncErr
            );
          }
        }}
        onRemoveMember={async (memberId) => {
          await removeTeamMember(memberId);
          showToast('已移除該成員之團隊工作區授權。', 'info');
        }}
        onGoogleSignIn={handleGoogleSignIn}
      />

      <SyncConsentModal
        isOpen={syncConsentState.isOpen}
        mode={syncConsentState.mode}
        items={syncConsentState.items}
        pendingDirtyCount={pendingDirtyCount}
        lastError={cloudSyncDiagnostics?.lastError}
        isProcessing={isCloudSyncing}
        onApproveUpload={handleApproveSyncConsent}
        onDiscardUseCloud={handleDiscardConsentUseCloud}
        onLeaveUploadAndSignOut={handleLeaveUploadAndSignOut}
        onLeaveDiscardAndSignOut={handleLeaveDiscardAndSignOut}
        onClose={() => {
          if (!isCloudSyncing) {
            setSyncConsentState((prev) => ({ ...prev, isOpen: false }));
          }
        }}
      />

      <MobileBottomNav
        currentTab={currentTab}
        onSelectTab={(tab) => {
          if (tab === 'calculator') setCalculatorInitialTab('level');
          setCurrentTab(tab);
        }}
        onOpenServerMigration={() => {
          if (
            !ensurePermission(
              workspaceAccess.permissions.canExportWorkspace,
              '您目前的權限角色無法變更系統儲存架構設定。'
            )
          ) {
            return;
          }
          setIsServerMigrationOpen(true);
        }}
        onOpenPermissions={() => setIsPermissionsModalOpen(true)}
        onOpenWorkspaceHub={() => setIsWorkspaceHubOpen(true)}
        onOpenSitesDeploy={() => {
          if (
            !ensurePermission(
              workspaceAccess.permissions.canExportWorkspace,
              '您目前的權限角色無法開啟雲端與 Drive 同步中心。'
            )
          ) {
            return;
          }
          setSitesDeployInitialTab('sync');
          setIsSitesDeployOpen(true);
        }}
        canExportWorkspace={workspaceAccess.permissions.canExportWorkspace}
        urgentCount={urgentCount}
      />
    </div>
  );
}

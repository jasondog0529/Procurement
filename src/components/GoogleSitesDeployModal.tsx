/**
 * @file src/components/GoogleSitesDeployModal.tsx
 * @description Google Sites 協作平台部署暨雲端同步中心彈窗。
 * 提供三大部署與團隊協作能力：
 * 1. 新版 Google Sites 透過網址／內嵌 HTML iframe 快速嵌入指南與代碼一鍵複製
 * 2. Google Drive 團隊雲端同步檔（JSON）存取暨本機完整備份還原（解決多人共用 Google Sites 時本機快取不同步問題）
 * 3. Google Apps Script Web App（Code.gs + SitesPanel.html）純 Google 內網環境託管與嵌入代碼生成
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Globe,
  X,
  Copy,
  Check,
  ExternalLink,
  Code2,
  CloudUpload,
  CloudDownload,
  Download,
  Upload,
  Terminal,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  Layers,
  RefreshCw,
  FolderSearch,
  FolderSync
} from 'lucide-react';
import { User } from 'firebase/auth';
import {
  buildSitesUrlWithParam,
  generateGasWebAppCode,
  generateGasWebAppHtml,
  generateGoogleSitesIframeCode,
  generateGoogleSitesLauncherCardCode,
  parseBackupJsonString,
  resolveDefaultSitesEmbedUrl
} from '../services/googleSitesDeployGenerator';
import { BudgetItem, ProcurementCase } from '../types/procurement';
import { copyTextSafely } from '../utils/clipboard';
import {
  CloudSyncDiagnostics,
  getFirestoreDatabaseConsoleUrl,
  getFirestoreDatabaseId,
  TeamWorkspaceDriveConfig
} from '../services/firestoreSync';
import { CloudSyncMode } from '../services/repository/DataRepository';

export type DeployTab = 'embed' | 'sync' | 'gas_webapp';

interface GoogleSitesDeployModalProps {
  isOpen: boolean;
  initialTab?: DeployTab;
  onClose: () => void;
  user: User | null;
  firebaseUser?: User | null;
  onGoogleSignIn: () => void;
  spreadsheetId?: string;
  spreadsheetUrl?: string;
  onSaveStateToDrive: () => Promise<void>;
  onLoadStateFromDrive: () => Promise<void>;
  onRecoverCasesFromDrive?: (targetFiscalYear?: number) => Promise<void> | void;
  onConsolidateDriveFolders?: () => Promise<void> | void;
  onSetupSharedTeamDrive?: (customFolderUrlOrId?: string) => Promise<void> | void;
  onForceCloudSync?: () => Promise<unknown> | void;
  onDownloadJsonBackup: () => void;
  onImportJsonBackup: (cases: ProcurementCase[], budgets: BudgetItem[]) => void;
  isSyncing: boolean;
  isCloudSyncing?: boolean;
  isSyncingSharedDrive?: boolean;
  isConsolidatingDriveFolders?: boolean;
  hasGoogleToken?: boolean;
  canManagePermissions?: boolean;
  cloudSyncDiagnostics?: CloudSyncDiagnostics | null;
  sharedDriveConfig?: TeamWorkspaceDriveConfig | null;
  lastDriveSyncAt?: string;
  pendingDirtyCount?: number;
  syncMode?: CloudSyncMode;
  onChangeSyncMode?: (mode: CloudSyncMode) => void;
  casesCount: number;
  budgetsCount: number;
  availableFiscalYears?: number[];
}

export const GoogleSitesDeployModal: React.FC<GoogleSitesDeployModalProps> = ({
  isOpen,
  initialTab = 'embed',
  onClose,
  user,
  firebaseUser = null,
  onGoogleSignIn,
  spreadsheetId = '',
  spreadsheetUrl = '',
  onSaveStateToDrive,
  onLoadStateFromDrive,
  onRecoverCasesFromDrive,
  onConsolidateDriveFolders,
  onSetupSharedTeamDrive,
  onForceCloudSync,
  onDownloadJsonBackup,
  onImportJsonBackup,
  isSyncing,
  isCloudSyncing = false,
  isSyncingSharedDrive = false,
  isConsolidatingDriveFolders = false,
  hasGoogleToken = false,
  canManagePermissions = false,
  cloudSyncDiagnostics = null,
  sharedDriveConfig = null,
  lastDriveSyncAt,
  pendingDirtyCount = 0,
  syncMode = 'manual_commit',
  onChangeSyncMode,
  casesCount,
  budgetsCount,
  availableFiscalYears = [116, 115, 114]
}) => {
  const urlDefaults = useMemo(() => resolveDefaultSitesEmbedUrl(), []);
  const [activeTab, setActiveTab] = useState<DeployTab>(initialTab);
  const [baseUrl, setBaseUrl] = useState<string>(urlDefaults.suggestedSharedUrl || '');
  const [useCompactParam, setUseCompactParam] = useState<boolean>(true);
  const [iframeHeight, setIframeHeight] = useState<number>(920);
  const [gasSheetId, setGasSheetId] = useState<string>(spreadsheetId);
  const [auditTargetYear, setAuditTargetYear] = useState<string>('all');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  if (!isOpen) return null;

  const finalEmbedUrl = buildSitesUrlWithParam(baseUrl, useCompactParam);
  const iframeSnippet = generateGoogleSitesIframeCode(finalEmbedUrl, iframeHeight);
  const launcherSnippet = generateGoogleSitesLauncherCardCode(baseUrl);
  const isAiStudioManagedUrl = /ais-(dev|pre)-.*\.run\.app/i.test(baseUrl) || /aistudio\.google\.com/i.test(baseUrl);
  const gasCodeGs = generateGasWebAppCode(gasSheetId || spreadsheetId);
  const gasPanelHtml = generateGasWebAppHtml();

  const handleCopy = (key: string, text: string) => {
    void copyTextSafely(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleJsonFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setImportError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      const parsed = parseBackupJsonString(content);
      onImportJsonBackup(parsed.cases, parsed.budgets);
    } catch (err: any) {
      setImportError(err.message || '讀取 JSON 備份檔失敗');
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="bg-white rounded-2xl sm:rounded-3xl max-w-4xl w-full shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="p-4 sm:p-5 bg-linear-to-r from-slate-900 via-indigo-900 to-sky-900 text-white flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 sm:p-2.5 rounded-xl bg-white/10 text-sky-300 shrink-0">
              <Globe className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-sm sm:text-base truncate">Google Sites 協作平台部署暨雲端同步中心</h3>
              <p className="text-xs text-sky-200 truncate">
                臺北市消防局指揮中心電信股 ‧ 支援網址嵌入、Drive 團隊同步、GAS 內網託管
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 hover:bg-white/10 rounded-xl text-white/80 hover:text-white transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Sub-Navigation Tabs */}
        <div className="px-4 sm:px-6 pt-3 bg-slate-50 border-b border-slate-200 flex items-center gap-2 overflow-x-auto shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('embed')}
            className={`px-3 sm:px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              activeTab === 'embed'
                ? 'border-indigo-600 text-indigo-700 bg-white rounded-t-xl'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>1. Google Sites 快速嵌入部署（推薦）</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('sync')}
            className={`px-3 sm:px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              activeTab === 'sync'
                ? 'border-indigo-600 text-indigo-700 bg-white rounded-t-xl'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <CloudUpload className="w-3.5 h-3.5" />
            <span>2. 團隊雲端資料庫 &amp; Drive 整合同步中心</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('gas_webapp')}
            className={`px-3 sm:px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              activeTab === 'gas_webapp'
                ? 'border-indigo-600 text-indigo-700 bg-white rounded-t-xl'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <Terminal className="w-3.5 h-3.5" />
            <span>3. GAS 內網 Web App 託管代碼</span>
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-5 flex-1 text-slate-800 text-xs">
          {/* Tab 1: Direct Embed to Google Sites */}
          {activeTab === 'embed' && (
            <>
              <div className="p-4 rounded-2xl bg-sky-50 border border-sky-200 space-y-1.5">
                <div className="font-bold text-sky-900 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-sky-600" />
                  <span>Google Sites 部署說明（為什麼需要透過「嵌入」上架？）</span>
                </div>
                <p className="text-sky-800 leading-relaxed text-[11px]">
                  Google 已停用舊版協作平台 REST API，新版 Google Sites 需透過頁面的「<strong>插入 ➔ 嵌入</strong>」將託管後的系統掛載到單位內部網站，再透過 Google Sites 權限設定為「<strong>僅限本機關／指定同仁瀏覽</strong>」。本系統已完成 iframe 自適應設計並支援 <code>?embed=sites</code> 精簡模式。
                </p>
              </div>

              {/* URL & Height Config */}
              <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                  <div className="md:col-span-8 space-y-1">
                    <label className="block font-bold text-slate-700">
                      發布網址（已自動轉換為公開 Shared URL，亦可修改為自訂網域）：
                    </label>
                    <input
                      type="url"
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      placeholder="https://ais-pre-xxxx.asia-southeast1.run.app"
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono text-xs text-slate-900"
                    />
                    {urlDefaults.isDevPreview && (
                      <p className="text-[11px] text-amber-700 font-medium flex items-center gap-1 pt-0.5">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          目前為開發環境網址（ais-dev），已自動轉換為公開共用網址（ais-pre）。請記得先於平台右上角確認「共用 / 發布」已開啟！
                        </span>
                      </p>
                    )}
                  </div>

                  <div className="md:col-span-4 space-y-1">
                    <label className="block font-bold text-slate-700">嵌入高度 (px)：</label>
                    <input
                      type="number"
                      min={520}
                      max={2400}
                      step={20}
                      value={iframeHeight}
                      onChange={(e) => setIframeHeight(Number(e.target.value) || 920)}
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono text-xs text-slate-900 tabular-nums"
                    />
                    <label className="inline-flex items-center gap-1.5 pt-1 text-[11px] text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={useCompactParam}
                        onChange={(e) => setUseCompactParam(e.target.checked)}
                        className="rounded border-slate-300 text-indigo-600"
                      />
                      <span>啟用 <code>?embed=sites</code> 協作平台精簡頂欄</span>
                    </label>
                  </div>
                </div>
              </div>

              {isAiStudioManagedUrl && (
                <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 space-y-2 text-amber-950">
                  <div className="font-bold text-amber-900 flex items-center gap-1.5 text-xs sm:text-sm">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>注意：為何 Google Sites 直接嵌入「ais-pre / ais-dev」網址會顯示「aistudio.google.com 拒絕連線」？</span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-amber-900">
                    Google AI Studio 託管預覽網域（<code>ais-pre-*.run.app</code>）載入時會經過 <code>aistudio.google.com</code> 驗證，而該驗證頁禁止被放入其他網站的 <code>&lt;iframe&gt;</code> 框架中。
                  </p>
                  <ul className="list-disc pl-4 text-[11px] space-y-1 text-amber-900">
                    <li>
                      <strong>做法 1（立即可用）：</strong>使用下方「<strong>系統啟動入口卡片</strong>」貼入 Google Sites，同仁點擊按鈕即於新分頁直接開啟純網頁版系統（完全免受 iframe 封鎖且 Google 登入更順暢）。
                    </li>
                    <li>
                      <strong>做法 2（需直接在頁面內顯示）：</strong>請改切換至上方第 3 個頁籤「<strong>GAS 內網 Web App 託管代碼</strong>」（允許嵌入 Google Sites），或將系統部署至 <strong>Firebase Hosting／自架 NAS 網域</strong> 後再貼入下方 iframe 代碼。
                    </li>
                  </ul>
                </div>
              )}

              {/* Method A0: Launcher Card (Recommended for ais-pre / Cloud Run) */}
              <div className="p-4 bg-white rounded-2xl border-2 border-indigo-200 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-indigo-950 text-sm">
                    方法 A｜系統啟動入口卡片（Google Sites 內嵌必成功，免受拒絕連線限制）
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy('launcher', launcherSnippet)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition-colors shrink-0"
                  >
                    {copiedKey === 'launcher' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedKey === 'launcher' ? '已複製入口卡片！' : '複製入口卡片代碼'}</span>
                  </button>
                </div>
                <pre className="p-3 bg-slate-950 text-sky-200 rounded-xl font-mono text-[11px] overflow-x-auto leading-relaxed">
                  {launcherSnippet}
                </pre>
              </div>

              {/* Method B: By URL */}
              <div className="p-4 bg-white rounded-2xl border border-slate-200 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-slate-900 text-sm">
                    方法 B｜純網址（供獨立瀏覽器開啟，或貼入 Firebase Hosting／NAS 自訂網址之 iframe）
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy('url', finalEmbedUrl)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition-colors shrink-0"
                  >
                    {copiedKey === 'url' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedKey === 'url' ? '已複製網址！' : '複製嵌入網址'}</span>
                  </button>
                </div>
                <div className="px-3 py-2 bg-slate-950 text-emerald-300 rounded-xl font-mono text-[11px] break-all">
                  {finalEmbedUrl}
                </div>
              </div>

              {/* Method C: Embed Code */}
              <div className="p-4 bg-white rounded-2xl border border-slate-200 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-slate-900 text-sm">
                    方法 C｜內嵌 iframe 程式碼（僅適用 Firebase Hosting / 自架 NAS 等允許嵌入之網域）
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy('iframe', iframeSnippet)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition-colors shrink-0"
                  >
                    {copiedKey === 'iframe' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedKey === 'iframe' ? '已複製 HTML！' : '複製內嵌程式碼'}</span>
                  </button>
                </div>
                <pre className="p-3 bg-slate-950 text-slate-200 rounded-xl font-mono text-[11px] overflow-x-auto leading-relaxed">
                  {iframeSnippet}
                </pre>
              </div>

              {/* 4-Step Guide */}
              <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <h4 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                    <Layers className="w-4 h-4 text-indigo-600" />
                    <span>4 步驟完成 Google Sites 發布上架</span>
                  </h4>
                  <a
                    href="https://sites.google.com/new"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-colors"
                  >
                    <span>立即開啟新版 Google Sites 建立頁面</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-[11px] text-slate-600">
                  <div className="p-3 bg-white rounded-xl border border-slate-200 space-y-1">
                    <div className="font-bold text-slate-900">步驟 1：建立機關網站</div>
                    <p>開啟 Google Sites 並命名（如「電信股採購預算總控網」），建議版面主題設為滿寬（Wide）。</p>
                  </div>
                  <div className="p-3 bg-white rounded-xl border border-slate-200 space-y-1">
                    <div className="font-bold text-slate-900">步驟 2：插入嵌入區塊</div>
                    <p>右側面板點選「<strong>插入 ➔ 嵌入</strong>」，選擇「內嵌程式碼」貼入上方 HTML（或透過網址）。</p>
                  </div>
                  <div className="p-3 bg-white rounded-xl border border-slate-200 space-y-1">
                    <div className="font-bold text-slate-900">步驟 3：拉滿 12 欄寬度</div>
                    <p>拖曳嵌入框左右與下方邊界至頁面最寬與足夠高度，避免看板與甘特圖出現雙重捲軸。</p>
                  </div>
                  <div className="p-3 bg-white rounded-xl border border-slate-200 space-y-1">
                    <div className="font-bold text-slate-900">步驟 4：發布並控管權限</div>
                    <p>點右上角「<strong>發布</strong>」，並於共用設定中限縮為「<strong>僅限本機關同仁或指定人員</strong>」存取。</p>
                  </div>
                </div>
              </div>
            </>
          )}

          {/* Tab 2: Unified Cloud Firestore + Google Drive Team Sync Center */}
          {activeTab === 'sync' && (
            <div className="space-y-5">
              <div className="p-4 rounded-2xl bg-indigo-50 border border-indigo-200 space-y-1.5">
                <div className="font-bold text-indigo-950 flex flex-wrap items-center justify-between gap-2">
                  <span>團隊整合同步機制（雲端優先載入 ➔ 變更自動更新 ➔ 離開防呆確認）</span>
                  {pendingDirtyCount > 0 && (
                    <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-300 text-[11px] font-bold">
                      本機待確認／同步：{pendingDirtyCount} 件
                    </span>
                  )}
                </div>
                <p className="text-indigo-800 text-[11px] leading-relaxed">
                  已整合「團隊雲端資料庫」與「管理員共用 Google Drive 總目錄」為單一同步流程：登入後<strong>優先從雲端載入最新進度</strong>，若有未同步本機變更則依更新時間比對（以最新為主）並請承辦人員確認同意；編修後自動差異更新至 Firestore，且不於背景重複覆寫 Drive JSON 檔以免產生衝突。
                </p>
              </div>

              {/* Current Dataset Summary */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200">
                  <div className="text-[11px] text-slate-500">目前列管採購案</div>
                  <div className="text-lg font-extrabold text-slate-900 tabular-nums mt-0.5">
                    {casesCount} 件
                  </div>
                </div>
                <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200">
                  <div className="text-[11px] text-slate-500">目前列管預算科目</div>
                  <div className="text-lg font-extrabold text-slate-900 tabular-nums mt-0.5">
                    {budgetsCount} 筆
                  </div>
                </div>
                <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200">
                  <div className="text-[11px] text-slate-500">最近手動 Drive 快照時間</div>
                  <div className="text-xs font-bold text-emerald-700 mt-1 tabular-nums">
                    {lastDriveSyncAt ? new Date(lastDriveSyncAt).toLocaleString('zh-TW') : '尚未建立 Drive JSON 快照'}
                  </div>
                </div>
              </div>

              {/* Team Firestore Cross-Origin Sync Panel */}
              <div className="p-5 bg-white rounded-2xl border-2 border-indigo-200 space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div>
                    <h4 className="font-bold text-slate-900 text-sm">
                      1. 團隊 Firestore 雲端資料庫（{syncMode === 'manual_commit' ? '手動「變更存儲」為主' : '背景即時雙向自動同步'}）
                    </h4>
                    <p className="text-[11px] text-slate-600 mt-0.5 leading-relaxed">
                      <strong>Google AI Studio 預覽環境</strong>、<strong>獨立網頁版</strong>與<strong>Google Sites 入口</strong>登入同一 Google 帳號即可載入共用工作區 <code>tfd_telecom_main</code>，免手動進備份區還原。
                    </p>
                  </div>
                  {firebaseUser ? (
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Firestore 已連線：{firebaseUser.email}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={onGoogleSignIn}
                      className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs"
                    >
                      登入 Google 啟用團隊雲端同步
                    </button>
                  )}
                </div>

                {onChangeSyncMode && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => onChangeSyncMode('manual_commit')}
                      className={`text-left p-3 rounded-xl border transition-all ${
                        syncMode === 'manual_commit'
                          ? 'bg-indigo-50 border-indigo-400 ring-1 ring-indigo-300'
                          : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-900 text-xs">
                          手動「變更存儲」為主（建議）
                        </span>
                        {syncMode === 'manual_commit' && (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-600 text-white text-[10px] font-bold">
                            目前使用
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">
                        暫停背景即時雙向自動同步，避免編輯途中互相覆寫；確認完成後點擊「變更存儲」統一寫入團隊雲端，登出／離開前亦會防呆確認。
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => onChangeSyncMode('auto_bidirectional')}
                      className={`text-left p-3 rounded-xl border transition-all ${
                        syncMode === 'auto_bidirectional'
                          ? 'bg-indigo-50 border-indigo-400 ring-1 ring-indigo-300'
                          : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-900 text-xs">
                          背景即時雙向自動同步
                        </span>
                        {syncMode === 'auto_bidirectional' && (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-600 text-white text-[10px] font-bold">
                            目前使用
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">
                        每次編修案情、承辦人或預算項目後立即自動差異寫入雲端資料庫。
                      </p>
                    </button>
                  </div>
                )}

                {cloudSyncDiagnostics && firebaseUser && (
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-[11px] space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-slate-700">
                      <span>
                        雲端資料庫統計：
                        <strong className="text-slate-900 ml-1">
                          {cloudSyncDiagnostics.cloudCasesCount} 件採購案 ／ {cloudSyncDiagnostics.cloudBudgetsCount} 筆預算
                        </strong>
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">
                        工作區：{cloudSyncDiagnostics.workspaceId}（角色：{cloudSyncDiagnostics.accessRole} / {cloudSyncDiagnostics.accessStatus}）
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/80 text-[10px] text-slate-600">
                      <span className="font-mono break-all">
                        指定 Firestore 資料庫：<strong className="text-slate-900">{getFirestoreDatabaseId()}</strong>（非空白的 (default) 庫）
                      </span>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {(spreadsheetUrl || spreadsheetId) && (
                          <a
                            href={spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold hover:bg-emerald-100"
                          >
                            <span>開啟總控 Google Sheet</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                        <a
                          href={getFirestoreDatabaseConsoleUrl()}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold hover:bg-indigo-100"
                        >
                          <span>開啟 Firebase 資料庫</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    </div>
                    {cloudSyncDiagnostics.lastError && (
                      <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 font-semibold break-all">
                        Firestore 同步錯誤（{cloudSyncDiagnostics.lastErrorOperation || 'sync'}）：{cloudSyncDiagnostics.lastError}
                      </div>
                    )}
                  </div>
                )}

                {firebaseUser && onForceCloudSync && (
                  <button
                    type="button"
                    disabled={isCloudSyncing || isSyncing}
                    onClick={onForceCloudSync}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold text-xs transition-colors disabled:opacity-50"
                  >
                    <RefreshCw className={`w-4 h-4 ${isCloudSyncing ? 'animate-spin' : ''}`} />
                    <span>
                      {isCloudSyncing
                        ? '正在執行變更存儲並核對雲端...'
                        : syncMode === 'manual_commit'
                        ? '立即執行「變更存儲」並核對雲端最新進度'
                        : '立即向雲端雙向核對最新進度（本機 ⇄ Firestore）'}
                    </span>
                  </button>
                )}
              </div>

              {/* Unified Shared Google Drive Governance + Folder Recovery + Timestamp-Safe Snapshot */}
              <div className="p-5 bg-white rounded-2xl border border-slate-200 space-y-4">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div>
                    <h4 className="font-bold text-slate-900 text-sm">
                      2. 管理員共用 Google Drive 團隊硬碟集中控管 &amp; 資料夾案件救援
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      全隊建立之採購目錄、年度資料夾、Docs/Forms 與「📁 00_系統資料庫與歷程」總控表皆統一集中存放於管理員共用總目錄，不分散至個人硬碟。
                    </p>
                  </div>
                  {!user ? (
                    <button
                      type="button"
                      onClick={onGoogleSignIn}
                      className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs"
                    >
                      請先登入 Google 帳號
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Drive 已連線：{user.email}
                    </span>
                  )}
                </div>

                {sharedDriveConfig?.sharedDriveRootFolderId ? (
                  <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-[11px] flex flex-wrap items-center justify-between gap-2">
                    <span>
                      已啟用團隊集中儲存：全體同仁建檔統一寫入管理員（
                      <strong className="font-mono">{sharedDriveConfig.sharedDriveOwnerEmail}</strong>
                      ）之共用「📁 採購管理總目錄」。
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      {canManagePermissions && onSetupSharedTeamDrive && (
                        <button
                          type="button"
                          disabled={isSyncingSharedDrive || isConsolidatingDriveFolders}
                          onClick={() => void onSetupSharedTeamDrive()}
                          className="inline-flex items-center gap-1 px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-bold transition-colors disabled:opacity-50"
                        >
                          <FolderSync className={`w-3 h-3 ${isSyncingSharedDrive ? 'animate-spin' : ''}`} />
                          <span>{isSyncingSharedDrive ? '同步權限中...' : '同步全體成員 Drive 權限'}</span>
                        </button>
                      )}
                      <a
                        href={sharedDriveConfig.sharedDriveRootFolderUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-bold text-emerald-800 underline"
                      >
                        <span>開啟共用總目錄</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </div>
                ) : (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-[11px] flex flex-wrap items-center justify-between gap-2">
                    <span>
                      尚未綁定管理員共用「📁 採購管理總目錄」（已自動攔截非管理員私建至個人硬碟）。
                      {!hasGoogleToken && user ? ' 請先重新授權 Drive 權限後再鎖定。' : ''}
                    </span>
                    {canManagePermissions && onSetupSharedTeamDrive && (
                      <button
                        type="button"
                        disabled={isSyncingSharedDrive || isConsolidatingDriveFolders}
                        onClick={() => void onSetupSharedTeamDrive()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold transition-colors disabled:opacity-50 shrink-0"
                      >
                        <FolderSync className={`w-3.5 h-3.5 ${isSyncingSharedDrive ? 'animate-spin' : ''}`} />
                        <span>{isSyncingSharedDrive ? '鎖定與授權中...' : '一鍵啟用管理員共用 Drive 總目錄'}</span>
                      </button>
                    )}
                  </div>
                )}

                {casesCount === 0 && (
                  <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-[11px] space-y-1.5">
                    <div className="font-bold flex items-center gap-1.5">
                      <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>偵測到目前採購案件數為 0，但您雲端硬碟資料夾可能仍留有案件檔案</span>
                    </div>
                    <p className="leading-relaxed text-amber-900">
                      可點擊下方橘／琥珀色按鈕直接掃描「📁 採購管理總目錄」救回各年度案件與 01～05 階段檔案！
                    </p>
                  </div>
                )}

                {onRecoverCasesFromDrive && (
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <select
                      value={auditTargetYear}
                      onChange={(e) => setAuditTargetYear(e.target.value)}
                      aria-label="選擇查核還原年度"
                      className="px-3 py-3 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold text-slate-800 font-mono shrink-0"
                    >
                      <option value="all">掃描全部年度 Drive</option>
                      {Array.from(new Set([117, 116, 115, 114, 113, ...availableFiscalYears]))
                        .sort((a, b) => b - a)
                        .map((yr) => (
                          <option key={yr} value={String(yr)}>
                            僅查核 {yr} 年度
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      disabled={isSyncing || isCloudSyncing}
                      onClick={() =>
                        onRecoverCasesFromDrive(
                          auditTargetYear === 'all' ? undefined : Number(auditTargetYear)
                        )
                      }
                      className="flex-1 flex items-center justify-center gap-2 px-4 py-3 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-bold text-xs transition-colors disabled:opacity-50 shadow-xs"
                    >
                      <FolderSearch className="w-4 h-4 shrink-0" />
                      <span>
                        {isSyncing
                          ? '正在掃描 Google Drive 資料夾...'
                          : auditTargetYear === 'all'
                          ? '從 Google Drive 案件資料夾／總控表掃描查核還原全部年度案件'
                          : `從 Google Drive 掃描查核還原 ${auditTargetYear} 年度採購案件`}
                      </span>
                    </button>
                  </div>
                )}

                {canManagePermissions && onConsolidateDriveFolders && (
                  <button
                    type="button"
                    disabled={isSyncing || isConsolidatingDriveFolders || isSyncingSharedDrive}
                    onClick={onConsolidateDriveFolders}
                    className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-800 hover:bg-slate-900 text-white rounded-xl font-bold text-xs transition-colors disabled:opacity-50"
                  >
                    <RefreshCw className={`w-4 h-4 ${isConsolidatingDriveFolders ? 'animate-spin' : ''}`} />
                    <span>
                      {isConsolidatingDriveFolders
                        ? '正在整併各年度資料夾層級...'
                        : '整理／整併各年度 Drive 資料夾（收納總控表與系統資料庫並對齊年度層級）'}
                    </span>
                  </button>
                )}

                <div className="pt-3 border-t border-slate-200 space-y-2.5">
                  <div className="text-[11px] text-slate-600">
                    <strong>進階 Drive JSON 快照備份：</strong>平時登入與編修已由上方 Firestore 自動雙向同步；僅於需要額外留存或從舊版 Drive JSON 檔案合併較新進度時使用（載入時將依 <code>updatedAt</code> 以最新資料為主，不會覆蓋雲端較新案件）。
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      disabled={isSyncing}
                      onClick={onSaveStateToDrive}
                      className="flex items-center justify-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs transition-colors disabled:opacity-50"
                    >
                      <CloudUpload className="w-4 h-4" />
                      <span>{isSyncing ? '同步處理中...' : '手動匯出快照至 Drive (.json)'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={isSyncing}
                      onClick={onLoadStateFromDrive}
                      className="flex items-center justify-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs transition-colors disabled:opacity-50"
                    >
                      <CloudDownload className="w-4 h-4" />
                      <span>{isSyncing ? '同步處理中...' : '從 Drive 快照合併最新資料 (.json)'}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Offline Local JSON Backup / Restore */}
              <div className="p-5 bg-slate-50 rounded-2xl border border-slate-200 space-y-3">
                <div>
                  <h4 className="font-bold text-slate-900 text-sm">免登入離線移轉：本機 JSON 備份匯出與還原</h4>
                  <p className="text-[11px] text-slate-500">
                    若在公務電腦或未登入 Google 帳號之 Google Sites 瀏覽環境，可直接下載整份系統資料檔（含 22 節點、預算額度與分期核銷）或匯入還原。
                  </p>
                </div>

                {importError && (
                  <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 font-semibold text-[11px]">
                    {importError}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={onDownloadJsonBackup}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 rounded-xl font-bold text-xs transition-colors"
                  >
                    <Download className="w-4 h-4 text-indigo-600" />
                    <span>下載系統完整備份 (.json)</span>
                  </button>

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,application/json"
                    onChange={handleJsonFileUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold text-xs transition-colors"
                  >
                    <Upload className="w-4 h-4" />
                    <span>匯入 JSON 備份還原資料</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Tab 3: GAS Web App Internal Hosting */}
          {activeTab === 'gas_webapp' && (
            <div className="space-y-4">
              <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 space-y-1.5">
                <div className="font-bold text-amber-900">
                  純 Google Workspace 內網架構：Apps Script Web App + Google Sites
                </div>
                <p className="text-amber-800 text-[11px] leading-relaxed">
                  若機關防火牆限制外部網域，或希望看板直接由您自己的 Google Sheet 總控庫即時讀寫並托管於 <code>script.google.com</code>，可將以下 2 個檔案貼入試算表的 Apps Script 編輯器，部署為「網頁應用程式 (Web App)」，再使用 Google Sites 的「<strong>插入 ➔ 嵌入</strong>」掛載，完全免費且免外部主機！
                </p>
              </div>

              <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 flex flex-wrap items-center gap-3">
                <label className="font-bold text-slate-700 shrink-0">總控 Google Sheet ID：</label>
                <input
                  type="text"
                  value={gasSheetId}
                  onChange={(e) => setGasSheetId(e.target.value)}
                  placeholder="貼上已同步的四表總控 Google Sheet ID"
                  className="w-full sm:w-auto sm:flex-1 min-w-0 px-3 py-1.5 bg-white border border-slate-300 rounded-xl font-mono text-xs text-slate-900"
                />
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* Code.gs */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-slate-800">檔案 1：Code.gs（允許 Google Sites 嵌入）</span>
                    <button
                      type="button"
                      onClick={() => handleCopy('code_gs', gasCodeGs)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-[11px] font-bold shrink-0"
                    >
                      {copiedKey === 'code_gs' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedKey === 'code_gs' ? '已複製' : '複製 Code.gs'}</span>
                    </button>
                  </div>
                  <pre className="p-3 bg-slate-950 text-slate-200 rounded-2xl font-mono text-[11px] h-64 overflow-auto leading-relaxed">
                    {gasCodeGs}
                  </pre>
                </div>

                {/* SitesPanel.html */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-slate-800">檔案 2：SitesPanel.html（即時讀取四表儀表板）</span>
                    <button
                      type="button"
                      onClick={() => handleCopy('sites_html', gasPanelHtml)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold shrink-0"
                    >
                      {copiedKey === 'sites_html' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedKey === 'sites_html' ? '已複製' : '複製 SitesPanel.html'}</span>
                    </button>
                  </div>
                  <pre className="p-3 bg-slate-950 text-slate-200 rounded-2xl font-mono text-[11px] h-64 overflow-auto leading-relaxed">
                    {gasPanelHtml}
                  </pre>
                </div>
              </div>

              <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 text-[11px] text-slate-600 leading-relaxed">
                <strong>GAS 部署步驟：</strong>於 Apps Script 編輯器貼上上述兩個檔案 ➔ 右上角點「<strong>部署 ➔ 新增部署作業</strong>」➔ 類型選「<strong>網頁應用程式</strong>」➔ 執行身分選「我」，誰可以存取選「機構內同仁 / 知道連結的所有人」➔ 複製產生的 <code>https://script.google.com/.../exec</code> 網址貼入 Google Sites 嵌入即可！
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-3.5 sm:p-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0 text-[11px] text-slate-500">
          <span>支援 Google Sites 權限控管（僅限臺北市政府消防局同仁瀏覽）</span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-800 transition-colors ml-auto"
          >
            關閉
          </button>
        </div>
      </div>
    </div>
  );
};

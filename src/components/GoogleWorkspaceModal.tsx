/**
 * @file src/components/GoogleWorkspaceModal.tsx
 * @description Google Workspace 自動化整合中心彈窗。
 * 集中操作 Drive 5 大資料夾建立、Sheets 4 工作表總庫同步、Calendar 期程寫入、Docs 公文簽陳產生及 Forms 廠商回報表建立。
 */
import React, { useState } from 'react';
import { ProcurementCase } from '../types/procurement';
import { 
  FolderKanban, 
  HardDrive, 
  Sheet, 
  Calendar, 
  FileText, 
  FormInput, 
  CheckCircle2, 
  ExternalLink, 
  X, 
  Sparkles,
  ArrowRight,
  ShieldCheck,
  Cloud,
  Globe,
  FolderSearch,
  Loader2
} from 'lucide-react';
import { User } from 'firebase/auth';

interface GoogleWorkspaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User | null;
  cases: ProcurementCase[];
  selectedCase?: ProcurementCase;
  onGoogleSignIn: () => void;
  onCreateDriveFolders: (caseItem: ProcurementCase) => Promise<void>;
  onSyncAllCasesFromDrive?: () => Promise<void> | void;
  onConsolidateAndMirrorPersonalDrive?: () => Promise<void> | void;
  onImportPersonalDriveCases?: () => Promise<void> | void;
  onCreateGoogleSheet: () => Promise<void>;
  onSyncSheetCaseMaster?: () => Promise<void> | void;
  onSyncCalendar: (caseItem: ProcurementCase) => Promise<void>;
  onCreateDocMemo: (caseItem: ProcurementCase, templateType: any) => Promise<void>;
  onCreateVendorForm: (caseItem: ProcurementCase) => Promise<void>;
  onOpenSitesDeploy?: () => void;
  isProcessing: boolean;
  isSyncingDrive?: boolean;
  isMirroringPersonalDrive?: boolean;
  isImportingPersonalDrive?: boolean;
  activeStatusMessage?: string;
  createdSpreadsheetUrl?: string;
  canExportWorkspace?: boolean;
  canEditCase?: (caseItem: ProcurementCase) => boolean;
}

export const GoogleWorkspaceModal: React.FC<GoogleWorkspaceModalProps> = ({
  isOpen,
  onClose,
  user,
  cases,
  selectedCase,
  onGoogleSignIn,
  onCreateDriveFolders,
  onSyncAllCasesFromDrive,
  onConsolidateAndMirrorPersonalDrive,
  onImportPersonalDriveCases,
  onCreateGoogleSheet,
  onSyncSheetCaseMaster,
  onSyncCalendar,
  onCreateDocMemo,
  onCreateVendorForm,
  onOpenSitesDeploy,
  isProcessing,
  isSyncingDrive = false,
  isMirroringPersonalDrive = false,
  isImportingPersonalDrive = false,
  activeStatusMessage,
  createdSpreadsheetUrl,
  canExportWorkspace = true,
  canEditCase
}) => {
  const [activeCaseId, setActiveCaseId] = useState<string>(selectedCase?.id || cases[0]?.id || '');
  const [docTemplate, setDocTemplate] = useState<string>('procurement_memo');

  if (!isOpen) return null;

  const currentCase = cases.find(c => c.id === activeCaseId) || cases[0];
  const editableCases = canEditCase ? cases.filter(canEditCase) : cases;
  const canEditCurrentCase = currentCase ? (canEditCase ? canEditCase(currentCase) : true) : false;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="bg-white rounded-2xl sm:rounded-3xl max-w-4xl w-full shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col">
        
        {/* Header */}
        <div className="p-4 sm:p-5 bg-linear-to-r from-emerald-700 via-teal-800 to-slate-900 text-white flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 sm:p-2.5 rounded-xl bg-white/10 text-white backdrop-blur-xs shrink-0">
              <Sparkles className="w-5 h-5 text-amber-300" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-sm sm:text-base truncate">Google Workspace 自動化同步中心</h3>
              <p className="text-xs text-emerald-200 truncate">
                Drive 標準目錄 ‧ Sheets 總庫 ‧ Calendar ‧ Docs ‧ Forms
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 hover:bg-white/10 rounded-xl text-white/80 hover:text-white transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-5 sm:space-y-6 flex-1 text-slate-800 text-xs">
          
          {/* User connection alert */}
          {!user ? (
            <div className="p-4 bg-amber-50 rounded-2xl border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
              <div className="space-y-1">
                <div className="font-bold text-amber-900 text-sm">尚未連線 Google 帳號</div>
                <p className="text-amber-700 text-xs">
                  點擊以 Google 登入後，即可直接在您的 Google 雲端中自動建立資料夾、試算表、行事曆與文件。
                </p>
              </div>
              <button
                type="button"
                onClick={onGoogleSignIn}
                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs shadow-xs transition-colors shrink-0 self-start sm:self-center"
              >
                立即登入 Google
              </button>
            </div>
          ) : (
            <div className="p-3 bg-emerald-50 rounded-2xl border border-emerald-200 flex items-center justify-between text-xs text-emerald-900">
              <div className="flex items-center gap-2 font-medium min-w-0">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span className="truncate">已連線至 Google 帳號：<strong>{user.email}</strong>（Workspace 授權正常）</span>
              </div>
            </div>
          )}

          {/* Case Selector */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 p-3.5 bg-slate-50 rounded-2xl border border-slate-200">
            <div className="font-bold text-slate-700 shrink-0">當前選擇標案：</div>
            <select
              value={currentCase?.id}
              onChange={(e) => setActiveCaseId(e.target.value)}
              className="w-full sm:w-auto sm:max-w-md min-w-0 px-3 sm:px-3.5 py-1.5 bg-white border border-slate-300 rounded-xl font-bold text-xs text-slate-900 truncate"
            >
              {cases.map(c => (
                <option key={c.id} value={c.id}>
                  [{c.caseNumber}] {c.caseName}
                </option>
              ))}
            </select>
          </div>

          {/* Loading status bar */}
          {isProcessing && (
            <div className="p-4 bg-indigo-50 border border-indigo-200 rounded-2xl flex items-center gap-3 text-indigo-900 animate-pulse text-xs">
              <svg className="animate-spin h-4 w-4 text-indigo-600 shrink-0" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
              </svg>
              <span>{activeStatusMessage || '正在呼叫 Google Workspace API 執行中...'}</span>
            </div>
          )}

          {/* 5 Workspace Integrations Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            
            {/* 1. Google Drive */}
            <div className="p-4 bg-white rounded-2xl border border-slate-200 shadow-2xs space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-indigo-700 font-bold text-sm">
                  <HardDrive className="w-4 h-4 text-indigo-600" />
                  <span>Google Drive 標準資料夾結構</span>
                </div>
                <span className="text-[10px] px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 font-semibold border border-indigo-200">
                  Drive API
                </span>
              </div>
              <p className="text-slate-600 text-[11px] leading-relaxed">
                團隊共用資料夾統一建立於：<code>📁 採購管理總目錄/{currentCase?.fiscalYear || 116}年度採購案/[案號]_[案名]/</code>；個人硬碟備份則獨立存放於 <code>📁 個人採購備份總目錄/2026年度採購案/</code> 明確區隔。
              </p>
              <div className="pt-2 flex flex-wrap items-center justify-between gap-2">
                {currentCase?.driveRootFolderUrl ? (
                  <a
                    href={currentCase.driveRootFolderUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-600 hover:underline"
                  >
                    <span>開啟已建立之雲端資料夾</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                ) : (
                  <button
                    type="button"
                    disabled={isProcessing || !canEditCurrentCase}
                    onClick={() => currentCase && onCreateDriveFolders(currentCase)}
                    title={!canEditCurrentCase ? '僅可對本人承辦案件建立雲端目錄' : undefined}
                    className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition-all disabled:opacity-50"
                  >
                    一鍵建立 5 大標準目錄
                  </button>
                )}

                {onSyncAllCasesFromDrive && editableCases.length > 0 && (
                  <button
                    type="button"
                    disabled={isProcessing || isSyncingDrive || editableCases.length === 0}
                    onClick={onSyncAllCasesFromDrive}
                    title="自動檢查您可編修採購案件於 Google Drive 01~05 資料夾內的檔案，同步判定已完成節點"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-xl text-xs font-bold transition-all disabled:opacity-50 cursor-pointer"
                  >
                    {isSyncingDrive ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <FolderSearch className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {isSyncingDrive
                        ? '檢核中...'
                        : `${canExportWorkspace ? '一鍵檢核全案檔案' : '檢核本人承辦檔案'} (${editableCases.length})`}
                    </span>
                  </button>
                )}

                {onConsolidateAndMirrorPersonalDrive && (
                  <button
                    type="button"
                    disabled={isProcessing || isMirroringPersonalDrive || isImportingPersonalDrive}
                    onClick={onConsolidateAndMirrorPersonalDrive}
                    title="將個人「我的雲端硬碟」散落資料夾整理收攏至「📁 個人採購備份總目錄 / 📁 2026年度採購案」並鏡像備份（絕不異動團隊共用 116年度採購案）"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 rounded-xl text-xs font-bold transition-all disabled:opacity-50 cursor-pointer"
                  >
                    {isMirroringPersonalDrive ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <FolderKanban className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {isMirroringPersonalDrive ? '整併同步中...' : '整理並備份個人 Drive (2026年度)'}
                    </span>
                  </button>
                )}

                {onImportPersonalDriveCases && (
                  <button
                    type="button"
                    disabled={isProcessing || isImportingPersonalDrive || isMirroringPersonalDrive}
                    onClick={onImportPersonalDriveCases}
                    title="掃描您個人雲端硬碟中尚未納入團隊的採購案件資料夾，匯入團隊看板與 Firestore 並建立共用目錄"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-xl text-xs font-bold transition-all disabled:opacity-50 cursor-pointer"
                  >
                    {isImportingPersonalDrive ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <FolderSearch className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {isImportingPersonalDrive ? '掃描匯入中...' : '從個人 Drive 匯入案件至團隊'}
                    </span>
                  </button>
                )}
              </div>
            </div>

            {/* 2. Google Sheets */}
            {canExportWorkspace && (
              <div className="p-4 bg-white rounded-2xl border border-slate-200 shadow-2xs space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-emerald-700 font-bold text-sm">
                    <Sheet className="w-4 h-4 text-emerald-600" />
                    <span>Google Sheets 六工作表總控庫（含視覺化圖表）</span>
                  </div>
                  <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-semibold border border-emerald-200">
                    Sheets API
                  </span>
                </div>
                <p className="text-slate-600 text-[11px] leading-relaxed">
                  建立完整 6 工作表總庫：<code>Visual_Dashboard</code>（動態公式與視覺化圖表）、<code>Case_Master</code>、<code>Case_Timeline</code>（22節點）、<code>Budget_Master</code>（預算執行率）、<code>Payment_Reimbursement</code>（履約核銷）與 <code>Case_History</code>（刪除歷程）。
                </p>
                <div className="pt-2 flex flex-wrap items-center justify-between gap-2">
                  {createdSpreadsheetUrl ? (
                    <a
                      href={createdSpreadsheetUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-600 hover:underline"
                    >
                      <span>開啟已同步之 Google Sheet</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled={isProcessing}
                      onClick={onCreateGoogleSheet}
                      className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-all disabled:opacity-50"
                    >
                      一鍵建立採購總控庫
                    </button>
                  )}

                  {onSyncSheetCaseMaster && (
                    <button
                      type="button"
                      disabled={isProcessing}
                      onClick={onSyncSheetCaseMaster}
                      title="連線「採購管理總目錄 / 00_系統資料庫與歷程 / 📊 消防局電信股_採購預算核銷總控庫」Case_Master 分頁，補建並雙向同步 Firestore tfd_telecom_main/Case_Master"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-xl text-xs font-bold transition-all disabled:opacity-50 cursor-pointer"
                    >
                      <Cloud className="w-3.5 h-3.5" />
                      <span>同步 Firestore Case_Master ⇄ Sheet</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* 3. Google Calendar */}
            <div className="p-4 bg-white rounded-2xl border border-slate-200 shadow-2xs space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-blue-700 font-bold text-sm">
                  <Calendar className="w-4 h-4 text-blue-600" />
                  <span>Google Calendar 法定期程排程</span>
                </div>
                <span className="text-[10px] px-2 py-0.5 rounded bg-blue-50 text-blue-700 font-semibold border border-blue-200">
                  Calendar API
                </span>
              </div>
              <p className="text-slate-600 text-[11px] leading-relaxed">
                將標案的截標日、開標、評選審查、履約期限及正式驗收法定期程自動寫入 Google 日曆，並設定 7 日前與 1 日前提醒。
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  disabled={isProcessing || !canEditCurrentCase}
                  onClick={() => currentCase && onSyncCalendar(currentCase)}
                  title={!canEditCurrentCase ? '僅可對本人承辦案件寫入 Google 行事曆' : undefined}
                  className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-all disabled:opacity-50"
                >
                  同步本案期程至 Google Calendar
                </button>
              </div>
            </div>

            {/* 4. Google Docs */}
            <div className="p-4 bg-white rounded-2xl border border-slate-200 shadow-2xs space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-amber-700 font-bold text-sm">
                  <FileText className="w-4 h-4 text-amber-600" />
                  <span>Google Docs 公文簽呈生成器</span>
                </div>
                <span className="text-[10px] px-2 py-0.5 rounded bg-amber-50 text-amber-700 font-semibold border border-amber-200">
                  Docs API
                </span>
              </div>
              <p className="text-slate-600 text-[11px] leading-relaxed">
                自動將標案資料填入機關標準簽陳草案、底價表或結算驗收證明書，並<strong>直接歸檔存放於該階段的專屬目錄</strong>（如 <code>01_需求簽核</code> 或 <code>05_驗收結案</code>）。已具備防重複檢查，若同名檔案已存在將直接開啟既有檔案。
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <select
                  value={docTemplate}
                  onChange={(e) => setDocTemplate(e.target.value)}
                  className="w-full sm:w-auto sm:flex-1 min-w-0 px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs"
                >
                  <option value="procurement_memo">採購需求陳核簽呈 (存入 01_需求簽核)</option>
                  <option value="price_floor_memo">底價簽核簽陳單 (存入 01_需求簽核)</option>
                  <option value="acceptance_record">正式驗收紀錄表 (存入 05_驗收結案)</option>
                  <option value="settlement_certificate">結算驗收證明書草稿 (存入 05_驗收結案)</option>
                </select>
                <button
                  type="button"
                  disabled={isProcessing || !canEditCurrentCase}
                  onClick={() => currentCase && onCreateDocMemo(currentCase, docTemplate)}
                  title={!canEditCurrentCase ? '僅可對本人承辦案件產生簽陳公文' : undefined}
                  className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold transition-all disabled:opacity-50 whitespace-nowrap"
                >
                  生成 Docs 並歸檔
                </button>
              </div>
            </div>

            {/* 5. Google Forms */}
            <div className="p-4 bg-white rounded-2xl border border-slate-200 shadow-2xs space-y-3 md:col-span-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-purple-700 font-bold text-sm">
                  <FormInput className="w-4 h-4 text-purple-600" />
                  <span>Google Forms 廠商里程碑提報暨驗收審查單</span>
                </div>
                <span className="text-[10px] px-2 py-0.5 rounded bg-purple-50 text-purple-700 font-semibold border border-purple-200">
                  Forms API
                </span>
              </div>
              <p className="text-slate-600 text-[11px] leading-relaxed">
                為本標案生成專屬廠商提報表單，並<strong>直接歸檔存放於「📁 04_契約履約」目錄</strong>。供得標廠商於開工、期中或竣工報驗時填報進度與檢附雲端報告連結，回傳後自動彙整。若已建立過則直接開啟既有表單。
              </p>
              <div className="pt-1 flex items-center justify-end">
                <button
                  type="button"
                  disabled={isProcessing || !canEditCurrentCase}
                  onClick={() => currentCase && onCreateVendorForm(currentCase)}
                  title={!canEditCurrentCase ? '僅可對本人承辦案件建立廠商表單' : undefined}
                  className="px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-xs font-bold transition-all disabled:opacity-50"
                >
                  生成廠商提報表單 (存入 04_契約履約)
                </button>
              </div>
            </div>

            {/* 6. Google Sites Deploy & Drive Sync */}
            {onOpenSitesDeploy && (
              <div className="p-4 bg-sky-50/70 rounded-2xl border border-sky-200 shadow-2xs space-y-3 md:col-span-2">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-2 text-sky-900 font-bold text-sm">
                    <Globe className="w-4 h-4 text-sky-600" />
                    <span>Google Sites 協作平台部署暨團隊 Drive 雲端同步</span>
                  </div>
                  <span className="text-[10px] px-2 py-0.5 rounded bg-sky-100 text-sky-800 font-semibold border border-sky-300">
                    Google Sites / GAS
                  </span>
                </div>
                <p className="text-slate-700 text-[11px] leading-relaxed">
                  一鍵產生新版 Google Sites 內嵌網址與響應式 HTML 代碼、同步系統 JSON 至共用雲端硬碟供股內同仁讀取，或產出純 Google 內網 Apps Script Web App 看板。
                </p>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenSitesDeploy();
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-sky-700 hover:bg-sky-800 text-white rounded-xl text-xs font-bold transition-all"
                  >
                    <span>開啟 Google Sites 部署精靈</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

          </div>

        </div>

        {/* Footer */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-end shrink-0">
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

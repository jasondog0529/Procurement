/**
 * @file src/components/StageTransitionModal.tsx
 * @description 看板階段推進與退回防呆檢核視窗。
 * 在切換階段前自動檢查該階段內部節點完成度，並即時透過 Drive API 列舉對應雲端目錄檔案；支援略過強制推進與記錄退回原因。
 */
import React, { useEffect, useState } from 'react';
import { ProcurementCase, StageDefinition, TimelineNode } from '../types/procurement';
import { STAGES, formatDate } from '../services/procurementDefaults';
import {
  findProcurementCaseFolder,
  listFilesInCaseSubfolder,
  matchDriveFileToNode,
  STAGE_TO_SUBFOLDER_KEY,
  verifyCaseNodesWithDrive,
  AllNodesDriveVerifyResult
} from '../services/googleDriveService';
import {
  ArrowRight,
  ArrowLeft,
  CheckCircle2,
  AlertTriangle,
  Clock,
  FolderOpen,
  FileText,
  ExternalLink,
  X,
  Loader2,
  ShieldAlert,
  Sparkles
} from 'lucide-react';

interface StageTransitionModalProps {
  isOpen: boolean;
  direction: 'forward' | 'backward';
  caseItem: ProcurementCase | null;
  targetStage: StageDefinition | null;
  accessToken: string | null;
  sharedDriveRootFolderId?: string;
  requireSharedTeamRoot?: boolean;
  onClose: () => void;
  onConfirm: (options: {
    caseId: string;
    targetStageId: StageDefinition['id'];
    markCurrentNodesComplete: boolean;
    verifiedMatches?: Record<string, { name: string; webViewLink: string; modifiedTime?: string }>;
    transitionNote?: string;
  }) => void;
  onCreateDriveFolder?: (caseItem: ProcurementCase) => void;
}

export const StageTransitionModal: React.FC<StageTransitionModalProps> = ({
  isOpen,
  direction,
  caseItem,
  targetStage,
  accessToken,
  sharedDriveRootFolderId,
  requireSharedTeamRoot,
  onClose,
  onConfirm,
  onCreateDriveFolder
}) => {
  const [markComplete, setMarkComplete] = useState(false);
  const [transitionNote, setTransitionNote] = useState('');
  const [isCheckingDrive, setIsCheckingDrive] = useState(false);
  const [driveFiles, setDriveFiles] = useState<Array<{ id: string; name: string; webViewLink: string; modifiedTime?: string }>>([]);
  const [subfolderUrl, setSubfolderUrl] = useState<string | undefined>(undefined);
  const [resolvedSubfolderName, setResolvedSubfolderName] = useState<string | undefined>(undefined);
  const [hasResolvedCaseFolder, setHasResolvedCaseFolder] = useState<boolean>(false);
  const [driveCheckDone, setDriveCheckDone] = useState(false);
  const [nodeVerifyMap, setNodeVerifyMap] = useState<AllNodesDriveVerifyResult['nodeResults']>({});

  const currentStage = caseItem ? STAGES.find(s => s.id === caseItem.currentStageId) : null;

  useEffect(() => {
    if (!isOpen || !caseItem || !currentStage) return;

    setMarkComplete(false);
    setTransitionNote('');
    setDriveFiles([]);
    setSubfolderUrl(undefined);
    setResolvedSubfolderName(undefined);
    setHasResolvedCaseFolder(Boolean(caseItem.driveRootFolderId));
    setDriveCheckDone(false);
    setNodeVerifyMap({});

    // Check Google Drive subfolder files and multi-bucket node matches if connected
    const subfolderKey = STAGE_TO_SUBFOLDER_KEY[currentStage.id];
    if (accessToken && subfolderKey) {
      setIsCheckingDrive(true);
      Promise.all([
        findProcurementCaseFolder(
          caseItem.caseNumber,
          accessToken,
          caseItem.driveRootFolderId,
          caseItem.caseName,
          sharedDriveRootFolderId,
          { requireSharedTeamRoot }
        ),
        verifyCaseNodesWithDrive(caseItem, accessToken, sharedDriveRootFolderId, {
          requireSharedTeamRoot
        })
      ])
        .then(async ([folder, caseVerifyRes]) => {
          setNodeVerifyMap(caseVerifyRes.nodeResults || {});
          const targetFolderId = folder?.id || caseVerifyRes.caseFolderId;
          if (!targetFolderId) {
            setHasResolvedCaseFolder(false);
            return;
          }
          setHasResolvedCaseFolder(true);
          const res = await listFilesInCaseSubfolder(targetFolderId, subfolderKey, accessToken);
          setDriveFiles(res.files);
          setSubfolderUrl(res.subfolderUrl || caseVerifyRes.caseFolderUrl);
          setResolvedSubfolderName(res.subfolderName);
        })
        .catch(err => {
          console.warn('檢查階段資料夾檔案失敗:', err);
        })
        .finally(() => {
          setIsCheckingDrive(false);
          setDriveCheckDone(true);
        });
    } else {
      setDriveCheckDone(true);
    }
  }, [isOpen, caseItem?.id, currentStage?.id, accessToken]);

  if (!isOpen || !caseItem || !targetStage || !currentStage) return null;

  const isForward = direction === 'forward';

  // Nodes belonging to the current stage
  const currentStageNodes: TimelineNode[] = caseItem.nodes.filter(
    n => n.stageId === currentStage.id && n.isEnabled
  );
  const pendingCurrentNodes = currentStageNodes.filter(n => n.status !== 'completed');
  const completedCurrentNodes = currentStageNodes.filter(n => n.status === 'completed');

  const subfolderKey = resolvedSubfolderName || `📁 ${STAGE_TO_SUBFOLDER_KEY[currentStage.id] || '01_需求簽核'}`;
  const hasMissingDocs = driveCheckDone && Boolean(accessToken && hasResolvedCaseFolder) && driveFiles.length === 0;
  const hasIncompleteItems = isForward && (pendingCurrentNodes.length > 0 || hasMissingDocs);

  const quickBackwardReasons = [
    '招標流標 / 廢標退回修正招標文件',
    '評選未達標準或重新評選',
    '決標異議退回重審',
    '初驗/驗收缺失退回履約改善',
    '補辦契約變更或簽核程序'
  ];

  // 僅針對在 Google Drive 查獲對應檔案的待辦節點允許標記完成（優先使用多桶比對結果）
  const verifiedMatchesMap: Record<string, { name: string; webViewLink: string; modifiedTime?: string }> = {};
  pendingCurrentNodes.forEach(node => {
    const bucketMatched = nodeVerifyMap[node.code]?.matchedFile;
    const matched = bucketMatched || driveFiles.find(f => matchDriveFileToNode(f.name, node));
    if (matched) {
      verifiedMatchesMap[node.code] = {
        name: matched.name,
        webViewLink: matched.webViewLink,
        modifiedTime: matched.modifiedTime
      };
    }
  });
  const verifiablePendingCount = Object.keys(verifiedMatchesMap).length;

  const handleSubmit = () => {
    onConfirm({
      caseId: caseItem.id,
      targetStageId: targetStage.id,
      markCurrentNodesComplete: isForward && markComplete && verifiablePendingCount > 0,
      verifiedMatches: verifiedMatchesMap,
      transitionNote: transitionNote.trim() || undefined
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 backdrop-blur-xs">
      <div
        className="bg-white rounded-2xl sm:rounded-3xl max-w-2xl w-full shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className={`p-4 sm:p-5 text-white flex items-center justify-between gap-2 shrink-0 ${
          isForward
            ? 'bg-linear-to-r from-indigo-700 to-slate-900'
            : 'bg-linear-to-r from-amber-700 to-slate-900'
        }`}>
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 sm:p-2.5 rounded-xl bg-white/15 shrink-0">
              {isForward ? <ArrowRight className="w-5 h-5" /> : <ArrowLeft className="w-5 h-5" />}
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-sm sm:text-base truncate">
                {isForward ? '推進採購生命週期階段（節點與文件檢核）' : '退回至上一採購階段'}
              </h3>
              <p className="text-xs text-white/80 truncate">
                [{caseItem.caseNumber}] {caseItem.caseName}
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

        {/* Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-5 flex-1 text-slate-800 text-xs">
          
          {/* Stage Transition Path Banner */}
          <div className="p-3.5 sm:p-4 bg-slate-50 rounded-2xl border border-slate-200 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 sm:gap-3">
            <div className="flex-1 text-center p-2.5 bg-white rounded-xl border border-slate-200">
              <div className="text-[10px] text-slate-400 font-semibold">目前所在階段</div>
              <div className="font-bold text-slate-800 text-sm mt-0.5">{currentStage.name}</div>
            </div>

            <div className={`p-2 rounded-full self-center ${isForward ? 'bg-indigo-100 text-indigo-700' : 'bg-amber-100 text-amber-700'}`}>
              {isForward ? <ArrowRight className="w-5 h-5 rotate-90 sm:rotate-0" /> : <ArrowLeft className="w-5 h-5 -rotate-90 sm:rotate-0" />}
            </div>

            <div className={`flex-1 text-center p-2.5 rounded-xl border-2 ${
              isForward
                ? 'bg-indigo-50/70 border-indigo-300 text-indigo-900'
                : 'bg-amber-50/70 border-amber-300 text-amber-900'
            }`}>
              <div className="text-[10px] font-semibold opacity-75">
                {isForward ? '即將推進至目標階段' : '即將退回至目標階段'}
              </div>
              <div className="font-bold text-sm mt-0.5">{targetStage.name}</div>
            </div>
          </div>

          {/* Warning summary if forward & incomplete */}
          {hasIncompleteItems && (
            <div className="p-3.5 bg-amber-50 rounded-2xl border border-amber-200 flex items-start gap-3 text-amber-900">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-bold text-xs">提醒：目前階段尚有節點或雲端文件待補齊</div>
                <p className="text-[11px] text-amber-800 leading-relaxed">
                  系統已為您核對內部節點與雲端目錄資料；若因實務採購時程需要先行進入下一階段，您仍可直接點擊下方確認按鈕跳至「{targetStage.name}」。
                </p>
              </div>
            </div>
          )}

          {/* 1. Internal Nodes Checklist */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-indigo-600" />
                <span>目前階段（{currentStage.name}）節點檢核</span>
              </span>
              <span className="text-[11px] font-semibold text-slate-500">
                已完成 {completedCurrentNodes.length} / {currentStageNodes.length} 個啟用節點
              </span>
            </div>

            <div className="bg-slate-50 rounded-2xl border border-slate-200 divide-y divide-slate-200/70 overflow-hidden">
              {currentStageNodes.length === 0 ? (
                <div className="p-4 text-center text-slate-400">
                  此階段無啟用中節點（全數已略過）
                </div>
              ) : (
                currentStageNodes.map(node => {
                  const done = node.status === 'completed';
                  const matchedDriveFile =
                    nodeVerifyMap[node.code]?.matchedFile ||
                    driveFiles.find(f => matchDriveFileToNode(f.name, node));
                  return (
                    <div key={node.code} className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 bg-white">
                      <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                        {done || matchedDriveFile ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5 sm:mt-0" />
                        ) : (
                          <Clock className="w-4 h-4 text-amber-500 shrink-0 mt-0.5 sm:mt-0" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-slate-800 break-words">
                            <span className="font-mono text-indigo-700 mr-1.5">{node.code}</span>
                            {node.name}
                          </div>
                          <div className="text-[10px] text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span>預定日：{node.targetDate}{node.actualDate ? ` ｜ 實際完成：${node.actualDate}` : ''}</span>
                            {accessToken && driveCheckDone && hasResolvedCaseFolder && (
                              matchedDriveFile ? (
                                <span className="text-emerald-700 font-bold break-all">
                                  ｜ 硬碟已檢核：{matchedDriveFile.name}
                                </span>
                              ) : (
                                <span className="text-amber-700">
                                  ｜ 硬碟尚無「{node.code}」對應檔案
                                </span>
                              )
                            )}
                          </div>
                        </div>
                      </div>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 self-start sm:self-center ${
                        done
                          ? 'bg-emerald-100 text-emerald-800'
                          : matchedDriveFile
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : node.status === 'overdue'
                              ? 'bg-rose-100 text-rose-700'
                              : 'bg-amber-100 text-amber-800'
                      }`}>
                        {done ? '已完成' : matchedDriveFile ? '雲端有檔可完成' : node.status === 'overdue' ? '已逾期' : '尚未完成'}
                      </span>
                    </div>
                  );
                })
              )}
            </div>

            {/* Optional checkbox to auto-complete ONLY pending nodes verified by Drive files */}
            {isForward && pendingCurrentNodes.length > 0 && (
              verifiablePendingCount > 0 ? (
                <label className="flex items-center gap-2.5 p-3 bg-indigo-50/70 rounded-xl border border-indigo-200 cursor-pointer hover:bg-indigo-50 transition-colors">
                  <input
                    type="checkbox"
                    checked={markComplete}
                    onChange={(e) => setMarkComplete(e.target.checked)}
                    className="w-4 h-4 text-indigo-600 rounded"
                  />
                  <span className="text-xs font-semibold text-indigo-900">
                    推進時一併將 Google Drive 已查有檔案的 {verifiablePendingCount} 個節點標記為「已完成」（未備齊檔案者維持待辦）
                  </span>
                </label>
              ) : (
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-[11px] text-slate-600">
                  註：尚有 {pendingCurrentNodes.length} 個節點未於 Google Drive 查獲對應檔案（檔名須含節點代碼如 1-1 或節點名稱），推進階段時不會將其自動標記完成。
                </div>
              )
            )}
          </div>

          {/* 2. Google Drive Folder & Files Inspection */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                <FolderOpen className="w-4 h-4 text-amber-500" />
                <span>雲端資料夾文件查核（{subfolderKey}）</span>
              </span>
              {subfolderUrl && (
                <a
                  href={subfolderUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[11px] font-bold text-indigo-600 hover:underline inline-flex items-center gap-1"
                >
                  <span>開啟雲端資料夾</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>

            <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200">
              {!accessToken ? (
                <div className="text-slate-600 text-[11px] flex items-center justify-between gap-2">
                  <span>尚未登入 Google 帳號，無法即時連線檢查雲端資料夾內的文件檔案（仍可直接推進階段）。</span>
                </div>
              ) : !hasResolvedCaseFolder && driveCheckDone ? (
                <div className="text-slate-600 text-[11px] flex items-center justify-between gap-3">
                  <span>本標案尚未建立 Google Drive 標準目錄結構。</span>
                  {onCreateDriveFolder && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onCreateDriveFolder(caseItem);
                      }}
                      className="px-2.5 py-1 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg font-bold text-indigo-600 shrink-0"
                    >
                      立即建立雲端目錄
                    </button>
                  )}
                </div>
              ) : isCheckingDrive ? (
                <div className="flex items-center gap-2 text-indigo-700 font-medium py-1">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>正在查核 Google Drive「{subfolderKey}」內的文件檔案...</span>
                </div>
              ) : driveFiles.length > 0 ? (
                <div className="space-y-2">
                  <div className="text-emerald-700 font-bold flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>已確認「{subfolderKey}」內共有 {driveFiles.length} 份文件資料：</span>
                  </div>
                  <div className="space-y-1 max-h-28 overflow-y-auto">
                    {driveFiles.map(file => (
                      <a
                        key={file.id}
                        href={file.webViewLink}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center justify-between p-2 bg-white rounded-lg border border-slate-200 hover:border-indigo-300 transition-colors text-[11px] group"
                      >
                        <span className="flex items-center gap-1.5 font-medium text-slate-800 group-hover:text-indigo-600 truncate">
                          <FileText className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                          <span className="truncate">{file.name}</span>
                        </span>
                        <ExternalLink className="w-3 h-3 text-slate-400 shrink-0" />
                      </a>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="text-amber-800 text-[11px] flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">「📁 {subfolderKey}」資料夾目前尚無文件檔案</div>
                    <div className="text-amber-700 mt-0.5">
                      請確認本階段應歸檔之簽陳、公告截圖、決標紀錄或驗收文件是否已放入目錄（若無須補件或已線下存查，仍可繼續切換階段）。
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 3. Regression Reason / Transition Note */}
          <div className="space-y-2">
            <label className="block font-bold text-slate-800 text-xs">
              {isForward ? '階段推進備註（選填）' : '退回原因 / 狀況說明（建議填寫，將記錄於案件備註）'}
            </label>

            {!isForward && (
              <div className="flex flex-wrap gap-1.5 pb-1">
                {quickBackwardReasons.map(reason => (
                  <button
                    key={reason}
                    type="button"
                    onClick={() => setTransitionNote(reason)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] border transition-colors ${
                      transitionNote === reason
                        ? 'bg-amber-600 text-white border-amber-600 font-bold'
                        : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200'
                    }`}
                  >
                    {reason}
                  </button>
                ))}
              </div>
            )}

            <input
              type="text"
              value={transitionNote}
              onChange={(e) => setTransitionNote(e.target.value)}
              placeholder={isForward ? '例：已簽准同意進入下一階段招標公告' : '請輸入退回上一階段的具體狀況原因...'}
              className="w-full px-3.5 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs text-slate-900 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
            />
          </div>

        </div>

        {/* Footer */}
        <div className="p-3.5 sm:p-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-end gap-2.5 sm:gap-3 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-xl text-xs font-semibold transition-colors"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            className={`px-5 py-2 text-white rounded-xl text-xs font-bold shadow-xs transition-all flex items-center gap-1.5 ${
              isForward
                ? 'bg-indigo-600 hover:bg-indigo-700'
                : 'bg-amber-600 hover:bg-amber-700'
            }`}
          >
            {isForward ? (
              <>
                <span>{hasIncompleteItems ? '略過提示，仍推進至下一階' : `確認推進至「${targetStage.name}」`}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </>
            ) : (
              <>
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>確認退回至「{targetStage.name}」</span>
              </>
            )}
          </button>
        </div>

      </div>
    </div>
  );
};

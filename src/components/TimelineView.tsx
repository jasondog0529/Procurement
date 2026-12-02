/**
 * @file src/components/TimelineView.tsx
 * @description 採購案 22 關鍵法定節點檢核清單與逐項編修檢視。
 * 提供依五大階段篩選、開關略過非適用節點、修改預定日期、一鍵產製 Google Docs 公文，
 * 並強制整合 Google Drive 實體檔案檢核：必須於對應階段子資料夾（如 01_需求簽核 / 01_需求簽辦）檢查到符合節點名稱或代碼之檔案（如 1-1需求簽辦與預算），方可認定已完成。
 */
import React, { useState } from 'react';
import { ProcurementCase, TimelineNode } from '../types/procurement';
import { STAGES, getDaysDiff } from '../services/procurementDefaults';
import {
  applyLawRecommendationsToNodes,
  countLawMismatchedNodes
} from '../services/procurementRulesEngine';
import {
  CheckCircle2,
  Circle,
  Clock,
  AlertCircle,
  ToggleLeft,
  ToggleRight,
  FileText,
  FolderOpen,
  BookOpen,
  FolderSearch,
  ExternalLink,
  Loader2,
  FileCheck2,
  Scale,
  Sparkles,
  Lock
} from 'lucide-react';

interface TimelineViewProps {
  cases: ProcurementCase[];
  selectedCaseId?: string;
  onSelectCaseId: (id: string) => void;
  onUpdateNode: (caseId: string, nodeCode: string, patch: Partial<TimelineNode>) => void;
  onApplyRecommendedNodes?: (caseId: string, updatedNodes: TimelineNode[]) => void;
  onVerifyCompleteNode: (caseItem: ProcurementCase, node: TimelineNode) => Promise<void> | void;
  onSyncAllNodesFromDrive: (caseItem: ProcurementCase) => Promise<void> | void;
  isSyncingDrive?: boolean;
  verifyingNodeCode?: string | null;
  onGenerateDocForNode: (caseItem: ProcurementCase, node: TimelineNode) => void;
  onSyncCalendarNode: (caseItem: ProcurementCase, node: TimelineNode) => void;
  canEditCase?: (caseItem: ProcurementCase) => boolean;
}

export const TimelineView: React.FC<TimelineViewProps> = ({
  cases,
  selectedCaseId,
  onSelectCaseId,
  onUpdateNode,
  onApplyRecommendedNodes,
  onVerifyCompleteNode,
  onSyncAllNodesFromDrive,
  isSyncingDrive = false,
  verifyingNodeCode = null,
  onGenerateDocForNode,
  canEditCase
}) => {
  const currentCase = cases.find(c => c.id === selectedCaseId) || cases[0];
  const [filterStage, setFilterStage] = useState<string>('all');

  if (!currentCase) {
    return (
      <div className="bg-white p-8 rounded-2xl border text-center text-slate-500">
        暫無採購案件
      </div>
    );
  }

  const isEditable = canEditCase ? canEditCase(currentCase) : true;
  const { evaluation: lawEvaluation, mismatchedNodes } = countLawMismatchedNodes(currentCase);

  const filteredNodes = currentCase.nodes.filter(node => {
    if (filterStage === 'all') return true;
    return node.stageId === filterStage;
  });

  return (
    <div className="space-y-5">
      {/* Top Controller Bar */}
      <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/80 shadow-xs flex flex-wrap items-center justify-between gap-3 sm:gap-4">
        {/* Case Selector Dropdown */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-3 w-full lg:w-auto min-w-0">
          <label className="text-xs font-bold text-slate-600 uppercase tracking-wider shrink-0">
            檢視採購案：
          </label>
          <select
            value={currentCase.id}
            onChange={(e) => onSelectCaseId(e.target.value)}
            className="w-full sm:w-auto sm:max-w-md min-w-0 px-3 sm:px-3.5 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs sm:text-sm font-bold text-slate-900 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden truncate"
          >
            {cases.map(c => (
              <option key={c.id} value={c.id}>
                [{c.caseNumber}] {c.caseName} ({c.currentStageName})
              </option>
            ))}
          </select>
        </div>

        {/* Quick Stats & Drive Verification Sync Button */}
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <div className="px-3 py-1.5 bg-slate-50 rounded-xl border border-slate-200">
            <span className="text-slate-500">類別：</span>
            <span className="font-bold text-slate-800">{currentCase.category}採購</span>
          </div>
          <div className="px-3 py-1.5 bg-slate-50 rounded-xl border border-slate-200">
            <span className="text-slate-500">得標/預算：</span>
            <span className="font-bold text-slate-800">
              NT$ {(currentCase.awardAmount || currentCase.budgetAmount).toLocaleString()}
            </span>
          </div>
          <div className="px-3 py-1.5 bg-indigo-50 text-indigo-700 rounded-xl border border-indigo-200 font-bold">
            啟用節點進度：{currentCase.progressPercentage}%
          </div>
          {isEditable && (
            <button
              type="button"
              disabled={isSyncingDrive}
              onClick={() => onSyncAllNodesFromDrive(currentCase)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold shadow-2xs transition-colors disabled:opacity-60"
              title="連線檢查 Google Drive 各階段子資料夾，僅資料夾內有對應節點名稱或代碼檔案時認定完成"
            >
              {isSyncingDrive ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FolderSearch className="w-3.5 h-3.5" />
              )}
              <span>{isSyncingDrive ? '正在比對雲端資料夾...' : '檢核 Drive 硬碟同步完成狀態'}</span>
            </button>
          )}
        </div>
      </div>

      {!isEditable && (
        <div className="px-4 py-2.5 rounded-2xl bg-slate-100 border border-slate-200 text-slate-700 text-xs flex items-center gap-2">
          <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          <span>
            唯讀檢視模式：本案目前僅供查閱進度（非您承辦案件或為唯讀／審核角色），無法異動節點或寫入 Drive。
          </span>
        </div>
      )}

      {/* Procurement Law Upper-Lower Linkage Summary Bar */}
      <div className="bg-white px-5 py-3.5 rounded-2xl border border-slate-200/80 shadow-2xs flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 font-bold text-slate-800">
            <Scale className="w-3.5 h-3.5 text-indigo-600" />
            <span>採購法上位條件：</span>
          </span>
          <span className={`px-2 py-0.5 rounded-md text-[11px] font-bold border ${lawEvaluation.level.badgeClass}`}>
            {lawEvaluation.level.label}
          </span>
          <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
            {currentCase.tenderMethod}
          </span>
          <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
            {currentCase.awardMethod}
          </span>
          <span
            className={`px-2 py-0.5 rounded-md text-[11px] font-bold border ${
              lawEvaluation.effectiveNoReservePrice
                ? 'bg-amber-50 text-amber-800 border-amber-200'
                : 'bg-indigo-50 text-indigo-700 border-indigo-200'
            }`}
          >
            {lawEvaluation.effectiveNoReservePrice ? '不訂底價 (§47)' : '訂有底價 (§46)'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {mismatchedNodes.length > 0 ? (
            <>
              <span className="text-[11px] text-amber-800 bg-amber-50 px-2.5 py-1 rounded-lg border border-amber-200 font-medium">
                偵測 {mismatchedNodes.length} 個節點與法規建議不同（如 {mismatchedNodes[0].node.code} {mismatchedNodes[0].node.name}）
              </span>
              {onApplyRecommendedNodes && isEditable && (
                <button
                  type="button"
                  onClick={() => {
                    const nextNodes = applyLawRecommendationsToNodes(currentCase.nodes, lawEvaluation, {
                      preserveCompleted: true
                    });
                    onApplyRecommendedNodes(currentCase.id, nextNodes);
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-[11px] font-bold transition-colors"
                  title="依採購法上下位條件自動更新未完成節點的啟用／略過狀態（之後仍可手動開啟或略過任一節點）"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>一鍵依採購法調整節點</span>
                </button>
              )}
            </>
          ) : (
            <span className="text-[11px] text-emerald-700 font-semibold">
              ✓ 22 節點開關已符合目前採購法規設定（仍可於右側自由手動開關）
            </span>
          )}
        </div>
      </div>

      {/* Stage Tabs Filter */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 text-xs">
        <button
          onClick={() => setFilterStage('all')}
          className={`px-3 py-1.5 rounded-xl font-bold transition-all whitespace-nowrap shrink-0 ${
            filterStage === 'all'
              ? 'bg-slate-900 text-white shadow-xs'
              : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          全部 {currentCase.nodes.length} 關鍵節點
        </button>
        {STAGES.map(stage => (
          <button
            key={stage.id}
            onClick={() => setFilterStage(stage.id)}
            className={`px-3 py-1.5 rounded-xl font-semibold transition-all whitespace-nowrap ${
              filterStage === stage.id
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
            }`}
          >
            {stage.name}
          </button>
        ))}
      </div>

      {/* Interactive Nodes List */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="p-4 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <div className="font-bold text-slate-700">
            政府採購法規流程與期程節點（須於 Google Drive 對應階段資料夾查有該節點簽文/檔案始認完成）
          </div>
          <div>
            檔名命名範例：<span className="font-mono font-bold text-indigo-700">1-1需求簽辦與預算</span> 或包含完整節點名稱
          </div>
        </div>

        <div className="divide-y divide-slate-100">
          {filteredNodes.map((node) => {
            const isCompleted = node.status === 'completed';
            const isSkipped = node.status === 'skipped';
            const isOverdue = node.status === 'overdue';
            const isUpcoming = node.status === 'upcoming';
            const diffDays = getDaysDiff(node.targetDate);
            const isVerifyingThis = verifyingNodeCode === node.code;
            const nodeLawRec = lawEvaluation.nodeRecommendations[node.code];
            const hasLawMismatch =
              !isCompleted && nodeLawRec && node.isEnabled !== nodeLawRec.recommendedEnabled;

            return (
              <div
                key={node.code}
                className={`p-3.5 sm:p-4 transition-colors flex flex-col lg:flex-row lg:items-center justify-between gap-3 sm:gap-4 ${
                  isSkipped
                    ? 'bg-slate-50/60 opacity-60'
                    : isCompleted
                    ? 'bg-emerald-50/20'
                    : isOverdue
                    ? 'bg-rose-50/30'
                    : isUpcoming
                    ? 'bg-amber-50/30'
                    : 'hover:bg-slate-50/50'
                }`}
              >
                {/* Node info and statutory citation */}
                <div className="flex items-start gap-3.5 flex-1 min-w-0">
                  <div className="mt-1 shrink-0">
                    {isCompleted ? (
                      <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                    ) : isSkipped ? (
                      <Circle className="w-5 h-5 text-slate-300" />
                    ) : isOverdue ? (
                      <AlertCircle className="w-5 h-5 text-rose-600 animate-bounce" />
                    ) : (
                      <Clock className="w-5 h-5 text-indigo-500" />
                    )}
                  </div>

                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-xs px-2 py-0.5 rounded-md bg-slate-100 text-slate-800 border border-slate-200">
                        {node.code}
                      </span>
                      <h4
                        className={`text-sm font-bold ${
                          isSkipped ? 'line-through text-slate-400' : 'text-slate-900'
                        }`}
                      >
                        {node.name}
                      </h4>
                      <span className="text-[11px] text-slate-500">({node.stageName})</span>
                      {node.isRequired ? (
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-indigo-50 text-indigo-700 font-semibold border border-indigo-200">
                          法定必要
                        </span>
                      ) : (
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 font-medium">
                          選配可略過
                        </span>
                      )}
                      {hasLawMismatch && nodeLawRec && (
                        <span
                          title={nodeLawRec.reason}
                          className="text-[10px] px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 font-bold border border-amber-200"
                        >
                          法規建議{nodeLawRec.recommendedEnabled ? '啟用' : '略過'}：{nodeLawRec.reason}
                        </span>
                      )}
                      {node.driveSubfolderName && (
                        <span className="text-[10px] text-slate-500 flex items-center gap-0.5 bg-slate-50 px-1.5 py-0.5 rounded border border-slate-200">
                          <FolderOpen className="w-2.5 h-2.5 text-amber-500" />
                          {node.driveSubfolderName}
                        </span>
                      )}
                    </div>

                    <p className="text-xs text-slate-600 leading-relaxed">{node.description}</p>

                    <div className="flex flex-wrap items-center gap-3 text-[11px]">
                      <span className="flex items-center gap-1.5 text-indigo-700">
                        <BookOpen className="w-3 h-3 shrink-0" />
                        <span className="font-medium font-mono">{node.legalReference}</span>
                      </span>

                      {node.driveMatchedFileName ? (
                        <a
                          href={node.driveMatchedFileUrl || node.driveUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold hover:bg-emerald-100 transition-colors max-w-full break-all"
                        >
                          <FileCheck2 className="w-3 h-3 text-emerald-600 shrink-0" />
                          <span>Drive 已檢核：{node.driveMatchedFileName}</span>
                          <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                        </a>
                      ) : (
                        node.isEnabled && (
                          <span className="text-slate-400">
                            尚未查得硬碟檔案（須於「{node.driveSubfolderName || '對應子資料夾'}」內有「{node.code}」或「{node.name}」檔案）
                          </span>
                        )
                      )}
                    </div>
                  </div>
                </div>

                {/* Right controls: dates, enable toggle, Drive-verified completion */}
                <div className="flex flex-wrap items-center gap-3 lg:shrink-0 pt-2 lg:pt-0 border-t lg:border-t-0 border-slate-100 text-xs">
                  {/* Enable / Skip Toggle */}
                  <div className="flex items-center gap-1.5 bg-slate-50 px-2.5 py-1.5 rounded-xl border border-slate-200">
                    <span className="text-[11px] text-slate-500">流程狀態:</span>
                    <button
                      type="button"
                      disabled={!isEditable}
                      onClick={() => onUpdateNode(currentCase.id, node.code, { isEnabled: !node.isEnabled })}
                      className={`font-semibold flex items-center gap-1 transition-colors disabled:opacity-50 ${
                        node.isEnabled ? 'text-indigo-700' : 'text-slate-400'
                      }`}
                      title={
                        !isEditable
                          ? '無編修權限'
                          : node.isEnabled
                          ? '點擊略過此節點'
                          : '點擊啟用此節點'
                      }
                    >
                      {node.isEnabled ? (
                        <>
                          <ToggleRight className="w-4 h-4 text-indigo-600" />
                          <span>已啟用</span>
                        </>
                      ) : (
                        <>
                          <ToggleLeft className="w-4 h-4 text-slate-400" />
                          <span>已略過</span>
                        </>
                      )}
                    </button>
                  </div>

                  {/* Target Date Picker */}
                  <div className="flex items-center gap-1.5 bg-slate-50 px-2.5 py-1.5 rounded-xl border border-slate-200">
                    <span className="text-[11px] text-slate-500">法定/預定日:</span>
                    <input
                      type="date"
                      value={node.targetDate}
                      onChange={(e) => onUpdateNode(currentCase.id, node.code, { targetDate: e.target.value })}
                      disabled={!node.isEnabled || !isEditable}
                      className="bg-transparent font-mono font-medium text-slate-800 text-xs focus:outline-hidden disabled:opacity-40"
                    />
                  </div>

                  {/* Status Badge */}
                  <div>
                    {isCompleted ? (
                      <span className="px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-800 font-bold text-[11px] inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" /> 已完成
                      </span>
                    ) : isSkipped ? (
                      <span className="px-2.5 py-1 rounded-lg bg-slate-200 text-slate-600 font-semibold text-[11px]">
                        已略過
                      </span>
                    ) : isOverdue ? (
                      <span className="px-2.5 py-1 rounded-lg bg-rose-600 text-white font-bold text-[11px] inline-flex items-center gap-1">
                        <AlertCircle className="w-3 h-3" /> 已逾期 {Math.abs(diffDays)} 天
                      </span>
                    ) : isUpcoming ? (
                      <span className="px-2.5 py-1 rounded-lg bg-amber-500 text-white font-bold text-[11px] inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" /> 剩餘 {diffDays} 天
                      </span>
                    ) : (
                      <span className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 font-medium text-[11px]">
                        進行中 ({diffDays} 天)
                      </span>
                    )}
                  </div>

                  {/* Action: Verify in Drive & Mark Complete / Reset */}
                  {isEditable && node.isEnabled &&
                    (isCompleted ? (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateNode(currentCase.id, node.code, {
                            actualDate: undefined,
                            driveMatchedFileName: undefined,
                            driveMatchedFileUrl: undefined,
                            driveVerifiedAt: undefined
                          })
                        }
                        className="px-2 py-1 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg text-[11px] transition-colors"
                        title="重設為未完成"
                      >
                        重設為未完成
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isVerifyingThis || isSyncingDrive}
                        onClick={() => onVerifyCompleteNode(currentCase, node)}
                        className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-semibold text-[11px] shadow-2xs transition-colors flex items-center gap-1 disabled:opacity-60"
                        title={`檢查 Google Drive「${node.driveSubfolderName || '對應子資料夾'}」是否已存在「${node.code}」或「${node.name}」檔案`}
                      >
                        {isVerifyingThis ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <FolderSearch className="w-3 h-3" />
                        )}
                        <span>{isVerifyingThis ? '檢核中...' : '檢核硬碟並完成'}</span>
                      </button>
                    ))}

                  {/* Quick doc generation */}
                  {isEditable && node.isEnabled && !isCompleted && (
                    <button
                      type="button"
                      onClick={() => onGenerateDocForNode(currentCase, node)}
                      className="p-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
                      title="產生此節點之公文簽呈草稿 (Google Docs)"
                    >
                      <FileText className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

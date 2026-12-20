/**
 * @file src/components/KanbanView.tsx
 * @description 採購生命週期五大階段看板視圖。
 * 以直覺欄位呈現「1.準備/需求 ➔ 2.招標 ➔ 3.決標 ➔ 4.履約管理 ➔ 5.驗收結案」，
 * 卡片同時顯示預算綁定科目、履約分期核銷進度，並提供「退回上一階」與「推進階段」防呆檢核按鈕。
 */
import React, { useMemo, useState } from 'react';
import { BudgetItem, ProcurementCase, StageId } from '../types/procurement';
import {
  STAGES,
  extractFiscalYearFromCaseNumber,
  isCaseUncompletedForCarryover
} from '../services/procurementDefaults';
import { computeCaseReimbursementStats } from '../services/budgetDefaults';
import {
  Clock,
  AlertCircle,
  FolderOpen,
  ChevronRight,
  ChevronLeft,
  Building2,
  Calendar,
  Sparkles,
  Trash2,
  FolderSearch,
  Loader2,
  UserCheck,
  History,
  GitBranch
} from 'lucide-react';

interface KanbanViewProps {
  cases: ProcurementCase[];
  budgets?: BudgetItem[];
  onSelectCase: (caseItem: ProcurementCase) => void;
  onDeleteCase?: (caseId: string) => void;
  onAdvanceStage: (caseItem: ProcurementCase, nextStageId: StageId) => void;
  onRevertStage: (caseItem: ProcurementCase, prevStageId: StageId) => void;
  onCreateDriveFolder: (caseItem: ProcurementCase) => void;
  onSyncCalendar: (caseItem: ProcurementCase) => void;
  onSyncAllCasesFromDrive?: () => void;
  onImportCarryoverCase?: () => void;
  onAuditOtherYearCases?: (targetFiscalYear?: number) => void;
  isSyncingDrive?: boolean;
  canCreateCase?: boolean;
  canEditCase?: (caseItem: ProcurementCase) => boolean;
  canDeleteCase?: boolean;
  canExportWorkspace?: boolean;
  canEditAllCases?: boolean;
}

export const KanbanView: React.FC<KanbanViewProps> = ({
  cases,
  budgets = [],
  onSelectCase,
  onDeleteCase,
  onAdvanceStage,
  onRevertStage,
  onCreateDriveFolder,
  onSyncCalendar,
  onSyncAllCasesFromDrive,
  onImportCarryoverCase,
  onAuditOtherYearCases,
  isSyncingDrive = false,
  canCreateCase = true,
  canEditCase,
  canDeleteCase = true,
  canExportWorkspace = true,
  canEditAllCases = true
}) => {
  const [yearFilter, setYearFilter] = useState<string>('all');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'carryover_uncompleted' | 'follow_on'>('all');

  const availableYears = useMemo(() => {
    const set = new Set<number>();
    cases.forEach((c) => set.add(c.fiscalYear || extractFiscalYearFromCaseNumber(c.caseNumber)));
    budgets.forEach((b) => set.add(b.fiscalYear));
    return Array.from(set).sort((a, b) => b - a);
  }, [cases, budgets]);

  const filteredCases = useMemo(() => {
    return cases.filter((c) => {
      const yr = c.fiscalYear || extractFiscalYearFromCaseNumber(c.caseNumber);
      if (yearFilter !== 'all' && String(yr) !== yearFilter) return false;
      if (scopeFilter === 'carryover_uncompleted') {
        return Boolean(c.isCarryover) || isCaseUncompletedForCarryover(c);
      }
      if (scopeFilter === 'follow_on') {
        return Boolean(c.followOnExpansion?.enabled || c.hasFollowOnExpansion);
      }
      return true;
    });
  }, [cases, yearFilter, scopeFilter]);

  const checkEditable = (c: ProcurementCase) => (canEditCase ? canEditCase(c) : true);
  const editableFilteredCases = filteredCases.filter(checkEditable);
  const hasAnyEditableCase = editableFilteredCases.length > 0;
  return (
    <div className="space-y-4">
      {/* Overview summary bar */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-indigo-50 text-indigo-700">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">採購生命週期 5 大階段看板</h2>
              <p className="text-xs text-slate-500">
                支援跨年度案件查核、上年度未履約案件代入與驗收後後續擴充追蹤（顯示 {filteredCases.length} / {cases.length} 件）
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="flex items-center gap-1.5 px-2.5 py-1.5 bg-rose-50 text-rose-700 rounded-lg font-medium border border-rose-200 whitespace-nowrap">
              逾期 / 危急節點
            </span>
            <span className="flex items-center gap-1.5 px-2.5 py-1.5 bg-amber-50 text-amber-700 rounded-lg font-medium border border-amber-200 whitespace-nowrap">
              7 天內到期
            </span>
            <span className="flex items-center gap-1.5 px-2.5 py-1.5 bg-emerald-50 text-emerald-700 rounded-lg font-medium border border-emerald-200 whitespace-nowrap">
              正常進行中
            </span>
            {onSyncAllCasesFromDrive && hasAnyEditableCase && (
              <button
                type="button"
                disabled={isSyncingDrive || editableFilteredCases.length === 0}
                onClick={onSyncAllCasesFromDrive}
                title="一次檢查採購案件在 Google Drive（01~05 資料夾）是否已有對應節點檔案，備齊檔案方認定為完成"
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-bold shadow-xs transition-all disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {isSyncingDrive ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FolderSearch className="w-3.5 h-3.5" />
                )}
                <span>
                  {isSyncingDrive
                    ? '正在檢核 Drive...'
                    : `${canEditAllCases ? '一鍵檢核全案 Drive' : '一鍵檢核本人案件 Drive'} (${editableFilteredCases.length})`}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Multi-year Filter & Carryover / Audit Strip */}
        <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={yearFilter}
              onChange={(e) => setYearFilter(e.target.value)}
              aria-label="篩選會計年度"
              className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800 font-mono"
            >
              <option value="all">全部年度 ({cases.length})</option>
              {availableYears.map((y) => (
                <option key={y} value={String(y)}>
                  {y} 年度
                </option>
              ))}
            </select>

            <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-xl border border-slate-200">
              <button
                type="button"
                onClick={() => setScopeFilter('all')}
                className={`px-2.5 py-1 rounded-lg font-bold transition-colors whitespace-nowrap ${
                  scopeFilter === 'all' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                全部狀態
              </button>
              <button
                type="button"
                onClick={() => setScopeFilter('carryover_uncompleted')}
                className={`px-2.5 py-1 rounded-lg font-bold transition-colors whitespace-nowrap ${
                  scopeFilter === 'carryover_uncompleted'
                    ? 'bg-white text-indigo-700 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                未履約／跨年度
              </button>
              <button
                type="button"
                onClick={() => setScopeFilter('follow_on')}
                className={`px-2.5 py-1 rounded-lg font-bold transition-colors whitespace-nowrap ${
                  scopeFilter === 'follow_on'
                    ? 'bg-white text-teal-700 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                後續擴充 (22-1-7)
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onImportCarryoverCase && canCreateCase && (
              <button
                type="button"
                onClick={onImportCarryoverCase}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-50 hover:bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-xl font-bold transition-colors whitespace-nowrap"
              >
                <History className="w-3.5 h-3.5" />
                <span>代入上年度未履約案件</span>
              </button>
            )}
            {(canExportWorkspace || canCreateCase) && onAuditOtherYearCases && (
              <button
                type="button"
                onClick={() =>
                  onAuditOtherYearCases(yearFilter === 'all' ? undefined : Number(yearFilter))
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-xl font-bold transition-colors whitespace-nowrap"
                title="掃描團隊共用 Google Drive（採購管理總目錄／年度採購案）與總控表，補齊最新採購案"
              >
                <FolderSearch className="w-3.5 h-3.5" />
                <span>
                  {yearFilter === 'all' ? '查核全部年度 Drive 案件' : `查核 ${yearFilter} 年度 Drive 案件`}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 5 Columns Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4 items-start">
        {STAGES.map((stage, stageIdx) => {
          const stageCases = filteredCases.filter(c => c.currentStageId === stage.id);
          const prevStage = stageIdx > 0 ? STAGES[stageIdx - 1] : undefined;
          const nextStage = STAGES[stageIdx + 1];

          return (
            <div 
              key={stage.id} 
              className="bg-slate-100/70 rounded-2xl p-3 border border-slate-200 flex flex-col min-h-[180px] lg:min-h-[550px]"
            >
              {/* Column Header */}
              <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-200/80">
                <div className="flex items-center gap-2">
                  <span className={`w-3 h-3 rounded-full ${
                    stage.color === 'emerald' ? 'bg-emerald-500' :
                    stage.color === 'blue' ? 'bg-blue-500' :
                    stage.color === 'purple' ? 'bg-purple-500' :
                    stage.color === 'amber' ? 'bg-amber-500' : 'bg-rose-500'
                  }`} />
                  <h3 className="font-bold text-sm text-slate-800">
                    {stage.name}
                  </h3>
                </div>
                <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-white text-slate-700 border border-slate-200 shadow-2xs">
                  {stageCases.length}
                </span>
              </div>

              <div className="text-[11px] text-slate-500 mb-3 px-1 leading-snug">
                {stage.description}
              </div>

              {/* Column Cards */}
              <div className="space-y-3 flex-1 overflow-y-auto">
                {stageCases.length === 0 ? (
                  <div className="h-32 border-2 border-dashed border-slate-200 rounded-xl flex items-center justify-center text-xs text-slate-400">
                    目前無案件進行中
                  </div>
                ) : (
                  stageCases.map(caseItem => {
                    const days = caseItem.daysRemaining;
                    const isOverdue = days !== undefined && days < 0;
                    const isImminent = days !== undefined && days >= 0 && days <= 7;
                    const linkedBudget = budgets.find(b => b.id === caseItem.budgetItemId);
                    const billingStats = computeCaseReimbursementStats(caseItem);
                    const isEditable = checkEditable(caseItem);
                    const ownerLabel =
                      caseItem.assignedToName ||
                      caseItem.assignedToEmail ||
                      caseItem.createdByName;

                    return (
                      <div
                        key={caseItem.id}
                        onClick={() => onSelectCase(caseItem)}
                        className="bg-white rounded-xl p-3.5 border border-slate-200/90 shadow-2xs hover:shadow-md hover:border-indigo-300 transition-all cursor-pointer group relative"
                      >
                        {/* Header: Case # and Category + Delete */}
                        <div className="flex items-center justify-between gap-1 mb-2">
                          <span className="font-mono font-bold text-xs px-2 py-0.5 rounded-md bg-slate-100 text-slate-800 border border-slate-200">
                            {caseItem.caseNumber}
                          </span>
                          <div className="flex items-center gap-1">
                            <span className={`text-[11px] px-2 py-0.5 rounded-md font-semibold ${
                              caseItem.category === '勞務' ? 'bg-blue-50 text-blue-700 border border-blue-200' :
                              caseItem.category === '財物' ? 'bg-purple-50 text-purple-700 border border-purple-200' :
                              'bg-amber-50 text-amber-700 border border-amber-200'
                            }`}>
                              {caseItem.category}採購
                            </span>
                            {onDeleteCase && canDeleteCase && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDeleteCase(caseItem.id);
                                }}
                                className="p-2 -m-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-colors"
                                title="刪除採購案（同步刪除 Drive 資料夾與記錄 Sheet 歷程）"
                                aria-label={`刪除採購案 ${caseItem.caseNumber}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Title */}
                        <h4 className="text-sm font-bold text-slate-900 group-hover:text-indigo-600 transition-colors line-clamp-2 mb-1 leading-snug">
                          {caseItem.caseName}
                        </h4>

                        {/* Quiet inline multi-year / carryover / follow-on context */}
                        <div className="text-[10.5px] text-slate-500 mb-1.5 font-mono tabular-nums flex flex-wrap items-center gap-1.5">
                          <span>{caseItem.fiscalYear || extractFiscalYearFromCaseNumber(caseItem.caseNumber)}年度</span>
                          {(caseItem.isCarryover || caseItem.parentCaseNumber) && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-0.5 text-indigo-700 font-semibold font-sans">
                                <History className="w-2.5 h-2.5" />
                                {caseItem.sourceFiscalYear ? `轉入自${caseItem.sourceFiscalYear}年` : '跨年度續辦'}
                              </span>
                            </>
                          )}
                          {caseItem.followOnExpansion?.enabled && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-0.5 text-teal-700 font-semibold font-sans">
                                <GitBranch className="w-2.5 h-2.5" />
                                {caseItem.followOnExpansion.status === 'in_progress'
                                  ? '擴充辦理中'
                                  : caseItem.followOnExpansion.status === 'completed'
                                  ? '擴充已完成'
                                  : '保留後續擴充'}
                              </span>
                            </>
                          )}
                        </div>

                        {/* Linked Budget Code & Reimbursement rate */}
                        {linkedBudget && (
                          <div className="text-[10px] text-slate-500 mb-2 font-mono tabular-nums flex items-center justify-between">
                            <span className="text-indigo-700 font-semibold truncate">
                              預算 {linkedBudget.budgetCode}
                            </span>
                            {billingStats.totalPeriods > 0 && (
                              <span className="text-emerald-700 font-semibold shrink-0">
                                核銷 {billingStats.reimbursementRate}%
                              </span>
                            )}
                          </div>
                        )}

                        {/* Amount */}
                        <div className="text-xs text-slate-500 mb-2.5 flex items-center justify-between font-mono tabular-nums">
                          <span>預算: ${caseItem.budgetAmount.toLocaleString()}</span>
                          {caseItem.awardAmount ? (
                            <span className="font-semibold text-slate-700">
                              決標: ${caseItem.awardAmount.toLocaleString()}
                            </span>
                          ) : (
                            <span className="text-slate-400">尚未決標</span>
                          )}
                        </div>

                        {/* Next deadline node alert box */}
                        <div className={`p-2.5 rounded-lg border text-xs mb-3 ${
                          isOverdue 
                            ? 'bg-rose-50/90 border-rose-200 text-rose-800' :
                          isImminent 
                            ? 'bg-amber-50/90 border-amber-200 text-amber-900' :
                            'bg-slate-50 border-slate-200 text-slate-700'
                        }`}>
                          <div className="flex items-center justify-between font-semibold mb-1">
                            <span className="flex items-center gap-1 truncate">
                              {isOverdue ? <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" /> : <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" />}
                              <span className="truncate">{caseItem.nextDeadlineNode || '無待辦節點'}</span>
                            </span>
                            {days !== undefined && (
                              <span className={`shrink-0 font-bold px-1.5 py-0.5 rounded text-[10px] ${
                                isOverdue ? 'bg-rose-600 text-white' :
                                isImminent ? 'bg-amber-500 text-white' : 'bg-slate-200 text-slate-700'
                              }`}>
                                {isOverdue ? `已逾期 ${Math.abs(days)} 天` : `剩餘 ${days} 天`}
                              </span>
                            )}
                          </div>
                          {caseItem.nextDeadlineDate && (
                            <div className="text-[11px] text-slate-500 flex items-center gap-1">
                              <Calendar className="w-3 h-3" />
                              <span>期限：{caseItem.nextDeadlineDate}</span>
                            </div>
                          )}
                        </div>

                        {/* Progress Bar */}
                        <div className="mb-3">
                          <div className="flex items-center justify-between text-[11px] mb-1">
                            <span className="text-slate-500">法定節點完成度</span>
                            <span className="font-bold text-slate-700 font-mono tabular-nums">{caseItem.progressPercentage}%</span>
                          </div>
                          <div className="w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
                            <div 
                              className="bg-indigo-600 h-1.5 rounded-full transition-all duration-300"
                              style={{ width: `${caseItem.progressPercentage}%` }}
                            />
                          </div>
                        </div>

                        {/* Contractor & Owner */}
                        {(caseItem.contractorName || ownerLabel) && (
                          <div className="text-[11px] text-slate-500 flex items-center justify-between gap-2 mb-3">
                            {caseItem.contractorName ? (
                              <span className="flex items-center gap-1 truncate min-w-0">
                                <Building2 className="w-3 h-3 shrink-0 text-slate-400" />
                                <span className="truncate">{caseItem.contractorName}</span>
                              </span>
                            ) : (
                              <span />
                            )}
                            {ownerLabel && (
                              <span className="inline-flex items-center gap-1 text-[10px] text-slate-500 bg-slate-50 px-1.5 py-0.5 rounded border border-slate-200 shrink-0">
                                <UserCheck className="w-2.5 h-2.5 text-indigo-500" />
                                <span>{ownerLabel}</span>
                              </span>
                            )}
                          </div>
                        )}

                        {/* Quick Action Footer */}
                        <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                          {/* Drive folder link / create */}
                          {caseItem.driveRootFolderUrl ? (
                            <a
                              href={caseItem.driveRootFolderUrl}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 text-indigo-600 hover:text-indigo-800 font-medium p-1 hover:bg-indigo-50 rounded"
                              title="開啟 Google Drive 專屬案號資料夾"
                            >
                              <FolderOpen className="w-3.5 h-3.5" />
                              <span>雲端目錄</span>
                            </a>
                          ) : isEditable ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onCreateDriveFolder(caseItem);
                              }}
                              className="inline-flex items-center gap-1 text-slate-500 hover:text-indigo-600 font-medium p-1 hover:bg-slate-100 rounded"
                              title="在 Google Drive 自動建立標準 5 大子目錄"
                            >
                              <FolderOpen className="w-3.5 h-3.5" />
                              <span>建立目錄</span>
                            </button>
                          ) : (
                            <span className="text-[10px] text-slate-400 px-1">唯讀檢視</span>
                          )}

                          {/* Stage Navigation: Revert & Advance */}
                          {isEditable && (
                            <div className="flex items-center gap-1">
                              {prevStage && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onRevertStage(caseItem, prevStage.id);
                                  }}
                                  className="inline-flex items-center gap-0.5 text-slate-500 hover:text-amber-700 hover:bg-amber-50 px-1.5 py-1 rounded font-medium transition-colors"
                                  title={`退回至上一階段：${prevStage.name}`}
                                >
                                  <ChevronLeft className="w-3.5 h-3.5" />
                                  <span>退回</span>
                                </button>
                              )}

                              {nextStage && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onAdvanceStage(caseItem, nextStage.id);
                                  }}
                                  className="inline-flex items-center gap-0.5 text-slate-600 hover:text-emerald-700 hover:bg-emerald-50 px-1.5 py-1 rounded font-medium transition-colors"
                                  title={`推進至下一階段：${nextStage.name}`}
                                >
                                  <span>推進階段</span>
                                  <ChevronRight className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                      </div>
                    );
                  })
                )}
              </div>

            </div>
          );
        })}
      </div>
    </div>
  );
};

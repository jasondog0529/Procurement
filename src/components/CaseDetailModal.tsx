/**
 * @file src/components/CaseDetailModal.tsx
 * @description 單一採購案件全方位詳情與「履約分期計價暨預算核銷」雙分頁檢視視窗。
 * - 分頁 1（採購概況與 22 節點）：顯示預算/決標金額、得標廠商、Google Drive 目錄、22 節點檢核進度與一鍵 Workspace 自動化工具。
 * - 分頁 2（履約分期計價與預算核銷）：顯示關聯預算科目即時餘額與使用率、設定付款週期（一次/按月/按季/每半年/里程碑）、
 *   一鍵自動生成分期排程、登記查驗日與廠商憑證送達日（自動推算採購法第73條之1 15日付款期限），並同步回寫預算實支率。
 */
import React, { useEffect, useState } from 'react';
import {
  BudgetItem,
  FollowOnExpansionInfo,
  FollowOnExpansionStatus,
  FollowOnMilestone,
  InstallmentStatus,
  PaymentFrequency,
  PerformancePaymentInstallment,
  ProcurementCase,
  StageId
} from '../types/procurement';
import {
  STAGES,
  extractFiscalYearFromCaseNumber,
  formatDate,
  generateDefaultFollowOnMilestones,
  getDaysDiff
} from '../services/procurementDefaults';
import { normalizeEmail, WorkspaceMember } from '../services/permissions';
import { ProcurementDecisionPanel } from './ProcurementDecisionPanel';
import {
  computeBudgetSummary,
  computeCaseReimbursementStats,
  computeStatutoryPaymentDeadline,
  generateInstallmentSchedule
} from '../services/budgetDefaults';
import {
  Building2,
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  DollarSign,
  Edit3,
  ExternalLink,
  FileCheck2,
  FolderOpen,
  FolderSearch,
  GitBranch,
  History,
  Loader2,
  Lock,
  Plus,
  Receipt,
  Save,
  Sparkles,
  Trash2,
  UserCheck,
  X
} from 'lucide-react';

interface CaseDetailModalProps {
  isOpen: boolean;
  onClose: () => void;
  caseItem?: ProcurementCase | null;
  initialTab?: 'overview' | 'billing' | 'expansion' | 'decision';
  budgets: BudgetItem[];
  allCases: ProcurementCase[];
  onEditCase: (caseItem: ProcurementCase) => void;
  onDeleteCase?: (caseId: string) => void;
  onCreateDriveFolder: (caseItem: ProcurementCase) => void;
  onSyncCalendar: (caseItem: ProcurementCase) => void;
  onCreateDocMemo: (caseItem: ProcurementCase) => void;
  onCreateDecisionDoc?: (caseItem: ProcurementCase, title: string, bodyText: string, isFormal: boolean) => void;
  onCreateVendorForm: (caseItem: ProcurementCase) => void;
  onAdvanceStage?: (caseItem: ProcurementCase, nextStageId: StageId) => void;
  onRevertStage?: (caseItem: ProcurementCase, prevStageId: StageId) => void;
  onSyncAllNodesFromDrive?: (caseItem: ProcurementCase) => Promise<void> | void;
  isSyncingDrive?: boolean;
  onUpdateCaseBilling: (
    caseId: string,
    patch: Partial<Pick<ProcurementCase, 'paymentFrequency' | 'contractStartDate' | 'contractEndDate' | 'installments'>>
  ) => void;
  onUpdateFollowOnExpansion?: (caseId: string, info: FollowOnExpansionInfo) => void;
  onCreateFollowOnChild?: (caseItem: ProcurementCase) => void;
  teamMembers?: WorkspaceMember[];
  canAssignHandler?: boolean;
  onUpdateCaseAssignee?: (
    caseId: string,
    assignedToEmail?: string,
    assignedToName?: string
  ) => void;
  canFixCreatedAt?: boolean;
  onFixCaseCreatedAt?: (caseId: string, newDate: string) => void;
  canEditCase?: boolean;
  canDeleteCase?: boolean;
  canManageBilling?: boolean;
  onSaveAndSyncChanges?: () => Promise<boolean> | boolean | void;
  pendingDirtyCount?: number;
  isCloudSyncing?: boolean;
}

const FREQUENCY_LABELS: Record<PaymentFrequency, string> = {
  once: '一次驗收結算付款',
  monthly: '按月分期查驗付款 (12期)',
  quarterly: '按季分期查驗付款 (4期)',
  semiannual: '每半年分期付款 (2期)',
  milestone: '自訂里程碑分期 (3期)'
};

const FOLLOW_ON_STATUS_LABELS: Record<FollowOnExpansionStatus, string> = {
  planned: '招標保留（待驗收後啟動）',
  in_progress: '後續擴充辦理中',
  completed: '擴充已決標／結案',
  waived: '保留期滿不予擴充'
};

export const CaseDetailModal: React.FC<CaseDetailModalProps> = ({
  isOpen,
  onClose,
  caseItem,
  initialTab = 'overview',
  budgets,
  allCases,
  onEditCase,
  onDeleteCase,
  onCreateDriveFolder,
  onSyncCalendar,
  onCreateDocMemo,
  onCreateDecisionDoc,
  onCreateVendorForm,
  onAdvanceStage,
  onRevertStage,
  onSyncAllNodesFromDrive,
  isSyncingDrive = false,
  onUpdateCaseBilling,
  onUpdateFollowOnExpansion,
  onCreateFollowOnChild,
  teamMembers = [],
  canAssignHandler = false,
  onUpdateCaseAssignee,
  canFixCreatedAt = false,
  onFixCaseCreatedAt,
  canEditCase = true,
  canDeleteCase = true,
  canManageBilling = true,
  onSaveAndSyncChanges,
  pendingDirtyCount = 0,
  isCloudSyncing = false
}) => {
  const [activeTab, setActiveTab] = useState<'overview' | 'billing' | 'expansion' | 'decision'>(initialTab);
  const [frequencyInput, setFrequencyInput] = useState<PaymentFrequency>('once');
  const [contractStartInput, setContractStartInput] = useState<string>('');
  const [contractEndInput, setContractEndInput] = useState<string>('');
  const [expansionDraft, setExpansionDraft] = useState<FollowOnExpansionInfo>(() => ({
    enabled: false,
    status: 'planned',
    statutoryBasis: '政府採購法第22條第1項第7款',
    milestones: generateDefaultFollowOnMilestones()
  }));
  const [hasSessionEdits, setHasSessionEdits] = useState(false);
  const [showCloseConfirm, setShowCloseConfirm] = useState(false);
  const [createdAtInput, setCreatedAtInput] = useState<string>('');

  const lastExpansionKeyRef = React.useRef<string>('');
  const lastOpenedCaseIdRef = React.useRef<string>('');
  const expansionBaselineRef = React.useRef<string>('');
  const billingBaselineRef = React.useRef<string>('');

  useEffect(() => {
    if (!isOpen) {
      lastExpansionKeyRef.current = '';
      lastOpenedCaseIdRef.current = '';
      setHasSessionEdits(false);
      setShowCloseConfirm(false);
      return;
    }
    if (isOpen && caseItem) {
      if (lastOpenedCaseIdRef.current !== caseItem.id) {
        lastOpenedCaseIdRef.current = caseItem.id;
        setHasSessionEdits(false);
        setShowCloseConfirm(false);
      }
      const expansionKey = `${caseItem.id}::${initialTab}::${Boolean(caseItem.hasFollowOnExpansion)}::${JSON.stringify(
        caseItem.followOnExpansion || null
      )}`;
      if (lastExpansionKeyRef.current === expansionKey) {
        return;
      }
      lastExpansionKeyRef.current = expansionKey;
      setActiveTab(initialTab);
      const nextFreq = caseItem.paymentFrequency || 'once';
      const nextStart = caseItem.contractStartDate || caseItem.createdAt || formatDate(new Date());
      const nextEnd = caseItem.contractEndDate || '';
      setFrequencyInput(nextFreq);
      setContractStartInput(nextStart);
      setContractEndInput(nextEnd);
      billingBaselineRef.current = JSON.stringify({
        frequencyInput: nextFreq,
        contractStartInput: nextStart,
        contractEndInput: nextEnd
      });
      const existingFe = caseItem.followOnExpansion;
      const initialDraft: FollowOnExpansionInfo = {
        enabled: Boolean(existingFe?.enabled || caseItem.hasFollowOnExpansion),
        status: existingFe?.status || 'planned',
        expansionNumber: existingFe?.expansionNumber || '',
        statutoryBasis: existingFe?.statutoryBasis || '政府採購法第22條第1項第7款',
        maxExpansionAmount: existingFe?.maxExpansionAmount,
        expansionAmount: existingFe?.expansionAmount,
        expansionPeriodStart: existingFe?.expansionPeriodStart || caseItem.contractEndDate || '',
        expansionPeriodEnd: existingFe?.expansionPeriodEnd || '',
        notes: existingFe?.notes || '',
        milestones: existingFe?.milestones?.length
          ? existingFe.milestones.map((m) => ({ ...m }))
          : generateDefaultFollowOnMilestones(existingFe?.expansionPeriodStart || caseItem.contractEndDate, existingFe?.expansionPeriodEnd)
      };
      setExpansionDraft(initialDraft);
      expansionBaselineRef.current = JSON.stringify(initialDraft);
    }
  }, [isOpen, caseItem?.id, initialTab, caseItem?.hasFollowOnExpansion, caseItem?.followOnExpansion]);

  if (!isOpen || !caseItem) return null;

  const hasUnsavedExpansionDraft =
    Boolean(expansionBaselineRef.current) &&
    JSON.stringify(expansionDraft) !== expansionBaselineRef.current;
  const hasUnsavedBillingInputs =
    Boolean(billingBaselineRef.current) &&
    JSON.stringify({ frequencyInput, contractStartInput, contractEndInput }) !==
      billingBaselineRef.current;
  const hasAnyUnsavedOrPendingChanges =
    hasUnsavedExpansionDraft ||
    hasUnsavedBillingInputs ||
    hasSessionEdits ||
    pendingDirtyCount > 0;

  const handleExplicitSaveAndSync = async (closeAfter = false) => {
    if (canEditCase && onUpdateFollowOnExpansion && hasUnsavedExpansionDraft) {
      onUpdateFollowOnExpansion(caseItem.id, expansionDraft);
      expansionBaselineRef.current = JSON.stringify(expansionDraft);
      setHasSessionEdits(true);
    }
    if (canManageBilling && hasUnsavedBillingInputs) {
      onUpdateCaseBilling(caseItem.id, {
        paymentFrequency: frequencyInput,
        contractStartDate: contractStartInput || undefined,
        contractEndDate: contractEndInput || undefined,
        installments: caseItem.installments
      });
      billingBaselineRef.current = JSON.stringify({
        frequencyInput,
        contractStartInput,
        contractEndInput
      });
      setHasSessionEdits(true);
    }
    if (onSaveAndSyncChanges) {
      const ok = await onSaveAndSyncChanges();
      if (ok !== false) {
        setHasSessionEdits(false);
      }
    } else {
      setHasSessionEdits(false);
    }
    if (closeAfter) {
      setShowCloseConfirm(false);
      onClose();
    }
  };

  const requestClose = () => {
    if (hasAnyUnsavedOrPendingChanges) {
      setShowCloseConfirm(true);
      return;
    }
    onClose();
  };

  const currentStageIdx = STAGES.findIndex(s => s.id === caseItem.currentStageId);
  const prevStage = currentStageIdx > 0 ? STAGES[currentStageIdx - 1] : undefined;
  const nextStage = currentStageIdx >= 0 && currentStageIdx < STAGES.length - 1 ? STAGES[currentStageIdx + 1] : undefined;

  // 關聯預算科目與三層彙算資料
  const linkedBudget = budgets.find(b => b.id === caseItem.budgetItemId);
  const budgetSummary = linkedBudget ? computeBudgetSummary(linkedBudget, allCases) : null;
  const billingStats = computeCaseReimbursementStats(caseItem);
  const installments = caseItem.installments || [];

  // 一鍵產生定期付款排程
  const handleGenerateSchedule = () => {
    const newSchedule = generateInstallmentSchedule({
      caseId: caseItem.id,
      frequency: frequencyInput,
      totalAmount: billingStats.contractTotal,
      startDate: contractStartInput || formatDate(new Date()),
      endDate: contractEndInput || undefined
    });

    billingBaselineRef.current = JSON.stringify({
      frequencyInput,
      contractStartInput,
      contractEndInput
    });
    setHasSessionEdits(true);
    onUpdateCaseBilling(caseItem.id, {
      paymentFrequency: frequencyInput,
      contractStartDate: contractStartInput || undefined,
      contractEndDate: contractEndInput || undefined,
      installments: newSchedule
    });
  };

  // 更新單期付款明細並自動計算採購法第73條之1 15日法定付款期限
  const handlePatchInstallment = (instId: string, patch: Partial<PerformancePaymentInstallment>) => {
    const nextList = installments.map(inst => {
      if (inst.id !== instId) return inst;
      const merged: PerformancePaymentInstallment = { ...inst, ...patch };
      if (patch.invoiceReceivedDate !== undefined) {
        merged.statutoryPayDeadline = computeStatutoryPaymentDeadline(patch.invoiceReceivedDate);
      }
      return merged;
    });

    billingBaselineRef.current = JSON.stringify({
      frequencyInput,
      contractStartInput,
      contractEndInput
    });
    setHasSessionEdits(true);
    onUpdateCaseBilling(caseItem.id, {
      paymentFrequency: frequencyInput,
      contractStartDate: contractStartInput || undefined,
      contractEndDate: contractEndInput || undefined,
      installments: nextList
    });
  };

  // 新增自訂一期
  const handleAddSingleInstallment = () => {
    const nextIndex = installments.length + 1;
    const newInst: PerformancePaymentInstallment = {
      id: `${caseItem.id}-inst-custom-${Date.now()}`,
      periodIndex: nextIndex,
      periodLabel: `第 ${nextIndex} 期追加／分期請款`,
      dueDate: formatDate(new Date()),
      plannedAmount: Math.max(0, billingStats.remainingUnpaid),
      reimbursedAmount: 0,
      status: 'pending_review'
    };
    setHasSessionEdits(true);
    onUpdateCaseBilling(caseItem.id, {
      installments: [...installments, newInst]
    });
  };

  // 刪除單期
  const handleDeleteInstallment = (instId: string) => {
    setHasSessionEdits(true);
    onUpdateCaseBilling(caseItem.id, {
      installments: installments.filter(i => i.id !== instId)
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="relative bg-white rounded-2xl sm:rounded-3xl max-w-5xl w-full shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="p-4 sm:p-5 bg-linear-to-r from-slate-900 via-indigo-950 to-slate-900 text-white flex items-start sm:items-center justify-between gap-2 shrink-0">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-indigo-200">
              <span className="font-mono font-bold px-2 py-0.5 rounded bg-white/15 text-white">
                {caseItem.caseNumber}
              </span>
              <span>{caseItem.fiscalYear || extractFiscalYearFromCaseNumber(caseItem.caseNumber)}年度</span>
              <span aria-hidden="true">·</span>
              <span>{caseItem.category}採購</span>
              <span aria-hidden="true">·</span>
              <span>{caseItem.tenderMethod} / {caseItem.awardMethod}</span>
              {(caseItem.noReservePrice || caseItem.awardMethod.includes('不訂底價') || caseItem.awardMethod.includes('固定價格')) && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-200 font-semibold">
                    不訂底價 (§47)
                  </span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>{caseItem.currentStageName}</span>
              {(caseItem.isCarryover || caseItem.parentCaseNumber) && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 text-indigo-100 font-semibold">
                    <History className="w-3 h-3" />
                    {caseItem.sourceFiscalYear ? `轉入自 ${caseItem.sourceFiscalYear} 年` : '跨年度續辦'}
                    {caseItem.parentCaseNumber ? ` (${caseItem.parentCaseNumber})` : ''}
                  </span>
                </>
              )}
              {caseItem.followOnExpansion?.enabled && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 text-teal-200 font-semibold">
                    <GitBranch className="w-3 h-3" />
                    {FOLLOW_ON_STATUS_LABELS[caseItem.followOnExpansion.status]}
                  </span>
                </>
              )}
              {linkedBudget && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-emerald-300 font-semibold">
                    預算科目 {linkedBudget.budgetCode}
                  </span>
                </>
              )}
              {(caseItem.assignedToName || caseItem.assignedToEmail || caseItem.createdByName) && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 text-sky-200 font-semibold">
                    <UserCheck className="w-3 h-3" />
                    承辦：{caseItem.assignedToName || caseItem.assignedToEmail || caseItem.createdByName}
                  </span>
                </>
              )}
            </div>
            <h3 className="font-bold text-base sm:text-lg text-white leading-snug break-words">{caseItem.caseName}</h3>
          </div>
          <button
            type="button"
            onClick={requestClose}
            className="p-1.5 hover:bg-white/10 rounded-xl text-white/80 hover:text-white transition-colors shrink-0"
            aria-label="關閉視窗"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 三分頁切換列 */}
        <div className="px-4 sm:px-6 pt-3 pb-2 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 sm:gap-3 shrink-0 text-xs">
          <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-xl max-w-full overflow-x-auto">
            <button
              type="button"
              onClick={() => setActiveTab('overview')}
              className={`px-3 sm:px-3.5 py-1.5 rounded-lg font-bold transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'overview' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              採購概況與 {caseItem.nodes.length} 關鍵節點
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('billing')}
              className={`inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-lg font-bold transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'billing' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Receipt className="w-3.5 h-3.5" />
              <span>履約分期計價與預算核銷 ({installments.length}期)</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('expansion')}
              className={`inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-lg font-bold transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'expansion' ? 'bg-teal-600 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <GitBranch className="w-3.5 h-3.5" />
              <span>
                後續擴充與期程{caseItem.followOnExpansion?.enabled ? ' (已啟用)' : ''}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('decision')}
              className={`inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-lg font-bold transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'decision' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <FileCheck2 className="w-3.5 h-3.5" />
              <span>決策表與 1-1 簽呈</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:gap-3 font-mono tabular-nums text-[11px] text-slate-600">
            <span>
              已核銷 <strong className="text-emerald-700">${billingStats.totalReimbursed.toLocaleString()}</strong>
            </span>
            <span aria-hidden="true">/</span>
            <span>
              契約額 <strong className="text-slate-900">${billingStats.contractTotal.toLocaleString()}</strong>
            </span>
            <span className="font-bold text-indigo-700">({billingStats.reimbursementRate}%)</span>
          </div>
        </div>

        {/* Content Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-6 flex-1 text-slate-800 text-xs">
          {activeTab === 'overview' ? (
            <>
              {/* Quick Metrics Bar */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200">
                  <div className="text-[11px] text-slate-500">採購預算金額</div>
                  <div className="text-lg font-black text-slate-900 font-mono tabular-nums mt-0.5">
                    NT$ {caseItem.budgetAmount.toLocaleString()}
                  </div>
                </div>

                <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200">
                  <div className="text-[11px] text-slate-500">決標金額</div>
                  <div className="text-lg font-black text-indigo-700 font-mono tabular-nums mt-0.5">
                    {caseItem.awardAmount ? `NT$ ${caseItem.awardAmount.toLocaleString()}` : '待決標'}
                  </div>
                </div>

                <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200">
                  <div className="text-[11px] text-slate-500">履約付款與核銷率</div>
                  <div className="text-sm font-bold text-slate-800 mt-1 truncate">
                    {FREQUENCY_LABELS[caseItem.paymentFrequency || 'once']}
                  </div>
                  <div className="text-[11px] text-emerald-700 font-mono tabular-nums mt-0.5">
                    已核銷 {billingStats.reimbursementRate}%
                  </div>
                </div>

                <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200">
                  <div className="text-[11px] text-slate-500">整體流程完成度</div>
                  <div className="text-lg font-black text-emerald-700 font-mono tabular-nums mt-0.5">
                    {caseItem.progressPercentage}%
                  </div>
                  <div className="w-full bg-slate-200 rounded-full h-1 mt-1 overflow-hidden">
                    <div
                      className="bg-emerald-600 h-1 rounded-full"
                      style={{ width: `${caseItem.progressPercentage}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* 預算科目連動摘要條 */}
              {budgetSummary && (
                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-0.5">
                    <div className="text-[11px] text-slate-500 font-semibold">
                      所屬預算科目連動狀態（{budgetSummary.budget.fiscalYear} 年度 · {budgetSummary.budget.accountType}）
                    </div>
                    <div className="font-bold text-slate-900">
                      [{budgetSummary.budget.budgetCode}] {budgetSummary.budget.subjectName}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-5 font-mono tabular-nums">
                    <div>
                      <div className="text-[10px] text-slate-500">科目預算總額</div>
                      <div className="font-bold text-slate-900">${budgetSummary.totalBudget.toLocaleString()}</div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500">科目實支率</div>
                      <div className="font-bold text-emerald-700">{budgetSummary.executionRate}%</div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500">科目尚可新動支</div>
                      <div className="font-bold text-indigo-700">
                        ${budgetSummary.remainingAvailable.toLocaleString()}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* 承辦人員即時指派與歸屬設定 */}
              <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <div className="font-bold text-slate-800 flex items-center gap-1.5 text-xs">
                    <UserCheck className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                    <span>本案負責承辦人員</span>
                  </div>
                  <div className="text-[11px] text-slate-600 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-semibold text-slate-900">
                      {caseItem.assignedToName ||
                        caseItem.assignedToEmail ||
                        caseItem.createdByName ||
                        '未指派（由建立者承辦）'}
                    </span>
                    {caseItem.assignedToEmail && (
                      <span className="font-mono text-slate-500">({caseItem.assignedToEmail})</span>
                    )}
                    {caseItem.createdByName && (
                      <span className="text-slate-400">
                        · 原建案人：{caseItem.createdByName}
                      </span>
                    )}
                  </div>
                </div>

                {canAssignHandler && onUpdateCaseAssignee && (
                  <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                    {teamMembers.filter((m) => m.status === 'active').length > 0 ? (
                      <select
                        value={normalizeEmail(caseItem.assignedToEmail)}
                        onChange={(e) => {
                          const nextEmail = normalizeEmail(e.target.value);
                          setHasSessionEdits(true);
                          if (!nextEmail) {
                            onUpdateCaseAssignee(caseItem.id, undefined, undefined);
                            return;
                          }
                          const matched = teamMembers.find(
                            (m) => m.status === 'active' && normalizeEmail(m.email) === nextEmail
                          );
                          onUpdateCaseAssignee(
                            caseItem.id,
                            nextEmail,
                            matched?.displayName?.trim() || nextEmail.split('@')[0]
                          );
                        }}
                        aria-label="切換本案負責承辦人員"
                        className="px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-900 min-w-[220px]"
                      >
                        <option value="">-- 未指派（由建立者承辦）--</option>
                        {normalizeEmail(caseItem.assignedToEmail) &&
                          !teamMembers.some(
                            (m) =>
                              m.status === 'active' &&
                              normalizeEmail(m.email) === normalizeEmail(caseItem.assignedToEmail)
                          ) && (
                            <option value={normalizeEmail(caseItem.assignedToEmail)}>
                              {caseItem.assignedToName || normalizeEmail(caseItem.assignedToEmail)}（
                              {normalizeEmail(caseItem.assignedToEmail)}）
                            </option>
                          )}
                        {teamMembers
                          .filter((m) => m.status === 'active')
                          .map((m) => {
                            const norm = normalizeEmail(m.email);
                            return (
                              <option key={m.id} value={norm}>
                                改派承辦：{m.displayName || norm}（{norm}）
                              </option>
                            );
                          })}
                      </select>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onEditCase(caseItem)}
                        className="px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 rounded-xl text-xs font-bold"
                      >
                        編輯指派承辦人
                      </button>
                    )}
                  </div>
                )}
              </div>


              {/* 管理員專用：修正案件建立日期（只改建立日，不重算節點期限） */}
              {canFixCreatedAt && onFixCaseCreatedAt && (
                <div className="p-3.5 bg-amber-50 rounded-2xl border border-amber-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5 min-w-0">
                    <div className="font-bold text-slate-800 text-xs">案件建立日期（管理員修正）</div>
                    <div className="text-[11px] text-slate-600">
                      目前：<span className="font-mono font-semibold text-slate-900">{(caseItem.createdAt || '').slice(0, 10) || '未記錄'}</span>
                      <span className="text-slate-400"> · 只改建立日期，不會自動重算節點期限，期限請手動還原</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="date"
                      value={createdAtInput}
                      max={new Date().toISOString().slice(0, 10)}
                      onChange={(e) => setCreatedAtInput(e.target.value)}
                      aria-label="修正後建立日期"
                      className="px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-900"
                    />
                    <button
                      type="button"
                      disabled={!createdAtInput || createdAtInput === (caseItem.createdAt || '').slice(0, 10)}
                      onClick={() => onFixCaseCreatedAt(caseItem.id, createdAtInput)}
                      className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 disabled:opacity-40 text-white rounded-xl text-xs font-bold"
                    >
                      修正建立日期
                    </button>
                  </div>
                </div>
              )}

              {/* Contractor & Drive Folder Section */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
                  <div className="font-bold text-slate-800 flex items-center gap-1.5 text-xs">
                    <Building2 className="w-3.5 h-3.5 text-indigo-600" />
                    <span>得標立約廠商資訊</span>
                  </div>
                  <div className="text-sm font-bold text-slate-900">
                    {caseItem.contractorName || '招標審查中，尚未決標'}
                  </div>
                  {caseItem.contractorContact && (
                    <div className="text-xs text-slate-600">聯絡窗口：{caseItem.contractorContact}</div>
                  )}
                  {caseItem.contractorEmail && (
                    <div className="text-xs text-slate-500 font-mono">電子信箱：{caseItem.contractorEmail}</div>
                  )}
                </div>

                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
                  <div className="font-bold text-slate-800 flex items-center gap-1.5 text-xs">
                    <FolderOpen className="w-3.5 h-3.5 text-amber-500" />
                    <span>Google Drive 案件檔案庫</span>
                  </div>
                  {caseItem.driveRootFolderUrl ? (
                    <div className="space-y-2">
                      <div className="text-xs text-emerald-700 font-semibold flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>已建立標準 5 大子目錄</span>
                      </div>
                      <a
                        href={caseItem.driveRootFolderUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 px-3 py-1.5 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 shadow-2xs"
                      >
                        <span>開啟雲端硬碟目錄</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-xs text-slate-500">尚未在 Google Drive 建立標準採購目錄結構。</p>
                      {canEditCase && (
                        <button
                          type="button"
                          onClick={() => onCreateDriveFolder(caseItem)}
                          className="px-3 py-1.5 bg-white hover:bg-slate-100 text-indigo-600 border border-slate-300 rounded-xl text-xs font-bold transition-all"
                        >
                          立即自動建立
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Follow-on Expansion Summary Strip (Overview) */}
              {caseItem.followOnExpansion?.enabled && (
                <div className="p-4 bg-teal-50/70 rounded-2xl border border-teal-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5 min-w-0">
                    <div className="font-bold text-teal-900 flex items-center gap-1.5">
                      <GitBranch className="w-4 h-4 text-teal-700 shrink-0" />
                      <span>
                        驗收後後續擴充：{FOLLOW_ON_STATUS_LABELS[caseItem.followOnExpansion.status]}
                      </span>
                    </div>
                    <div className="text-[11px] text-teal-800 font-mono tabular-nums">
                      {caseItem.followOnExpansion.statutoryBasis || '政府採購法第22條第1項第7款'}
                      {caseItem.followOnExpansion.maxExpansionAmount
                        ? ` · 擴充上限 $${caseItem.followOnExpansion.maxExpansionAmount.toLocaleString()}`
                        : ''}
                      {caseItem.followOnExpansion.expansionPeriodStart
                        ? ` · 擴充期程 ${caseItem.followOnExpansion.expansionPeriodStart} ~ ${caseItem.followOnExpansion.expansionPeriodEnd || '待定'}`
                        : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setActiveTab('expansion')}
                      className="px-3 py-1.5 bg-white hover:bg-teal-50 border border-teal-300 text-teal-800 rounded-xl font-bold text-xs"
                    >
                      檢視／管理擴充期程
                    </button>
                    {onCreateFollowOnChild && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onCreateFollowOnChild(caseItem);
                        }}
                        className="px-3 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl font-bold text-xs"
                      >
                        衍生建立擴充採購新案
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* 22 Nodes Progress Table */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-800 text-sm">
                    完整關鍵流程節點執行狀況清單（{caseItem.nodes.length} 節點）
                  </span>
                  <div className="flex items-center gap-3">
                    <span className="text-slate-500 text-[11px]">須於雲端資料夾查有對應檔案始認完成</span>
                    {onSyncAllNodesFromDrive && canEditCase && (
                      <button
                        type="button"
                        disabled={isSyncingDrive}
                        onClick={() => onSyncAllNodesFromDrive(caseItem)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-[11px] font-bold transition-colors disabled:opacity-60"
                      >
                        {isSyncingDrive ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FolderSearch className="w-3.5 h-3.5" />
                        )}
                        <span>{isSyncingDrive ? '核對檔案中...' : '檢核 Drive 硬碟同步'}</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden divide-y divide-slate-100">
                  {caseItem.nodes.map(node => {
                    const isCompleted = node.status === 'completed';
                    const isSkipped = node.status === 'skipped';
                    const isOverdue = node.status === 'overdue';
                    const isUpcoming = node.status === 'upcoming';
                    const diffDays = getDaysDiff(node.targetDate);

                    return (
                      <div
                        key={node.code}
                        className={`p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 text-xs ${
                          isSkipped
                            ? 'bg-slate-50/50 opacity-50'
                            : isCompleted
                            ? 'bg-emerald-50/20'
                            : isOverdue
                            ? 'bg-rose-50/30'
                            : ''
                        }`}
                      >
                        <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                          <span className="font-mono font-bold text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 shrink-0 mt-0.5 sm:mt-0">
                            {node.code}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className={`font-bold ${isSkipped ? 'line-through text-slate-400' : 'text-slate-900'} break-words`}>
                              {node.name}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
                              <span className="break-words">{node.legalReference}</span>
                              {node.driveMatchedFileName && (
                                <a
                                  href={node.driveMatchedFileUrl || node.driveUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 text-emerald-700 font-bold hover:underline break-all"
                                >
                                  <FileCheck2 className="w-3 h-3 shrink-0" />
                                  <span>{node.driveMatchedFileName}</span>
                                </a>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0 font-mono tabular-nums pl-8 sm:pl-0">
                          <span className="text-slate-600 text-[11px]">{node.targetDate}</span>
                          {isCompleted ? (
                            <span className="text-emerald-700 font-bold text-[11px]">已完成</span>
                          ) : isSkipped ? (
                            <span className="text-slate-400 text-[11px]">略過</span>
                          ) : isOverdue ? (
                            <span className="text-rose-700 font-bold text-[11px]">逾 {Math.abs(diffDays)} 天</span>
                          ) : isUpcoming ? (
                            <span className="text-amber-700 font-bold text-[11px]">剩 {diffDays} 天</span>
                          ) : (
                            <span className="text-slate-600 text-[11px]">進行中</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {caseItem.memo && (
                <div className="p-3 bg-amber-50/70 rounded-2xl border border-amber-200 text-amber-900 text-xs whitespace-pre-line">
                  <span className="font-bold">特別備註與歷程紀錄：</span>
                  {caseItem.memo}
                </div>
              )}

              {/* Workspace Quick Actions Row */}
              {canEditCase && (
                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="font-bold text-slate-700 flex items-center gap-1.5">
                    <Sparkles className="w-4 h-4 text-amber-500" />
                    <span>本案快捷自動化工具：</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onSyncCalendar(caseItem)}
                      className="px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl font-bold text-xs text-slate-700 transition-colors"
                    >
                      同步至 Google Calendar
                    </button>

                    <button
                      type="button"
                      onClick={() => onCreateDocMemo(caseItem)}
                      className="px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl font-bold text-xs text-slate-700 transition-colors"
                    >
                      產生簽呈文件 (Docs)
                    </button>

                    <button
                      type="button"
                      onClick={() => onCreateVendorForm(caseItem)}
                      className="px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl font-bold text-xs text-slate-700 transition-colors"
                    >
                      產生廠商提報表 (Forms)
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : activeTab === 'decision' ? (
            <ProcurementDecisionPanel
              caseItem={caseItem}
              canEdit={canEditCase}
              onCreateDoc={(c, title, bodyText, isFormal) => onCreateDecisionDoc?.(c, title, bodyText, isFormal)}
            />
          ) : activeTab === 'billing' ? (
            /* ================= 分頁 2：履約分期計價與預算核銷 ================= */
            <div className="space-y-5">
              {/* 頂部三層連動摘要條 */}
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200">
                  <div className="text-[11px] text-slate-500">契約計算總額</div>
                  <div className="text-lg font-black text-slate-900 font-mono tabular-nums mt-0.5">
                    NT$ {billingStats.contractTotal.toLocaleString()}
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    {caseItem.awardAmount ? '依決標金額計算' : '未決標，暫依預算金額'}
                  </div>
                </div>

                <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200">
                  <div className="text-[11px] text-slate-500">累計已核銷撥付</div>
                  <div className="text-lg font-black text-emerald-700 font-mono tabular-nums mt-0.5">
                    NT$ {billingStats.totalReimbursed.toLocaleString()}
                  </div>
                  <div className="text-[10px] text-emerald-700 font-mono tabular-nums mt-0.5">
                    完成 {billingStats.paidCount} / {billingStats.totalPeriods} 期 ({billingStats.reimbursementRate}%)
                  </div>
                </div>

                <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200">
                  <div className="text-[11px] text-slate-500">契約尚待核銷餘額</div>
                  <div className="text-lg font-black text-indigo-700 font-mono tabular-nums mt-0.5">
                    NT$ {billingStats.remainingUnpaid.toLocaleString()}
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    審核撥付中：{billingStats.reimbursingCount} 期
                  </div>
                </div>

                <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200">
                  <div className="text-[11px] text-slate-500">同步連動預算科目</div>
                  {budgetSummary ? (
                    <>
                      <div className="font-bold text-slate-900 text-xs mt-1 truncate">
                        {budgetSummary.budget.budgetCode}
                      </div>
                      <div className="text-[11px] text-emerald-700 font-mono tabular-nums mt-0.5">
                        該科目總使用率 {budgetSummary.executionRate}%
                      </div>
                    </>
                  ) : (
                    <div className="text-[11px] text-amber-700 mt-1">
                      尚未綁定預算科目（可至編輯本案資料設定）
                    </div>
                  )}
                </div>
              </div>

              {!canManageBilling && (
                <div className="px-4 py-2.5 rounded-2xl bg-slate-100 border border-slate-200 text-slate-700 text-xs flex items-center gap-2">
                  <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span>
                    唯讀檢視模式：目前角色無權異動此案之履約分期與核銷撥付紀錄。
                  </span>
                </div>
              )}

              {/* 定期付款排程生成器 */}
              <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-slate-900 flex items-center gap-1.5">
                    <CalendarClock className="w-4 h-4 text-indigo-600" />
                    <span>履約付款週期與一鍵產生定期請款排程</span>
                  </div>
                  <span className="text-[11px] text-slate-500">
                    支援按月(12期)、按季(4期)、每半年(2期)、一次或里程碑
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                  <div className="sm:col-span-4">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">付款週期模式</label>
                    <select
                      value={frequencyInput}
                      disabled={!canManageBilling}
                      onChange={(e) => setFrequencyInput(e.target.value as PaymentFrequency)}
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-bold text-slate-900 disabled:opacity-60"
                    >
                      <option value="once">一次驗收結算付款 (1期)</option>
                      <option value="monthly">按月定期查驗付款 (12期)</option>
                      <option value="quarterly">按季定期查驗付款 (4期)</option>
                      <option value="semiannual">每半年定期付款 (2期)</option>
                      <option value="milestone">自訂里程碑分期 (30%/30%/40%)</option>
                    </select>
                  </div>

                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">契約履約起日</label>
                    <input
                      type="date"
                      value={contractStartInput}
                      disabled={!canManageBilling}
                      onChange={(e) => setContractStartInput(e.target.value)}
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono text-slate-900 disabled:opacity-60"
                    />
                  </div>

                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">契約履約迄日</label>
                    <input
                      type="date"
                      value={contractEndInput}
                      disabled={!canManageBilling}
                      onChange={(e) => setContractEndInput(e.target.value)}
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono text-slate-900 disabled:opacity-60"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    {canManageBilling && (
                      <button
                        type="button"
                        onClick={handleGenerateSchedule}
                        className="w-full px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold transition-colors whitespace-nowrap"
                      >
                        自動產生排程
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* 各期履約計價與核銷明細表 */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-900 text-sm">
                    各期查驗請款與核銷憑證明細（含《採購法》第73條之1 15日付款控管）
                  </span>
                  {canManageBilling && (
                    <button
                      type="button"
                      onClick={handleAddSingleInstallment}
                      className="inline-flex items-center gap-1 px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 rounded-xl font-bold text-xs"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>新增一期明細</span>
                    </button>
                  )}
                </div>

                {installments.length === 0 ? (
                  <div className="p-8 text-center border border-dashed border-slate-300 rounded-2xl text-slate-500 space-y-2">
                    <DollarSign className="w-7 h-7 mx-auto text-slate-400" />
                    <div className="font-bold text-slate-700">尚未建立履約分期計價表</div>
                    <p>請選擇上方付款週期（如按月或按季）後點擊「自動產生排程」，即可逐期登記核銷並同步預算使用率。</p>
                  </div>
                ) : (
                  <div className="border border-slate-200 rounded-2xl overflow-x-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
                        <tr>
                          <th className="px-3 py-2.5">期別名稱</th>
                          <th className="px-2.5 py-2.5">預定查驗日</th>
                          <th className="px-2.5 py-2.5 text-right">契約應付(NTD)</th>
                          <th className="px-2.5 py-2.5">憑證送達日 (起算15日)</th>
                          <th className="px-2.5 py-2.5">15日撥付期限</th>
                          <th className="px-2.5 py-2.5">傳票 / 憑證號</th>
                          <th className="px-2.5 py-2.5 text-right">實支核銷(NTD)</th>
                          <th className="px-2.5 py-2.5">狀態</th>
                          <th className="px-3 py-2.5 text-right">作業</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {installments.map(inst => {
                          const deadlineDiff = inst.statutoryPayDeadline
                            ? getDaysDiff(inst.statutoryPayDeadline)
                            : undefined;
                          const isPaid = inst.status === 'paid';
                          const isUrgentPay =
                            inst.status === 'reimbursing' && deadlineDiff !== undefined && deadlineDiff <= 5;

                          return (
                            <tr key={inst.id} className={isPaid ? 'bg-emerald-50/20' : 'hover:bg-slate-50'}>
                              <td className="px-3 py-2.5 min-w-[155px]">
                                <input
                                  type="text"
                                  value={inst.periodLabel}
                                  disabled={!canManageBilling}
                                  onChange={(e) => handlePatchInstallment(inst.id, { periodLabel: e.target.value })}
                                  className="w-full px-2 py-1 bg-white border border-slate-200 rounded-lg font-semibold text-slate-900 disabled:bg-slate-50"
                                />
                              </td>
                              <td className="px-2.5 py-2.5">
                                <input
                                  type="date"
                                  value={inst.dueDate}
                                  disabled={!canManageBilling}
                                  onChange={(e) => handlePatchInstallment(inst.id, { dueDate: e.target.value })}
                                  className="px-2 py-1 bg-white border border-slate-200 rounded-lg font-mono tabular-nums text-slate-700 disabled:bg-slate-50"
                                />
                              </td>
                              <td className="px-2.5 py-2.5 text-right">
                                <input
                                  type="number"
                                  value={inst.plannedAmount}
                                  disabled={!canManageBilling}
                                  onChange={(e) =>
                                    handlePatchInstallment(inst.id, { plannedAmount: Number(e.target.value) || 0 })
                                  }
                                  className="w-24 px-2 py-1 bg-white border border-slate-200 rounded-lg font-mono tabular-nums font-bold text-right text-slate-900 disabled:bg-slate-50"
                                />
                              </td>
                              <td className="px-2.5 py-2.5">
                                <input
                                  type="date"
                                  value={inst.invoiceReceivedDate || ''}
                                  disabled={!canManageBilling}
                                  onChange={(e) =>
                                    handlePatchInstallment(inst.id, {
                                      invoiceReceivedDate: e.target.value || undefined,
                                      status:
                                        e.target.value && inst.status === 'scheduled'
                                          ? 'reimbursing'
                                          : inst.status
                                    })
                                  }
                                  className="px-2 py-1 bg-white border border-slate-200 rounded-lg font-mono tabular-nums text-slate-700 disabled:bg-slate-50"
                                />
                              </td>
                              <td className="px-2.5 py-2.5 font-mono tabular-nums whitespace-nowrap">
                                {inst.statutoryPayDeadline ? (
                                  <span className={isUrgentPay ? 'text-rose-700 font-bold' : 'text-slate-700'}>
                                    {inst.statutoryPayDeadline}
                                    {!isPaid && deadlineDiff !== undefined && (
                                      <span className="block text-[10px]">
                                        {deadlineDiff < 0
                                          ? `逾期 ${Math.abs(deadlineDiff)} 天`
                                          : `剩 ${deadlineDiff} 天`}
                                      </span>
                                    )}
                                  </span>
                                ) : (
                                  <span className="text-slate-400">-</span>
                                )}
                              </td>
                              <td className="px-2.5 py-2.5">
                                <input
                                  type="text"
                                  value={inst.voucherNo || ''}
                                  disabled={!canManageBilling}
                                  placeholder="憑證/傳票號"
                                  onChange={(e) => handlePatchInstallment(inst.id, { voucherNo: e.target.value })}
                                  className="w-28 px-2 py-1 bg-white border border-slate-200 rounded-lg font-mono text-slate-700 disabled:bg-slate-50"
                                />
                              </td>
                              <td className="px-2.5 py-2.5 text-right">
                                <input
                                  type="number"
                                  value={inst.reimbursedAmount}
                                  disabled={!canManageBilling}
                                  onChange={(e) =>
                                    handlePatchInstallment(inst.id, {
                                      reimbursedAmount: Number(e.target.value) || 0
                                    })
                                  }
                                  className="w-24 px-2 py-1 bg-white border border-slate-200 rounded-lg font-mono tabular-nums font-bold text-right text-emerald-700 disabled:bg-slate-50"
                                />
                              </td>
                              <td className="px-2.5 py-2.5">
                                <select
                                  value={inst.status}
                                  disabled={!canManageBilling}
                                  onChange={(e) => {
                                    const nextStatus = e.target.value as InstallmentStatus;
                                    const todayStr = formatDate(new Date());
                                    handlePatchInstallment(inst.id, {
                                      status: nextStatus,
                                      reimbursedAmount:
                                        nextStatus === 'paid' && inst.reimbursedAmount === 0
                                          ? inst.plannedAmount
                                          : inst.reimbursedAmount,
                                      reimbursedDate:
                                        nextStatus === 'paid' && !inst.reimbursedDate
                                          ? todayStr
                                          : inst.reimbursedDate
                                    });
                                  }}
                                  className={`px-2 py-1 rounded-lg border font-bold disabled:opacity-75 ${
                                    isPaid
                                      ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                                      : inst.status === 'reimbursing'
                                      ? 'bg-amber-50 border-amber-300 text-amber-800'
                                      : 'bg-white border-slate-200 text-slate-700'
                                  }`}
                                >
                                  <option value="scheduled">尚未到期</option>
                                  <option value="pending_review">待查驗請款</option>
                                  <option value="reimbursing">審核撥付中</option>
                                  <option value="paid">已核銷撥付</option>
                                </select>
                              </td>
                              <td className="px-3 py-2.5 text-right whitespace-nowrap">
                                {canManageBilling ? (
                                  <div className="inline-flex items-center gap-1">
                                    {!isPaid && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const todayStr = formatDate(new Date());
                                          handlePatchInstallment(inst.id, {
                                            inspectionDate: inst.inspectionDate || todayStr,
                                            invoiceReceivedDate: inst.invoiceReceivedDate || todayStr,
                                            reimbursedDate: todayStr,
                                            reimbursedAmount:
                                              inst.reimbursedAmount > 0 ? inst.reimbursedAmount : inst.plannedAmount,
                                            voucherNo:
                                              inst.voucherNo ||
                                              `消指電-${caseItem.fiscalYear || 115}-P${String(inst.periodIndex).padStart(2, '0')}`,
                                            status: 'paid'
                                          });
                                        }}
                                        className="px-2 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold"
                                        title="登記全額核銷撥付並同步預算使用率"
                                      >
                                        核銷撥付
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteInstallment(inst.id)}
                                      className="p-1 text-slate-400 hover:text-rose-600 rounded-lg"
                                      title="刪除此期明細"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                ) : (
                                  <span className="text-[10px] text-slate-400">唯讀</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* ================= 分頁 3：驗收後後續擴充與期程（採購法第22條第1項第7款） ================= */
            <div className="space-y-5">
              <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 cursor-pointer font-bold text-slate-900">
                  <input
                    type="checkbox"
                    checked={expansionDraft.enabled}
                    disabled={!canEditCase}
                    onChange={(e) =>
                      setExpansionDraft((prev) => ({
                        ...prev,
                        enabled: e.target.checked,
                        milestones:
                          prev.milestones && prev.milestones.length > 0
                            ? prev.milestones
                            : generateDefaultFollowOnMilestones(
                                prev.expansionPeriodStart || caseItem.contractEndDate,
                                prev.expansionPeriodEnd
                              )
                      }))
                    }
                    className="w-4 h-4 accent-teal-600 rounded"
                  />
                  <GitBranch className="w-4 h-4 text-teal-600" />
                  <span>本案保留／辦理驗收後後續擴充權利（採購法第22條第1項第7款）</span>
                </label>

                <div className="flex flex-wrap items-center gap-2">
                  {canEditCase && onUpdateFollowOnExpansion && (
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateFollowOnExpansion(caseItem.id, expansionDraft);
                        expansionBaselineRef.current = JSON.stringify(expansionDraft);
                        setHasSessionEdits(true);
                      }}
                      className="px-3.5 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl font-bold text-xs whitespace-nowrap"
                    >
                      儲存後續擴充設定與期程
                    </button>
                  )}
                  {canEditCase && onCreateFollowOnChild && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onCreateFollowOnChild(caseItem);
                      }}
                      className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs whitespace-nowrap"
                    >
                      驗收後衍生建立後續擴充採購新案
                    </button>
                  )}
                </div>
              </div>

              <div className="p-4 bg-white rounded-2xl border border-slate-200 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">後續擴充狀態</label>
                    <select
                      value={expansionDraft.status}
                      disabled={!canEditCase || !expansionDraft.enabled}
                      onChange={(e) =>
                        setExpansionDraft((prev) => ({
                          ...prev,
                          status: e.target.value as FollowOnExpansionStatus
                        }))
                      }
                      className="w-full px-2.5 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 disabled:opacity-60"
                    >
                      <option value="planned">招標保留（待驗收後啟動）</option>
                      <option value="in_progress">後續擴充辦理中</option>
                      <option value="completed">擴充已決標／結案</option>
                      <option value="waived">保留期滿不予擴充</option>
                    </select>
                  </div>

                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">擴充子案號 / 契約號</label>
                    <input
                      type="text"
                      value={expansionDraft.expansionNumber || ''}
                      disabled={!canEditCase || !expansionDraft.enabled}
                      onChange={(e) =>
                        setExpansionDraft((prev) => ({ ...prev, expansionNumber: e.target.value }))
                      }
                      placeholder={`${(caseItem.fiscalYear || 116) + 1}-08-01-擴`}
                      className="w-full px-2.5 py-2 bg-slate-50 border border-slate-300 rounded-xl font-mono text-slate-900 disabled:opacity-60"
                    />
                  </div>

                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">保留擴充上限金額 (NTD)</label>
                    <input
                      type="number"
                      value={expansionDraft.maxExpansionAmount ?? ''}
                      disabled={!canEditCase || !expansionDraft.enabled}
                      onChange={(e) =>
                        setExpansionDraft((prev) => ({
                          ...prev,
                          maxExpansionAmount: e.target.value ? Number(e.target.value) : undefined
                        }))
                      }
                      className="w-full px-2.5 py-2 bg-slate-50 border border-slate-300 rounded-xl font-mono tabular-nums text-slate-900 disabled:opacity-60"
                    />
                  </div>

                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">實際／預定擴充金額 (NTD)</label>
                    <input
                      type="number"
                      value={expansionDraft.expansionAmount ?? ''}
                      disabled={!canEditCase || !expansionDraft.enabled}
                      onChange={(e) =>
                        setExpansionDraft((prev) => ({
                          ...prev,
                          expansionAmount: e.target.value ? Number(e.target.value) : undefined
                        }))
                      }
                      className="w-full px-2.5 py-2 bg-slate-50 border border-slate-300 rounded-xl font-mono tabular-nums text-slate-900 disabled:opacity-60"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                  <div className="sm:col-span-4">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">法定依據條款</label>
                    <input
                      type="text"
                      value={expansionDraft.statutoryBasis || '政府採購法第22條第1項第7款'}
                      disabled={!canEditCase || !expansionDraft.enabled}
                      onChange={(e) =>
                        setExpansionDraft((prev) => ({ ...prev, statutoryBasis: e.target.value }))
                      }
                      className="w-full px-2.5 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 disabled:opacity-60"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">擴充履約起日</label>
                    <input
                      type="date"
                      value={expansionDraft.expansionPeriodStart || ''}
                      disabled={!canEditCase || !expansionDraft.enabled}
                      onChange={(e) =>
                        setExpansionDraft((prev) => ({ ...prev, expansionPeriodStart: e.target.value }))
                      }
                      className="w-full px-2.5 py-2 bg-slate-50 border border-slate-300 rounded-xl font-mono text-slate-900 disabled:opacity-60"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">擴充履約迄日</label>
                    <input
                      type="date"
                      value={expansionDraft.expansionPeriodEnd || ''}
                      disabled={!canEditCase || !expansionDraft.enabled}
                      onChange={(e) =>
                        setExpansionDraft((prev) => ({ ...prev, expansionPeriodEnd: e.target.value }))
                      }
                      className="w-full px-2.5 py-2 bg-slate-50 border border-slate-300 rounded-xl font-mono text-slate-900 disabled:opacity-60"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    {canEditCase && expansionDraft.enabled && (
                      <button
                        type="button"
                        onClick={() =>
                          setExpansionDraft((prev) => ({
                            ...prev,
                            milestones: generateDefaultFollowOnMilestones(
                              prev.expansionPeriodStart || caseItem.contractEndDate,
                              prev.expansionPeriodEnd
                            )
                          }))
                        }
                        className="w-full px-2.5 py-2 bg-slate-800 hover:bg-slate-900 text-white rounded-xl font-bold whitespace-nowrap"
                      >
                        重算 6 期程
                      </button>
                    )}
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">擴充條件與原招標敘明範圍備註</label>
                  <input
                    type="text"
                    value={expansionDraft.notes || ''}
                    disabled={!canEditCase || !expansionDraft.enabled}
                    onChange={(e) => setExpansionDraft((prev) => ({ ...prev, notes: e.target.value }))}
                    placeholder="記錄原招標文件敘明之擴充期間、金額或數量上限"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 disabled:opacity-60"
                  />
                </div>
              </div>

              {/* 6 Follow-on Milestones Table */}
              <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden divide-y divide-slate-100">
                <div className="px-4 py-2.5 bg-slate-50 font-bold text-slate-800 flex items-center justify-between">
                  <span>驗收後後續擴充 6 大法定檢核期程（FE-1 ～ FE-6）</span>
                  <span className="text-[11px] font-normal text-slate-500">
                    啟用後將自動連動期限預警雷達與甘特圖時間軸
                  </span>
                </div>
                {(expansionDraft.milestones || []).map((m: FollowOnMilestone) => {
                  const diff = m.targetDate ? getDaysDiff(m.targetDate) : 0;
                  const isMilestoneEnabled = m.isEnabled !== false;
                  const isMilestoneCompleted = Boolean(m.actualDate) || m.status === 'completed';
                  return (
                    <div
                      key={m.code}
                      className={`p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs ${
                        !isMilestoneEnabled ? 'opacity-50 bg-slate-50/60' : ''
                      }`}
                    >
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        <input
                          type="checkbox"
                          checked={isMilestoneEnabled}
                          disabled={!canEditCase || !expansionDraft.enabled}
                          onChange={(e) =>
                            setExpansionDraft((prev) => ({
                              ...prev,
                              milestones: (prev.milestones || []).map((item) =>
                                item.code === m.code
                                  ? {
                                      ...item,
                                      isEnabled: e.target.checked,
                                      status: e.target.checked ? (item.actualDate ? 'completed' : 'in_progress') : 'skipped'
                                    }
                                  : item
                              )
                            }))
                          }
                          className="w-3.5 h-3.5 mt-0.5 accent-teal-600 shrink-0"
                        />
                        <span className="font-mono font-bold text-[10px] px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200 shrink-0">
                          {m.code}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-slate-900">{m.name}</div>
                          {(m.description || m.notes) && (
                            <div className="text-[11px] text-slate-500">{m.description || m.notes}</div>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0 font-mono tabular-nums">
                        <label className="text-[10px] text-slate-500">
                          預定
                          <input
                            type="date"
                            value={m.targetDate}
                            disabled={!canEditCase || !expansionDraft.enabled || !isMilestoneEnabled}
                            onChange={(e) =>
                              setExpansionDraft((prev) => ({
                                ...prev,
                                milestones: (prev.milestones || []).map((item) =>
                                  item.code === m.code ? { ...item, targetDate: e.target.value } : item
                                )
                              }))
                            }
                            className="ml-1 px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg text-[11px]"
                          />
                        </label>
                        <label className="text-[10px] text-slate-500">
                          實際
                          <input
                            type="date"
                            value={m.actualDate || ''}
                            disabled={!canEditCase || !expansionDraft.enabled || !isMilestoneEnabled}
                            onChange={(e) => {
                              const val = e.target.value || undefined;
                              setExpansionDraft((prev) => ({
                                ...prev,
                                milestones: (prev.milestones || []).map((item) =>
                                  item.code === m.code
                                    ? {
                                        ...item,
                                        actualDate: val,
                                        status: val ? 'completed' : 'in_progress'
                                      }
                                    : item
                                )
                              }));
                            }}
                            className="ml-1 px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg text-[11px]"
                          />
                        </label>
                        {isMilestoneEnabled && (
                          <span
                            className={`text-[11px] font-bold min-w-[68px] text-right ${
                              isMilestoneCompleted
                                ? 'text-emerald-700'
                                : diff < 0
                                ? 'text-rose-700'
                                : diff <= 7
                                ? 'text-amber-700'
                                : 'text-slate-600'
                            }`}
                          >
                            {isMilestoneCompleted
                              ? '已完成'
                              : diff < 0
                              ? `逾 ${Math.abs(diff)} 天`
                              : `剩 ${diff} 天`}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            {canEditCase && (
              <button
                type="button"
                onClick={() => onEditCase(caseItem)}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-colors"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>編輯本案基本資料與預算綁定</span>
              </button>
            )}

            {onDeleteCase && canDeleteCase && (
              <button
                type="button"
                onClick={() => onDeleteCase(caseItem.id)}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 rounded-xl text-xs font-bold transition-colors"
                title="刪除採購案，並同步刪除 Google Drive 資料夾與寫入 Google Sheet 歷程"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>刪除本案</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canEditCase && prevStage && onRevertStage && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onRevertStage(caseItem, prevStage.id);
                }}
                className="inline-flex items-center gap-1 px-3 py-2 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 rounded-xl text-xs font-bold transition-colors"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>退回上一階</span>
              </button>
            )}

            {canEditCase && nextStage && onAdvanceStage && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onAdvanceStage(caseItem, nextStage.id);
                }}
                className="inline-flex items-center gap-1 px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition-colors"
              >
                <span>推進至下一階段</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            )}

            {(onSaveAndSyncChanges || hasAnyUnsavedOrPendingChanges) && (
              <button
                type="button"
                disabled={isCloudSyncing}
                onClick={() => void handleExplicitSaveAndSync(false)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition-colors disabled:opacity-60 ${
                  hasAnyUnsavedOrPendingChanges
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs'
                    : 'bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800'
                }`}
                title="立即存儲本案所有分頁變更並同步至團隊雲端資料庫"
              >
                {isCloudSyncing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                <span>{isCloudSyncing ? '變更存儲中...' : '變更存儲'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={requestClose}
              className="px-4 py-2 bg-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-800 transition-colors"
            >
              關閉
            </button>
          </div>
        </div>

        {showCloseConfirm && (
          <div className="absolute inset-0 z-20 bg-slate-900/55 backdrop-blur-2xs flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200 space-y-4">
              <div className="space-y-1.5">
                <h4 className="font-bold text-sm text-slate-900">離開前是否先存儲並同步變更？</h4>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {hasUnsavedExpansionDraft || hasUnsavedBillingInputs
                    ? '偵測到您於「履約分期」或「後續擴充」分頁有尚未存儲之草稿修改，建議先存儲並同步至團隊雲端再離開。'
                    : '本案尚有剛編輯完成或待送出之變更，是否立即執行「變更存儲」並同步至團隊雲端後再關閉？'}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowCloseConfirm(false)}
                  className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold"
                >
                  留在視窗檢視
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowCloseConfirm(false);
                    onClose();
                  }}
                  className="px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold"
                >
                  不儲存直接關閉
                </button>
                <button
                  type="button"
                  disabled={isCloudSyncing}
                  onClick={() => void handleExplicitSaveAndSync(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs disabled:opacity-60"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{isCloudSyncing ? '存儲同步中...' : '變更存儲並關閉'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

/**
 * @file src/components/NewCaseModal.tsx
 * @description 新增／編輯政府採購標案表單視窗。
 * 支援功能：
 * - 設定採購案號、名稱、類別、招標/決標方式、不訂底價（§47）、初驗（細則§92）與預算/決標金額
 * - 依據《政府採購法》上下位法規自動檢核級距衝突，並初步判斷 22 個關鍵法定節點之「啟用／略過」建議
 * - 仍完整保留使用者依實務需求手動切換任一節點「啟用／略過」之控制權
 * - 綁定歸屬會計年度與預算項目，並即時檢核該預算科目尚餘可用額度是否足夠
 * - 設定履約起迄日與付款週期（一次／按月／按季／每半年／里程碑），新案建立時可一併產生分期付款排程
 */
import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  BudgetItem,
  FollowOnExpansionInfo,
  FollowOnExpansionStatus,
  FollowOnMilestone,
  PaymentFrequency,
  ProcurementCase,
  ProcurementCategory,
  TimelineNode
} from '../types/procurement';
import {
  extractFiscalYearFromCaseNumber,
  formatDate,
  generateDefaultFollowOnMilestones,
  generateDefaultNodes,
  isCaseUncompletedForCarryover,
  recalculateCase
} from '../services/procurementDefaults';
import {
  computeBudgetSummary,
  generateInstallmentSchedule
} from '../services/budgetDefaults';
import {
  AWARD_METHOD_OPTIONS,
  TENDER_METHOD_OPTIONS,
  applyLawRecommendationsToNodes,
  evaluateProcurementNodeRules,
  inferSuggestedLawFlags
} from '../services/procurementRulesEngine';
import { normalizeSheetCaseNumberText } from '../services/googleSheetsService';
import { resolveFormCreatedAt } from '../services/caseCreatedAtFix';
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  FolderPlus,
  GitBranch,
  History,
  Info,
  Plus,
  RotateCcw,
  Save,
  Scale,
  Sparkles,
  UserCheck,
  X
} from 'lucide-react';
import {
  normalizeEmail,
  WorkspaceAccessState,
  WorkspaceMember
} from '../services/permissions';

interface NewCaseModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaveCase: (
    caseItem: ProcurementCase,
    options?: { autoCreateDriveFolder?: boolean }
  ) => void;
  editingCase?: ProcurementCase | null;
  prefillBudget?: BudgetItem | null;
  prefillFromCase?: ProcurementCase | null;
  prefillMode?: 'carryover' | 'follow_on' | null;
  defaultFiscalYear?: number;
  budgets: BudgetItem[];
  allCases: ProcurementCase[];
  teamMembers?: WorkspaceMember[];
  currentAccess?: WorkspaceAccessState;
  sharedDriveOwnerEmail?: string;
  hasGoogleToken?: boolean;
}

export const NewCaseModal: React.FC<NewCaseModalProps> = ({
  isOpen,
  onClose,
  onSaveCase,
  editingCase,
  prefillBudget,
  prefillFromCase,
  prefillMode,
  defaultFiscalYear = 116,
  budgets,
  allCases,
  teamMembers = [],
  currentAccess,
  sharedDriveOwnerEmail,
  hasGoogleToken = false
}) => {
  const [caseNumber, setCaseNumber] = useState(`${defaultFiscalYear}-08-01`);
  const [caseName, setCaseName] = useState('');
  const [category, setCategory] = useState<ProcurementCategory>('勞務');
  const [fiscalYear, setFiscalYear] = useState<number>(defaultFiscalYear);
  const [budgetItemId, setBudgetItemId] = useState<string>('');
  const [budgetAmount, setBudgetAmount] = useState<number>(1200000);
  const [awardAmount, setAwardAmount] = useState<number | undefined>(undefined);
  const [tenderMethod, setTenderMethod] = useState('公開招標');
  const [awardMethod, setAwardMethod] = useState('最低標');
  const [noReservePrice, setNoReservePrice] = useState<boolean>(false);
  const [hasPreInspection, setHasPreInspection] = useState<boolean>(false);
  const [contractorName, setContractorName] = useState('');
  const [contractorContact, setContractorContact] = useState('');
  const [contractorEmail, setContractorEmail] = useState('');
  const [startDate, setStartDate] = useState(formatDate(new Date()));
  const [contractStartDate, setContractStartDate] = useState(formatDate(new Date()));
  const [contractEndDate, setContractEndDate] = useState('');
  const [paymentFrequency, setPaymentFrequency] = useState<PaymentFrequency>('once');
  const [autoGenerateSchedule, setAutoGenerateSchedule] = useState<boolean>(true);
  const [autoCreateDriveFolder, setAutoCreateDriveFolder] = useState<boolean>(false);
  const [memo, setMemo] = useState('');
  const [assignedToEmail, setAssignedToEmail] = useState('');
  const [assignedToName, setAssignedToName] = useState('');
  const [nodes, setNodes] = useState<TimelineNode[]>(() => generateDefaultNodes(formatDate(new Date())));
  const [manualOverrides, setManualOverrides] = useState<Set<string>>(() => new Set());

  // 跨年度保留／未履約案件代入與母案關聯
  const [isCarryover, setIsCarryover] = useState<boolean>(false);
  const [sourceFiscalYear, setSourceFiscalYear] = useState<number | undefined>(undefined);
  const [parentCaseId, setParentCaseId] = useState<string | undefined>(undefined);
  const [parentCaseNumber, setParentCaseNumber] = useState<string | undefined>(undefined);
  const [showCarryoverPicker, setShowCarryoverPicker] = useState<boolean>(false);
  const [showAllCarryoverCandidates, setShowAllCarryoverCandidates] = useState<boolean>(false);

  // 驗收後後續擴充與期程（採購法第22條第1項第7款）
  const [followOnEnabled, setFollowOnEnabled] = useState<boolean>(false);
  const [followOnStatus, setFollowOnStatus] = useState<FollowOnExpansionStatus>('planned');
  const [followOnExpansionNumber, setFollowOnExpansionNumber] = useState<string>('');
  const [followOnStatutoryBasis, setFollowOnStatutoryBasis] = useState<string>('政府採購法第22條第1項第7款');
  const [followOnMaxAmount, setFollowOnMaxAmount] = useState<number | undefined>(undefined);
  const [followOnAmount, setFollowOnAmount] = useState<number | undefined>(undefined);
  const [followOnStart, setFollowOnStart] = useState<string>('');
  const [followOnEnd, setFollowOnEnd] = useState<string>('');
  const [followOnNotes, setFollowOnNotes] = useState<string>('');
  const [followOnMilestones, setFollowOnMilestones] = useState<FollowOnMilestone[]>(() =>
    generateDefaultFollowOnMilestones()
  );
  const [showFollowOnPanel, setShowFollowOnPanel] = useState<boolean>(false);

  // 追蹤使用者是否在本次編輯過程中主動修改過上位採購法條件（避免開啟既有案件時誤覆寫原有節點）
  const hasUserChangedLawRef = useRef<boolean>(false);
  // 追蹤目前表單已初始化的會話鍵，避免背景雲端快照更新時重置使用中欄位（如指派承辦人）
  const initializedKeyRef = useRef<string | null>(null);
  // 防止快速連點或雙重 Enter 觸發重複建案與重複建立 Drive 資料夾
  const isSubmittingRef = useRef<boolean>(false);
  // 離開前防呆：追蹤開啟時之欄位基準快照與關閉確認對話框狀態
  const baselineSnapshotRef = useRef<string | null>(null);
  const pendingBaselineSessionRef = useRef<string | null>(null);
  const [showCloseConfirm, setShowCloseConfirm] = useState<boolean>(false);
  const [formError, setFormError] = useState<string>('');

  const activeMembers = useMemo(
    () => teamMembers.filter(m => m.status === 'active'),
    [teamMembers]
  );

  // 非管理員且不具全股編修權之承辦人，編輯既有案件時不得更動指派歸屬（須與 Firestore Rules affectedKeys 一致）
  const canAssignHandler =
    !editingCase ||
    !currentAccess ||
    currentAccess.status === 'local' ||
    currentAccess.role === 'admin' ||
    currentAccess.permissions.canEditAllCases;

  const yearBudgets = useMemo(
    () => budgets.filter(b => b.fiscalYear === fiscalYear),
    [budgets, fiscalYear]
  );

  const carryoverCandidates = useMemo(() => {
    return allCases
      .filter((c) => {
        if (editingCase && c.id === editingCase.id) return false;
        if (showAllCarryoverCandidates) return true;
        return isCaseUncompletedForCarryover(c, fiscalYear);
      })
      .sort((a, b) => (b.fiscalYear || 0) - (a.fiscalYear || 0) || a.caseNumber.localeCompare(b.caseNumber));
  }, [allCases, editingCase, fiscalYear, showAllCarryoverCandidates]);

  // 計算所選預算科目剩餘可用餘額（編輯模式時需排除本案本身原佔用額）
  const selectedBudgetInfo = useMemo(() => {
    const targetBudget = budgets.find(b => b.id === budgetItemId);
    if (!targetBudget) return null;
    const otherCases = editingCase
      ? allCases.filter(c => c.id !== editingCase.id)
      : allCases;
    return computeBudgetSummary(targetBudget, otherCases);
  }, [budgets, budgetItemId, allCases, editingCase]);

  // 即時執行採購法上下位檢核與 22 節點建議推算
  const lawEvaluation = useMemo(
    () =>
      evaluateProcurementNodeRules({
        category,
        budgetAmount,
        tenderMethod,
        awardMethod,
        noReservePrice,
        hasPreInspection,
        paymentFrequency
      }),
    [category, budgetAmount, tenderMethod, awardMethod, noReservePrice, hasPreInspection, paymentFrequency]
  );

  const computeNextSequentialCaseNumber = (
    yr: number,
    existingCases: ProcurementCase[],
    suffix = ''
  ): string => {
    const yearPrefix = `${yr}-08-`;
    const usedNumbers = new Set(
      existingCases
        .map((c) => normalizeSheetCaseNumberText(c.caseNumber).toLowerCase())
        .filter(Boolean)
    );
    let seq =
      existingCases.filter((c) =>
        normalizeSheetCaseNumberText(c.caseNumber).startsWith(yearPrefix)
      ).length + 1;
    while (
      usedNumbers.has(`${yearPrefix}${String(seq).padStart(2, '0')}${suffix}`.toLowerCase())
    ) {
      seq += 1;
    }
    return `${yearPrefix}${String(seq).padStart(2, '0')}${suffix}`;
  };

  const applySourceCasePrefill = (source: ProcurementCase, mode: 'carryover' | 'follow_on') => {
    const todayStr = formatDate(new Date());
    const srcYear = source.fiscalYear || extractFiscalYearFromCaseNumber(source.caseNumber, defaultFiscalYear - 1);
    const targetYr = Math.max(defaultFiscalYear || srcYear + 1, srcYear + 1);
    const billingStats = source.installments?.length
      ? source.installments.reduce((acc, i) => acc + (i.reimbursedAmount || 0), 0)
      : 0;
    const remainingBudget = Math.max(
      0,
      (source.awardAmount || source.budgetAmount || 0) - billingStats
    );

    setFiscalYear(targetYr);
    setSourceFiscalYear(srcYear);
    setParentCaseId(source.id);
    setParentCaseNumber(source.caseNumber);
    setIsCarryover(true);

    const matchingBudget = budgets.find(
      (b) => b.fiscalYear === targetYr && b.subjectName.includes(source.caseName.slice(0, 4))
    ) || budgets.find((b) => b.fiscalYear === targetYr);
    setBudgetItemId(matchingBudget?.id || '');
    setCategory(source.category);
    setContractorName(source.contractorName || '');
    setContractorContact(source.contractorContact || '');
    setContractorEmail(source.contractorEmail || '');
    setAssignedToEmail(source.assignedToEmail || currentAccess?.currentEmail || '');
    setAssignedToName(source.assignedToName || currentAccess?.currentName || '');
    setStartDate(todayStr);
    setAutoGenerateSchedule(true);
    setAutoCreateDriveFolder(Boolean(sharedDriveOwnerEmail || hasGoogleToken));
    setShowCarryoverPicker(false);

    if (mode === 'follow_on') {
      hasUserChangedLawRef.current = true;
      const expAmt =
        source.followOnExpansion?.expansionAmount ||
        source.followOnExpansion?.maxExpansionAmount ||
        source.awardAmount ||
        source.budgetAmount;
      const expStart = source.followOnExpansion?.expansionPeriodStart || `${targetYr + 1911}-01-01`;
      const expEnd = source.followOnExpansion?.expansionPeriodEnd || `${targetYr + 1911}-12-31`;
      setCaseNumber(
        source.followOnExpansion?.expansionNumber?.trim() ||
          computeNextSequentialCaseNumber(targetYr, allCases, '-擴')
      );
      setCaseName(`${source.caseName}（後續擴充案）`);
      setBudgetAmount(expAmt);
      setAwardAmount(undefined);
      setTenderMethod('限制性招標 (第22條第1項其他各款)');
      setAwardMethod('固定價格／不訂底價議價');
      setNoReservePrice(true);
      setHasPreInspection(false);
      setPaymentFrequency(source.paymentFrequency || 'quarterly');
      setContractStartDate(expStart);
      setContractEndDate(expEnd);
      setMemo(
        `依原案 ${source.caseNumber}（${srcYear}年度）採購法第22條第1項第7款保留之後續擴充權利辦理擴充。${
          source.followOnExpansion?.notes ? `\n原案擴充說明：${source.followOnExpansion.notes}` : ''
        }`
      );
      setFollowOnEnabled(false);
      setFollowOnStatus('planned');
      setFollowOnExpansionNumber('');
      setFollowOnStatutoryBasis('政府採購法第22條第1項第7款');
      setFollowOnMaxAmount(undefined);
      setFollowOnAmount(undefined);
      setFollowOnStart('');
      setFollowOnEnd('');
      setFollowOnNotes('');
      setFollowOnMilestones(generateDefaultFollowOnMilestones(expStart, expEnd));
      setShowFollowOnPanel(false);
    } else {
      hasUserChangedLawRef.current = false;
      setCaseNumber(computeNextSequentialCaseNumber(targetYr, allCases));
      setCaseName(source.caseName.includes('跨年度') ? source.caseName : `${source.caseName}（跨年度續辦）`);
      setBudgetAmount(remainingBudget > 0 ? remainingBudget : source.budgetAmount);
      setAwardAmount(source.awardAmount);
      setTenderMethod(source.tenderMethod);
      setAwardMethod(source.awardMethod);
      setNoReservePrice(Boolean(source.noReservePrice));
      setHasPreInspection(Boolean(source.hasPreInspection));
      setPaymentFrequency(source.paymentFrequency || 'once');
      setContractStartDate(source.contractStartDate || `${targetYr + 1911}-01-01`);
      setContractEndDate(source.contractEndDate || `${targetYr + 1911}-12-31`);
      setMemo(
        `【跨年度代入續辦】由 ${srcYear} 年度未履約完成案件「${source.caseNumber} ${source.caseName}」轉入續辦${
          billingStats > 0 ? `（上年度已核銷 $${billingStats.toLocaleString()}，餘額續辦）` : ''
        }。`
      );
      if (source.nodes && source.nodes.length > 0) {
        setNodes(source.nodes.map((n) => ({ ...n })));
      }
      if (source.followOnExpansion?.enabled) {
        setFollowOnEnabled(true);
        setFollowOnStatus(source.followOnExpansion.status);
        setFollowOnExpansionNumber(source.followOnExpansion.expansionNumber || '');
        setFollowOnStatutoryBasis(source.followOnExpansion.statutoryBasis || '政府採購法第22條第1項第7款');
        setFollowOnMaxAmount(source.followOnExpansion.maxExpansionAmount);
        setFollowOnAmount(source.followOnExpansion.expansionAmount);
        setFollowOnStart(source.followOnExpansion.expansionPeriodStart || '');
        setFollowOnEnd(source.followOnExpansion.expansionPeriodEnd || '');
        setFollowOnNotes(source.followOnExpansion.notes || '');
        setFollowOnMilestones(
          source.followOnExpansion.milestones?.length
            ? source.followOnExpansion.milestones.map((m) => ({ ...m }))
            : generateDefaultFollowOnMilestones(
                source.followOnExpansion.expansionPeriodStart,
                source.followOnExpansion.expansionPeriodEnd
              )
        );
        setShowFollowOnPanel(true);
      }
    }
  };

  useEffect(() => {
    isSubmittingRef.current = false;
    if (!isOpen) {
      initializedKeyRef.current = null;
      baselineSnapshotRef.current = null;
      pendingBaselineSessionRef.current = null;
      setShowCloseConfirm(false);
      setFormError('');
      return;
    }

    const sessionKey = editingCase
      ? `edit:${editingCase.id}`
      : prefillFromCase
      ? `prefill-case:${prefillFromCase.id}:${prefillMode || 'carryover'}`
      : prefillBudget
      ? `prefill-budget:${prefillBudget.id}`
      : `new:${prefillMode || 'standard'}:${defaultFiscalYear}`;

    if (initializedKeyRef.current === sessionKey) return;
    initializedKeyRef.current = sessionKey;
    baselineSnapshotRef.current = null;
    pendingBaselineSessionRef.current = sessionKey;
    setShowCloseConfirm(false);
    setFormError('');

    hasUserChangedLawRef.current = false;
    setManualOverrides(new Set());

    if (editingCase) {
      const inferred = inferSuggestedLawFlags({
        category: editingCase.category,
        budgetAmount: editingCase.budgetAmount,
        tenderMethod: editingCase.tenderMethod,
        awardMethod: editingCase.awardMethod
      });
      const node14 = editingCase.nodes.find(n => n.code === '1-4');
      const node52 = editingCase.nodes.find(n => n.code === '5-2');

      setCaseNumber(editingCase.caseNumber);
      setCaseName(editingCase.caseName);
      setCategory(editingCase.category);
      setFiscalYear(editingCase.fiscalYear || 116);
      setBudgetItemId(editingCase.budgetItemId || '');
      setBudgetAmount(editingCase.budgetAmount);
      setAwardAmount(editingCase.awardAmount);
      setTenderMethod(editingCase.tenderMethod);
      setAwardMethod(editingCase.awardMethod);
      setNoReservePrice(
        editingCase.noReservePrice !== undefined
          ? editingCase.noReservePrice
          : inferred.noReservePrice || (node14 ? !node14.isEnabled : false)
      );
      setHasPreInspection(
        editingCase.hasPreInspection !== undefined
          ? editingCase.hasPreInspection
          : node52
          ? node52.isEnabled
          : inferred.hasPreInspection
      );
      setContractorName(editingCase.contractorName || '');
      setContractorContact(editingCase.contractorContact || '');
      setContractorEmail(editingCase.contractorEmail || '');
      setStartDate(editingCase.createdAt || formatDate(new Date()));
      setContractStartDate(editingCase.contractStartDate || editingCase.createdAt || formatDate(new Date()));
      setContractEndDate(editingCase.contractEndDate || '');
      setPaymentFrequency(editingCase.paymentFrequency || 'once');
      setAutoGenerateSchedule(false);
      setAutoCreateDriveFolder(false);
      setMemo(editingCase.memo || '');
      const initAssignedEmail = normalizeEmail(editingCase.assignedToEmail);
      const matchedEditingMember = initAssignedEmail
        ? activeMembers.find((m) => normalizeEmail(m.email) === initAssignedEmail)
        : undefined;
      setAssignedToEmail(initAssignedEmail);
      setAssignedToName(
        editingCase.assignedToName?.trim() ||
          matchedEditingMember?.displayName?.trim() ||
          (initAssignedEmail ? initAssignedEmail.split('@')[0] : '')
      );
      setNodes(editingCase.nodes);
      setIsCarryover(Boolean(editingCase.isCarryover));
      setSourceFiscalYear(editingCase.sourceFiscalYear);
      setParentCaseId(editingCase.parentCaseId);
      setParentCaseNumber(editingCase.parentCaseNumber);
      setShowCarryoverPicker(false);

      const fe = editingCase.followOnExpansion;
      setFollowOnEnabled(Boolean(fe?.enabled || editingCase.hasFollowOnExpansion));
      setFollowOnStatus(fe?.status || 'planned');
      setFollowOnExpansionNumber(fe?.expansionNumber || '');
      setFollowOnStatutoryBasis(fe?.statutoryBasis || '政府採購法第22條第1項第7款');
      setFollowOnMaxAmount(fe?.maxExpansionAmount);
      setFollowOnAmount(fe?.expansionAmount);
      setFollowOnStart(fe?.expansionPeriodStart || '');
      setFollowOnEnd(fe?.expansionPeriodEnd || '');
      setFollowOnNotes(fe?.notes || '');
      setFollowOnMilestones(
        fe?.milestones?.length
          ? fe.milestones.map((m) => ({ ...m }))
          : generateDefaultFollowOnMilestones(fe?.expansionPeriodStart, fe?.expansionPeriodEnd)
      );
      setShowFollowOnPanel(Boolean(fe?.enabled || editingCase.hasFollowOnExpansion));
    } else if (prefillFromCase) {
      applySourceCasePrefill(prefillFromCase, prefillMode || 'carryover');
    } else if (prefillBudget) {
      const todayStr = formatDate(new Date());
      const yr = prefillBudget.fiscalYear || 116;
      const nextNum = computeNextSequentialCaseNumber(yr, allCases);
      const avail = prefillBudget.approvedAmount + (prefillBudget.adjustedAmount || 0);
      const suggestedFreq: PaymentFrequency =
        prefillBudget.unit === '月'
          ? 'monthly'
          : avail >= 1000000
          ? 'quarterly'
          : 'once';
      const initCat: ProcurementCategory = prefillBudget.accountType === '資本門' ? '財物' : '勞務';
      const initTender =
        avail <= 150000
          ? '小額採購 (15萬元以下)'
          : avail >= 1500000
          ? '公開招標'
          : '公開取得報價單或企劃書';
      const initAward = avail <= 150000 ? '固定價格／不訂底價議價' : '最低標';
      const flags = inferSuggestedLawFlags({
        category: initCat,
        budgetAmount: avail,
        tenderMethod: initTender,
        awardMethod: initAward
      });
      const evalRes = evaluateProcurementNodeRules({
        category: initCat,
        budgetAmount: avail,
        tenderMethod: initTender,
        awardMethod: initAward,
        noReservePrice: flags.noReservePrice,
        hasPreInspection: flags.hasPreInspection,
        paymentFrequency: suggestedFreq
      });

      setCaseNumber(nextNum);
      setCaseName(
        prefillBudget.subjectName.endsWith('費')
          ? `${prefillBudget.subjectName}採購案`
          : `${prefillBudget.subjectName}`
      );
      setCategory(initCat);
      setFiscalYear(yr);
      setBudgetItemId(prefillBudget.id);
      setBudgetAmount(avail);
      setAwardAmount(undefined);
      setTenderMethod(initTender);
      setAwardMethod(initAward);
      setNoReservePrice(flags.noReservePrice);
      setHasPreInspection(flags.hasPreInspection);
      setContractorName('');
      setContractorContact('');
      setContractorEmail('');
      setStartDate(todayStr);
      setContractStartDate(`${yr + 1911}-01-01`);
      setContractEndDate(`${yr + 1911}-12-31`);
      setPaymentFrequency(suggestedFreq);
      setAutoGenerateSchedule(true);
      setAutoCreateDriveFolder(Boolean(sharedDriveOwnerEmail || hasGoogleToken));
      setMemo(`支應科目：${prefillBudget.budgetSource}${prefillBudget.notes ? `｜${prefillBudget.notes}` : ''}`);
      setAssignedToEmail(currentAccess?.currentEmail || '');
      setAssignedToName(currentAccess?.currentName || '');
      setNodes(applyLawRecommendationsToNodes(generateDefaultNodes(todayStr), evalRes));
      setIsCarryover(false);
      setSourceFiscalYear(undefined);
      setParentCaseId(undefined);
      setParentCaseNumber(undefined);
      setShowCarryoverPicker(false);
      setFollowOnEnabled(false);
      setFollowOnStatus('planned');
      setFollowOnExpansionNumber('');
      setFollowOnStatutoryBasis('政府採購法第22條第1項第7款');
      setFollowOnMaxAmount(undefined);
      setFollowOnAmount(undefined);
      setFollowOnStart('');
      setFollowOnEnd('');
      setFollowOnNotes('');
      setFollowOnMilestones(generateDefaultFollowOnMilestones());
      setShowFollowOnPanel(false);
    } else {
      const todayStr = formatDate(new Date());
      const yr = defaultFiscalYear || 116;
      const firstBudget = budgets.find(b => b.fiscalYear === yr) || budgets[0];
      const initBudgetAmt = firstBudget?.approvedAmount || 1500000;
      const initTender =
        initBudgetAmt <= 150000
          ? '小額採購 (15萬元以下)'
          : initBudgetAmt >= 1500000
          ? '公開招標'
          : '公開取得報價單或企劃書';
      const initAward = initBudgetAmt <= 150000 ? '固定價格／不訂底價議價' : '最低標';
      const flags = inferSuggestedLawFlags({
        category: '勞務',
        budgetAmount: initBudgetAmt,
        tenderMethod: initTender,
        awardMethod: initAward
      });
      const evalRes = evaluateProcurementNodeRules({
        category: '勞務',
        budgetAmount: initBudgetAmt,
        tenderMethod: initTender,
        awardMethod: initAward,
        noReservePrice: flags.noReservePrice,
        hasPreInspection: flags.hasPreInspection,
        paymentFrequency: 'quarterly'
      });

      setCaseNumber(computeNextSequentialCaseNumber(yr, allCases));
      setCaseName('');
      setCategory('勞務');
      setFiscalYear(yr);
      setBudgetItemId(firstBudget?.id || '');
      setBudgetAmount(initBudgetAmt);
      setAwardAmount(undefined);
      setTenderMethod(initTender);
      setAwardMethod(initAward);
      setNoReservePrice(flags.noReservePrice);
      setHasPreInspection(flags.hasPreInspection);
      setContractorName('');
      setContractorContact('');
      setContractorEmail('');
      setStartDate(todayStr);
      setContractStartDate(`${yr + 1911}-01-01`);
      setContractEndDate(`${yr + 1911}-12-31`);
      setPaymentFrequency('quarterly');
      setAutoGenerateSchedule(true);
      setAutoCreateDriveFolder(Boolean(sharedDriveOwnerEmail || hasGoogleToken));
      setMemo('');
      setAssignedToEmail(currentAccess?.currentEmail || '');
      setAssignedToName(currentAccess?.currentName || '');
      setNodes(applyLawRecommendationsToNodes(generateDefaultNodes(todayStr), evalRes));
      setIsCarryover(prefillMode === 'carryover');
      setSourceFiscalYear(undefined);
      setParentCaseId(undefined);
      setParentCaseNumber(undefined);
      setShowCarryoverPicker(prefillMode === 'carryover');
      setFollowOnEnabled(false);
      setFollowOnStatus('planned');
      setFollowOnExpansionNumber('');
      setFollowOnStatutoryBasis('政府採購法第22條第1項第7款');
      setFollowOnMaxAmount(undefined);
      setFollowOnAmount(undefined);
      setFollowOnStart('');
      setFollowOnEnd('');
      setFollowOnNotes('');
      setFollowOnMilestones(generateDefaultFollowOnMilestones());
      setShowFollowOnPanel(false);
    }
  }, [editingCase, prefillBudget, prefillFromCase, prefillMode, defaultFiscalYear, isOpen, budgets, allCases, currentAccess?.currentEmail, currentAccess?.currentName, sharedDriveOwnerEmail, hasGoogleToken]);

  // 當使用者在表單內變更採購法上位設定（新案或主動變更編輯案條件）時，即時更新尚未手動鎖定之建議節點
  useEffect(() => {
    if (!isOpen) return;
    if (editingCase && !hasUserChangedLawRef.current) return;

    setNodes(prev =>
      applyLawRecommendationsToNodes(prev, lawEvaluation, {
        manualOverrideCodes: manualOverrides,
        preserveCompleted: true
      })
    );
  }, [lawEvaluation, isOpen, editingCase, manualOverrides]);

  const currentFormSnapshot = useMemo(
    () =>
      JSON.stringify({
        caseNumber,
        caseName,
        category,
        fiscalYear,
        budgetItemId,
        budgetAmount,
        awardAmount: awardAmount ?? null,
        tenderMethod,
        awardMethod,
        noReservePrice,
        hasPreInspection,
        contractorName,
        contractorContact,
        contractorEmail,
        startDate,
        contractStartDate,
        contractEndDate,
        paymentFrequency,
        autoGenerateSchedule,
        autoCreateDriveFolder,
        memo,
        assignedToEmail: normalizeEmail(assignedToEmail),
        assignedToName,
        isCarryover,
        parentCaseId: parentCaseId || '',
        followOnEnabled,
        followOnStatus,
        followOnExpansionNumber,
        followOnStatutoryBasis,
        followOnMaxAmount: followOnMaxAmount ?? null,
        followOnAmount: followOnAmount ?? null,
        followOnStart,
        followOnEnd,
        followOnNotes,
        followOnMilestones: followOnMilestones.map((m) => ({
          code: m.code,
          targetDate: m.targetDate,
          isEnabled: m.isEnabled !== false
        })),
        nodes: nodes.map((n) => ({ code: n.code, isEnabled: n.isEnabled }))
      }),
    [
      caseNumber,
      caseName,
      category,
      fiscalYear,
      budgetItemId,
      budgetAmount,
      awardAmount,
      tenderMethod,
      awardMethod,
      noReservePrice,
      hasPreInspection,
      contractorName,
      contractorContact,
      contractorEmail,
      startDate,
      contractStartDate,
      contractEndDate,
      paymentFrequency,
      autoGenerateSchedule,
      autoCreateDriveFolder,
      memo,
      assignedToEmail,
      assignedToName,
      isCarryover,
      parentCaseId,
      followOnEnabled,
      followOnStatus,
      followOnExpansionNumber,
      followOnStatutoryBasis,
      followOnMaxAmount,
      followOnAmount,
      followOnStart,
      followOnEnd,
      followOnNotes,
      followOnMilestones,
      nodes
    ]
  );

  useEffect(() => {
    if (!isOpen) return;
    if (pendingBaselineSessionRef.current) {
      baselineSnapshotRef.current = currentFormSnapshot;
      pendingBaselineSessionRef.current = null;
    }
  }, [isOpen, currentFormSnapshot]);

  const isFormDirty = Boolean(
    isOpen &&
      baselineSnapshotRef.current !== null &&
      currentFormSnapshot !== baselineSnapshotRef.current
  );

  const requestClose = () => {
    if (isFormDirty) {
      setShowCloseConfirm(true);
      return;
    }
    onClose();
  };

  if (!isOpen) return null;

  const handleStartDateChange = (newDate: string) => {
    // 編輯既有案件：起算基準日（= 建立日期）唯讀，修正只走管理員入口；
    // 既有節點期限不在此重算，只在節點清單手動改。
    if (editingCase) return;
    setStartDate(newDate);
    if (!editingCase) {
      setNodes(
        applyLawRecommendationsToNodes(generateDefaultNodes(newDate), lawEvaluation, {
          manualOverrideCodes: manualOverrides,
          preserveCompleted: true
        })
      );
    }
  };

  const handleCategoryChange = (nextCategory: ProcurementCategory) => {
    hasUserChangedLawRef.current = true;
    setCategory(nextCategory);
    if (nextCategory === '工程') {
      setHasPreInspection(true);
    } else if (nextCategory === '勞務' && budgetAmount < 10000000) {
      setHasPreInspection(false);
    }
  };

  const handleBudgetAmountChange = (nextAmount: number) => {
    hasUserChangedLawRef.current = true;
    setBudgetAmount(nextAmount);
    if (nextAmount >= 50000000 || (category === '勞務' && nextAmount >= 10000000)) {
      setHasPreInspection(true);
    }
  };

  const handleTenderMethodChange = (nextTender: string) => {
    hasUserChangedLawRef.current = true;
    setTenderMethod(nextTender);

    if (nextTender.includes('小額')) {
      setAwardMethod('固定價格／不訂底價議價');
      setNoReservePrice(true);
      setHasPreInspection(false);
    } else if (nextTender.includes('公開評選')) {
      if (awardMethod === '最低標' || awardMethod === '不訂底價最低標') {
        setAwardMethod('準用最有利標');
      }
    } else if (
      nextTender.includes('22條第1項第4款') ||
      nextTender.includes('其他各款')
    ) {
      if (awardMethod === '最有利標' || awardMethod === '準用最有利標') {
        setAwardMethod('固定價格／不訂底價議價');
        setNoReservePrice(true);
      }
    } else if (nextTender === '公開招標' || nextTender === '選擇性招標') {
      if (awardMethod === '取最有利標精神') {
        setAwardMethod('最低標');
        setNoReservePrice(false);
      }
    }
  };

  const handleAwardMethodChange = (nextAward: string) => {
    hasUserChangedLawRef.current = true;
    setAwardMethod(nextAward);

    if (nextAward.includes('不訂底價') || nextAward.includes('固定價格')) {
      setNoReservePrice(true);
    } else if (nextAward === '最低標' && !tenderMethod.includes('小額')) {
      setNoReservePrice(false);
    }
  };

  const handleNoReservePriceToggle = (checked: boolean) => {
    hasUserChangedLawRef.current = true;
    setNoReservePrice(checked);
  };

  const handlePreInspectionToggle = (checked: boolean) => {
    hasUserChangedLawRef.current = true;
    setHasPreInspection(checked);
  };

  const handlePaymentFrequencyChange = (nextFreq: PaymentFrequency) => {
    hasUserChangedLawRef.current = true;
    setPaymentFrequency(nextFreq);
  };

  const handleToggleNode = (code: string) => {
    setManualOverrides(prev => {
      const next = new Set(prev);
      next.add(code);
      return next;
    });
    setNodes(prev =>
      prev.map(n => (n.code === code ? { ...n, isEnabled: !n.isEnabled } : n))
    );
  };

  const handleResetToLawRecommendations = () => {
    hasUserChangedLawRef.current = true;
    setManualOverrides(new Set());
    setNodes(prev =>
      applyLawRecommendationsToNodes(prev, lawEvaluation, {
        preserveCompleted: true
      })
    );
  };

  const commitCaseSave = (): boolean => {
    if (isSubmittingRef.current) {
      return false;
    }
    if (!caseName.trim()) {
      setFormError('請填寫「採購名稱」後再儲存變更。');
      return false;
    }
    setFormError('');
    isSubmittingRef.current = true;

    const caseId = editingCase
      ? editingCase.id
      : `case-${caseNumber.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${Date.now()}`;

    const effectiveAmount = awardAmount && Number(awardAmount) > 0 ? Number(awardAmount) : budgetAmount;
    const shouldGenerateInstallments =
      autoGenerateSchedule && (!editingCase?.installments || editingCase.installments.length === 0);

    const installments = shouldGenerateInstallments
      ? generateInstallmentSchedule({
          caseId,
          frequency: paymentFrequency,
          totalAmount: effectiveAmount,
          startDate: contractStartDate || startDate,
          endDate: contractEndDate || undefined
        })
      : editingCase?.installments;

    const followOnPayload: FollowOnExpansionInfo | undefined = followOnEnabled
      ? {
          enabled: true,
          status: followOnStatus,
          expansionNumber: followOnExpansionNumber.trim() || undefined,
          statutoryBasis: followOnStatutoryBasis.trim() || '政府採購法第22條第1項第7款',
          maxExpansionAmount: followOnMaxAmount !== undefined && followOnMaxAmount > 0 ? Number(followOnMaxAmount) : undefined,
          expansionAmount: followOnAmount !== undefined && followOnAmount > 0 ? Number(followOnAmount) : undefined,
          expansionPeriodStart: followOnStart || undefined,
          expansionPeriodEnd: followOnEnd || undefined,
          notes: followOnNotes.trim() || undefined,
          milestones: followOnMilestones
        }
      : editingCase?.followOnExpansion
      ? {
          ...editingCase.followOnExpansion,
          enabled: false
        }
      : undefined;

    const rawCase: ProcurementCase = {
      id: caseId,
      caseNumber,
      caseName,
      category,
      fiscalYear,
      budgetItemId: budgetItemId || undefined,
      budgetAmount,
      awardAmount: awardAmount ? Number(awardAmount) : undefined,
      tenderMethod,
      awardMethod,
      noReservePrice,
      hasPreInspection,
      contractorName: contractorName.trim() || undefined,
      contractorContact: contractorContact.trim() || undefined,
      contractorEmail: contractorEmail.trim() || undefined,
      contractStartDate: contractStartDate || undefined,
      contractEndDate: contractEndDate || undefined,
      paymentFrequency,
      installments,
      driveRootFolderId: editingCase?.driveRootFolderId,
      driveRootFolderUrl: editingCase?.driveRootFolderUrl,
      spreadsheetId: editingCase?.spreadsheetId,
      spreadsheetUrl: editingCase?.spreadsheetUrl,
      currentStageId: editingCase?.currentStageId || 'stage_1_prep',
      currentStageName: editingCase?.currentStageName || '1. 準備/需求階段',
      progressPercentage: 0,
      nodes,
      // 編輯模式原樣保留建立日期，不被表單 state 改寫（見 resolveFormCreatedAt）。
      createdAt: resolveFormCreatedAt(editingCase, startDate),
      updatedAt: new Date().toISOString(),
      memo,
      createdByUid: editingCase ? editingCase.createdByUid : (currentAccess?.currentUid || undefined),
      createdByEmail: editingCase ? editingCase.createdByEmail : (currentAccess?.currentEmail || undefined),
      createdByName: editingCase ? editingCase.createdByName : (currentAccess?.currentName || undefined),
      assignedToEmail: canAssignHandler
        ? normalizeEmail(assignedToEmail) || undefined
        : editingCase
        ? editingCase.assignedToEmail
        : normalizeEmail(currentAccess?.currentEmail) || undefined,
      assignedToName: canAssignHandler
        ? (() => {
            const normEmail = normalizeEmail(assignedToEmail);
            if (!normEmail) return undefined;
            const matched = activeMembers.find((m) => normalizeEmail(m.email) === normEmail);
            return (
              assignedToName.trim() ||
              matched?.displayName?.trim() ||
              normEmail.split('@')[0]
            );
          })()
        : editingCase
        ? editingCase.assignedToName
        : currentAccess?.currentName?.trim() ||
          (normalizeEmail(currentAccess?.currentEmail)
            ? normalizeEmail(currentAccess?.currentEmail).split('@')[0]
            : undefined),
      isCarryover: isCarryover || undefined,
      sourceFiscalYear: isCarryover ? sourceFiscalYear : undefined,
      parentCaseId: parentCaseId || undefined,
      parentCaseNumber: parentCaseNumber || undefined,
      hasFollowOnExpansion: followOnEnabled,
      followOnExpansion: followOnPayload
    };

    const finalCase = recalculateCase(rawCase);
    onSaveCase(finalCase, {
      autoCreateDriveFolder: !editingCase && autoCreateDriveFolder
    });
    setShowCloseConfirm(false);
    onClose();
    return true;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    commitCaseSave();
  };

  const occupiedAmount = awardAmount && Number(awardAmount) > 0 ? Number(awardAmount) : budgetAmount;
  const exceedsBudget =
    selectedBudgetInfo !== null && occupiedAmount > selectedBudgetInfo.remainingAvailable;

  const hasCustomTenderOption = !TENDER_METHOD_OPTIONS.some(o => o.value === tenderMethod);
  const hasCustomAwardOption = !AWARD_METHOD_OPTIONS.some(o => o.value === awardMethod);
  const enabledNodesCount = nodes.filter(n => n.isEnabled).length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="relative bg-white rounded-2xl sm:rounded-3xl max-w-4xl w-full shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="p-4 sm:p-5 bg-linear-to-r from-indigo-700 to-indigo-900 text-white flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 sm:p-2.5 rounded-xl bg-white/10 text-white shrink-0">
              <Plus className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-sm sm:text-base truncate">
                {editingCase ? '編輯採購案基本資料與採購法節點' : '新增政府採購案件'}
              </h3>
              <p className="text-xs text-indigo-200 truncate">
                依招標方式、決標原則與第47條不訂底價等上位設定自動判斷 22 節點，仍可隨時手動開關
              </p>
            </div>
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

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-4 sm:p-6 overflow-y-auto space-y-5 flex-1 text-slate-800 text-xs">
          {formError && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl font-bold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{formError}</span>
            </div>
          )}
          {/* Carryover / Prior-year Uncompleted Case Importer */}
          {!editingCase && allCases.length > 0 && (
            <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <History className="w-4 h-4 text-indigo-600 shrink-0" />
                  <div>
                    <div className="font-bold text-slate-900">
                      代入上年度未履約完成案件 / 衍生後續擴充案
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {parentCaseNumber
                        ? `目前已關聯母案：${sourceFiscalYear ? `${sourceFiscalYear}年度 · ` : ''}${parentCaseNumber}`
                        : `自動篩選未結案或未核銷完成之既有案件（可一鍵帶入廠商、節點或後續擴充資訊）`}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {parentCaseNumber && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsCarryover(false);
                        setSourceFiscalYear(undefined);
                        setParentCaseId(undefined);
                        setParentCaseNumber(undefined);
                      }}
                      className="px-2.5 py-1 bg-white hover:bg-slate-100 border border-slate-300 text-slate-600 rounded-lg font-semibold"
                    >
                      解除母案關聯
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowCarryoverPicker((prev) => !prev)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold whitespace-nowrap"
                  >
                    <span>{showCarryoverPicker ? '收合案件清單' : `選擇帶入案件 (${carryoverCandidates.length})`}</span>
                    {showCarryoverPicker ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              {showCarryoverPicker && (
                <div className="pt-2 border-t border-slate-200 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="text-slate-600 font-semibold">
                      {showAllCarryoverCandidates
                        ? '顯示全部其他採購案件（含已結案可供後續擴充）'
                        : `顯示 ${fiscalYear} 年度以前未履約／未結算完成之採購案件`}
                    </span>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700 font-semibold">
                      <input
                        type="checkbox"
                        checked={showAllCarryoverCandidates}
                        onChange={(e) => setShowAllCarryoverCandidates(e.target.checked)}
                        className="w-3.5 h-3.5 accent-indigo-600"
                      />
                      <span>顯示全部其他案件（含已驗收可辦後續擴充）</span>
                    </label>
                  </div>

                  {carryoverCandidates.length === 0 ? (
                    <div className="p-3 bg-white rounded-xl border border-dashed border-slate-300 text-center text-slate-500">
                      目前無符合條件之上年度未履約案件，可勾選上方選項改從全部案件挑選衍生後續擴充。
                    </div>
                  ) : (
                    <div className="max-h-48 overflow-y-auto divide-y divide-slate-200 bg-white rounded-xl border border-slate-200">
                      {carryoverCandidates.map((cand) => {
                        const candYear = cand.fiscalYear || extractFiscalYearFromCaseNumber(cand.caseNumber);
                        return (
                          <div
                            key={cand.id}
                            className="p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-slate-50"
                          >
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900 truncate">
                                <span className="font-mono text-indigo-700 mr-1.5">{cand.caseNumber}</span>
                                <span>{cand.caseName}</span>
                              </div>
                              <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                                {candYear}年度 · {cand.currentStageName} · 進度 {cand.progressPercentage}% · 廠商 {cand.contractorName || '未決標'}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => applySourceCasePrefill(cand, 'carryover')}
                                className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-lg font-bold whitespace-nowrap"
                              >
                                跨年度代入續辦
                              </button>
                              <button
                                type="button"
                                onClick={() => applySourceCasePrefill(cand, 'follow_on')}
                                className="px-2.5 py-1 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 rounded-lg font-bold whitespace-nowrap"
                              >
                                衍生後續擴充案
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Row 1: Case Number, Name, Category */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
            <div className="sm:col-span-3">
              <label className="block text-xs font-bold text-slate-700 mb-1">採購案號 *</label>
              <input
                type="text"
                required
                value={caseNumber}
                onChange={(e) => setCaseNumber(e.target.value)}
                placeholder="例如: 115-A06"
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-mono text-xs font-bold text-slate-900"
              />
            </div>

            <div className="sm:col-span-6">
              <label className="block text-xs font-bold text-slate-700 mb-1">採購名稱 *</label>
              <input
                type="text"
                required
                value={caseName}
                onChange={(e) => setCaseName(e.target.value)}
                placeholder="例如: 119救災無線電基地台備援電力維護採購案"
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold text-slate-900"
              />
            </div>

            <div className="sm:col-span-3">
              <label className="block text-xs font-bold text-slate-700 mb-1">採購類別 *</label>
              <select
                value={category}
                onChange={(e) => handleCategoryChange(e.target.value as ProcurementCategory)}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold text-slate-900"
              >
                <option value="勞務">勞務採購</option>
                <option value="財物">財物採購</option>
                <option value="工程">工程採購</option>
              </select>
            </div>
          </div>

          {/* 歸屬會計年度與預算項目綁定區塊 */}
          <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <div className="sm:col-span-3">
                <label className="block font-bold text-slate-700 mb-1">歸屬會計年度</label>
                <select
                  value={fiscalYear}
                  onChange={(e) => {
                    const yr = Number(e.target.value);
                    setFiscalYear(yr);
                    const firstOfYear = budgets.find(b => b.fiscalYear === yr);
                    setBudgetItemId(firstOfYear?.id || '');
                  }}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono font-bold text-slate-900"
                >
                  {Array.from(new Set([116, 115, 114, ...budgets.map(b => b.fiscalYear)]))
                    .sort((a, b) => b - a)
                    .map(y => (
                      <option key={y} value={y}>
                        民國 {y} 年度
                      </option>
                    ))}
                </select>
              </div>

              <div className="sm:col-span-9">
                <label className="block font-bold text-slate-700 mb-1">
                  綁定動支預算科目（連動預算使用率與餘額控管）
                </label>
                <select
                  value={budgetItemId}
                  onChange={(e) => setBudgetItemId(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-semibold text-slate-900"
                >
                  <option value="">-- 暫不指定預算項目 --</option>
                  {yearBudgets.map(b => (
                    <option key={b.id} value={b.id}>
                      [{b.budgetCode}] {b.subjectName} ({b.accountType} · 核定 ${(b.approvedAmount + (b.adjustedAmount || 0)).toLocaleString()})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {selectedBudgetInfo && (
              <div
                className={`p-3 rounded-xl border text-[11px] space-y-1.5 ${
                  exceedsBudget
                    ? 'bg-rose-50 border-rose-300 text-rose-800'
                    : 'bg-white border-slate-200 text-slate-700'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold">
                    {exceedsBudget && <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0" />}
                    <span>
                      {exceedsBudget
                        ? `注意：本案動支額 (${occupiedAmount.toLocaleString()}) 已超出該預算剩餘可用額度！`
                        : `該科目可用額度充足（排除本案後尚餘 $${selectedBudgetInfo.remainingAvailable.toLocaleString()}）`}
                    </span>
                  </div>
                  <span className="font-mono tabular-nums text-slate-500">
                    總預算 ${selectedBudgetInfo.totalBudget.toLocaleString()} · 目前實支率 {selectedBudgetInfo.executionRate}%
                  </span>
                </div>
                <div className="text-[10px] text-indigo-700 font-medium truncate">
                  支應科目：{selectedBudgetInfo.budget.budgetSource}
                </div>
              </div>
            )}
          </div>

          {/* Row 2: Amounts, Procurement Law Methods & Special Flags */}
          <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3.5">
              <div className="sm:col-span-3">
                <label className="block text-xs font-bold text-slate-700 mb-1">預算金額 (NTD) *</label>
                <input
                  type="number"
                  required
                  value={budgetAmount}
                  onChange={(e) => handleBudgetAmountChange(Number(e.target.value))}
                  step="10000"
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl font-mono tabular-nums text-xs font-bold text-slate-900"
                />
              </div>

              <div className="sm:col-span-3">
                <label className="block text-xs font-bold text-slate-700 mb-1">決標金額 (NTD)</label>
                <input
                  type="number"
                  value={awardAmount || ''}
                  onChange={(e) => setAwardAmount(e.target.value ? Number(e.target.value) : undefined)}
                  placeholder="未決標前可留空"
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl font-mono tabular-nums text-xs text-slate-900"
                />
              </div>

              <div className="sm:col-span-3">
                <label className="block text-xs font-bold text-slate-700 mb-1">招標方式（上位法源）</label>
                <select
                  value={tenderMethod}
                  onChange={(e) => handleTenderMethodChange(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 font-semibold"
                >
                  {hasCustomTenderOption && <option value={tenderMethod}>{tenderMethod}</option>}
                  {TENDER_METHOD_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-3">
                <label className="block text-xs font-bold text-slate-700 mb-1">決標原則</label>
                <select
                  value={awardMethod}
                  onChange={(e) => handleAwardMethodChange(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 font-semibold"
                >
                  {hasCustomAwardOption && <option value={awardMethod}>{awardMethod}</option>}
                  {AWARD_METHOD_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* 採購法進階勾選與級距即時判定 */}
            <div className="pt-2 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-4">
                <label
                  className="inline-flex items-center gap-2 cursor-pointer text-[11px] font-bold text-slate-800 bg-white px-3 py-1.5 rounded-xl border border-slate-200 hover:border-indigo-300 transition-colors"
                  title="依政府採購法第47條採不訂底價（如22-1-4不訂底價、固定價格給付或小額採購），系統將自動略過「1-4 底價簽核」"
                >
                  <input
                    type="checkbox"
                    checked={noReservePrice}
                    onChange={(e) => handleNoReservePriceToggle(e.target.checked)}
                    className="w-4 h-4 accent-indigo-600 rounded"
                  />
                  <span>不訂底價（採購法第47條｜略過 1-4）</span>
                </label>

                <label
                  className="inline-flex items-center gap-2 cursor-pointer text-[11px] font-bold text-slate-800 bg-white px-3 py-1.5 rounded-xl border border-slate-200 hover:border-indigo-300 transition-colors"
                  title="依施行細則第92條辦理初驗程序（工程或查核金額以上常需辦理；純勞務可免初驗直接正驗）"
                >
                  <input
                    type="checkbox"
                    checked={hasPreInspection}
                    onChange={(e) => handlePreInspectionToggle(e.target.checked)}
                    className="w-4 h-4 accent-indigo-600 rounded"
                  />
                  <span>需辦理初驗（細則第92條｜啟用 5-2）</span>
                </label>
              </div>

              <div className="flex items-center gap-2 text-[11px]">
                <span className={`px-2.5 py-1 rounded-lg font-bold border ${lawEvaluation.level.badgeClass}`}>
                  {lawEvaluation.level.label}
                </span>
                <span className="text-slate-500 hidden md:inline">{lawEvaluation.level.supervision}</span>
              </div>
            </div>

            {/* 上下位法規一致性檢查與提示訊息 */}
            {lawEvaluation.warnings.length > 0 && (
              <div className="space-y-1.5">
                {lawEvaluation.warnings.map((w, idx) => (
                  <div
                    key={idx}
                    className={`p-2.5 rounded-xl border text-[11px] flex items-start gap-2 ${
                      w.severity === 'error'
                        ? 'bg-rose-50 border-rose-200 text-rose-800'
                        : w.severity === 'warning'
                        ? 'bg-amber-50 border-amber-200 text-amber-900'
                        : 'bg-indigo-50/70 border-indigo-200 text-indigo-900'
                    }`}
                  >
                    {w.severity === 'error' ? (
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    ) : w.severity === 'warning' ? (
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    ) : (
                      <Info className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                    )}
                    <div>
                      <span className="font-bold">{w.title}：</span>
                      <span>{w.detail}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 履約付款週期與契約起迄日設定 */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 p-4 bg-slate-50 rounded-2xl border border-slate-200 items-end">
            <div className="sm:col-span-4">
              <label className="block font-bold text-slate-700 mb-1">履約付款週期（連動 4-2 期中檢核）</label>
              <select
                value={paymentFrequency}
                onChange={(e) => handlePaymentFrequencyChange(e.target.value as PaymentFrequency)}
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl font-bold text-slate-900"
              >
                <option value="once">一次驗收結算付款</option>
                <option value="monthly">按月付款 (12期)</option>
                <option value="quarterly">按季付款 (4期)</option>
                <option value="semiannual">每半年付款 (2期)</option>
                <option value="milestone">自訂里程碑分期 (3期)</option>
              </select>
            </div>

            <div className="sm:col-span-4">
              <label className="block font-bold text-slate-700 mb-1">契約履約起日</label>
              <input
                type="date"
                value={contractStartDate}
                onChange={(e) => setContractStartDate(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl font-mono text-slate-900"
              />
            </div>

            <div className="sm:col-span-4">
              <label className="block font-bold text-slate-700 mb-1">契約履約迄日</label>
              <input
                type="date"
                value={contractEndDate}
                onChange={(e) => setContractEndDate(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl font-mono text-slate-900"
              />
            </div>

            {!editingCase && (
              <label className="sm:col-span-12 flex items-center gap-2 text-[11px] text-slate-700 font-semibold cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={autoGenerateSchedule}
                  onChange={(e) => setAutoGenerateSchedule(e.target.checked)}
                  className="w-4 h-4 accent-indigo-600"
                />
                <span>建檔同時依所選付款週期自動產生各期「履約查驗與核銷排程」</span>
              </label>
            )}
          </div>

          {/* Row 3: Contractor Info & Start Date */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">得標廠商名稱</label>
              <input
                type="text"
                value={contractorName}
                onChange={(e) => setContractorName(e.target.value)}
                placeholder="招標中可留空"
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs text-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">廠商聯絡人及電話</label>
              <input
                type="text"
                value={contractorContact}
                onChange={(e) => setContractorContact(e.target.value)}
                placeholder="例如: 王經理 / 0912-345678"
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs text-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                {editingCase ? '起算基準日 (案件建立日期)' : '起算基準日 (自動推算排程)'}
              </label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => handleStartDateChange(e.target.value)}
                readOnly={Boolean(editingCase)}
                disabled={Boolean(editingCase)}
                title={editingCase ? '建立日期修正請管理員至案件詳情操作' : undefined}
                className={`w-full px-3 py-2 border rounded-xl font-mono text-xs ${
                  editingCase
                    ? 'bg-slate-100 border-slate-200 text-slate-500 cursor-not-allowed'
                    : 'bg-slate-50 border-slate-300 text-slate-900'
                }`}
              />
              {editingCase && (
                <p className="mt-1 text-[10px] text-slate-500">
                  建立日期修正請管理員至案件詳情操作；節點期限請在節點清單手動調整。
                </p>
              )}
            </div>
          </div>

          {/* Row 4: 22 Nodes Modular Switches with Legal Recommendation Hints */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                <Scale className="w-3.5 h-3.5 text-indigo-600" />
                <span>
                  22 關鍵流程節點（已依採購法初步判斷：啟用 {enabledNodesCount} / {nodes.length} 個，點擊任一節點仍可手動開關）：
                </span>
              </span>
              <button
                type="button"
                onClick={handleResetToLawRecommendations}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-lg text-[11px] font-bold transition-colors"
                title="依上方招標方式、決標原則、不訂底價與初驗設定，一鍵重新套用 22 節點建議（保留已完成節點）"
              >
                <RotateCcw className="w-3 h-3" />
                <span>重套法規建議節點</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 bg-slate-50 p-3 rounded-2xl border border-slate-200 max-h-60 overflow-y-auto">
              {nodes.map(n => {
                const rec = lawEvaluation.nodeRecommendations[n.code];
                const isManuallyPinned = manualOverrides.has(n.code);
                const differsFromLaw = rec && n.isEnabled !== rec.recommendedEnabled;

                return (
                  <div
                    key={n.code}
                    onClick={() => handleToggleNode(n.code)}
                    title={rec?.reason || n.description}
                    className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 cursor-pointer transition-all ${
                      n.isEnabled
                        ? 'bg-white border-slate-200 text-slate-900 shadow-2xs hover:border-indigo-300'
                        : 'bg-slate-100/80 border-dashed border-slate-300 text-slate-500 hover:border-slate-400'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-bold text-[10px] px-1.5 py-0.2 rounded bg-slate-100 text-slate-700 shrink-0">
                          {n.code}
                        </span>
                        <span className={`text-xs font-semibold truncate ${!n.isEnabled ? 'line-through text-slate-400' : ''}`}>
                          {n.name}
                        </span>
                      </div>
                      {rec && (
                        <div className="text-[10px] text-slate-500 truncate mt-0.5 pl-0.5">
                          {rec.reason}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isManuallyPinned && (
                        <span className="text-[9px] px-1 py-0.2 rounded bg-slate-200 text-slate-700 font-bold">
                          手動
                        </span>
                      )}
                      {differsFromLaw && !isManuallyPinned && (
                        <span className="text-[9px] px-1 py-0.2 rounded bg-amber-100 text-amber-800 font-bold">
                          建議{rec.recommendedEnabled ? '啟用' : '略過'}
                        </span>
                      )}
                      {n.isEnabled ? (
                        <span className="text-[10px] font-bold text-indigo-600 px-1.5 py-0.5 rounded bg-indigo-50">
                          啟用
                        </span>
                      ) : (
                        <span className="text-[10px] text-slate-400 px-1.5 py-0.5 rounded bg-slate-200/70">
                          略過
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 承辦人員指派與歸屬 */}
          <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-indigo-600 shrink-0" />
              <div>
                <div className="font-bold text-slate-800 text-xs">承辦人員歸屬與編輯權責</div>
                <div className="text-[11px] text-slate-500">
                  {canAssignHandler
                    ? '可指定股內具授權之承辦同仁負責維護本案進度與 Drive 檔案'
                    : '僅系統管理員（股長）可改派承辦人員，您可正常更新本案資料與 22 節點'}
                </div>
              </div>
            </div>

            <div className="sm:w-80 shrink-0">
              {activeMembers.length > 0 ? (
                <select
                  value={normalizeEmail(assignedToEmail)}
                  disabled={!canAssignHandler}
                  onChange={(e) => {
                    const nextEmail = normalizeEmail(e.target.value);
                    setAssignedToEmail(nextEmail);
                    if (!nextEmail) {
                      setAssignedToName('');
                      return;
                    }
                    const matched = activeMembers.find(
                      (m) => normalizeEmail(m.email) === nextEmail
                    );
                    setAssignedToName(
                      matched?.displayName?.trim() || nextEmail.split('@')[0]
                    );
                  }}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-900 disabled:opacity-60"
                >
                  <option value="">-- 未指派（由建立者承辦）--</option>
                  {normalizeEmail(assignedToEmail) &&
                    !activeMembers.some(
                      (m) => normalizeEmail(m.email) === normalizeEmail(assignedToEmail)
                    ) && (
                      <option value={normalizeEmail(assignedToEmail)}>
                        {assignedToName || normalizeEmail(assignedToEmail)}（{normalizeEmail(assignedToEmail)}）
                      </option>
                    )}
                  {activeMembers.map((m) => {
                    const normalizedMemberEmail = normalizeEmail(m.email);
                    return (
                      <option key={m.id} value={normalizedMemberEmail}>
                        {m.displayName || normalizedMemberEmail}（{normalizedMemberEmail}）
                      </option>
                    );
                  })}
                </select>
              ) : canAssignHandler ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    value={assignedToName}
                    onChange={(e) => setAssignedToName(e.target.value)}
                    placeholder="承辦人姓名（選填）"
                    className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-semibold text-slate-900"
                  />
                  <input
                    type="email"
                    value={assignedToEmail}
                    onChange={(e) => setAssignedToEmail(e.target.value)}
                    placeholder="承辦 Google Email"
                    className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-mono text-slate-900"
                  />
                </div>
              ) : (
                <div className="px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 truncate">
                  {assignedToName ||
                    normalizeEmail(assignedToEmail) ||
                    editingCase?.createdByName ||
                    currentAccess?.currentName ||
                    '本機單機模式'}
                </div>
              )}
            </div>
          </div>

          {/* 驗收後後續擴充與期程（採購法第22條第1項第7款） */}
          <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 cursor-pointer font-bold text-slate-900">
                <input
                  type="checkbox"
                  checked={followOnEnabled}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setFollowOnEnabled(checked);
                    if (checked) {
                      setShowFollowOnPanel(true);
                      if (followOnMilestones.length === 0) {
                        setFollowOnMilestones(generateDefaultFollowOnMilestones(followOnStart || contractEndDate, followOnEnd));
                      }
                    }
                  }}
                  className="w-4 h-4 accent-teal-600 rounded"
                />
                <GitBranch className="w-4 h-4 text-teal-600 shrink-0" />
                <span>驗收後保留／辦理後續擴充與擴充期程（採購法第22條第1項第7款）</span>
              </label>
              {followOnEnabled && (
                <button
                  type="button"
                  onClick={() => setShowFollowOnPanel((prev) => !prev)}
                  className="text-[11px] font-bold text-teal-700 hover:underline inline-flex items-center gap-1"
                >
                  <span>{showFollowOnPanel ? '收合擴充細項' : '展開設定期程'}</span>
                  {showFollowOnPanel ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
              )}
            </div>

            {followOnEnabled && showFollowOnPanel && (
              <div className="pt-2 border-t border-slate-200 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">後續擴充狀態</label>
                    <select
                      value={followOnStatus}
                      onChange={(e) => setFollowOnStatus(e.target.value as FollowOnExpansionStatus)}
                      className="w-full px-2.5 py-2 bg-white border border-slate-300 rounded-xl font-bold text-slate-900"
                    >
                      <option value="planned">招標敘明保留（待驗收後啟動）</option>
                      <option value="in_progress">驗收後後續擴充辦理中</option>
                      <option value="completed">後續擴充已決標／結案</option>
                      <option value="waived">保留期滿不予擴充</option>
                    </select>
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">擴充子案號 / 契約號</label>
                    <input
                      type="text"
                      value={followOnExpansionNumber}
                      onChange={(e) => setFollowOnExpansionNumber(e.target.value)}
                      placeholder={`例如：${fiscalYear + 1}-08-01-擴`}
                      className="w-full px-2.5 py-2 bg-white border border-slate-300 rounded-xl font-mono text-slate-900"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">保留擴充上限金額 (NTD)</label>
                    <input
                      type="number"
                      value={followOnMaxAmount ?? ''}
                      onChange={(e) => setFollowOnMaxAmount(e.target.value ? Number(e.target.value) : undefined)}
                      placeholder="依招標公告敘明上限"
                      className="w-full px-2.5 py-2 bg-white border border-slate-300 rounded-xl font-mono tabular-nums text-slate-900"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">預定／實際擴充金額 (NTD)</label>
                    <input
                      type="number"
                      value={followOnAmount ?? ''}
                      onChange={(e) => setFollowOnAmount(e.target.value ? Number(e.target.value) : undefined)}
                      placeholder="本次擴充估計金額"
                      className="w-full px-2.5 py-2 bg-white border border-slate-300 rounded-xl font-mono tabular-nums text-slate-900"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                  <div className="sm:col-span-4">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">法定依據條款</label>
                    <input
                      type="text"
                      value={followOnStatutoryBasis}
                      onChange={(e) => setFollowOnStatutoryBasis(e.target.value)}
                      className="w-full px-2.5 py-2 bg-white border border-slate-300 rounded-xl text-slate-900"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">後續擴充履約起日</label>
                    <input
                      type="date"
                      value={followOnStart}
                      onChange={(e) => setFollowOnStart(e.target.value)}
                      className="w-full px-2.5 py-2 bg-white border border-slate-300 rounded-xl font-mono text-slate-900"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">後續擴充履約迄日</label>
                    <input
                      type="date"
                      value={followOnEnd}
                      onChange={(e) => setFollowOnEnd(e.target.value)}
                      className="w-full px-2.5 py-2 bg-white border border-slate-300 rounded-xl font-mono text-slate-900"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <button
                      type="button"
                      onClick={() =>
                        setFollowOnMilestones(
                          generateDefaultFollowOnMilestones(
                            followOnStart || contractEndDate || startDate,
                            followOnEnd || undefined
                          )
                        )
                      }
                      className="w-full px-2.5 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-xl font-bold whitespace-nowrap"
                    >
                      重算 6 期程
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {followOnMilestones.map((m) => {
                    const isMilestoneEnabled = m.isEnabled !== false;
                    return (
                      <div
                        key={m.code}
                        className="p-2.5 bg-white rounded-xl border border-slate-200 flex items-center justify-between gap-2"
                      >
                        <label className="inline-flex items-center gap-1.5 min-w-0 cursor-pointer flex-1">
                          <input
                            type="checkbox"
                            checked={isMilestoneEnabled}
                            onChange={(e) =>
                              setFollowOnMilestones((prev) =>
                                prev.map((item) =>
                                  item.code === m.code ? { ...item, isEnabled: e.target.checked } : item
                                )
                              )
                            }
                            className="w-3.5 h-3.5 accent-teal-600 shrink-0"
                          />
                          <span className="font-mono font-bold text-[10px] text-teal-800 shrink-0">{m.code}</span>
                          <span className={`truncate font-semibold ${isMilestoneEnabled ? 'text-slate-900' : 'text-slate-400 line-through'}`}>
                            {m.name}
                          </span>
                        </label>
                        <input
                          type="date"
                          value={m.targetDate}
                          disabled={!isMilestoneEnabled}
                          onChange={(e) =>
                            setFollowOnMilestones((prev) =>
                              prev.map((item) =>
                                item.code === m.code ? { ...item, targetDate: e.target.value } : item
                              )
                            )
                          }
                          className="px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg font-mono text-[11px] disabled:opacity-50"
                        />
                      </div>
                    );
                  })}
                </div>

                <input
                  type="text"
                  value={followOnNotes}
                  onChange={(e) => setFollowOnNotes(e.target.value)}
                  placeholder="後續擴充條件說明（例：依原契約單價擴充增購1年期維護服務，上限不逾原契約50%）"
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs text-slate-900"
                />
              </div>
            )}
          </div>

          {/* Memo notes */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">備註說明 / 履約特殊約定</label>
            <textarea
              rows={2}
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              placeholder="例：本案依採購法第22條第1項第4款採不訂底價辦理，配合指揮中心線路備援專案按季查驗付款。"
              className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs text-slate-900"
            />
          </div>

          {!editingCase && (
            <label
              className={`flex items-start gap-2.5 p-3.5 rounded-2xl border cursor-pointer transition-colors ${
                autoCreateDriveFolder
                  ? 'bg-emerald-50/80 border-emerald-300 text-emerald-950'
                  : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              <input
                type="checkbox"
                checked={autoCreateDriveFolder}
                onChange={(e) => setAutoCreateDriveFolder(e.target.checked)}
                className="w-4 h-4 mt-0.5 accent-emerald-600 shrink-0"
              />
              <div className="min-w-0">
                <div className="font-bold text-xs flex items-center gap-1.5">
                  <FolderPlus className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span>建立案件後同步於 Google Drive 建立標準 01～05 採購目錄</span>
                </div>
                <p className="text-[11px] text-slate-600 mt-0.5 leading-relaxed">
                  {sharedDriveOwnerEmail
                    ? `系統將自動在管理員（${sharedDriveOwnerEmail}）共用總目錄「📁 採購管理總目錄 / 📁 ${fiscalYear}年度採購案」內建立本案資料夾；若尚未授權 Drive，儲存時會提示您完成 Google 授權。`
                    : `系統將自動於 Google 雲端硬碟「📁 採購管理總目錄 / 📁 ${fiscalYear}年度採購案」內建立 01～05 階段子資料夾。`}
                </p>
              </div>
            </label>
          )}

          {/* Submit buttons */}
          <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200">
            <div className="text-[11px] text-slate-500">
              {isFormDirty ? (
                <span className="font-semibold text-amber-700">尚有未儲存的表單修改</span>
              ) : (
                <span>關閉時若有未儲存內容將自動提醒確認</span>
              )}
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={requestClose}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold transition-colors"
              >
                關閉／取消
              </button>
              <button
                type="submit"
                className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-xs transition-colors flex items-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{editingCase ? '變更存儲（儲存並同步）' : '建立採購案並存儲'}</span>
              </button>
            </div>
          </div>
        </form>

        {showCloseConfirm && (
          <div className="absolute inset-0 z-20 bg-slate-900/55 backdrop-blur-2xs flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200 space-y-4">
              <div className="flex items-start gap-3">
                <div className="p-2 rounded-xl bg-amber-100 text-amber-700 shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <h4 className="font-bold text-sm text-slate-900">離開前是否先儲存變更？</h4>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    您目前編輯的採購案件內容尚未存儲，若直接關閉將遺失本次變更。
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowCloseConfirm(false)}
                  className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold"
                >
                  繼續編輯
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
                  onClick={() => {
                    const saved = commitCaseSave();
                    if (!saved) {
                      setShowCloseConfirm(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>儲存變更並關閉</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

/**
 * @file src/components/BudgetManagementView.tsx
 * @description 臺北市政府消防局 救災救護指揮中心 電信股「預算 → 採購 → 核銷」三層連動總控面板。
 * 核心功能：
 * 1. 多年度切換與去年度對照（比較本年度核定、去年度實支率與增減幅度）
 * 2. 預算科目額度管理（線上新增/編輯、Excel 貼上匯入、CSV 匯入匯出、跨年度結轉）
 * 3. 即時連動採購案計算「發包動支佔用率」、「發包標餘款」與「實支核銷使用率」
 * 4. 彙總跨案履約定期計價（按月/季/半年）待辦核銷與《採購法》第73條之1 15日付款控管
 * 5. 內建《預算法》第63條科目流用 20% 上限與經常/資本門檢核試算器
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  BudgetItem,
  InstallmentStatus,
  PerformancePaymentInstallment,
  ProcurementCase
} from '../types/procurement';
import {
  BUDGET_STATUTORY_RULES,
  computeAnnualBudgetTotals,
  computeBudgetSummary,
  exportBudgetsToCsv
} from '../services/budgetDefaults';
import { formatDate, getDaysDiff } from '../services/procurementDefaults';
import {
  AlertTriangle,
  ArrowRightLeft,
  BookOpen,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  ExternalLink,
  FileSpreadsheet,
  Plus,
  Receipt,
  Search,
  Sheet,
  Trash2,
  TrendingUp,
  Upload
} from 'lucide-react';

interface BudgetManagementViewProps {
  budgets: BudgetItem[];
  cases: ProcurementCase[];
  selectedYear: number;
  onSelectYear: (year: number) => void;
  onOpenNewBudget: () => void;
  onEditBudget: (item: BudgetItem) => void;
  onDeleteBudget: (budgetId: string) => void;
  onBatchDeleteBudgets?: (budgetIds: string[]) => void;
  onCreateCaseFromBudget?: (budget: BudgetItem) => void;
  onOpenImportModal: () => void;
  onOpenCaseDetail: (caseItem: ProcurementCase, initialTab?: 'overview' | 'billing') => void;
  onUpdateInstallment: (
    caseId: string,
    installmentId: string,
    patch: Partial<PerformancePaymentInstallment>
  ) => void;
  onExportGoogleSheet: () => void;
  isSheetExporting?: boolean;
  onOpenStatutoryModal: () => void;
  canManageBudgets?: boolean;
  canCreateCase?: boolean;
  canManageBilling?: (caseItem: ProcurementCase) => boolean;
  canExportWorkspace?: boolean;
}

export const BudgetManagementView: React.FC<BudgetManagementViewProps> = ({
  budgets,
  cases,
  selectedYear,
  onSelectYear,
  onOpenNewBudget,
  onEditBudget,
  onDeleteBudget,
  onBatchDeleteBudgets,
  onCreateCaseFromBudget,
  onOpenImportModal,
  onOpenCaseDetail,
  onUpdateInstallment,
  onExportGoogleSheet,
  isSheetExporting = false,
  onOpenStatutoryModal,
  canManageBudgets = true,
  canCreateCase = true,
  canManageBilling,
  canExportWorkspace = true
}) => {
  const canViewTransferCalc = canManageBudgets || canExportWorkspace;
  const [subView, setSubView] = useState<'ledger' | 'reimbursements' | 'transfer_calc'>('ledger');
  const [searchTerm, setSearchTerm] = useState('');
  const [accountFilter, setAccountFilter] = useState<'all' | '經常門' | '資本門'>('all');
  const [secondaryFilter, setSecondaryFilter] = useState<string>('all');
  const [selectedBudgetIds, setSelectedBudgetIds] = useState<string[]>([]);
  const [reimburseFilter, setReimburseFilter] = useState<'active' | 'all' | 'paid'>('active');

  useEffect(() => {
    if (!canViewTransferCalc && subView === 'transfer_calc') {
      setSubView('ledger');
    }
  }, [canViewTransferCalc, subView]);

  // 科目流用 20% 上限試算器狀態
  const [sourceBudgetId, setSourceBudgetId] = useState<string>('');
  const [targetBudgetId, setTargetBudgetId] = useState<string>('');
  const [transferAmount, setTransferAmount] = useState<number>(100000);

  // 可供切換之會計年度清單
  const availableYears = useMemo(() => {
    const years = new Set<number>([116, 115, 114]);
    budgets.forEach(b => years.add(b.fiscalYear));
    return Array.from(years).sort((a, b) => b - a);
  }, [budgets]);

  // 本年度預算項目與三層連動彙算結果
  const yearSummaries = useMemo(() => {
    const yearBudgets = budgets.filter(b => b.fiscalYear === selectedYear);
    return yearBudgets.map(b => computeBudgetSummary(b, cases));
  }, [budgets, cases, selectedYear]);

  // 取得當年度出現的二級用途別清單供篩選
  const secondaryOptions = useMemo(() => {
    const set = new Set<string>();
    yearSummaries.forEach(s => {
      if (s.budget.secondaryCategory) set.add(s.budget.secondaryCategory);
    });
    return Array.from(set).sort();
  }, [yearSummaries]);

  // 套用搜尋、門別與二級用途別篩選
  const filteredSummaries = useMemo(() => {
    return yearSummaries.filter(s => {
      const matchSearch =
        s.budget.budgetCode.toLowerCase().includes(searchTerm.toLowerCase()) ||
        s.budget.subjectName.toLowerCase().includes(searchTerm.toLowerCase()) ||
        s.budget.budgetSource.toLowerCase().includes(searchTerm.toLowerCase());
      const matchAccount = accountFilter === 'all' || s.budget.accountType === accountFilter;
      const matchSecondary =
        secondaryFilter === 'all' || s.budget.secondaryCategory === secondaryFilter;
      return matchSearch && matchAccount && matchSecondary;
    });
  }, [yearSummaries, searchTerm, accountFilter, secondaryFilter]);

  const toggleSelectBudget = (id: string) => {
    setSelectedBudgetIds(prev =>
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  };

  const allFilteredSelected =
    filteredSummaries.length > 0 &&
    filteredSummaries.every(s => selectedBudgetIds.includes(s.budget.id));

  const toggleSelectAllFiltered = () => {
    if (allFilteredSelected) {
      const filteredSet = new Set(filteredSummaries.map(s => s.budget.id));
      setSelectedBudgetIds(prev => prev.filter(id => !filteredSet.has(id)));
    } else {
      const merged = new Set([
        ...selectedBudgetIds,
        ...filteredSummaries.map(s => s.budget.id)
      ]);
      setSelectedBudgetIds(Array.from(merged));
    }
  };

  const totals = useMemo(() => computeAnnualBudgetTotals(yearSummaries), [yearSummaries]);

  // 跨案件彙總當年度所有履約分期核銷明細
  const allYearInstallments = useMemo(() => {
    const yearCases = cases.filter(c => (c.fiscalYear || 116) === selectedYear);
    const items: Array<{
      caseItem: ProcurementCase;
      budgetCode?: string;
      budgetName?: string;
      installment: PerformancePaymentInstallment;
      payDeadlineDiff?: number;
    }> = [];

    yearCases.forEach(c => {
      const budget = budgets.find(b => b.id === c.budgetItemId);
      (c.installments || []).forEach(inst => {
        const payDeadlineDiff = inst.statutoryPayDeadline ? getDaysDiff(inst.statutoryPayDeadline) : undefined;
        items.push({
          caseItem: c,
          budgetCode: budget?.budgetCode,
          budgetName: budget?.subjectName,
          installment: inst,
          payDeadlineDiff
        });
      });
    });

    // 依審核中優先，再依預定查驗日排序
    return items.sort((a, b) => {
      const weight = (st: InstallmentStatus) =>
        st === 'reimbursing' ? 0 : st === 'pending_review' ? 1 : st === 'scheduled' ? 2 : 3;
      const diffW = weight(a.installment.status) - weight(b.installment.status);
      if (diffW !== 0) return diffW;
      return (a.installment.dueDate || '').localeCompare(b.installment.dueDate || '');
    });
  }, [cases, budgets, selectedYear]);

  const filteredInstallments = useMemo(() => {
    return allYearInstallments.filter(row => {
      if (reimburseFilter === 'active') return row.installment.status !== 'paid';
      if (reimburseFilter === 'paid') return row.installment.status === 'paid';
      return true;
    });
  }, [allYearInstallments, reimburseFilter]);

  const urgentPaymentCount = useMemo(() => {
    return allYearInstallments.filter(
      row =>
        row.installment.status === 'reimbursing' &&
        row.payDeadlineDiff !== undefined &&
        row.payDeadlineDiff <= 5
    ).length;
  }, [allYearInstallments]);

  // 匯出預算執行率 CSV 報表
  const handleDownloadBudgetCsv = () => {
    const csv = exportBudgetsToCsv(yearSummaries, selectedYear);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `消防局電信股_${selectedYear}年度預算與採購核銷總表.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // 流用 20% 檢核計算
  const transferCheck = useMemo(() => {
    const src = yearSummaries.find(s => s.budget.id === sourceBudgetId) || yearSummaries[0];
    const tgt = yearSummaries.find(s => s.budget.id === targetBudgetId) || yearSummaries[1] || yearSummaries[0];
    if (!src || !tgt) return null;

    const sameAccountType = src.budget.accountType === tgt.budget.accountType;
    const sameSubject = src.budget.id === tgt.budget.id;
    const maxOutflow = Math.floor(src.budget.approvedAmount * 0.2);
    const maxInflow = Math.floor(tgt.budget.approvedAmount * 0.2);
    const exceedsOutflow = transferAmount > maxOutflow;
    const exceedsInflow = transferAmount > maxInflow;
    const exceedsAvailable = transferAmount > src.remainingAvailable;

    const isLegal =
      !sameSubject &&
      sameAccountType &&
      transferAmount > 0 &&
      !exceedsOutflow &&
      !exceedsInflow &&
      !exceedsAvailable;

    return {
      src,
      tgt,
      sameAccountType,
      sameSubject,
      maxOutflow,
      maxInflow,
      exceedsOutflow,
      exceedsInflow,
      exceedsAvailable,
      isLegal
    };
  }, [yearSummaries, sourceBudgetId, targetBudgetId, transferAmount]);

  return (
    <div className="space-y-5">
      {/* 單位與年度控制頂部工具列 */}
      <div className="bg-white p-4 sm:p-5 rounded-3xl border border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="font-bold text-indigo-700">臺北市政府消防局</span>
            <span aria-hidden="true">·</span>
            <span>救災救護指揮中心 電信股</span>
            <span aria-hidden="true">·</span>
            <span>預算 ➔ 採購 ➔ 核銷三層連動總庫</span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-extrabold text-slate-900">
              {selectedYear} 年度預算額度與核銷使用率控管
            </h2>
            <select
              value={selectedYear}
              onChange={(e) => onSelectYear(Number(e.target.value))}
              className="px-3 py-1.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-mono font-bold text-slate-900"
              aria-label="選擇會計年度"
            >
              {availableYears.map(yr => (
                <option key={yr} value={yr}>
                  民國 {yr} 年度 ({yr + 1911})
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* 功能操作按鈕群 */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {canManageBudgets && (
            <>
              <button
                type="button"
                onClick={onOpenImportModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold transition-colors whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>PDF 清冊 / 匯入預算</span>
              </button>

              <button
                type="button"
                onClick={onOpenNewBudget}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>新增預算項目</span>
              </button>
            </>
          )}

          {canExportWorkspace && (
            <button
              type="button"
              onClick={onExportGoogleSheet}
              disabled={isSheetExporting}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Sheet className="w-3.5 h-3.5" />
              <span>{isSheetExporting ? '同步中...' : '同步 6 表總庫 (Sheet)'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleDownloadBudgetCsv}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-xl font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>匯出 CSV</span>
          </button>

          <button
            type="button"
            onClick={onOpenStatutoryModal}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-xl font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            <BookOpen className="w-3.5 h-3.5 text-indigo-600" />
            <span>預算及核銷法規</span>
          </button>
        </div>
      </div>

      {/* 五大核心財務 KPI（嚴格使用 tabular-nums 對齊數字） */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white p-4 rounded-2xl border border-slate-200">
          <div className="text-[11px] font-semibold text-slate-500">{selectedYear} 年度可用預算總額</div>
          <div className="text-xl font-black text-slate-900 font-mono tabular-nums mt-1">
            NT$ {totals.totalBudget.toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-500 mt-1.5 font-mono tabular-nums">
            {totals.totalLastYear > 0
              ? `去年核定 $${totals.totalLastYear.toLocaleString()}`
              : `${yearSummaries.length} 項預算科目`}
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200">
          <div className="text-[11px] font-semibold text-slate-500">採購發包動支佔用額</div>
          <div className="text-xl font-black text-indigo-700 font-mono tabular-nums mt-1">
            NT$ {totals.totalCommitted.toLocaleString()}
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-600 mt-1.5">
            <span>發包動支率 {totals.overallCommitRate}%</span>
            <span className="text-emerald-700 font-mono tabular-nums">
              標餘 ${totals.totalSavings.toLocaleString()}
            </span>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200">
          <div className="text-[11px] font-semibold text-slate-500">實支核銷使用率（已撥付）</div>
          <div className="flex items-baseline justify-between mt-1">
            <span className="text-xl font-black text-emerald-700 font-mono tabular-nums">
              {totals.overallExecutionRate}%
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-600">
              ${totals.totalReimbursed.toLocaleString()}
            </span>
          </div>
          <div className="w-full bg-slate-100 rounded-full h-1.5 mt-2 overflow-hidden">
            <div
              className={`h-1.5 rounded-full ${
                totals.overallExecutionRate >= 80
                  ? 'bg-emerald-600'
                  : totals.overallExecutionRate >= 50
                  ? 'bg-indigo-600'
                  : 'bg-amber-500'
              }`}
              style={{ width: `${Math.min(100, totals.overallExecutionRate)}%` }}
            />
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200">
          <div className="text-[11px] font-semibold text-slate-500">尚可新動支／發包餘額</div>
          <div
            className={`text-xl font-black font-mono tabular-nums mt-1 ${
              totals.totalRemaining < 0 ? 'text-rose-600' : 'text-slate-900'
            }`}
          >
            NT$ {totals.totalRemaining.toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-500 mt-1.5 font-mono tabular-nums">
            已發包未付餘額 ${totals.totalUnpaidCommitted.toLocaleString()}
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200">
          <div className="text-[11px] font-semibold text-slate-500">15 日撥付期限與待核銷</div>
          <div className="text-xl font-black text-amber-700 font-mono tabular-nums mt-1">
            {allYearInstallments.filter(r => r.installment.status !== 'paid').length} 筆待辦
          </div>
          <div className="text-[11px] text-slate-600 mt-1.5">
            {urgentPaymentCount > 0 ? (
              <span className="text-rose-700 font-bold">
                {urgentPaymentCount} 筆請款即將屆滿 15 日期限
              </span>
            ) : (
              <span>採購法第73條之1 均在期限內</span>
            )}
          </div>
        </div>
      </div>

      {/* 子視角切換分頁列 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-xl text-xs max-w-full overflow-x-auto">
          <button
            type="button"
            onClick={() => setSubView('ledger')}
            className={`px-3.5 py-2 rounded-lg font-bold transition-colors whitespace-nowrap shrink-0 ${
              subView === 'ledger' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            預算科目與執行率總表
          </button>
          <button
            type="button"
            onClick={() => setSubView('reimbursements')}
            className={`px-3.5 py-2 rounded-lg font-bold transition-colors whitespace-nowrap shrink-0 ${
              subView === 'reimbursements' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            跨案定期付款與核銷明細 ({allYearInstallments.length})
          </button>
          {canViewTransferCalc && (
            <button
              type="button"
              onClick={() => setSubView('transfer_calc')}
              className={`px-3.5 py-2 rounded-lg font-bold transition-colors whitespace-nowrap shrink-0 ${
                subView === 'transfer_calc' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              預算法流用 20% 試算暨管理規範
            </button>
          )}
        </div>

        {subView === 'ledger' && (
          <div className="flex flex-wrap items-center gap-2 text-xs w-full lg:w-auto">
            {canManageBudgets && selectedBudgetIds.length > 0 && onBatchDeleteBudgets && (
              <button
                type="button"
                onClick={() => {
                  onBatchDeleteBudgets(selectedBudgetIds);
                  setSelectedBudgetIds([]);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-bold transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>批次刪除已選 ({selectedBudgetIds.length})</span>
              </button>
            )}
            <div className="relative w-full sm:w-auto">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="搜尋代碼、項目或支應路徑..."
                className="pl-8 pr-3 py-1.5 bg-white border border-slate-200 rounded-xl text-xs w-full sm:w-52"
              />
            </div>
            {secondaryOptions.length > 0 && (
              <select
                value={secondaryFilter}
                onChange={(e) => setSecondaryFilter(e.target.value)}
                className="flex-1 sm:flex-initial min-w-0 px-3 py-1.5 bg-white border border-slate-200 rounded-xl font-semibold text-slate-700"
              >
                <option value="all">全部二級用途別</option>
                {secondaryOptions.map(opt => (
                  <option key={opt} value={opt}>{opt}</option>
                ))}
              </select>
            )}
            <select
              value={accountFilter}
              onChange={(e) => setAccountFilter(e.target.value as 'all' | '經常門' | '資本門')}
              className="flex-1 sm:flex-initial min-w-0 px-3 py-1.5 bg-white border border-slate-200 rounded-xl font-semibold text-slate-700"
            >
              <option value="all">全部門別</option>
              <option value="經常門">經常門</option>
              <option value="資本門">資本門</option>
            </select>
          </div>
        )}
      </div>

      {/* 子視角 1：年度預算科目與採購核銷連動總表 */}
      {subView === 'ledger' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
                <tr>
                  {canManageBudgets && (
                    <th className="pl-4 pr-2 py-3.5 w-8 text-center">
                      <input
                        type="checkbox"
                        checked={allFilteredSelected}
                        onChange={toggleSelectAllFiltered}
                        title="全選／取消全選目前列表"
                        className="w-4 h-4 accent-indigo-600 rounded"
                      />
                    </th>
                  )}
                  <th className="px-3 py-3.5 min-w-[260px]">科目代碼 / 支應階層與細目</th>
                  <th className="px-3 py-3.5 text-right">{selectedYear}年可用預算</th>
                  <th className="px-3 py-3.5 text-right">去年額度 / 實支率</th>
                  <th className="px-4 py-3.5 min-w-[210px]">關聯採購標案</th>
                  <th className="px-3 py-3.5 text-right">採購動支 (發包率)</th>
                  <th className="px-3 py-3.5 min-w-[150px]">實支核銷 (使用率)</th>
                  <th className="px-3 py-3.5 text-right">剩餘可用額度</th>
                  <th className="px-4 py-3.5 text-right">操作（建置 / 編修）</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredSummaries.length === 0 ? (
                  <tr>
                    <td colSpan={canManageBudgets ? 9 : 8} className="px-4 py-10 text-center text-slate-400">
                      {selectedYear} 年度尚無符合條件之預算項目{canManageBudgets ? '，請點擊右上方「新增預算項目」或「PDF 清冊 / 匯入預算」。' : '。'}
                    </td>
                  </tr>
                ) : (
                  filteredSummaries.map(s => {
                    const b = s.budget;
                    const isOverCommitted = s.remainingAvailable < 0;
                    const isChecked = selectedBudgetIds.includes(b.id);

                    return (
                      <tr
                        key={b.id}
                        className={`hover:bg-slate-50/80 transition-colors align-top ${
                          isChecked ? 'bg-indigo-50/30' : ''
                        }`}
                      >
                        {canManageBudgets && (
                          <td className="pl-4 pr-2 py-3.5 text-center">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleSelectBudget(b.id)}
                              aria-label={`選取預算項目 ${b.subjectName}`}
                              className="w-4 h-4 accent-indigo-600 rounded mt-0.5"
                            />
                          </td>
                        )}

                        {/* 代碼與完整支應階層 */}
                        <td className="px-3 py-3.5 space-y-1 max-w-sm">
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                            <span className="font-mono font-bold text-slate-800">{b.budgetCode}</span>
                            {b.secondaryCategory && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-semibold text-indigo-700">{b.secondaryCategory}</span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span className={b.accountType === '資本門' ? 'text-purple-700 font-semibold' : 'text-slate-600'}>
                              {b.accountType}
                            </span>
                          </div>
                          <div className="font-bold text-slate-900 leading-snug">{b.subjectName}</div>
                          <div className="text-[11px] text-slate-500 leading-relaxed break-all">
                            {b.budgetSource}
                          </div>
                          {b.unit && b.quantity && b.unitPrice !== undefined && (
                            <div className="text-[10px] font-mono tabular-nums text-slate-500">
                              明細：{b.quantity}{b.unit} × ${b.unitPrice.toLocaleString()}
                            </div>
                          )}
                        </td>

                        {/* 本年度預算 */}
                        <td className="px-3 py-3.5 text-right whitespace-nowrap">
                          <div className="font-mono tabular-nums font-bold text-slate-900">
                            ${s.totalBudget.toLocaleString()}
                          </div>
                          {b.adjustedAmount !== 0 && (
                            <div className="text-[10px] font-mono tabular-nums text-amber-700">
                              含調整 {b.adjustedAmount > 0 ? '+' : ''}
                              {b.adjustedAmount.toLocaleString()}
                            </div>
                          )}
                        </td>

                        {/* 去年額度與實支率 */}
                        <td className="px-3 py-3.5 text-right whitespace-nowrap">
                          {b.lastYearApproved ? (
                            <div className="space-y-0.5">
                              <div className="font-mono tabular-nums text-slate-700">
                                ${b.lastYearApproved.toLocaleString()}
                              </div>
                              <div className="text-[10px] font-mono tabular-nums text-slate-500">
                                實支 {s.lastYearExecutionRate ?? '-'}%
                                {s.yoyDiffPercent !== undefined && (
                                  <span className={s.yoyDiffPercent >= 0 ? ' text-indigo-600 ml-1' : ' text-rose-600 ml-1'}>
                                    ({s.yoyDiffPercent >= 0 ? '+' : ''}{s.yoyDiffPercent}%)
                                  </span>
                                )}
                              </div>
                            </div>
                          ) : (
                            <span className="text-slate-400">新興計畫</span>
                          )}
                        </td>

                        {/* 關聯採購標案列表 */}
                        <td className="px-4 py-3.5 space-y-1.5">
                          {s.linkedCases.length === 0 ? (
                            <span className="text-[11px] text-slate-400">尚未綁定採購案件</span>
                          ) : (
                            s.linkedCases.map(c => (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() => onOpenCaseDetail(c, 'billing')}
                                className="w-full text-left p-2 rounded-xl border border-slate-200 bg-white hover:border-indigo-300 hover:bg-indigo-50/30 transition-colors flex items-center justify-between gap-2"
                                title="點擊檢視採購案與履約分期核銷"
                              >
                                <div className="min-w-0">
                                  <div className="font-mono font-bold text-[10px] text-indigo-700">
                                    {c.caseNumber} · {c.currentStageName}
                                  </div>
                                  <div className="text-[11px] font-semibold text-slate-800 truncate">
                                    {c.caseName}
                                  </div>
                                </div>
                                <ExternalLink className="w-3 h-3 text-slate-400 shrink-0" />
                              </button>
                            ))
                          )}
                        </td>

                        {/* 採購佔用金額 */}
                        <td className="px-3 py-3.5 text-right whitespace-nowrap">
                          <div className="font-mono tabular-nums font-bold text-indigo-700">
                            ${s.committedAmount.toLocaleString()}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                            動支 {s.commitRate}%
                          </div>
                          {s.contractSavings > 0 && (
                            <div className="text-[10px] text-emerald-700 font-mono tabular-nums">
                              標餘 ${s.contractSavings.toLocaleString()}
                            </div>
                          )}
                        </td>

                        {/* 實支核銷使用率 */}
                        <td className="px-3 py-3.5">
                          <div className="flex items-center justify-between font-mono tabular-nums">
                            <span className="font-bold text-emerald-700">${s.reimbursedAmount.toLocaleString()}</span>
                            <span className="font-bold text-slate-800">{s.executionRate}%</span>
                          </div>
                          <div className="w-full bg-slate-100 rounded-full h-1.5 mt-1.5 overflow-hidden">
                            <div
                              className={`h-1.5 rounded-full ${
                                s.executionRate >= (b.targetUtilizationRate || 95)
                                  ? 'bg-emerald-600'
                                  : s.executionRate >= 50
                                  ? 'bg-indigo-600'
                                  : 'bg-amber-500'
                              }`}
                              style={{ width: `${Math.min(100, s.executionRate)}%` }}
                            />
                          </div>
                          <div className="text-[10px] text-slate-500 mt-1">
                            目標 {b.targetUtilizationRate}% · 未付 ${s.unpaidCommitted.toLocaleString()}
                          </div>
                        </td>

                        {/* 剩餘可用額度 */}
                        <td className="px-3 py-3.5 text-right whitespace-nowrap">
                          <div
                            className={`font-mono tabular-nums font-bold ${
                              isOverCommitted ? 'text-rose-600' : 'text-slate-900'
                            }`}
                          >
                            ${s.remainingAvailable.toLocaleString()}
                          </div>
                          {isOverCommitted && (
                            <div className="text-[10px] text-rose-600 font-bold">超額佔用警示</div>
                          )}
                        </td>

                        {/* 操作 */}
                        <td className="px-4 py-3.5 text-right whitespace-nowrap">
                          <div className="flex items-center justify-end gap-1">
                            {onCreateCaseFromBudget && canCreateCase && (
                              <button
                                type="button"
                                onClick={() => onCreateCaseFromBudget(b)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg transition-colors"
                                title="依此預算項目建置採購案與分期核銷排程"
                              >
                                <Plus className="w-3 h-3" />
                                <span>建置採購/核銷</span>
                              </button>
                            )}
                            {canManageBudgets && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => onEditBudget(b)}
                                  className="p-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
                                  title="編輯預算額度與階層"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedBudgetIds(prev => prev.filter(id => id !== b.id));
                                    onDeleteBudget(b.id);
                                  }}
                                  className="p-1.5 text-slate-500 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                                  title="刪除此預算項目"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                            {!canCreateCase && !canManageBudgets && (
                              <span className="text-[10px] text-slate-400">唯讀</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 子視角 2：跨案件定期履約核銷明細表（按月/季/半年付款總控） */}
      {subView === 'reimbursements' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-bold text-slate-800 text-sm">
                {selectedYear} 年度跨案件履約分期計價與核銷進度清單
              </div>
              <div className="text-[11px] text-slate-500">
                登記核銷撥付後，將即時同步更新該預算科目的「實支核銷使用率」與「應付未付餘額」
              </div>
            </div>

            <div className="flex items-center gap-1 bg-white p-1 border border-slate-200 rounded-xl text-xs max-w-full overflow-x-auto">
              <button
                type="button"
                onClick={() => setReimburseFilter('active')}
                className={`px-3 py-1.5 rounded-lg font-bold whitespace-nowrap shrink-0 ${
                  reimburseFilter === 'active' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                待辦與審核中
              </button>
              <button
                type="button"
                onClick={() => setReimburseFilter('paid')}
                className={`px-3 py-1.5 rounded-lg font-bold whitespace-nowrap shrink-0 ${
                  reimburseFilter === 'paid' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                已核銷撥付
              </button>
              <button
                type="button"
                onClick={() => setReimburseFilter('all')}
                className={`px-3 py-1.5 rounded-lg font-bold whitespace-nowrap shrink-0 ${
                  reimburseFilter === 'all' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                全部期別
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
                <tr>
                  <th className="px-4 py-3">採購案 / 歸屬預算</th>
                  <th className="px-3 py-3">期別說明</th>
                  <th className="px-3 py-3">預定查驗日</th>
                  <th className="px-3 py-3">15日法定付款限</th>
                  <th className="px-3 py-3 text-right">契約應付 / 實支額</th>
                  <th className="px-3 py-3">憑證字號</th>
                  <th className="px-3 py-3">目前狀態</th>
                  <th className="px-4 py-3 text-right">快速核銷作業</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredInstallments.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                      此篩選條件下尚無履約分期計價紀錄，可至案件詳情「履約分期與核銷」分頁一鍵產生按月／按季排程。
                    </td>
                  </tr>
                ) : (
                  filteredInstallments.map(({ caseItem, budgetCode, installment, payDeadlineDiff }) => {
                    const isPaid = installment.status === 'paid';
                    const isReimbursing = installment.status === 'reimbursing';
                    const isUrgentPay =
                      isReimbursing && payDeadlineDiff !== undefined && payDeadlineDiff <= 5;

                    return (
                      <tr key={installment.id} className="hover:bg-slate-50 transition-colors">
                        <td className="px-4 py-3 max-w-xs">
                          <button
                            type="button"
                            onClick={() => onOpenCaseDetail(caseItem, 'billing')}
                            className="text-left hover:text-indigo-700"
                          >
                            <div className="font-mono font-bold text-[10px] text-indigo-700">
                              {caseItem.caseNumber} {budgetCode ? `· 預算 ${budgetCode}` : ''}
                            </div>
                            <div className="font-semibold text-slate-900 truncate max-w-[210px]">
                              {caseItem.caseName}
                            </div>
                          </button>
                        </td>
                        <td className="px-3 py-3 font-medium text-slate-800">{installment.periodLabel}</td>
                        <td className="px-3 py-3 font-mono tabular-nums text-slate-600">{installment.dueDate}</td>
                        <td className="px-3 py-3 font-mono tabular-nums">
                          {installment.statutoryPayDeadline ? (
                            <span className={isUrgentPay ? 'text-rose-700 font-bold' : 'text-slate-700'}>
                              {installment.statutoryPayDeadline}
                              {!isPaid && payDeadlineDiff !== undefined && (
                                <span className="ml-1 text-[10px]">
                                  ({payDeadlineDiff < 0 ? `逾 ${Math.abs(payDeadlineDiff)} 天` : `剩 ${payDeadlineDiff} 天`})
                                </span>
                              )}
                            </span>
                          ) : (
                            <span className="text-slate-400">未收單據</span>
                          )}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                          <div className="text-slate-800 font-bold">${installment.plannedAmount.toLocaleString()}</div>
                          {installment.reimbursedAmount > 0 && (
                            <div className="text-[10px] text-emerald-700">
                              實支 ${installment.reimbursedAmount.toLocaleString()}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3 font-mono text-[11px] text-slate-600">
                          {installment.voucherNo || '-'}
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap font-bold">
                          {isPaid ? (
                            <span className="text-emerald-700 inline-flex items-center gap-1">
                              <CheckCircle2 className="w-3.5 h-3.5" /> 已核銷撥付
                            </span>
                          ) : isReimbursing ? (
                            <span className="text-amber-700 inline-flex items-center gap-1">
                              <Clock className="w-3.5 h-3.5" /> 審核撥付中
                            </span>
                          ) : installment.status === 'pending_review' ? (
                            <span className="text-indigo-700">待查驗請款</span>
                          ) : (
                            <span className="text-slate-500">尚未到期</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {!isPaid && (canManageBilling ? canManageBilling(caseItem) : true) && (
                              <button
                                type="button"
                                onClick={() => {
                                  const today = formatDate(new Date());
                                  onUpdateInstallment(caseItem.id, installment.id, {
                                    inspectionDate: installment.inspectionDate || today,
                                    invoiceReceivedDate: installment.invoiceReceivedDate || today,
                                    reimbursedDate: today,
                                    reimbursedAmount: installment.plannedAmount,
                                    voucherNo:
                                      installment.voucherNo && !installment.voucherNo.includes('待核')
                                        ? installment.voucherNo
                                        : `消指電-${selectedYear}-P${String(installment.periodIndex).padStart(2, '0')}`,
                                    status: 'paid'
                                  });
                                }}
                                className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold text-[11px]"
                              >
                                一鍵核銷撥付
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onOpenCaseDetail(caseItem, 'billing')}
                              className="px-2.5 py-1 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-lg font-semibold text-[11px]"
                            >
                              {(canManageBilling ? canManageBilling(caseItem) : true) ? '明細編輯' : '檢視明細'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 子視角 3：預算法流用 20% 上限互動試算 + 網頁管理工作流評估指南 */}
      {canViewTransferCalc && subView === 'transfer_calc' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* 左側：科目流用試算器 */}
          <div className="lg:col-span-6 bg-white p-5 rounded-2xl border border-slate-200 space-y-4">
            <div className="flex items-center gap-2 text-slate-900 font-bold text-sm">
              <ArrowRightLeft className="w-4 h-4 text-indigo-600" />
              <span>《預算法》第63條 科目流用 20% 上限互動試算</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="min-w-0">
                <label className="block font-bold text-slate-700 mb-1">流出科目（減少預算）</label>
                <select
                  value={sourceBudgetId || yearSummaries[0]?.budget.id || ''}
                  onChange={(e) => setSourceBudgetId(e.target.value)}
                  className="w-full min-w-0 px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-medium"
                >
                  {yearSummaries.map(s => (
                    <option key={s.budget.id} value={s.budget.id}>
                      [{s.budget.accountType}] {s.budget.budgetCode} {s.budget.subjectName}
                    </option>
                  ))}
                </select>
              </div>

              <div className="min-w-0">
                <label className="block font-bold text-slate-700 mb-1">流入科目（增加預算）</label>
                <select
                  value={targetBudgetId || yearSummaries[1]?.budget.id || yearSummaries[0]?.budget.id || ''}
                  onChange={(e) => setTargetBudgetId(e.target.value)}
                  className="w-full min-w-0 px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-medium"
                >
                  {yearSummaries.map(s => (
                    <option key={s.budget.id} value={s.budget.id}>
                      [{s.budget.accountType}] {s.budget.budgetCode} {s.budget.subjectName}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">擬辦理流用金額 (NTD)</label>
              <input
                type="number"
                step={1000}
                min={0}
                value={transferAmount}
                onChange={(e) => setTransferAmount(Number(e.target.value) || 0)}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-mono tabular-nums font-bold text-slate-900 text-sm"
              />
            </div>

            {transferCheck && (
              <div
                className={`p-4 rounded-2xl border text-xs space-y-2 ${
                  transferCheck.isLegal
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-rose-50 border-rose-200 text-rose-900'
                }`}
              >
                <div className="font-bold flex items-center gap-1.5 text-sm">
                  {transferCheck.isLegal ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      <span>符合《預算法》流用上限與門別規定，可簽陳會辦會計室</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-4 h-4 text-rose-600" />
                      <span>違反流用控管規則，不可直接辦理流用</span>
                    </>
                  )}
                </div>

                <ul className="space-y-1 text-[11px] font-mono tabular-nums">
                  <li>
                    • 流出科目限額 (-20%)：最高可流出 ${transferCheck.maxOutflow.toLocaleString()}，目前剩餘可用額 $
                    {transferCheck.src.remainingAvailable.toLocaleString()}
                  </li>
                  <li>
                    • 流入科目限額 (+20%)：最高可流入 ${transferCheck.maxInflow.toLocaleString()}
                  </li>
                  {transferCheck.sameSubject && <li className="font-bold">• 不可選擇相同預算科目互為流出/流入。</li>}
                  {!transferCheck.sameAccountType && (
                    <li className="font-bold">
                      • 違反門別限制：「{transferCheck.src.budget.accountType}」與「
                      {transferCheck.tgt.budget.accountType}」依法不得相互流用！
                    </li>
                  )}
                  {transferCheck.exceedsOutflow && <li className="font-bold">• 超過流出科目原預算 20% 法定上限。</li>}
                  {transferCheck.exceedsInflow && <li className="font-bold">• 超過流入科目原預算 20% 法定上限。</li>}
                  {transferCheck.exceedsAvailable && <li className="font-bold">• 超過流出科目「尚未動支可用餘額」。</li>}
                </ul>
              </div>
            )}
          </div>

          {/* 右側：消防局電信股網頁管理工作流評估與預算法規摘要 */}
          <div className="lg:col-span-6 bg-white p-5 rounded-2xl border border-slate-200 space-y-4 text-xs">
            <div className="flex items-center gap-2 text-slate-900 font-bold text-sm">
              <TrendingUp className="w-4 h-4 text-emerald-600" />
              <span>電信股年度預算「網頁匯入與管理流暢度」建議架構</span>
            </div>

            <div className="space-y-2.5 text-slate-700 leading-relaxed">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <div className="font-bold text-slate-900">1. 最佳匯入模式：Excel 貼上解析 + 去年度一鍵結轉</div>
                <p className="mt-1 text-[11px] text-slate-600">
                  市府會計／歲計系統匯出的預算表多為 Excel 格式。相較於逐欄表單輸入，本系統採用「複製貼上 TSV 自動解析」與「從 114 年度經常性項目一鍵結轉」雙軌並用，開年度只需 30 秒即可建立全股預算，且自動以年度＋代碼執行覆蓋更新（Upsert）。
                </p>
              </div>

              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <div className="font-bold text-slate-900">2. 三層即時計算不重複建檔（Single Source of Truth）</div>
                <p className="mt-1 text-[11px] text-slate-600">
                  「預算額度」只管核定與流用，「採購案件」只要選定歸屬預算科目，「履約分期」只要記錄按月/季/半年核銷金額，系統自動推算標餘款釋放、發包佔用率與實支使用率，免除手工更新多張 Excel 的誤差。
                </p>
              </div>
            </div>

            <div className="pt-2 border-t border-slate-100 space-y-2">
              <div className="font-bold text-slate-800 flex items-center justify-between">
                <span>預算法與公款核銷重要法規（共 {BUDGET_STATUTORY_RULES.length} 項）</span>
                <button
                  type="button"
                  onClick={onOpenStatutoryModal}
                  className="text-indigo-600 hover:underline font-bold"
                >
                  開啟完整法規速查 ➔
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {BUDGET_STATUTORY_RULES.slice(0, 4).map(rule => (
                  <div key={rule.id} className="p-2.5 rounded-xl border border-slate-200 bg-white">
                    <div className="font-bold text-slate-900 truncate">{rule.title}</div>
                    <div className="text-[10px] font-mono text-indigo-700 mt-0.5">{rule.standardDays}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

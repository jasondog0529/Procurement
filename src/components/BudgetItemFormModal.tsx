/**
 * @file src/components/BudgetItemFormModal.tsx
 * @description 新增／編輯單筆機關年度預算項目表單視窗。
 * 支援依臺北市政府消防局預算書 PDF 結構建置完整支應階層：
 * 「業務計畫 (消防業務-消防工作) - 分支計畫 (08救災救護指揮業務) - 一級用途別 (2000業務費) - 二級用途別 - 最後支應中文細目」，
 * 並支援單位 × 數量 × 單價自動試算核定額度、追加減／流用調整數及去年度對照數據。
 */
import React, { useEffect, useState } from 'react';
import { BudgetAccountType, BudgetItem } from '../types/procurement';
import {
  buildBudgetHierarchySource,
  PDF_116_DEFAULT_BRANCH,
  PDF_116_DEFAULT_PREFIX,
  PDF_116_DEFAULT_PRIMARY,
  PDF_116_SECONDARY_OPTIONS
} from '../services/budgetDefaults';
import { Calculator, DollarSign, Layers, Plus, Save, X } from 'lucide-react';

interface BudgetItemFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (item: BudgetItem) => void;
  editingItem?: BudgetItem | null;
  defaultFiscalYear: number;
}

export const BudgetItemFormModal: React.FC<BudgetItemFormModalProps> = ({
  isOpen,
  onClose,
  onSave,
  editingItem,
  defaultFiscalYear
}) => {
  const [fiscalYear, setFiscalYear] = useState<number>(defaultFiscalYear);
  const [budgetCode, setBudgetCode] = useState<string>('');
  const [codeManuallyEdited, setCodeManuallyEdited] = useState<boolean>(false);

  // PDF 階層結構欄位
  const [planPrefix, setPlanPrefix] = useState<string>(PDF_116_DEFAULT_PREFIX);
  const [branchPlan, setBranchPlan] = useState<string>(PDF_116_DEFAULT_BRANCH);
  const [primaryCategory, setPrimaryCategory] = useState<string>(PDF_116_DEFAULT_PRIMARY);
  const [secondaryCategory, setSecondaryCategory] = useState<string>('2069設施及機械設備養護費');
  const [customSecondary, setCustomSecondary] = useState<string>('');
  const [subjectName, setSubjectName] = useState<string>('');
  const [budgetSource, setBudgetSource] = useState<string>('');
  const [sourceManuallyEdited, setSourceManuallyEdited] = useState<boolean>(false);

  // 單位、數量與單價
  const [unit, setUnit] = useState<string>('年');
  const [quantity, setQuantity] = useState<number>(1);
  const [unitPrice, setUnitPrice] = useState<number>(1000000);

  const [accountType, setAccountType] = useState<BudgetAccountType>('經常門');
  const [approvedAmount, setApprovedAmount] = useState<number>(1000000);
  const [adjustedAmount, setAdjustedAmount] = useState<number>(0);
  const [lastYearApproved, setLastYearApproved] = useState<number | undefined>(undefined);
  const [lastYearExecuted, setLastYearExecuted] = useState<number | undefined>(undefined);
  const [targetUtilizationRate, setTargetUtilizationRate] = useState<number>(95);
  const [isRecurring, setIsRecurring] = useState<boolean>(true);
  const [notes, setNotes] = useState<string>('');

  const effectiveSecondary =
    secondaryCategory === '__custom__' ? customSecondary : secondaryCategory;

  const suggestBudgetCode = (yr: number, secCat: string) => {
    const secNumMatch = secCat.match(/^(\d{4})/);
    const secCode = secNumMatch ? secNumMatch[1] : '2000';
    const branchMatch = branchPlan.match(/^(\d{2})/);
    const branchCode = branchMatch ? branchMatch[1] : '08';
    const randSeq = String(Math.floor(Math.random() * 80 + 10));
    return `${yr}-${branchCode}-2000-${secCode}-${randSeq}`;
  };

  useEffect(() => {
    if (!isOpen) return;

    if (editingItem) {
      setFiscalYear(editingItem.fiscalYear);
      setBudgetCode(editingItem.budgetCode);
      setCodeManuallyEdited(true);

      const prefix = editingItem.planPrefix || PDF_116_DEFAULT_PREFIX;
      const branch = editingItem.branchPlan || PDF_116_DEFAULT_BRANCH;
      const primary = editingItem.primaryCategory || PDF_116_DEFAULT_PRIMARY;
      const sec = editingItem.secondaryCategory || '';
      const isPresetSec = (PDF_116_SECONDARY_OPTIONS as readonly string[]).includes(sec);

      setPlanPrefix(prefix);
      setBranchPlan(branch);
      setPrimaryCategory(primary);
      if (isPresetSec) {
        setSecondaryCategory(sec);
        setCustomSecondary('');
      } else if (sec) {
        setSecondaryCategory('__custom__');
        setCustomSecondary(sec);
      } else {
        setSecondaryCategory('2069設施及機械設備養護費');
        setCustomSecondary('');
      }

      setSubjectName(editingItem.subjectName);
      setBudgetSource(editingItem.budgetSource);
      setSourceManuallyEdited(true);

      setUnit(editingItem.unit || '年');
      setQuantity(editingItem.quantity ?? 1);
      setUnitPrice(editingItem.unitPrice ?? editingItem.approvedAmount);

      setAccountType(editingItem.accountType);
      setApprovedAmount(editingItem.approvedAmount);
      setAdjustedAmount(editingItem.adjustedAmount || 0);
      setLastYearApproved(editingItem.lastYearApproved);
      setLastYearExecuted(editingItem.lastYearExecuted);
      setTargetUtilizationRate(editingItem.targetUtilizationRate ?? 95);
      setIsRecurring(editingItem.isRecurring);
      setNotes(editingItem.notes || '');
    } else {
      const defaultSec = '2069設施及機械設備養護費';
      setFiscalYear(defaultFiscalYear);
      setPlanPrefix(PDF_116_DEFAULT_PREFIX);
      setBranchPlan(PDF_116_DEFAULT_BRANCH);
      setPrimaryCategory(PDF_116_DEFAULT_PRIMARY);
      setSecondaryCategory(defaultSec);
      setCustomSecondary('');
      setSubjectName('');
      setCodeManuallyEdited(false);
      setSourceManuallyEdited(false);
      setBudgetCode(
        `${defaultFiscalYear}-08-2000-2069-${String(Math.floor(Math.random() * 80 + 10))}`
      );
      setBudgetSource(
        buildBudgetHierarchySource({
          planPrefix: PDF_116_DEFAULT_PREFIX,
          branchPlan: PDF_116_DEFAULT_BRANCH,
          primaryCategory: PDF_116_DEFAULT_PRIMARY,
          secondaryCategory: defaultSec,
          subjectName: ''
        })
      );
      setUnit('年');
      setQuantity(1);
      setUnitPrice(1000000);
      setAccountType('經常門');
      setApprovedAmount(1000000);
      setAdjustedAmount(0);
      setLastYearApproved(undefined);
      setLastYearExecuted(undefined);
      setTargetUtilizationRate(95);
      setIsRecurring(true);
      setNotes('');
    }
  }, [editingItem, defaultFiscalYear, isOpen]);

  // 自動組合完整 PDF 支應階層字串（除非使用者手動覆寫）
  useEffect(() => {
    if (sourceManuallyEdited) return;
    const composed = buildBudgetHierarchySource({
      planPrefix,
      branchPlan,
      primaryCategory,
      secondaryCategory: effectiveSecondary,
      subjectName
    });
    setBudgetSource(composed);
  }, [planPrefix, branchPlan, primaryCategory, effectiveSecondary, subjectName, sourceManuallyEdited]);

  if (!isOpen) return null;

  const handlePrimaryChange = (val: string) => {
    setPrimaryCategory(val);
    setSourceManuallyEdited(false);
    if (val.startsWith('3000')) {
      setAccountType('資本門');
    } else if (val.startsWith('2000')) {
      setAccountType('經常門');
    }
  };

  const handleSecondaryChange = (val: string) => {
    setSecondaryCategory(val);
    setSourceManuallyEdited(false);
    if (!codeManuallyEdited && val !== '__custom__') {
      setBudgetCode(suggestBudgetCode(fiscalYear, val));
    }
  };

  const handleApplyUnitMultiplication = () => {
    const calc = Math.max(0, Math.round((Number(quantity) || 0) * (Number(unitPrice) || 0)));
    setApprovedAmount(calc);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!budgetCode.trim() || !subjectName.trim()) {
      return;
    }

    const finalSource =
      budgetSource.trim() ||
      buildBudgetHierarchySource({
        planPrefix,
        branchPlan,
        primaryCategory,
        secondaryCategory: effectiveSecondary,
        subjectName
      });

    const item: BudgetItem = {
      id: editingItem
        ? editingItem.id
        : `budget-${fiscalYear}-${budgetCode.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${Date.now()}`,
      fiscalYear: Number(fiscalYear),
      budgetCode: budgetCode.trim(),
      subjectName: subjectName.trim(),
      accountType,
      planPrefix: planPrefix.trim() || undefined,
      branchPlan: branchPlan.trim() || undefined,
      primaryCategory: primaryCategory.trim() || undefined,
      secondaryCategory: effectiveSecondary.trim() || undefined,
      budgetSource: finalSource,
      unit: unit.trim() || undefined,
      quantity: Number(quantity) > 0 ? Number(quantity) : undefined,
      unitPrice: Number(unitPrice) >= 0 ? Number(unitPrice) : undefined,
      approvedAmount: Math.max(0, Number(approvedAmount) || 0),
      adjustedAmount: Number(adjustedAmount) || 0,
      lastYearApproved: lastYearApproved !== undefined ? Math.max(0, Number(lastYearApproved) || 0) : undefined,
      lastYearExecuted: lastYearExecuted !== undefined ? Math.max(0, Number(lastYearExecuted) || 0) : undefined,
      targetUtilizationRate: Math.min(100, Math.max(0, Number(targetUtilizationRate) || 95)),
      isRecurring,
      notes: notes.trim() || undefined,
      updatedAt: new Date().toISOString()
    };

    onSave(item);
    onClose();
  };

  const totalAvailable = (Number(approvedAmount) || 0) + (Number(adjustedAmount) || 0);
  const multipliedTotal = Math.max(0, Math.round((Number(quantity) || 0) * (Number(unitPrice) || 0)));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="bg-white rounded-2xl sm:rounded-3xl max-w-3xl w-full shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col">
        {/* 視窗頁首 */}
        <div className="p-4 sm:p-5 bg-slate-900 text-white flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 sm:p-2.5 rounded-xl bg-white/10 text-emerald-300 shrink-0">
              <DollarSign className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-sm sm:text-base truncate">
                {editingItem ? '編輯年度預算項目與支應階層' : '建置年度預算項目（PDF 階層科目）'}
              </h3>
              <p className="text-xs text-slate-300 truncate">
                臺北市政府消防局救災救護指揮中心電信股 ‧ 消防業務-消防工作-08救災救護指揮業務
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 hover:bg-white/10 rounded-xl text-white/80 hover:text-white transition-colors shrink-0"
            aria-label="關閉視窗"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 表單主體 */}
        <form onSubmit={handleSubmit} className="p-4 sm:p-6 overflow-y-auto space-y-5 flex-1 text-slate-800 text-xs">
          {/* 第一列：年度、科目代碼、經費門別 */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
            <div className="sm:col-span-3">
              <label className="block font-bold text-slate-700 mb-1">會計年度 (民國年) *</label>
              <input
                type="number"
                required
                min={110}
                max={130}
                value={fiscalYear}
                onChange={(e) => {
                  const yr = Number(e.target.value);
                  setFiscalYear(yr);
                  if (!codeManuallyEdited && effectiveSecondary) {
                    setBudgetCode(suggestBudgetCode(yr, effectiveSecondary));
                  }
                }}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-mono tabular-nums font-bold text-slate-900"
              />
            </div>
            <div className="sm:col-span-4">
              <label className="block font-bold text-slate-700 mb-1">預算科目代碼 *</label>
              <input
                type="text"
                required
                value={budgetCode}
                onChange={(e) => {
                  setCodeManuallyEdited(true);
                  setBudgetCode(e.target.value);
                }}
                placeholder="例: 116-08-2000-2069-01"
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-mono font-bold text-slate-900"
              />
            </div>
            <div className="sm:col-span-5">
              <label className="block font-bold text-slate-700 mb-1">經費門別（預算法流用控管）*</label>
              <select
                value={accountType}
                onChange={(e) => setAccountType(e.target.value as BudgetAccountType)}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900"
              >
                <option value="經常門">經常門（2000業務費：維護、通訊、消耗品）</option>
                <option value="資本門">資本門（3000設備及投資：硬體購置、工程）</option>
              </select>
            </div>
          </div>

          {/* 消防局預算書 PDF 階層建置區塊 */}
          <div className="p-4 bg-indigo-50/60 rounded-2xl border border-indigo-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-indigo-950 flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-indigo-600" />
                <span>歲出計畫階層結構（對齊消防局預算案書 PDF 格式）</span>
              </span>
              {sourceManuallyEdited && (
                <button
                  type="button"
                  onClick={() => setSourceManuallyEdited(false)}
                  className="text-[11px] font-bold text-indigo-700 hover:underline"
                >
                  恢復自動組合階層路徑
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <div className="sm:col-span-4">
                <label className="block font-bold text-slate-700 mb-1">最左欄業務工作計畫</label>
                <input
                  type="text"
                  value={planPrefix}
                  onChange={(e) => {
                    setSourceManuallyEdited(false);
                    setPlanPrefix(e.target.value);
                  }}
                  placeholder="消防業務-消防工作"
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-slate-900 font-semibold"
                />
              </div>

              <div className="sm:col-span-4">
                <label className="block font-bold text-slate-700 mb-1">分支計畫代碼與名稱</label>
                <input
                  type="text"
                  value={branchPlan}
                  onChange={(e) => {
                    setSourceManuallyEdited(false);
                    setBranchPlan(e.target.value);
                  }}
                  placeholder="08救災救護指揮業務"
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-slate-900 font-semibold"
                />
              </div>

              <div className="sm:col-span-4">
                <label className="block font-bold text-slate-700 mb-1">一級用途別</label>
                <select
                  value={primaryCategory}
                  onChange={(e) => handlePrimaryChange(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-slate-900 font-semibold"
                >
                  <option value="2000業務費">2000業務費</option>
                  <option value="3000設備及投資">3000設備及投資</option>
                  <option value="4000獎補助費">4000獎補助費</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <div className="sm:col-span-5">
                <label className="block font-bold text-slate-700 mb-1">二級用途別代碼與名稱 *</label>
                <select
                  value={secondaryCategory}
                  onChange={(e) => handleSecondaryChange(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-slate-900 font-semibold"
                >
                  {PDF_116_SECONDARY_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                  <option value="__custom__">其他自訂二級用途別...</option>
                </select>
                {secondaryCategory === '__custom__' && (
                  <input
                    type="text"
                    value={customSecondary}
                    onChange={(e) => {
                      setSourceManuallyEdited(false);
                      setCustomSecondary(e.target.value);
                    }}
                    placeholder="輸入如：2084資訊軟體費"
                    className="mt-2 w-full px-3 py-2 bg-white border border-indigo-300 rounded-xl text-slate-900"
                  />
                )}
              </div>

              <div className="sm:col-span-7">
                <label className="block font-bold text-slate-700 mb-1">最後支應中文細目（項目名稱）*</label>
                <input
                  type="text"
                  required
                  value={subjectName}
                  onChange={(e) => {
                    setSourceManuallyEdited(false);
                    setSubjectName(e.target.value);
                  }}
                  placeholder="例：本局交換機維護費"
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-bold text-slate-900"
                />
              </div>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">
                完整支應科目路徑（自動組合，可微調）*
              </label>
              <input
                type="text"
                required
                value={budgetSource}
                onChange={(e) => {
                  setSourceManuallyEdited(true);
                  setBudgetSource(e.target.value);
                }}
                placeholder="消防業務-消防工作-08救災救護指揮業務-2000業務費-2069設施及機械設備養護費-本局交換機維護費"
                className="w-full px-3 py-2 bg-white border border-indigo-200 rounded-xl text-[11px] font-medium text-indigo-950"
              />
            </div>
          </div>

          {/* 單位 × 數量 × 單價 ＋ 額度與流用調整區塊 */}
          <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-800">單位數量單價明細與年度法定額度</span>
              <span className="font-mono tabular-nums font-bold text-indigo-700">
                可用總額：NT$ {totalAvailable.toLocaleString()}
              </span>
            </div>

            {/* 單位 / 數量 / 單價 */}
            <div className="grid grid-cols-2 sm:grid-cols-12 gap-3 items-end">
              <div className="col-span-1 sm:col-span-2">
                <label className="block font-bold text-slate-700 mb-1">單位</label>
                <input
                  type="text"
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                  placeholder="年 / 月 / 節"
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-slate-900 font-semibold"
                />
              </div>
              <div className="col-span-1 sm:col-span-2">
                <label className="block font-bold text-slate-700 mb-1">數量</label>
                <input
                  type="number"
                  min={1}
                  value={quantity}
                  onChange={(e) => setQuantity(Number(e.target.value))}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono tabular-nums text-slate-900"
                />
              </div>
              <div className="col-span-2 sm:col-span-4">
                <label className="block font-bold text-slate-700 mb-1">單價 (NTD)</label>
                <input
                  type="number"
                  min={0}
                  value={unitPrice}
                  onChange={(e) => setUnitPrice(Number(e.target.value))}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono tabular-nums text-slate-900"
                />
              </div>
              <div className="col-span-2 sm:col-span-4">
                <button
                  type="button"
                  onClick={handleApplyUnitMultiplication}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-800 rounded-xl font-bold transition-colors"
                >
                  <Calculator className="w-3.5 h-3.5" />
                  <span>套用乘積 (${multipliedTotal.toLocaleString()})</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-200">
              <div>
                <label className="block font-bold text-slate-700 mb-1">法定核定預算 (NTD) *</label>
                <input
                  type="number"
                  required
                  min={0}
                  step={100}
                  value={approvedAmount}
                  onChange={(e) => setApprovedAmount(Number(e.target.value))}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono tabular-nums font-bold text-slate-900"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">流用／追加減調整 (±NTD)</label>
                <input
                  type="number"
                  step={1000}
                  value={adjustedAmount}
                  onChange={(e) => setAdjustedAmount(Number(e.target.value))}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono tabular-nums text-slate-900"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">年度目標執行率 (%)</label>
                <input
                  type="number"
                  min={50}
                  max={100}
                  value={targetUtilizationRate}
                  onChange={(e) => setTargetUtilizationRate(Number(e.target.value))}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono tabular-nums text-slate-900"
                />
              </div>
            </div>
          </div>

          {/* 去年度實績對照區塊 */}
          <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-3">
            <div className="font-bold text-slate-800">去年度預算參照（選填，供跨年度編列與使用率比較）</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block font-bold text-slate-700 mb-1">去年度核定預算 (NTD)</label>
                <input
                  type="number"
                  min={0}
                  step={1000}
                  value={lastYearApproved ?? ''}
                  onChange={(e) => setLastYearApproved(e.target.value ? Number(e.target.value) : undefined)}
                  placeholder="留空表示本年度依 PDF 清冊編列"
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono tabular-nums text-slate-900"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">去年度實支執行金額 (NTD)</label>
                <input
                  type="number"
                  min={0}
                  step={1000}
                  value={lastYearExecuted ?? ''}
                  onChange={(e) => setLastYearExecuted(e.target.value ? Number(e.target.value) : undefined)}
                  placeholder="用於計算去年實際使用率"
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono tabular-nums text-slate-900"
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between p-3 bg-white border border-slate-200 rounded-xl">
            <div>
              <div className="font-bold text-slate-800">標記為「跨年度經常性預算項目」</div>
              <div className="text-[11px] text-slate-500">每年例行維運／通訊租費建議勾選，下年度可一鍵結轉編列</div>
            </div>
            <input
              type="checkbox"
              checked={isRecurring}
              onChange={(e) => setIsRecurring(e.target.checked)}
              className="w-4 h-4 accent-indigo-600 rounded"
            />
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">備註／主計編列說明</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="例：依據消防局116年度預算案書第63-64頁編列，按季/按月核銷。"
              className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900"
            />
          </div>

          <div className="pt-2 flex items-center justify-end gap-3 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-semibold transition-colors"
            >
              取消
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold transition-colors"
            >
              {editingItem ? <Save className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              <span>{editingItem ? '儲存預算變更' : '建置預算項目'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};


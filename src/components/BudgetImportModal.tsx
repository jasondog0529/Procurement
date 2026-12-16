/**
 * @file src/components/BudgetImportModal.tsx
 * @description 純本機離線年度預算匯入與跨年度結轉精靈（無需任何外部 API Key）。
 * 提供五種高效率預算建立模式：
 * 1. 歲出預算書 PDF 上傳辨識（歲出計畫說明提要與各項費用明細表，勾選後匯入）
 * 2. 電信股標準預算清冊快速建置（支援線上編修會計年度、科目代碼與金額後勾選匯入）
 * 3. Excel / 主計報表複製貼上解析（支援 Tab 分隔或逗號分隔）
 * 4. 標準 UTF-8 CSV 檔案上傳匯入與範本下載（採 Upsert 防重覆機制）
 * 5. 從去年度預算一鍵參照結轉（自動帶入去年度核定額與實支額作為編列基準）
 */
import React, { useEffect, useMemo, useState } from 'react';
import { BudgetItem } from '../types/procurement';
import {
  buildBudgetHierarchySource,
  generateBudgetCsvTemplate,
  get116FireTelcomBudgetItems,
  parseBudgetImportText,
  ParsedBudgetRow
} from '../services/budgetDefaults';
import {
  parseBudgetPdfFile,
  PdfBudgetCandidate
} from '../services/budgetPdfImport';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardPaste,
  CopyCheck,
  Download,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  History,
  ListChecks,
  Loader2,
  RotateCcw,
  Upload,
  X
} from 'lucide-react';

interface BudgetImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  targetYear: number;
  existingBudgets: BudgetItem[];
  onImportBudgets: (items: BudgetItem[]) => void;
}

export const BudgetImportModal: React.FC<BudgetImportModalProps> = ({
  isOpen,
  onClose,
  targetYear,
  existingBudgets,
  onImportBudgets
}) => {
  const [mode, setMode] = useState<'pdf' | 'preset' | 'paste' | 'csv' | 'carryover'>('pdf');
  // PDF 上傳辨識狀態
  const [pdfCandidates, setPdfCandidates] = useState<PdfBudgetCandidate[]>([]);
  const [pdfWarnings, setPdfWarnings] = useState<string[]>([]);
  const [pdfFiscalYear, setPdfFiscalYear] = useState<number>(0);
  const [pdfFileName, setPdfFileName] = useState<string>('');
  const [pdfParsing, setPdfParsing] = useState<boolean>(false);
  const [pdfError, setPdfError] = useState<string>('');
  const [selectedPdfIndexes, setSelectedPdfIndexes] = useState<number[]>([]);
  const [pdfBranchCode, setPdfBranchCode] = useState<string>('08');
  const [pdfBranchName, setPdfBranchName] = useState<string>('08救災救護指揮業務');
  const [pasteText, setPasteText] = useState<string>(
    `${targetYear}\t${targetYear}-08-2000-2069-06\t無線電中繼站設備維護費\t經常門\t消防業務-消防工作-08救災救護指揮業務-2000業務費-2069設施及機械設備養護費-無線電中繼站設備維護費\t980000\t950000\t932000\t是\t依實作核銷`
  );
  const [selectedCarryOverIds, setSelectedCarryOverIds] = useState<string[]>(() =>
    existingBudgets
      .filter(b => b.fiscalYear === targetYear - 1 && b.isRecurring)
      .map(b => b.id)
  );
  const [carryOverRatio, setCarryOverRatio] = useState<number>(100);

  // 本機標準預算清冊編修與勾選狀態
  const [presetYear, setPresetYear] = useState<number>(targetYear);
  const [presetItems, setPresetItems] = useState<BudgetItem[]>(() => get116FireTelcomBudgetItems());
  const [selectedPresetIds, setSelectedPresetIds] = useState<string[]>(() =>
    get116FireTelcomBudgetItems().map(i => i.id)
  );

  const rebuildPresetItemsForYear = (year: number) => {
    const base = get116FireTelcomBudgetItems();
    const nextYearStr = String(year);
    return base.map(item => ({
      ...item,
      id: item.id.replace('116', nextYearStr),
      fiscalYear: year,
      budgetCode: item.budgetCode.startsWith('116-')
        ? `${nextYearStr}-${item.budgetCode.slice(4)}`
        : item.budgetCode
    }));
  };

  useEffect(() => {
    if (!isOpen) return;
    setMode('pdf');
    setPdfCandidates([]);
    setPdfWarnings([]);
    setPdfFiscalYear(0);
    setPdfFileName('');
    setPdfParsing(false);
    setPdfError('');
    setSelectedPdfIndexes([]);
    const initialYear = targetYear || 116;
    const nextItems = rebuildPresetItemsForYear(initialYear);
    setPresetYear(initialYear);
    setPresetItems(nextItems);
    setSelectedPresetIds(nextItems.map(i => i.id));
    setSelectedCarryOverIds(
      existingBudgets
        .filter(b => b.fiscalYear === targetYear - 1 && b.isRecurring)
        .map(b => b.id)
    );
  }, [isOpen, targetYear, existingBudgets]);

  const parsedResult = useMemo(() => {
    if (!pasteText.trim()) return { rows: [] as ParsedBudgetRow[], errors: [] as string[] };
    return parseBudgetImportText(pasteText, targetYear);
  }, [pasteText, targetYear]);

  const prevYearItems = useMemo(() => {
    return existingBudgets.filter(b => b.fiscalYear === targetYear - 1);
  }, [existingBudgets, targetYear]);

  if (!isOpen) return null;

  const handleChangePresetYear = (nextYear: number) => {
    if (!Number.isFinite(nextYear) || nextYear < 100 || nextYear > 200) return;
    const oldYearStr = String(presetYear);
    const nextYearStr = String(nextYear);
    setPresetYear(nextYear);
    setPresetItems(prev =>
      prev.map(item => ({
        ...item,
        id: item.id.includes(`-${oldYearStr}-`)
          ? item.id.replace(`-${oldYearStr}-`, `-${nextYearStr}-`)
          : item.id,
        fiscalYear: nextYear,
        budgetCode: item.budgetCode.startsWith(`${oldYearStr}-`)
          ? `${nextYearStr}-${item.budgetCode.slice(oldYearStr.length + 1)}`
          : item.budgetCode
      }))
    );
    setSelectedPresetIds(prev =>
      prev.map(id =>
        id.includes(`-${oldYearStr}-`) ? id.replace(`-${oldYearStr}-`, `-${nextYearStr}-`) : id
      )
    );
  };

  const handleResetPresetItems = () => {
    const nextItems = rebuildPresetItemsForYear(presetYear);
    setPresetItems(nextItems);
    setSelectedPresetIds(nextItems.map(i => i.id));
  };

  const handleUpdatePresetRow = (id: string, patch: Partial<BudgetItem>) => {
    setPresetItems(prev =>
      prev.map(item => {
        if (item.id !== id) return item;
        const next = { ...item, ...patch };
        if (patch.subjectName !== undefined) {
          next.budgetSource = buildBudgetHierarchySource({
            planPrefix: next.planPrefix,
            branchPlan: next.branchPlan,
            primaryCategory: next.primaryCategory,
            secondaryCategory: next.secondaryCategory,
            subjectName: next.subjectName
          });
        }
        return next;
      })
    );
  };

  // 下載標準 CSV 匯入範本
  const handleDownloadTemplate = () => {
    const csv = generateBudgetCsvTemplate(targetYear);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `消防局電信股_${targetYear}年度預算匯入範本.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // 讀取本地 CSV 檔案並放入預覽解析區
  const handleCsvFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      setPasteText(content);
      setMode('paste');
    };
    reader.readAsText(file, 'UTF-8');
  };

  // 上傳歲出預算書 PDF 並辨識明細項目
  const handlePdfFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPdfParsing(true);
    setPdfError('');
    setPdfFileName(file.name);
    try {
      const result = await parseBudgetPdfFile(file);
      setPdfCandidates(result.candidates);
      setPdfWarnings(result.warnings);
      setPdfFiscalYear(result.fiscalYear);
      setSelectedPdfIndexes(result.candidates.map((_, idx) => idx));
    } catch (err) {
      setPdfCandidates([]);
      setPdfWarnings([]);
      setSelectedPdfIndexes([]);
      setPdfError(
        `PDF 解析失敗：${err instanceof Error ? err.message : String(err)}。請確認檔案為文字型歲出明細表 PDF。`
      );
    } finally {
      setPdfParsing(false);
    }
  };

  const togglePdfIndex = (idx: number) => {
    setSelectedPdfIndexes(prev =>
      prev.includes(idx) ? prev.filter(i => i !== idx) : [...prev, idx]
    );
  };

  // 匯入 PDF 勾選項目（採 Upsert 防重複）
  const handleConfirmPdfImport = () => {
    const selected = pdfCandidates.filter((_, idx) => selectedPdfIndexes.includes(idx));
    if (selected.length === 0) return;

    const nowIso = new Date().toISOString();
    const mapped: BudgetItem[] = selected.map(candidate => {
      const branchCode = candidate.branchCode || pdfBranchCode.trim() || '08';
      const branchPlan = candidate.branchName
        ? `${branchCode}${candidate.branchName}`
        : pdfBranchName.trim() || `${branchCode}救災救護指揮業務`;
      const budgetCode = `${candidate.fiscalYear}-${branchCode}-${candidate.primaryCode}-${candidate.secondaryCode}-${candidate.budgetCode.split('-').pop()}`;
      const existing = existingBudgets.find(
        b =>
          b.fiscalYear === candidate.fiscalYear &&
          b.budgetCode.toLowerCase() === budgetCode.toLowerCase()
      );
      const primaryCategory = `${candidate.primaryCode}${candidate.primaryName}`;
      const secondaryCategory = `${candidate.secondaryCode}${candidate.secondaryName}`;
      return {
        id: existing ? existing.id : `budget-${budgetCode.toLowerCase()}`,
        fiscalYear: candidate.fiscalYear,
        budgetCode,
        subjectName: candidate.subjectName,
        accountType: candidate.accountType,
        planPrefix: candidate.planPrefix,
        branchPlan,
        primaryCategory,
        secondaryCategory,
        budgetSource: buildBudgetHierarchySource({
          planPrefix: candidate.planPrefix,
          branchPlan,
          primaryCategory,
          secondaryCategory,
          subjectName: candidate.subjectName
        }),
        unit: candidate.unit,
        quantity: candidate.quantity,
        unitPrice: candidate.unitPrice,
        approvedAmount: candidate.approvedAmount,
        adjustedAmount: existing?.adjustedAmount ?? 0,
        lastYearApproved: existing?.lastYearApproved,
        lastYearExecuted: existing?.lastYearExecuted,
        targetUtilizationRate: existing?.targetUtilizationRate ?? 95,
        isRecurring: existing?.isRecurring ?? true,
        notes: candidate.notes,
        updatedAt: nowIso
      };
    });

    onImportBudgets(mapped);
    onClose();
  };

  // 匯入標準清冊勾選項目（採 Upsert 防重複）
  const handleConfirmPresetImport = () => {
    const selected = presetItems.filter(item => selectedPresetIds.includes(item.id));
    if (selected.length === 0) return;

    const nowIso = new Date().toISOString();
    const mapped = selected.map(item => {
      const existing = existingBudgets.find(
        b =>
          b.id === item.id ||
          (b.fiscalYear === item.fiscalYear &&
            b.budgetCode.toLowerCase() === item.budgetCode.toLowerCase())
      );
      return {
        ...item,
        id: existing ? existing.id : item.id,
        adjustedAmount: existing?.adjustedAmount ?? item.adjustedAmount ?? 0,
        lastYearApproved: existing?.lastYearApproved ?? item.lastYearApproved,
        lastYearExecuted: existing?.lastYearExecuted ?? item.lastYearExecuted,
        updatedAt: nowIso
      };
    });

    onImportBudgets(mapped);
    onClose();
  };

  // 確認執行文字解析匯入（支援同年度同代碼自動覆蓋更新 Upsert）
  const handleConfirmParsedImport = () => {
    if (parsedResult.rows.length === 0) return;

    const nowIso = new Date().toISOString();
    const mappedItems: BudgetItem[] = parsedResult.rows.map((row, idx) => {
      const existing = existingBudgets.find(
        b => b.fiscalYear === row.fiscalYear && b.budgetCode.toLowerCase() === row.budgetCode.toLowerCase()
      );
      return {
        id: existing
          ? existing.id
          : `budget-${row.fiscalYear}-${row.budgetCode.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${Date.now()}-${idx}`,
        fiscalYear: row.fiscalYear,
        budgetCode: row.budgetCode,
        subjectName: row.subjectName,
        accountType: row.accountType,
        planPrefix: existing?.planPrefix,
        branchPlan: existing?.branchPlan,
        primaryCategory: existing?.primaryCategory,
        secondaryCategory: existing?.secondaryCategory,
        budgetSource: row.budgetSource,
        unit: existing?.unit,
        quantity: existing?.quantity,
        unitPrice: existing?.unitPrice,
        approvedAmount: row.approvedAmount,
        adjustedAmount: existing?.adjustedAmount || 0,
        lastYearApproved: row.lastYearApproved,
        lastYearExecuted: row.lastYearExecuted,
        targetUtilizationRate: existing?.targetUtilizationRate ?? 95,
        isRecurring: row.isRecurring,
        notes: row.notes || existing?.notes,
        updatedAt: nowIso
      };
    });

    onImportBudgets(mappedItems);
    onClose();
  };

  // 確認執行從去年度一鍵結轉參照
  const handleConfirmCarryOver = () => {
    const selected = prevYearItems.filter(b => selectedCarryOverIds.includes(b.id));
    if (selected.length === 0) return;

    const nowIso = new Date().toISOString();
    const multiplier = Math.max(10, carryOverRatio) / 100;

    const carriedItems: BudgetItem[] = selected.map((prev, idx) => {
      const newCode = prev.budgetCode.includes(String(prev.fiscalYear))
        ? prev.budgetCode.replace(String(prev.fiscalYear), String(targetYear))
        : `${targetYear}-${prev.budgetCode}`;

      const existing = existingBudgets.find(
        b => b.fiscalYear === targetYear && b.budgetCode.toLowerCase() === newCode.toLowerCase()
      );

      const newAmount = Math.round((prev.approvedAmount * multiplier) / 1000) * 1000;
      const prevTotal = prev.approvedAmount + (prev.adjustedAmount || 0);

      return {
        id: existing
          ? existing.id
          : `budget-${targetYear}-${newCode.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${Date.now()}-${idx}`,
        fiscalYear: targetYear,
        budgetCode: newCode,
        subjectName: prev.subjectName,
        accountType: prev.accountType,
        planPrefix: prev.planPrefix,
        branchPlan: prev.branchPlan,
        primaryCategory: prev.primaryCategory,
        secondaryCategory: prev.secondaryCategory,
        budgetSource: prev.budgetSource,
        unit: prev.unit,
        quantity: prev.quantity,
        unitPrice: prev.unitPrice,
        approvedAmount: newAmount,
        adjustedAmount: 0,
        lastYearApproved: prevTotal,
        lastYearExecuted: prev.lastYearExecuted ?? prevTotal,
        targetUtilizationRate: prev.targetUtilizationRate || 95,
        isRecurring: prev.isRecurring,
        notes: `參照 ${prev.fiscalYear} 年度核定額 (${prevTotal.toLocaleString()} 元，調整比例 ${carryOverRatio}%) 結轉建立`,
        updatedAt: nowIso
      };
    });

    onImportBudgets(carriedItems);
    onClose();
  };

  const toggleCarryOverId = (id: string) => {
    setSelectedCarryOverIds(prev =>
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  };

  const togglePresetItemId = (id: string) => {
    setSelectedPresetIds(prev =>
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  };

  const missingPresetIds = presetItems
    .filter(
      item =>
        !existingBudgets.some(
          b =>
            b.id === item.id ||
            (b.fiscalYear === item.fiscalYear &&
              b.budgetCode.toLowerCase() === item.budgetCode.toLowerCase())
        )
    )
    .map(item => item.id);

  const selectedPresetTotalAmount = presetItems
    .filter(i => selectedPresetIds.includes(i.id))
    .reduce((sum, i) => sum + (i.approvedAmount || 0), 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="bg-white rounded-3xl max-w-5xl w-full shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="p-5 bg-slate-900 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-white/10 text-sky-300">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-base">
                {targetYear} 年度預算科目建置與跨年度結轉精靈
              </h3>
              <p className="text-xs text-slate-300">
                純本機快速建置，支援預算書 PDF 上傳辨識、電信股標準清冊套用、Excel 報表貼上解析、CSV 匯入與去年度結轉
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 hover:bg-white/10 rounded-xl text-white/80 hover:text-white transition-colors"
            aria-label="關閉視窗"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode Segmented Tabs */}
        <div className="px-6 pt-4 pb-2 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center gap-2 text-xs shrink-0">
          <button
            type="button"
            onClick={() => setMode('pdf')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl font-bold transition-colors ${
              mode === 'pdf'
                ? 'bg-indigo-600 text-white'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>1. 預算書 PDF 上傳辨識</span>
          </button>

          <button
            type="button"
            onClick={() => setMode('preset')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl font-bold transition-colors ${
              mode === 'preset'
                ? 'bg-indigo-600 text-white'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
            }`}
          >
            <ListChecks className="w-3.5 h-3.5" />
            <span>2. 電信股標準預算清冊 (15筆)</span>
          </button>

          <button
            type="button"
            onClick={() => setMode('paste')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl font-bold transition-colors ${
              mode === 'paste'
                ? 'bg-indigo-600 text-white'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
            }`}
          >
            <ClipboardPaste className="w-3.5 h-3.5" />
            <span>3. Excel / 主計報表貼上解析</span>
          </button>

          <button
            type="button"
            onClick={() => setMode('csv')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl font-bold transition-colors ${
              mode === 'csv'
                ? 'bg-indigo-600 text-white'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>4. 上傳 CSV / 下載範本</span>
          </button>

          <button
            type="button"
            onClick={() => setMode('carryover')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl font-bold transition-colors ${
              mode === 'carryover'
                ? 'bg-indigo-600 text-white'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>5. 參照去年度 ({targetYear - 1}) 結轉</span>
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1 text-slate-800 text-xs">
          {mode === 'pdf' && (
            <div className="space-y-4">
              <div className="p-6 border-2 border-dashed border-slate-300 rounded-2xl text-center space-y-3 bg-white">
                <FileText className="w-8 h-8 text-indigo-500 mx-auto" />
                <div className="font-bold text-slate-800 text-sm">
                  上傳歲出預算書 PDF（歲出計畫說明提要與各項費用明細表）
                </div>
                <p className="text-slate-500">
                  系統將自動辨識分支計畫、用途別科目與明細項目（單位／數量／單價／預算數／說明），
                  勾選要新增的項目後匯入。同年度相同科目代碼已存在時自動覆蓋更新，不會重複建立。
                </p>
                <label className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold cursor-pointer">
                  {pdfParsing ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Upload className="w-4 h-4" />
                  )}
                  <span>{pdfParsing ? '辨識中…' : '選擇 PDF 檔案'}</span>
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    onChange={handlePdfFileUpload}
                    disabled={pdfParsing}
                    className="hidden"
                  />
                </label>
                {pdfFileName && !pdfParsing && (
                  <div className="text-slate-500">
                    已上傳：<span className="font-semibold text-slate-700">{pdfFileName}</span>
                    {pdfFiscalYear > 0 && (
                      <span>
                        （辨識年度：民國 {pdfFiscalYear} 年度，共 {pdfCandidates.length} 筆明細）
                      </span>
                    )}
                  </div>
                )}
              </div>

              {pdfError && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl flex items-center gap-1.5 text-rose-800">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{pdfError}</span>
                </div>
              )}

              {pdfWarnings.length > 0 && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl space-y-1 text-amber-800">
                  {pdfWarnings.map((warning, i) => (
                    <div key={i} className="flex items-start gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{warning}</span>
                    </div>
                  ))}
                </div>
              )}

              {pdfCandidates.length > 0 && (
                <>
                  {pdfCandidates.some(c => !c.branchCode) && (
                    <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl flex flex-wrap items-center gap-3">
                      <span className="font-bold text-slate-700">
                        分支計畫標題前項目之歸屬：
                      </span>
                      <label className="inline-flex items-center gap-1.5">
                        <span>分支代碼</span>
                        <input
                          type="text"
                          value={pdfBranchCode}
                          onChange={(e) => setPdfBranchCode(e.target.value)}
                          className="w-14 px-2 py-1 bg-white border border-slate-300 rounded-lg font-mono font-bold text-center"
                        />
                      </label>
                      <label className="inline-flex items-center gap-1.5">
                        <span>分支計畫名稱</span>
                        <input
                          type="text"
                          value={pdfBranchName}
                          onChange={(e) => setPdfBranchName(e.target.value)}
                          className="w-52 px-2 py-1 bg-white border border-slate-300 rounded-lg font-bold"
                        />
                      </label>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-slate-800">
                      辨識結果（已選 {selectedPdfIndexes.length} / {pdfCandidates.length} 筆，合計{' '}
                      <strong className="font-mono tabular-nums">
                        NT${' '}
                        {pdfCandidates
                          .filter((_, idx) => selectedPdfIndexes.includes(idx))
                          .reduce((sum, c) => sum + c.approvedAmount, 0)
                          .toLocaleString()}
                      </strong>
                      ）
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setSelectedPdfIndexes(pdfCandidates.map((_, idx) => idx))}
                        className="px-2.5 py-1.5 bg-white hover:bg-indigo-100 border border-indigo-200 text-indigo-800 rounded-lg font-bold"
                      >
                        全選
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedPdfIndexes([])}
                        className="px-2.5 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 text-slate-600 rounded-lg font-bold"
                      >
                        全不選
                      </button>
                    </div>
                  </div>

                  <div className="border border-slate-200 rounded-2xl overflow-x-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
                        <tr>
                          <th className="px-3 py-2.5 w-10 text-center">選取</th>
                          <th className="px-3 py-2.5">科目代碼</th>
                          <th className="px-3 py-2.5">用途別 / 項目名稱</th>
                          <th className="px-3 py-2.5 text-right">單位 × 數量 × 單價</th>
                          <th className="px-3 py-2.5 text-right">預算數</th>
                          <th className="px-3 py-2.5 text-center">匯入動作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {pdfCandidates.map((candidate, idx) => {
                          const checked = selectedPdfIndexes.includes(idx);
                          const branchCode = candidate.branchCode || pdfBranchCode.trim() || '08';
                          const displayCode = `${candidate.fiscalYear}-${branchCode}-${candidate.primaryCode}-${candidate.secondaryCode}-${candidate.budgetCode.split('-').pop()}`;
                          const exists = existingBudgets.some(
                            b =>
                              b.fiscalYear === candidate.fiscalYear &&
                              b.budgetCode.toLowerCase() === displayCode.toLowerCase()
                          );
                          return (
                            <tr
                              key={idx}
                              onClick={() => togglePdfIndex(idx)}
                              className={`cursor-pointer transition-colors ${checked ? 'bg-indigo-50/40' : 'hover:bg-slate-50'}`}
                            >
                              <td className="px-3 py-2.5 text-center">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => {}}
                                  className="w-4 h-4 accent-indigo-600"
                                />
                              </td>
                              <td className="px-3 py-2.5 font-mono font-bold text-slate-900 whitespace-nowrap">
                                {displayCode}
                              </td>
                              <td className="px-3 py-2.5">
                                <div className="font-semibold text-slate-900">{candidate.subjectName}</div>
                                <div className="text-slate-500">
                                  {candidate.branchName
                                    ? `${branchCode}${candidate.branchName} · `
                                    : ''}
                                  {candidate.secondaryCode}
                                  {candidate.secondaryName} · {candidate.accountType}
                                </div>
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                                {candidate.unit} × {candidate.quantity.toLocaleString()} ×{' '}
                                {candidate.unitPrice.toLocaleString()}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono tabular-nums font-bold text-indigo-700">
                                {candidate.approvedAmount.toLocaleString()}
                              </td>
                              <td className="px-3 py-2.5 text-center whitespace-nowrap font-semibold">
                                {exists ? (
                                  <span className="text-amber-700">已建置 (覆蓋更新)</span>
                                ) : (
                                  <span className="text-emerald-700">新增項目</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {mode === 'preset' && (
            <div className="space-y-4">
              <div className="p-4 bg-indigo-50/70 border border-indigo-200 rounded-2xl flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 font-bold text-indigo-950">
                    <FileCheck2 className="w-4 h-4 text-indigo-600" />
                    <span>消防局 08 救災救護指揮業務（電信股）標準歲出預算明細 ({presetItems.length} 筆)</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-indigo-800">
                    <span className="inline-flex items-center gap-1.5">
                      <span>匯入歸屬會計年度（民國年）：</span>
                      <input
                        type="number"
                        min={100}
                        max={199}
                        value={presetYear}
                        onChange={(e) => handleChangePresetYear(Number(e.target.value))}
                        className="w-16 px-2 py-0.5 bg-white border border-indigo-300 rounded-lg font-mono font-bold text-indigo-950 text-center"
                      />
                    </span>
                    <span>
                      已選 {selectedPresetIds.length} 筆，合計{' '}
                      <strong className="font-mono tabular-nums">
                        NT$ {selectedPresetTotalAmount.toLocaleString()}
                      </strong>
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSelectedPresetIds(presetItems.map(i => i.id))}
                    className="px-2.5 py-1.5 bg-white hover:bg-indigo-100 border border-indigo-200 text-indigo-800 rounded-lg font-bold"
                  >
                    全選 ({presetItems.length})
                  </button>
                  {missingPresetIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedPresetIds(missingPresetIds)}
                      className="px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 rounded-lg font-bold"
                    >
                      僅選待建置 ({missingPresetIds.length})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedPresetIds([])}
                    className="px-2.5 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 text-slate-600 rounded-lg font-semibold"
                  >
                    清除選取
                  </button>
                  <button
                    type="button"
                    onClick={handleResetPresetItems}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 text-slate-600 rounded-lg"
                    title="還原預設金額與名稱"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>重設</span>
                  </button>
                </div>
              </div>

              <div className="border border-slate-200 rounded-2xl overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
                    <tr>
                      <th className="px-3 py-2.5 w-10 text-center">選取</th>
                      <th className="px-3 py-2.5">二級用途別 / 科目代碼</th>
                      <th className="px-3 py-2.5 min-w-[260px]">支應細目中文 (可直接編修) 與階層路徑</th>
                      <th className="px-3 py-2.5 whitespace-nowrap">單位 × 數量</th>
                      <th className="px-3 py-2.5 text-right">核定預算 (NTD)</th>
                      <th className="px-3 py-2.5 text-center">目前狀態</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {presetItems.map(item => {
                      const checked = selectedPresetIds.includes(item.id);
                      const exists = existingBudgets.some(
                        b =>
                          b.id === item.id ||
                          (b.fiscalYear === item.fiscalYear &&
                            b.budgetCode.toLowerCase() === item.budgetCode.toLowerCase())
                      );
                      return (
                        <tr
                          key={item.id}
                          onClick={() => togglePresetItemId(item.id)}
                          className={`cursor-pointer transition-colors ${
                            checked ? 'bg-indigo-50/40' : 'hover:bg-slate-50'
                          }`}
                        >
                          <td className="px-3 py-2.5 text-center">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {}}
                              className="w-4 h-4 accent-indigo-600"
                            />
                          </td>
                          <td
                            className="px-3 py-2.5 whitespace-nowrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="font-bold text-slate-800">{item.secondaryCategory || item.accountType}</div>
                            <input
                              type="text"
                              value={item.budgetCode}
                              onChange={(e) =>
                                handleUpdatePresetRow(item.id, { budgetCode: e.target.value })
                              }
                              className="mt-1 w-36 px-1.5 py-0.5 bg-white border border-slate-200 rounded font-mono text-[10px] text-slate-700"
                            />
                          </td>
                          <td
                            className="px-3 py-2.5 max-w-sm"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="text"
                              value={item.subjectName}
                              onChange={(e) =>
                                handleUpdatePresetRow(item.id, { subjectName: e.target.value })
                              }
                              className="w-full px-2 py-1 bg-white border border-slate-200 rounded-lg font-bold text-slate-900"
                            />
                            <div className="text-[10px] text-slate-500 truncate mt-1" title={item.budgetSource}>
                              {item.budgetSource}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            {item.quantity || 1}{item.unit || '年'} × ${(item.unitPrice || item.approvedAmount).toLocaleString()}
                          </td>
                          <td
                            className="px-3 py-2.5 text-right whitespace-nowrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="number"
                              value={item.approvedAmount}
                              onChange={(e) =>
                                handleUpdatePresetRow(item.id, {
                                  approvedAmount: Math.max(0, Number(e.target.value) || 0)
                                })
                              }
                              className="w-28 px-2 py-1 bg-white border border-slate-200 rounded-lg text-right font-mono tabular-nums font-bold text-indigo-700"
                            />
                          </td>
                          <td className="px-3 py-2.5 text-center whitespace-nowrap font-semibold">
                            {exists ? (
                              <span className="text-amber-700">已建置 (覆蓋更新)</span>
                            ) : (
                              <span className="text-emerald-700">待建置</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {mode === 'paste' && (
            <>
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl text-[11px] text-slate-600 space-y-1">
                <div className="font-bold text-slate-800">欄位順序說明（直接從 Excel 或預算書表格複製多列貼上即可）：</div>
                <div className="font-mono text-indigo-700">
                  會計年度 | 預算科目代碼 | 預算項目名稱 | 門別(經常門/資本門) | 用途別/支應階層 | 核定預算 | 去年度核定 | 去年度實支 | 經常性(是/否) | 備註
                </div>
                <div>若同年度相同「預算科目代碼」已存在，系統將自動覆蓋更新額度（Upsert），不會重複建立。</div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1.5">貼上預算清冊內容（Tab 或逗號分隔）</label>
                <textarea
                  rows={5}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder="請從 Excel 或主計系統匯出報表複製資料列貼於此處..."
                  className="w-full p-3 bg-white border border-slate-300 rounded-2xl font-mono text-[11px] text-slate-900 focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              {parsedResult.errors.length > 0 && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl space-y-1 text-rose-800">
                  {parsedResult.errors.map((err, i) => (
                    <div key={i} className="flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{err}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* 即時解析預覽表 */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800">
                    解析預覽結果（共 {parsedResult.rows.length} 筆有效項目）
                  </span>
                </div>
                <div className="border border-slate-200 rounded-2xl overflow-x-auto">
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
                      <tr>
                        <th className="px-3 py-2.5">年度</th>
                        <th className="px-3 py-2.5">科目代碼</th>
                        <th className="px-3 py-2.5">項目名稱</th>
                        <th className="px-3 py-2.5">門別</th>
                        <th className="px-3 py-2.5 text-right">本年度核定額</th>
                        <th className="px-3 py-2.5 text-right">去年核定額</th>
                        <th className="px-3 py-2.5 text-center">匯入動作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {parsedResult.rows.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="px-3 py-6 text-center text-slate-400">
                            尚無可匯入資料，請於上方貼上預算資料列
                          </td>
                        </tr>
                      ) : (
                        parsedResult.rows.map((row, idx) => {
                          const exists = existingBudgets.some(
                            b => b.fiscalYear === row.fiscalYear && b.budgetCode.toLowerCase() === row.budgetCode.toLowerCase()
                          );
                          return (
                            <tr key={idx} className="hover:bg-slate-50">
                              <td className="px-3 py-2 font-mono tabular-nums">{row.fiscalYear}</td>
                              <td className="px-3 py-2 font-mono font-bold text-slate-900">{row.budgetCode}</td>
                              <td className="px-3 py-2 font-medium text-slate-900">{row.subjectName}</td>
                              <td className="px-3 py-2 text-slate-600">{row.accountType}</td>
                              <td className="px-3 py-2 text-right font-mono tabular-nums font-bold text-indigo-700">
                                {row.approvedAmount.toLocaleString()}
                              </td>
                              <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-500">
                                {row.lastYearApproved ? row.lastYearApproved.toLocaleString() : '-'}
                              </td>
                              <td className="px-3 py-2 text-center font-semibold">
                                {exists ? (
                                  <span className="text-amber-700">覆蓋更新額度</span>
                                ) : (
                                  <span className="text-emerald-700">新增項目</span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {mode === 'csv' && (
            <div className="space-y-4">
              <div className="p-5 bg-slate-50 border border-slate-200 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="font-bold text-slate-900 text-sm">步驟一：下載消防局電信股標準預算 CSV 範本</div>
                  <p className="text-slate-600">
                    範本已內建 UTF-8 BOM 編碼，使用 Excel 編輯存檔不會產生中文亂碼。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleDownloadTemplate}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 rounded-xl font-bold shrink-0"
                >
                  <Download className="w-4 h-4 text-indigo-600" />
                  <span>下載 {targetYear} 年度範本 (.csv)</span>
                </button>
              </div>

              <div className="p-6 border-2 border-dashed border-slate-300 rounded-2xl text-center space-y-3 bg-white">
                <Upload className="w-8 h-8 text-indigo-500 mx-auto" />
                <div className="font-bold text-slate-800 text-sm">步驟二：選擇已填妥之 .csv 檔案上傳解析</div>
                <p className="text-slate-500">上傳後將自動切換至預覽表確認金額與科目代碼無誤後再寫入</p>
                <label className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold cursor-pointer">
                  <Upload className="w-4 h-4" />
                  <span>選擇 CSV 檔案</span>
                  <input
                    type="file"
                    accept=".csv,.txt,.tsv"
                    onChange={handleCsvFileUpload}
                    className="hidden"
                  />
                </label>
              </div>
            </div>
          )}

          {mode === 'carryover' && (
            <div className="space-y-4">
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-2xl flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="font-bold text-slate-900">
                    參照 {targetYear - 1} 年度預算項目，一鍵結轉至 {targetYear} 年度
                  </div>
                  <div className="text-slate-500">
                    自動將去年度核定額與實支金額填入新年度「去年對照欄位」，方便檢視年度增減變化。
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <label className="font-bold text-slate-700">額度沿用倍率 (%)：</label>
                  <input
                    type="number"
                    min={10}
                    max={300}
                    value={carryOverRatio}
                    onChange={(e) => setCarryOverRatio(Number(e.target.value) || 100)}
                    className="w-20 px-2.5 py-1.5 bg-white border border-slate-300 rounded-xl font-mono tabular-nums font-bold text-slate-900 text-center"
                  />
                </div>
              </div>

              {prevYearItems.length === 0 ? (
                <div className="p-8 text-center text-slate-400 border border-slate-200 rounded-2xl">
                  目前尚無 {targetYear - 1} 年度之預算項目可供參照結轉。
                </div>
              ) : (
                <div className="border border-slate-200 rounded-2xl overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
                      <tr>
                        <th className="px-3 py-2.5 w-10 text-center">選取</th>
                        <th className="px-3 py-2.5">原科目代碼</th>
                        <th className="px-3 py-2.5">預算項目名稱</th>
                        <th className="px-3 py-2.5 text-right">{targetYear - 1} 年核定額</th>
                        <th className="px-3 py-2.5 text-right">{targetYear - 1} 年實支額</th>
                        <th className="px-3 py-2.5 text-right">預估 {targetYear} 年新額度</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {prevYearItems.map(prev => {
                        const checked = selectedCarryOverIds.includes(prev.id);
                        const prevTotal = prev.approvedAmount + (prev.adjustedAmount || 0);
                        const projected = Math.round((prev.approvedAmount * (carryOverRatio / 100)) / 1000) * 1000;
                        return (
                          <tr
                            key={prev.id}
                            onClick={() => toggleCarryOverId(prev.id)}
                            className={`cursor-pointer transition-colors ${checked ? 'bg-indigo-50/40' : 'hover:bg-slate-50'}`}
                          >
                            <td className="px-3 py-2.5 text-center">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {}}
                                className="w-4 h-4 accent-indigo-600"
                              />
                            </td>
                            <td className="px-3 py-2.5 font-mono font-bold text-slate-800">{prev.budgetCode}</td>
                            <td className="px-3 py-2.5 font-semibold text-slate-900">
                              {prev.subjectName}
                              <span className="ml-2 text-[11px] font-normal text-slate-500">
                                {prev.accountType} · {prev.isRecurring ? '經常性' : '一次性'}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600">
                              {prevTotal.toLocaleString()}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-700">
                              {(prev.lastYearExecuted ?? prevTotal).toLocaleString()}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono tabular-nums font-bold text-indigo-700">
                              {projected.toLocaleString()}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-3.5 sm:p-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0 text-xs">
          <div className="text-slate-500 flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>匯入後立即連動本年度採購案佔用額與核銷使用率</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-xl font-semibold"
            >
              取消
            </button>
            {mode === 'pdf' && (
              <button
                type="button"
                disabled={selectedPdfIndexes.length === 0}
                onClick={handleConfirmPdfImport}
                className="inline-flex items-center gap-1.5 px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold disabled:opacity-50"
              >
                <FileCheck2 className="w-4 h-4" />
                <span>匯入勾選之 {selectedPdfIndexes.length} 筆預算</span>
              </button>
            )}
            {mode === 'preset' && (
              <button
                type="button"
                disabled={selectedPresetIds.length === 0}
                onClick={handleConfirmPresetImport}
                className="inline-flex items-center gap-1.5 px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold disabled:opacity-50"
              >
                <FileCheck2 className="w-4 h-4" />
                <span>匯入選取之 {selectedPresetIds.length} 筆預算</span>
              </button>
            )}
            {mode === 'paste' && (
              <button
                type="button"
                disabled={parsedResult.rows.length === 0}
                onClick={handleConfirmParsedImport}
                className="inline-flex items-center gap-1.5 px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold disabled:opacity-50"
              >
                <CopyCheck className="w-4 h-4" />
                <span>確認匯入 {parsedResult.rows.length} 筆預算項目</span>
              </button>
            )}
            {mode === 'carryover' && (
              <button
                type="button"
                disabled={selectedCarryOverIds.length === 0}
                onClick={handleConfirmCarryOver}
                className="inline-flex items-center gap-1.5 px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold disabled:opacity-50"
              >
                <History className="w-4 h-4" />
                <span>結轉 {selectedCarryOverIds.length} 筆至 {targetYear} 年度</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

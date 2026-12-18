/**
 * @file src/hooks/useBudgetStore.ts
 * @description 年度預算管理核心業務模組 Hook（獨立解耦自 App.tsx）。
 * 封裝各會計年度（115 / 114）預算科目狀態、單筆新增編輯、批次 Upsert 匯入、跨年度結轉及刪除連動，並透過 IDataRepository 自動持久化。
 */
import { useEffect, useRef, useState } from 'react';
import { BudgetItem, CaseHistoryEntry } from '../types/procurement';
import {
  IDataRepository,
  markPendingDeletedBudgetIds,
  markPendingDirtyBudgetIds
} from '../services/repository/DataRepository';

export type BudgetHistoryRecorder = (
  item: BudgetItem,
  action: CaseHistoryEntry['action'],
  note: string
) => void;

const fmtNT = (n: number) => `NT$${Math.round(n || 0).toLocaleString('zh-TW')}`;
const totalOf = (b: BudgetItem) => (b.approvedAmount || 0) + (b.adjustedAmount || 0);

export function useBudgetStore(repository: IDataRepository, recordBudgetHistory?: BudgetHistoryRecorder) {
  const [budgets, setBudgets] = useState<BudgetItem[]>(() => {
    return repository.loadSnapshotSync().budgets;
  });
  const [selectedBudgetYear, setSelectedBudgetYear] = useState<number>(116);
  const [localBudgetMutationSeq, setLocalBudgetMutationSeq] = useState(0);

  const isFirstSave = useRef(true);

  useEffect(() => {
    if (isFirstSave.current) {
      isFirstSave.current = false;
      return;
    }
    void repository.saveBudgets(budgets);
  }, [budgets, repository]);

  const reloadBudgetsFromRepository = async () => {
    const snapshot = await repository.loadSnapshot();
    setBudgets(snapshot.budgets);
    return snapshot.budgets;
  };

  const saveBudgetItem = (item: BudgetItem) => {
    const existing = budgets.find((b) => b.id === item.id);
    if (!existing) {
      recordBudgetHistory?.(item, 'created',
        `新增預算項目 ${item.budgetCode} ${item.subjectName} ${fmtNT(totalOf(item))}`);
    } else if (totalOf(existing) !== totalOf(item)) {
      recordBudgetHistory?.(item, 'updated',
        `預算項目 ${item.budgetCode} ${item.subjectName} 金額 ${fmtNT(totalOf(existing))} → ${fmtNT(totalOf(item))}`);
    } else {
      recordBudgetHistory?.(item, 'updated',
        `更新預算項目 ${item.budgetCode} ${item.subjectName} ${fmtNT(totalOf(item))}`);
    }
    setBudgets((prev) => {
      const exists = prev.some((b) => b.id === item.id);
      if (exists) {
        return prev.map((b) => (b.id === item.id ? item : b));
      }
      return [item, ...prev];
    });
    markPendingDirtyBudgetIds([item.id]);
    setSelectedBudgetYear(item.fiscalYear);
    setLocalBudgetMutationSeq((seq) => seq + 1);
  };

  const importBudgetItems = (imported: BudgetItem[]) => {
    if (imported.length > 0) {
      const added = imported.filter((i) => !budgets.some((b) => b.id === i.id));
      const updated = imported.filter((i) => budgets.some((b) => b.id === i.id));
      const total = imported.reduce((sum, i) => sum + totalOf(i), 0);
      recordBudgetHistory?.(imported[0], added.length > 0 ? 'created' : 'updated',
        `批次匯入預算項目 ${imported.length} 筆（新增 ${added.length}、更新 ${updated.length}，合計 ${fmtNT(total)}）：` +
        imported.map((i) => `${i.budgetCode} ${i.subjectName} ${fmtNT(totalOf(i))}`).join('；'));
    }
    setBudgets((prev) => {
      const map = new Map(prev.map((b) => [b.id, b]));
      imported.forEach((item) => {
        map.set(item.id, item);
      });
      return Array.from(map.values());
    });
    if (imported.length > 0) {
      markPendingDirtyBudgetIds(imported.map((item) => item.id));
    }
    if (imported[0]) {
      setSelectedBudgetYear(imported[0].fiscalYear);
    }
    setLocalBudgetMutationSeq((seq) => seq + 1);
  };

  const deleteBudgetItem = (budgetId: string) => {
    const target = budgets.find((b) => b.id === budgetId);
    // B-09：目標已不存在時刪除為冪等操作，不新增歷程、不重複標記待刪除。
    if (!target) return;
    recordBudgetHistory?.(target, 'deleted',
      `刪除預算項目 ${target.budgetCode} ${target.subjectName} ${fmtNT(totalOf(target))}`);
    markPendingDeletedBudgetIds([budgetId]);
    setBudgets((prev) => prev.filter((b) => b.id !== budgetId));
    setLocalBudgetMutationSeq((seq) => seq + 1);
  };

  const batchDeleteBudgetItems = (budgetIds: string[]) => {
    const targets = budgets.filter((b) => budgetIds.includes(b.id));
    // B-09：整批目標都已不存在時不新增歷程，避免重複批次刪除灌水。
    if (targets.length === 0) return;
    recordBudgetHistory?.(targets[0], 'deleted',
      `批次刪除預算項目 ${targets.length} 筆：` +
      targets.map((t) => `${t.budgetCode} ${t.subjectName} ${fmtNT(totalOf(t))}`).join('；'));
    const idSet = new Set(targets.map((t) => t.id));
    markPendingDeletedBudgetIds(Array.from(idSet));
    setBudgets((prev) => prev.filter((b) => !idSet.has(b.id)));
    setLocalBudgetMutationSeq((seq) => seq + 1);
  };

  const replaceAllBudgets = (
    nextBudgets: BudgetItem[],
    options?: { markDirty?: boolean; dirtyIds?: string[] }
  ) => {
    setBudgets(nextBudgets);
    if (options?.dirtyIds && options.dirtyIds.length > 0) {
      markPendingDirtyBudgetIds(options.dirtyIds);
      setLocalBudgetMutationSeq((seq) => seq + 1);
    } else if (options?.markDirty) {
      markPendingDirtyBudgetIds(nextBudgets.map((b) => b.id));
      setLocalBudgetMutationSeq((seq) => seq + 1);
    }
  };

  return {
    budgets,
    setBudgets,
    localBudgetMutationSeq,
    selectedBudgetYear,
    setSelectedBudgetYear,
    reloadBudgetsFromRepository,
    saveBudgetItem,
    importBudgetItems,
    deleteBudgetItem,
    batchDeleteBudgetItems,
    replaceAllBudgets
  };
}

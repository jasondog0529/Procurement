/**
 * @file src/hooks/useBudgetStore.ts
 * @description 年度預算管理核心業務模組 Hook（獨立解耦自 App.tsx）。
 * 封裝各會計年度（115 / 114）預算科目狀態、單筆新增編輯、批次 Upsert 匯入、跨年度結轉及刪除連動，並透過 IDataRepository 自動持久化。
 */
import { useEffect, useRef, useState } from 'react';
import { BudgetItem } from '../types/procurement';
import {
  IDataRepository,
  markPendingDeletedBudgetIds,
  markPendingDirtyBudgetIds
} from '../services/repository/DataRepository';

export function useBudgetStore(repository: IDataRepository) {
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
    markPendingDeletedBudgetIds([budgetId]);
    setBudgets((prev) => prev.filter((b) => b.id !== budgetId));
    setLocalBudgetMutationSeq((seq) => seq + 1);
  };

  const batchDeleteBudgetItems = (budgetIds: string[]) => {
    const idSet = new Set(budgetIds);
    markPendingDeletedBudgetIds(budgetIds);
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

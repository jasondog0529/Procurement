/**
 * @file src/hooks/useProcurementStore.ts
 * @description 採購生命週期核心業務模組 Hook（獨立解耦自 App.tsx）。
 * 封裝採購案件主檔狀態、22 節點狀態重算、階段推進／退回確認流程、履約分期計價與預算核銷連動，並透過 IDataRepository 自動持久化。
 */
import { useEffect, useRef, useState } from 'react';
import {
  BudgetItem,
  CaseHistoryEntry,
  FollowOnExpansionInfo,
  PerformancePaymentInstallment,
  ProcurementCase,
  StageId,
  TimelineNode
} from '../types/procurement';
import {
  computeNodeStatus,
  formatDate,
  formatDriveModifiedDate,
  migrateCaseToLatestNodes,
  recalculateCase,
  STAGES
} from '../services/procurementDefaults';
import { computeStatutoryPaymentDeadline } from '../services/budgetDefaults';
import {
  IDataRepository,
  markPendingDeletedCaseIds,
  markPendingDirtyCaseIds
} from '../services/repository/DataRepository';
import { BOOTSTRAP_ADMIN_EMAIL, normalizeEmail } from '../services/permissions';
import { appendHistoryEntryDeduped, dedupeCaseHistory } from '../services/historyDedupe';
import { preserveCompletedNodeEvidence } from '../services/syncGuards';

export function useProcurementStore(repository: IDataRepository) {
  const [cases, setCases] = useState<ProcurementCase[]>(() => {
    return repository.loadSnapshotSync().cases;
  });
  const [caseHistory, setCaseHistoryState] = useState<CaseHistoryEntry[]>(() => {
    return dedupeCaseHistory(repository.loadSnapshotSync().caseHistory || []);
  });

  // B-09：所有歷程寫入（本機產生、Firestore snapshot、遠端快照）都經去重，
  // 第二分頁／第二帳號 stale 清單產生的同事件不會在合併後重複出現。
  const setCaseHistory = (
    next: CaseHistoryEntry[] | ((prev: CaseHistoryEntry[]) => CaseHistoryEntry[])
  ) => {
    setCaseHistoryState((prev) =>
      dedupeCaseHistory(typeof next === 'function' ? next(prev) : next || [])
    );
  };
  const [localMutationSeq, setLocalMutationSeq] = useState(0);

  const isFirstSave = useRef(true);
  const isFirstHistorySave = useRef(true);

  const bumpLocalMutation = (dirtyCaseIds?: string[]) => {
    if (dirtyCaseIds && dirtyCaseIds.length > 0) {
      markPendingDirtyCaseIds(dirtyCaseIds);
    }
    setLocalMutationSeq((seq) => seq + 1);
  };

  useEffect(() => {
    if (isFirstSave.current) {
      isFirstSave.current = false;
      return;
    }
    void repository.saveCases(cases);
  }, [cases, repository]);

  useEffect(() => {
    if (isFirstHistorySave.current) {
      isFirstHistorySave.current = false;
      return;
    }
    void repository.saveCaseHistory(caseHistory);
  }, [caseHistory, repository]);

  const reloadCasesFromRepository = async () => {
    const snapshot = await repository.loadSnapshot();
    setCases(snapshot.cases);
    setCaseHistory(snapshot.caseHistory || []);
    return snapshot.cases;
  };


  // 2026-12-16：Case_History 可讀性。過去只有刪除案件會寫歷程，
  // 節點啟停／完成、階段推進、金額與承辦人變更都沒記錄，Sheet 上
  // 看不出改了什麼。以下 helper 統一組歷程，note 寫人類可讀明細
  // （規則白名單已含 note、上限 1000 字，不需改規則）。
  const buildHistoryEntry = (
    c: ProcurementCase,
    action: CaseHistoryEntry['action'],
    note: string
  ): CaseHistoryEntry => {
    const now = new Date();
    return {
      id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: now.toISOString(),
      rocDateTime: `${formatDate(now)} ${now.toTimeString().slice(0, 8)}`,
      action,
      fiscalYear: c.fiscalYear || 116,
      budgetCode: c.budgetCode || '未綁定',
      caseNumber: c.caseNumber,
      caseName: c.caseName,
      category: c.category,
      budgetAmount: c.budgetAmount,
      awardAmount: c.awardAmount,
      reimbursedAmount: c.reimbursedAmount || 0,
      lastStageName: c.currentStageName,
      contractorName: c.contractorName,
      driveCleanupStatus: '-',
      note: note.slice(0, 1000)
    };
  };

  const recordHistory = (entry: CaseHistoryEntry) => {
    setCaseHistoryState((prev) => appendHistoryEntryDeduped(prev, entry));
  };


  // 2026-12-16：預算項目增減也寫歷程（Ko 要求 Sheet Case_History 看得到）。
  // caseNumber/caseName 填預算代碼/科目名稱，Sheet 上一眼可辨。
  const recordBudgetHistory = (
    item: BudgetItem,
    action: CaseHistoryEntry['action'],
    note: string
  ) => {
    const now = new Date();
    recordHistory({
      id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: now.toISOString(),
      rocDateTime: `${formatDate(now)} ${now.toTimeString().slice(0, 8)}`,
      action,
      fiscalYear: item.fiscalYear || 116,
      budgetCode: item.budgetCode,
      caseNumber: item.budgetCode,
      caseName: item.subjectName,
      category: item.accountType || '經常門',
      budgetAmount: (item.approvedAmount || 0) + (item.adjustedAmount || 0),
      reimbursedAmount: 0,
      lastStageName: '預算項目',
      driveCleanupStatus: '-',
      note: note.slice(0, 1000)
    });
  };

  const updateNode = (caseId: string, nodeCode: string, patch: Partial<TimelineNode>) => {
    const target = cases.find((c) => c.id === caseId);
    const node = target?.nodes.find((n) => n.code === nodeCode);
    if (target && node) {
      const changes: string[] = [];
      if (patch.isEnabled !== undefined && patch.isEnabled !== node.isEnabled) {
        changes.push(`節點 ${node.code} ${node.name} ${patch.isEnabled ? '啟用' : '停用（略過）'}`);
      }
      if (patch.actualDate !== undefined && patch.actualDate !== node.actualDate) {
        changes.push(
          patch.actualDate
            ? `節點 ${node.code} ${node.name} 完成（完成日 ${patch.actualDate}）`
            : `節點 ${node.code} ${node.name} 取消完成`
        );
      }
      if (patch.targetDate !== undefined && patch.targetDate !== node.targetDate) {
        changes.push(`節點 ${node.code} ${node.name} 預定日期 ${node.targetDate} → ${patch.targetDate}`);
      }
      if (changes.length > 0) {
        recordHistory(buildHistoryEntry(target, 'updated', changes.join('；')));
      }
    }
    setCases((prev) =>
      prev.map((c) => {
        if (c.id !== caseId) return c;
        const updatedNodes = c.nodes.map((n) => {
          if (n.code !== nodeCode) return n;
          const merged = { ...n, ...patch };
          return {
            ...merged,
            status: computeNodeStatus(merged)
          };
        });
        return recalculateCase({ ...c, nodes: updatedNodes });
      })
    );
    bumpLocalMutation([caseId]);
  };

  const transitionStage = ({
    caseId,
    targetStageId,
    direction,
    markCurrentNodesComplete,
    verifiedMatches,
    transitionNote
  }: {
    caseId: string;
    targetStageId: StageId;
    direction: 'forward' | 'backward';
    markCurrentNodesComplete: boolean;
    verifiedMatches?: Record<string, { name: string; webViewLink: string; modifiedTime?: string }>;
    transitionNote?: string;
  }) => {
    const targetStageDef = STAGES.find((s) => s.id === targetStageId);
    if (!targetStageDef) return null;

    const todayStr = formatDate(new Date());
    const nowIso = new Date().toISOString();

    setCases((prev) =>
      prev.map((c) => {
        if (c.id !== caseId) return c;

        let updatedNodes = c.nodes;
        if (markCurrentNodesComplete && verifiedMatches) {
          updatedNodes = c.nodes.map((n) => {
            const matched = verifiedMatches[n.code];
            if (n.stageId === c.currentStageId && n.isEnabled && n.status !== 'completed' && matched) {
              const fileDate = formatDriveModifiedDate(matched.modifiedTime);
              return {
                ...n,
                actualDate: fileDate,
                driveMatchedFileName: matched.name,
                driveMatchedFileUrl: matched.webViewLink,
                driveUrl: matched.webViewLink,
                driveVerifiedAt: nowIso,
                status: 'completed' as const
              };
            }
            return n;
          });
        }

        let updatedMemo = c.memo || '';
        if (transitionNote) {
          const prefix =
            direction === 'backward' ? `[退回階段 ${todayStr}]` : `[階段推進 ${todayStr}]`;
          const entry = `${prefix} ${transitionNote}`;
          updatedMemo = updatedMemo ? `${entry}\n${updatedMemo}` : entry;
        }

        return recalculateCase({
          ...c,
          nodes: updatedNodes,
          currentStageId: targetStageId,
          currentStageName: targetStageDef.name,
          memo: updatedMemo || undefined
        });
      })
    );
    const stageTarget = cases.find((c) => c.id === caseId);
    if (stageTarget) {
      recordHistory(
        buildHistoryEntry(
          stageTarget,
          'updated',
          `階段${direction === 'backward' ? '退回' : '推進'}：${stageTarget.currentStageName} → ${targetStageDef.name}` +
            (transitionNote ? `（${transitionNote}）` : '')
        )
      );
    }
    bumpLocalMutation([caseId]);

    return targetStageDef;
  };

  const saveCase = (newOrUpdatedCase: ProcurementCase) => {
    const existingCase = cases.find((c) => c.id === newOrUpdatedCase.id);
    // 新增歷程單一 producer（2026-12-20）：created 歷程只由 App.handleSaveCase
    // 寫入（帶登入 operator email）；store 層不再重複寫一筆「本機承辦人」。
    if (!existingCase) {
      // no-op: created history handled by caller
    } else {
      const changes: string[] = [];
      if (existingCase.budgetAmount !== newOrUpdatedCase.budgetAmount) {
        changes.push(
          `預算金額 NT$ ${existingCase.budgetAmount.toLocaleString()} → NT$ ${newOrUpdatedCase.budgetAmount.toLocaleString()}`
        );
      }
      if ((existingCase.awardAmount || 0) !== (newOrUpdatedCase.awardAmount || 0)) {
        changes.push(
          `決標金額 NT$ ${(existingCase.awardAmount || 0).toLocaleString()} → NT$ ${(newOrUpdatedCase.awardAmount || 0).toLocaleString()}`
        );
      }
      if ((existingCase.assignedToEmail || '') !== (newOrUpdatedCase.assignedToEmail || '')) {
        changes.push(
          `承辦人 ${existingCase.assignedToName || existingCase.assignedToEmail || '未指派'} → ${newOrUpdatedCase.assignedToName || newOrUpdatedCase.assignedToEmail || '未指派'}`
        );
      }
      if (existingCase.caseName !== newOrUpdatedCase.caseName) {
        changes.push(`案名「${existingCase.caseName}」→「${newOrUpdatedCase.caseName}」`);
      }
      if (changes.length > 0) {
        recordHistory(buildHistoryEntry(newOrUpdatedCase, 'updated', changes.join('；')));
      }
    }
    setCases((prev) => {
      const exists = prev.some((c) => c.id === newOrUpdatedCase.id);
      if (exists) {
        return prev.map((c) => {
          if (c.id !== newOrUpdatedCase.id) return c;
          // 2026-12-21：表單以開啟當下 snapshot 整包送回，不得洗掉
          // 期間 Drive 檢核剛寫入的節點完成證據（儲存就回復）。
          const preservedNodes = preserveCompletedNodeEvidence(
            c.nodes,
            newOrUpdatedCase.nodes
          );
          return recalculateCase({
            ...newOrUpdatedCase,
            nodes: preservedNodes || newOrUpdatedCase.nodes
          });
        });
      }
      return [newOrUpdatedCase, ...prev];
    });
    bumpLocalMutation([newOrUpdatedCase.id]);
  };

  const deleteCase = (caseId: string) => {
    // B-09：目標已不存在時刪除為冪等操作，不再產生歷程或待刪除標記。
    if (!cases.some((c) => c.id === caseId)) return;
    markPendingDeletedCaseIds([caseId]);
    setCases((prev) => prev.filter((c) => c.id !== caseId));
    bumpLocalMutation();
  };

  const appendCaseHistory = (entry: CaseHistoryEntry) => {
    setCaseHistoryState((prev) => appendHistoryEntryDeduped(prev, entry));
    bumpLocalMutation();
  };

  const updateCaseBilling = (
    caseId: string,
    patch: Partial<
      Pick<ProcurementCase, 'paymentFrequency' | 'contractStartDate' | 'contractEndDate' | 'installments'>
    >
  ) => {
    setCases((prev) =>
      prev.map((c) => {
        if (c.id !== caseId) return c;
        return {
          ...c,
          ...patch,
          updatedAt: new Date().toISOString()
        };
      })
    );
    bumpLocalMutation([caseId]);
  };

  const updateSingleInstallment = (
    caseId: string,
    installmentId: string,
    patch: Partial<PerformancePaymentInstallment>
  ) => {
    setCases((prev) =>
      prev.map((c) => {
        if (c.id !== caseId) return c;
        const nextInsts = (c.installments || []).map((inst) => {
          if (inst.id !== installmentId) return inst;
          const merged: PerformancePaymentInstallment = { ...inst, ...patch };
          if (patch.invoiceReceivedDate !== undefined) {
            merged.statutoryPayDeadline = computeStatutoryPaymentDeadline(patch.invoiceReceivedDate);
          }
          return merged;
        });
        return {
          ...c,
          installments: nextInsts,
          updatedAt: new Date().toISOString()
        };
      })
    );
    bumpLocalMutation([caseId]);
  };

  const unbindBudgetFromCases = (budgetId: string) => {
    const affectedIds: string[] = [];
    setCases((prev) =>
      prev.map((c) => {
        if (c.budgetItemId !== budgetId) return c;
        affectedIds.push(c.id);
        return {
          ...c,
          budgetItemId: undefined,
          budgetCode: undefined,
          updatedAt: new Date().toISOString()
        };
      })
    );
    if (affectedIds.length > 0) {
      bumpLocalMutation(affectedIds);
    } else {
      bumpLocalMutation();
    }
  };

  const syncBudgetCodeToLinkedCases = (budgetId: string, budgetCode: string) => {
    const cleanCode = budgetCode.trim();
    const affectedIds: string[] = [];
    setCases((prev) =>
      prev.map((c) => {
        if (c.budgetItemId !== budgetId) return c;
        if ((c.budgetCode || '').trim() === cleanCode) return c;
        affectedIds.push(c.id);
        return {
          ...c,
          budgetCode: cleanCode || undefined,
          updatedAt: new Date().toISOString()
        };
      })
    );
    if (affectedIds.length > 0) {
      bumpLocalMutation(affectedIds);
    }
  };

  const attachDriveFolderToCase = (caseId: string, folderId: string, folderUrl: string) => {
    setCases((prev) =>
      prev.map((c) => {
        if (c.id !== caseId) return c;
        return recalculateCase({
          ...c,
          driveRootFolderId: folderId,
          driveRootFolderUrl: folderUrl
        });
      })
    );
    bumpLocalMutation([caseId]);
  };

  const bulkUpdateCaseFolders = (
    updates: Array<{ caseId: string; folderId: string; folderUrl: string }>
  ) => {
    if (updates.length === 0) return;
    const map = new Map(updates.map((u) => [u.caseId, u]));
    const actuallyChangedIds: string[] = [];
    setCases((prev) =>
      prev.map((c) => {
        const hit = map.get(c.id);
        if (!hit) return c;
        if (c.driveRootFolderId === hit.folderId && c.driveRootFolderUrl === hit.folderUrl) {
          return c;
        }
        actuallyChangedIds.push(c.id);
        return recalculateCase({
          ...c,
          driveRootFolderId: hit.folderId,
          driveRootFolderUrl: hit.folderUrl
        });
      })
    );
    if (actuallyChangedIds.length > 0) {
      bumpLocalMutation(actuallyChangedIds);
    }
  };

  const updateCaseAssignee = (
    caseId: string,
    assignedToEmail?: string,
    assignedToName?: string
  ) => {
    const normalizedEmail = assignedToEmail?.trim().toLowerCase() || undefined;
    const resolvedName = normalizedEmail
      ? assignedToName?.trim() || normalizedEmail.split('@')[0]
      : undefined;

    const assigneeTarget = cases.find((c) => c.id === caseId);
    if (assigneeTarget && (assigneeTarget.assignedToEmail || '') !== (normalizedEmail || '')) {
      recordHistory(
        buildHistoryEntry(
          assigneeTarget,
          'updated',
          `承辦人 ${assigneeTarget.assignedToName || assigneeTarget.assignedToEmail || '未指派'} → ${resolvedName || normalizedEmail || '未指派'}`
        )
      );
    }
    setCases((prev) =>
      prev.map((c) => {
        if (c.id !== caseId) return c;
        return recalculateCase({
          ...c,
          assignedToEmail: normalizedEmail,
          assignedToName: resolvedName
        });
      })
    );
    bumpLocalMutation([caseId]);
  };

  // 管理員修正案件建立日期：只改 createdAt，節點與歸屬欄位原樣保留。
  // 角色檢查與歷程由 App 層負責（store 不知道登入身分）。
  const updateCaseCreatedAt = (caseId: string, newDate: string) => {
    setCases((prev) =>
      prev.map((c) => (c.id === caseId ? { ...c, createdAt: newDate } : c))
    );
    bumpLocalMutation([caseId]);
  };

  const backfillCaseAttributions = (
    updates: Array<{
      caseId: string;
      assignedToEmail?: string;
      assignedToName?: string;
      createdByEmail?: string;
      createdByName?: string;
    }>
  ): string[] => {
    if (!updates || updates.length === 0) return [];
    const byId = new Map(updates.map((u) => [u.caseId, u]));
    const changedIds: string[] = [];
    setCases((prev) =>
      prev.map((c) => {
        const hit = byId.get(c.id);
        if (!hit) return c;
        const currentAssignedEmail = normalizeEmail(c.assignedToEmail);
        const currentAssignedName = c.assignedToName?.trim() || '';
        const incomingAssignedEmail = normalizeEmail(hit.assignedToEmail);
        const incomingAssignedName = hit.assignedToName?.trim() || '';
        const isAdminPlaceholder =
          Boolean(c.memo?.includes('自動掃描還原')) &&
          currentAssignedEmail === BOOTSTRAP_ADMIN_EMAIL &&
          Boolean(incomingAssignedEmail && incomingAssignedEmail !== BOOTSTRAP_ADMIN_EMAIL);
        const canBackfillAssignee =
          !currentAssignedEmail || !currentAssignedName || isAdminPlaceholder;

        const nextAssignedEmail = canBackfillAssignee
          ? incomingAssignedEmail || currentAssignedEmail || undefined
          : currentAssignedEmail || undefined;
        const nextAssignedName = canBackfillAssignee
          ? incomingAssignedName || currentAssignedName || undefined
          : currentAssignedName || undefined;
        const nextCreatedByEmail =
          normalizeEmail(c.createdByEmail) || normalizeEmail(hit.createdByEmail) || undefined;
        const nextCreatedByName =
          c.createdByName?.trim() || hit.createdByName?.trim() || undefined;
        if (
          nextAssignedEmail === c.assignedToEmail &&
          nextAssignedName === c.assignedToName &&
          nextCreatedByEmail === c.createdByEmail &&
          nextCreatedByName === c.createdByName
        ) {
          return c;
        }
        changedIds.push(c.id);
        return recalculateCase({
          ...c,
          assignedToEmail: nextAssignedEmail,
          assignedToName: nextAssignedName,
          createdByEmail: nextCreatedByEmail,
          createdByName: nextCreatedByName
        });
      })
    );
    if (changedIds.length > 0) {
      bumpLocalMutation(changedIds);
    }
    return changedIds;
  };

  const updateCaseFollowOn = (caseId: string, followOnExpansion: FollowOnExpansionInfo) => {
    setCases((prev) =>
      prev.map((c) => {
        if (c.id !== caseId) return c;
        return recalculateCase({
          ...c,
          hasFollowOnExpansion: followOnExpansion.enabled,
          followOnExpansion
        });
      })
    );
    bumpLocalMutation([caseId]);
  };

  const attachSpreadsheetToAllCases = (
    spreadsheetId: string,
    spreadsheetUrl: string,
    editableCaseIds?: Set<string>
  ) => {
    const affectedIds: string[] = [];
    setCases((prev) =>
      prev.map((c) => {
        if (editableCaseIds && !editableCaseIds.has(c.id)) {
          return c;
        }
        affectedIds.push(c.id);
        return recalculateCase({
          ...c,
          spreadsheetId,
          spreadsheetUrl
        });
      })
    );
    if (affectedIds.length > 0) {
      bumpLocalMutation(affectedIds);
    }
  };

  const applyCaseNodesBatch = (
    caseId: string,
    updatedNodes: TimelineNode[],
    folderId?: string,
    folderUrl?: string
  ) => {
    // 整案 Drive 檢核新完成的節點寫歷程（2026-12-21 補）：
    // 過去整案檢核不留歷程，節點被覆寫回復時無從判讀發生順序。
    const target = cases.find((c) => c.id === caseId);
    if (target) {
      const newlyCompleted = updatedNodes.filter((n) => {
        const before = target.nodes.find((o) => o.code === n.code);
        return Boolean(n.actualDate?.trim()) && !before?.actualDate?.trim();
      });
      if (newlyCompleted.length > 0) {
        recordHistory(
          buildHistoryEntry(
            target,
            'updated',
            newlyCompleted
              .map((n) => `節點 ${n.code} ${n.name} 完成（完成日 ${n.actualDate}，Drive 檢核）`)
              .join('；')
          )
        );
      }
    }
    setCases((prev) =>
      prev.map((c) => {
        if (c.id !== caseId) return c;
        const normalizedNodes = updatedNodes.map((n) => ({
          ...n,
          status: computeNodeStatus(n)
        }));
        return recalculateCase({
          ...c,
          nodes: normalizedNodes,
          driveRootFolderId: folderId || c.driveRootFolderId,
          driveRootFolderUrl: folderUrl || c.driveRootFolderUrl
        });
      })
    );
    bumpLocalMutation([caseId]);
  };

  const applyBulkCaseNodesBatch = (
    updates: Array<{
      caseId: string;
      updatedNodes: TimelineNode[];
      folderId?: string;
      folderUrl?: string;
    }>
  ) => {
    if (updates.length === 0) return;
    const updateMap = new Map(updates.map((u) => [u.caseId, u]));
    setCases((prev) =>
      prev.map((c) => {
        const entry = updateMap.get(c.id);
        if (!entry) return c;
        const normalizedNodes = entry.updatedNodes.map((n) => ({
          ...n,
          status: computeNodeStatus(n)
        }));
        return recalculateCase({
          ...c,
          nodes: normalizedNodes,
          driveRootFolderId: entry.folderId || c.driveRootFolderId,
          driveRootFolderUrl: entry.folderUrl || c.driveRootFolderUrl
        });
      })
    );
    bumpLocalMutation(updates.map((u) => u.caseId));
  };

  const replaceAllCases = (
    rawCases: ProcurementCase[],
    options?: { markDirty?: boolean; preserveUpdatedAt?: boolean; dirtyIds?: string[] }
  ) => {
    const shouldPreserveUpdatedAt =
      options?.preserveUpdatedAt ?? !(options?.markDirty || (options?.dirtyIds?.length ?? 0) > 0);
    const migrated = rawCases.map((c) =>
      migrateCaseToLatestNodes(c, { preserveUpdatedAt: shouldPreserveUpdatedAt })
    );
    setCases(migrated);
    if (options?.dirtyIds && options.dirtyIds.length > 0) {
      bumpLocalMutation(options.dirtyIds);
    } else if (options?.markDirty) {
      bumpLocalMutation(migrated.map((c) => c.id));
    }
    return migrated;
  };

  return {
    cases,
    caseHistory,
    localMutationSeq,
    setCases,
    setCaseHistory,
    reloadCasesFromRepository,
    updateNode,
    applyCaseNodesBatch,
    applyBulkCaseNodesBatch,
    transitionStage,
    saveCase,
    deleteCase,
    appendCaseHistory,
    recordBudgetHistory,
    updateCaseBilling,
    updateSingleInstallment,
    unbindBudgetFromCases,
    syncBudgetCodeToLinkedCases,
    attachDriveFolderToCase,
    bulkUpdateCaseFolders,
    updateCaseAssignee,
    updateCaseCreatedAt,
    backfillCaseAttributions,
    updateCaseFollowOn,
    attachSpreadsheetToAllCases,
    replaceAllCases
  };
}

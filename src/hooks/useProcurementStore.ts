/**
 * @file src/hooks/useProcurementStore.ts
 * @description 採購生命週期核心業務模組 Hook（獨立解耦自 App.tsx）。
 * 封裝採購案件主檔狀態、22 節點狀態重算、階段推進／退回確認流程、履約分期計價與預算核銷連動，並透過 IDataRepository 自動持久化。
 */
import { useEffect, useRef, useState } from 'react';
import {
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

export function useProcurementStore(repository: IDataRepository) {
  const [cases, setCases] = useState<ProcurementCase[]>(() => {
    return repository.loadSnapshotSync().cases;
  });
  const [caseHistory, setCaseHistory] = useState<CaseHistoryEntry[]>(() => {
    return repository.loadSnapshotSync().caseHistory;
  });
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

  const updateNode = (caseId: string, nodeCode: string, patch: Partial<TimelineNode>) => {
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
    bumpLocalMutation([caseId]);

    return targetStageDef;
  };

  const saveCase = (newOrUpdatedCase: ProcurementCase) => {
    setCases((prev) => {
      const exists = prev.some((c) => c.id === newOrUpdatedCase.id);
      if (exists) {
        return prev.map((c) => (c.id === newOrUpdatedCase.id ? newOrUpdatedCase : c));
      }
      return [newOrUpdatedCase, ...prev];
    });
    bumpLocalMutation([newOrUpdatedCase.id]);
  };

  const deleteCase = (caseId: string) => {
    markPendingDeletedCaseIds([caseId]);
    setCases((prev) => prev.filter((c) => c.id !== caseId));
    bumpLocalMutation();
  };

  const appendCaseHistory = (entry: CaseHistoryEntry) => {
    setCaseHistory((prev) => [entry, ...prev]);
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
    updateCaseBilling,
    updateSingleInstallment,
    unbindBudgetFromCases,
    syncBudgetCodeToLinkedCases,
    attachDriveFolderToCase,
    bulkUpdateCaseFolders,
    updateCaseAssignee,
    backfillCaseAttributions,
    updateCaseFollowOn,
    attachSpreadsheetToAllCases,
    replaceAllCases
  };
}

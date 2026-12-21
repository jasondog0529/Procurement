/**
 * B-08/B-23 同步護欄。
 *
 * 原則：本機清單「沒看到」不等於雲端資料「不存在」。
 * 只有 pending-delete / explicit-delete 能證明使用者真的刪除了項目；
 * 未被刪除證據解釋的空清單或驟減，一律 fail-closed 停下寫回。
 */

export interface ListShrinkAssessment {
  blocked: boolean;
  label: string;
  localCount: number;
  remoteCount: number;
  explicitDeleteCount: number;
  unexplainedMissingCount: number;
  reason?: string;
}

export function assessListShrink(params: {
  label: string;
  localCount: number;
  remoteCount: number;
  explicitDeleteCount?: number;
}): ListShrinkAssessment {
  const localCount = Math.max(0, Math.floor(params.localCount || 0));
  const remoteCount = Math.max(0, Math.floor(params.remoteCount || 0));
  const explicitDeleteCount = Math.max(
    0,
    Math.floor(params.explicitDeleteCount || 0)
  );
  const missingCount = Math.max(0, remoteCount - localCount);
  const unexplainedMissingCount = Math.max(0, missingCount - explicitDeleteCount);

  // 雲端本來就空、或所有缺少項目都有明確刪除證據：合法。
  // 合法單筆/少數筆刪除即使 marker 已被其他路徑清掉，也保留容忍值 2。
  const blocked =
    remoteCount > 0 &&
    unexplainedMissingCount > 0 &&
    (localCount === 0 ||
      unexplainedMissingCount >= 3 ||
      unexplainedMissingCount / remoteCount >= 0.5);

  return {
    blocked,
    label: params.label,
    localCount,
    remoteCount,
    explicitDeleteCount,
    unexplainedMissingCount,
    reason: blocked
      ? `SYNC_GUARD_BLOCKED: ${params.label}本機清單異常驟減（本機 ${localCount} 筆、雲端/總控表 ${remoteCount} 筆，未被刪除紀錄解釋的缺少 ${unexplainedMissingCount} 筆），已停止寫回以免清空正本。請重新整理並確認雲端資料載入完整後再存儲；本次未刪除雲端資料。`
      : undefined
  };
}

export function assertListShrinkAllowed(params: {
  label: string;
  localCount: number;
  remoteCount: number;
  explicitDeleteCount?: number;
}): ListShrinkAssessment {
  const assessment = assessListShrink(params);
  if (assessment.blocked) {
    throw new Error(assessment.reason);
  }
  return assessment;
}

function sanitizeId(id: string): string {
  return String(id || '')
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .slice(0, 128);
}

/**
 * B-23：deferred 舊快照與手動模式 Sheet 同步補推前，
 * 以最新 pending-delete 過濾快照，避免已刪項目被舊清單寫回。
 */
export function filterPendingDeletedFromSnapshot<
  T extends { cases: Array<{ id: string }>; budgets: Array<{ id: string }> }
>(
  snapshot: T,
  pendingDeletedCaseIds: Set<string>,
  pendingDeletedBudgetIds: Set<string>
): T {
  const deletedCases = new Set(
    Array.from(pendingDeletedCaseIds).flatMap((id) => [id, sanitizeId(id)])
  );
  const deletedBudgets = new Set(
    Array.from(pendingDeletedBudgetIds).flatMap((id) => [id, sanitizeId(id)])
  );
  return {
    ...snapshot,
    cases: (snapshot.cases || []).filter(
      (c) => !deletedCases.has(c.id) && !deletedCases.has(sanitizeId(c.id))
    ),
    budgets: (snapshot.budgets || []).filter(
      (b) => !deletedBudgets.has(b.id) && !deletedBudgets.has(sanitizeId(b.id))
    )
  };
}

/**
 * Shared-First ancestry 判斷：case folder 的父層鏈必須能回到共用根。
 * parentChain 由近到遠，例如 [年度夾, 共用根] 或 [共用根]。
 */
export function isUnderSharedRoot(
  folderId: string,
  parentChain: string[],
  sharedRootFolderId?: string
): boolean {
  const rootId = sharedRootFolderId?.trim();
  if (!rootId) return false;
  if (folderId === rootId) return true;
  return parentChain.includes(rootId);
}

/**
 * 2026-12-21 檢核回復事件護欄。
 *
 * Drive 檢核把節點標記完成只改本機 + dirty；若子節點（Case_Timeline）
 * 寫入被略過/失敗，而存儲流程仍清 dirty 並以雲端舊節點覆寫本機，
 * 畫面就會「儲存就回復原來樣子」且無任何錯誤訊息。
 * 以下兩個純函式供存儲/表單路徑共用，確保：
 * 1. 雲端快照不得覆寫仍 dirty 的本機案件；
 * 2. 表單整包存檔不得洗掉既有節點的完成證據（actualDate/Drive 檢核紀錄）。
 */
export function mergeCloudCasesRespectingDirty<T extends { id: string }>(
  cloudCases: T[],
  localCases: T[],
  dirtyCaseIds: Set<string>
): T[] {
  if (dirtyCaseIds.size === 0) return cloudCases;
  const dirty = new Set(
    Array.from(dirtyCaseIds).flatMap((id) => [id, sanitizeId(id)])
  );
  const localById = new Map(localCases.map((c) => [sanitizeId(c.id), c]));
  const merged = cloudCases.map((cloudCase) => {
    const docId = sanitizeId(cloudCase.id);
    if ((dirty.has(cloudCase.id) || dirty.has(docId)) && localById.has(docId)) {
      return { ...localById.get(docId)!, id: cloudCase.id };
    }
    return cloudCase;
  });
  const mergedIds = new Set(merged.map((c) => sanitizeId(c.id)));
  localCases.forEach((localCase) => {
    const docId = sanitizeId(localCase.id);
    if ((dirty.has(localCase.id) || dirty.has(docId)) && !mergedIds.has(docId)) {
      merged.push(localCase);
    }
  });
  return merged;
}

interface NodeEvidenceLike {
  code: string;
  actualDate?: string;
  status?: string;
  driveMatchedFileName?: string;
  driveMatchedFileUrl?: string;
  driveUrl?: string;
  driveVerifiedAt?: string;
}

/**
 * 表單存檔以開啟當下的節點 snapshot 整包送回；若期間 Drive 檢核已把
 * 節點標記完成，incoming 節點會缺完成證據。此時保留 existing 的證據，
 * 只接受 incoming 的啟用/期限等表單可編輯欄位。
 * 表單本身無法編輯 actualDate，因此不影響使用者意圖；要取消完成請在
 * 案件詳情節點清單操作（updateNode 路徑不受此護欄影響）。
 */
export function preserveCompletedNodeEvidence<N extends NodeEvidenceLike>(
  existingNodes: N[] | undefined,
  incomingNodes: N[] | undefined
): N[] | undefined {
  if (!existingNodes?.length || !incomingNodes?.length) return incomingNodes;
  const existingByCode = new Map(existingNodes.map((n) => [n.code, n]));
  return incomingNodes.map((incoming) => {
    const existing = existingByCode.get(incoming.code);
    if (!existing) return incoming;
    const existingHasEvidence = Boolean(
      existing.actualDate?.trim() || existing.driveVerifiedAt || existing.driveMatchedFileName
    );
    const incomingHasEvidence = Boolean(
      incoming.actualDate?.trim() || incoming.driveVerifiedAt || incoming.driveMatchedFileName
    );
    if (!existingHasEvidence || incomingHasEvidence) return incoming;
    return {
      ...incoming,
      actualDate: existing.actualDate,
      status: existing.status,
      driveMatchedFileName: existing.driveMatchedFileName,
      driveMatchedFileUrl: existing.driveMatchedFileUrl,
      driveUrl: existing.driveUrl,
      driveVerifiedAt: existing.driveVerifiedAt
    };
  });
}

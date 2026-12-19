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

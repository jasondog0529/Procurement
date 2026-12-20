/**
 * 防誤刪護欄（2026-12-20 事件）。
 * 刪除確認必須 single-flight，且執行前重驗目標身分與對話框快照一致；
 * 確認框開啟期間不得被其他確認靜默覆寫。
 */

export interface SingleFlight {
  tryAcquire: () => boolean;
  release: () => void;
  isLocked: () => boolean;
}

export function createSingleFlight(): SingleFlight {
  let locked = false;
  return {
    tryAcquire: () => {
      if (locked) return false;
      locked = true;
      return true;
    },
    release: () => {
      locked = false;
    },
    isLocked: () => locked
  };
}

export interface DeleteTargetSnapshot {
  id: string;
  caseNumber: string;
  caseName: string;
  driveRootFolderId?: string;
}

export function validateDeleteTargetSnapshot(
  snapshot: DeleteTargetSnapshot,
  current: DeleteTargetSnapshot | undefined | null
): { ok: boolean; reason?: string } {
  if (!current) {
    return { ok: false, reason: `案件 ${snapshot.caseNumber} 已不存在，刪除已中止，未執行任何清理。` };
  }
  const mismatches: string[] = [];
  if (current.id !== snapshot.id) mismatches.push('案件 id');
  if (current.caseNumber !== snapshot.caseNumber) mismatches.push('案號');
  if (current.caseName !== snapshot.caseName) mismatches.push('案名');
  if ((current.driveRootFolderId || '') !== (snapshot.driveRootFolderId || '')) {
    mismatches.push('Drive 資料夾綁定');
  }
  if (mismatches.length > 0) {
    return {
      ok: false,
      reason: `刪除目標已變更（${mismatches.join('、')}與確認對話框不一致），已中止刪除，未執行任何清理。請重新確認要刪除的案件。`
    };
  }
  return { ok: true };
}

/**
 * 已有刪除確認開啟時，新的確認不得靜默覆寫；
 * 關閉（isOpen=false）永遠放行。
 */
export function shouldBlockConfirmOverwrite(
  current: { isOpen: boolean; kind?: string },
  next: { isOpen: boolean; kind?: string }
): boolean {
  return Boolean(current.isOpen && current.kind === 'delete-case' && next.isOpen);
}

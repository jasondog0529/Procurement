/**
 * 防誤刪與案件 tombstone 針對性測試（2026-12-20 事件）。
 * 執行：npx tsx src/services/deleteGuard.test.ts
 */
import assert from 'node:assert';
import {
  createSingleFlight,
  shouldBlockConfirmOverwrite,
  validateDeleteTargetSnapshot
} from './deleteGuard';
import {
  collectDeletedCaseTombstoneKeys,
  isCaseTombstoned
} from './deletionTombstones';
import {
  deduplicateDateCoercedCases,
  reconcileSheetCaseMasterWithAppCases
} from './googleSheetsService';
import { CaseHistoryEntry, ProcurementCase } from '../types/procurement';
import { generateDefaultNodes } from './procurementDefaults';

// 1. single-flight：連點只取得一次，release 後可再取得
{
  const flight = createSingleFlight();
  assert.equal(flight.tryAcquire(), true);
  assert.equal(flight.tryAcquire(), false, '執行中重入應被忽略');
  assert.equal(flight.isLocked(), true);
  flight.release();
  assert.equal(flight.tryAcquire(), true);
  flight.release();
}

// 2. 重驗：身分一致放行；案號/案名/資料夾不一致或目標消失中止
{
  const snapshot = {
    id: 'case-115-08-01-123',
    caseNumber: '115-08-01',
    caseName: 'final-test',
    driveRootFolderId: 'folder-final'
  };
  assert.equal(validateDeleteTargetSnapshot(snapshot, { ...snapshot }).ok, true);
  assert.equal(
    validateDeleteTargetSnapshot(snapshot, {
      id: 'case-116-08-01',
      caseNumber: '116-08-01',
      caseName: '真案',
      driveRootFolderId: 'folder-real'
    }).ok,
    false,
    '目標被換成另一案必須中止'
  );
  assert.equal(
    validateDeleteTargetSnapshot(snapshot, { ...snapshot, driveRootFolderId: 'folder-other' }).ok,
    false
  );
  assert.equal(validateDeleteTargetSnapshot(snapshot, null).ok, false);
}

// 3. 確認覆寫保護：刪除確認開啟中不得被覆寫，關閉放行
{
  assert.equal(
    shouldBlockConfirmOverwrite(
      { isOpen: true, kind: 'delete-case' },
      { isOpen: true, kind: 'other' }
    ),
    true
  );
  assert.equal(
    shouldBlockConfirmOverwrite(
      { isOpen: true, kind: 'delete-case' },
      { isOpen: false, kind: 'delete-case' }
    ),
    false
  );
  assert.equal(
    shouldBlockConfirmOverwrite({ isOpen: true, kind: 'other' }, { isOpen: true }),
    false
  );
}

const hist = (
  action: CaseHistoryEntry['action'],
  caseNumber: string,
  timestamp: string,
  lastStageName = '1. 準備/需求階段'
): CaseHistoryEntry =>
  ({
    id: `h-${timestamp}-${caseNumber}-${action}`,
    timestamp,
    rocDateTime: timestamp,
    action,
    fiscalYear: 116,
    budgetCode: '116-08-2000-2054-02',
    caseNumber,
    caseName: caseNumber,
    category: '勞務',
    budgetAmount: 17064,
    reimbursedAmount: 0,
    lastStageName,
    driveCleanupStatus: '-'
  }) as CaseHistoryEntry;

// 4. 案件 tombstone：deleted 後無 created 擋下；updated 不解除；重建解除；預算事件不干擾
{
  const keys = collectDeletedCaseTombstoneKeys([
    hist('created', '116-08-01', '2026-12-01T00:00:00Z'),
    hist('deleted', '116-08-01', '2026-12-20T14:28:59Z'),
    hist('updated', '116-08-01', '2026-12-20T14:29:30Z')
  ]);
  assert.equal(isCaseTombstoned(keys, '116-08-01'), true);
  assert.equal(isCaseTombstoned(keys, '0116-08-01'), true, '日期誤判案號也要擋');
  assert.equal(isCaseTombstoned(keys, '115-08-01'), false);

  const rebuilt = collectDeletedCaseTombstoneKeys([
    hist('deleted', '116-08-01', '2026-12-20T14:28:59Z'),
    hist('created', '116-08-01', '2026-12-21T00:00:00Z')
  ]);
  assert.equal(isCaseTombstoned(rebuilt, '116-08-01'), false, '合法重建應放行');

  const budgetOnly = collectDeletedCaseTombstoneKeys([
    hist('deleted', '116-08-01', '2026-12-20T14:28:59Z', '預算項目')
  ]);
  assert.equal(isCaseTombstoned(budgetOnly, '116-08-01'), false);
}

const makeCase = (patch: Partial<ProcurementCase>): ProcurementCase =>
  ({
    id: 'case-x',
    fiscalYear: 116,
    caseNumber: '116-08-01',
    caseName: '真案',
    category: '勞務',
    budgetAmount: 17064,
    tenderMethod: '小額採購',
    awardMethod: '最低標',
    currentStageId: 'stage_1_prep',
    currentStageName: '1. 準備/需求階段',
    progressPercentage: 0,
    nodes: generateDefaultNodes('2026-12-01'),
    createdAt: '2026-12-01',
    updatedAt: '2026-12-01',
    ...patch
  }) as ProcurementCase;

// 5. 跨案號同 folderId 不合併、兩卡保留並警告；placeholder 才合併
{
  const real = makeCase({ id: 'case-116-08-01', driveRootFolderId: 'folder-shared' });
  const test = makeCase({
    id: 'case-115-08-01-1',
    fiscalYear: 115,
    caseNumber: '115-08-01',
    caseName: 'final-test',
    driveRootFolderId: 'folder-shared'
  });
  const result = deduplicateDateCoercedCases([real, test]);
  assert.equal(result.cases.length, 2, '跨案號同 folderId 不得合併吞案');
  assert.equal(result.removedDuplicateIds.length, 0);
  assert.equal(result.folderConflictWarnings.length, 1);

  const placeholder = makeCase({
    id: 'case-placeholder',
    caseNumber: '116-99-99',
    caseName: '116-99-99',
    driveRootFolderId: 'folder-shared'
  });
  const merged = deduplicateDateCoercedCases([real, placeholder]);
  assert.equal(merged.cases.length, 1, 'placeholder 同 folderId 仍可合併');
}

// 6. reconcile：已刪案件 Sheet 舊列還在也不復活；重建後可加回
{
  const snapshot = {
    spreadsheetId: 'sheet-1',
    spreadsheetUrl: 'https://example.invalid/sheet-1',
    caseMasterRows: [
      {
        fiscalYear: 116,
        budgetCode: '116-08-2000-2054-02',
        caseNumber: '116-08-01',
        caseName: '真案',
        category: '勞務' as const,
        budgetAmount: 17064,
        awardAmount: 17064,
        driveRootFolderId: 'folder-real',
        currentStageName: '1. 準備/需求階段',
        assignedToName: '段二哥',
        assignedToEmail: 'mybot1151120@gmail.com'
      }
    ],
    budgets: [],
    deletedCaseNumbers: new Set<string>(),
    createdMissingTabs: []
  };
  const blocked = reconcileSheetCaseMasterWithAppCases({
    sheetSnapshot: snapshot,
    currentCases: [],
    currentBudgets: [],
    caseHistory: [hist('deleted', '116-08-01', '2026-12-20T14:28:59Z')],
    deletedCaseIds: new Set(['case-116-08-01'])
  });
  assert.equal(blocked.mergedCases.length, 0, '已刪案件不得由 Sheet 舊列復活成草稿');
  assert.equal(blocked.addedFromSheetCount, 0);

  const rebuilt = reconcileSheetCaseMasterWithAppCases({
    sheetSnapshot: snapshot,
    currentCases: [],
    currentBudgets: [],
    caseHistory: [
      hist('deleted', '116-08-01', '2026-12-20T14:28:59Z'),
      hist('created', '116-08-01', '2026-12-21T00:00:00Z')
    ],
    deletedCaseIds: new Set<string>()
  });
  assert.equal(rebuilt.mergedCases.length, 1, '刪除後合法重建應可由 Sheet 加回');
}

console.log('deleteGuard tests passed');

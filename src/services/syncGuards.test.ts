import assert from 'node:assert/strict';
import {
  assessListShrink,
  filterPendingDeletedFromSnapshot,
  isUnderSharedRoot,
  mergeCloudCasesRespectingDirty,
  preserveCompletedNodeEvidence
} from './syncGuards';

// 空本機清單不得清空雲端/Sheet
assert.equal(
  assessListShrink({ label: '案件', localCount: 0, remoteCount: 3 }).blocked,
  true
);
assert.equal(
  assessListShrink({ label: '預算', localCount: 0, remoteCount: 38 }).blocked,
  true
);

// 驟減 fail-closed
assert.equal(
  assessListShrink({ label: '預算', localCount: 20, remoteCount: 38 }).blocked,
  true
);
assert.equal(
  assessListShrink({ label: '案件', localCount: 1, remoteCount: 3 }).blocked,
  true
);

// 合法單筆/少數筆刪除仍可同步
assert.equal(
  assessListShrink({
    label: '預算',
    localCount: 37,
    remoteCount: 38,
    explicitDeleteCount: 1
  }).blocked,
  false
);
assert.equal(
  assessListShrink({ label: '案件', localCount: 2, remoteCount: 3 }).blocked,
  false
);

// 批次刪除有 pending-delete 證據時合法，即使刪很多
assert.equal(
  assessListShrink({
    label: '預算',
    localCount: 0,
    remoteCount: 38,
    explicitDeleteCount: 38
  }).blocked,
  false
);

// 雲端本來就空
assert.equal(
  assessListShrink({ label: '案件', localCount: 0, remoteCount: 0 }).blocked,
  false
);

// Deferred 舊快照/手動模式：最新 pending-delete 過濾已刪項目
const filtered = filterPendingDeletedFromSnapshot(
  {
    cases: [{ id: 'case-1' }, { id: 'case-2' }],
    budgets: [{ id: 'budget-1' }, { id: 'budget-2' }]
  },
  new Set(['case-2']),
  new Set(['budget-1'])
);
assert.deepEqual(filtered.cases.map((c) => c.id), ['case-1']);
assert.deepEqual(filtered.budgets.map((b) => b.id), ['budget-2']);

// Shared-First ancestry
assert.equal(isUnderSharedRoot('case', ['year', 'root'], 'root'), true);
assert.equal(isUnderSharedRoot('case', ['root'], 'root'), true);
assert.equal(isUnderSharedRoot('case', ['personal-year', 'personal-root'], 'root'), false);
assert.equal(isUnderSharedRoot('case', ['old-year', 'old-root'], 'root'), false);
assert.equal(isUnderSharedRoot('case', ['year', 'root'], ''), false);

// 2026-12-21 檢核回復：雲端回讀不得覆寫仍 dirty 的本機案件
{
  const cloud = [
    { id: 'case-116-08-01-x', progress: 0 },
    { id: 'case-other', progress: 50 }
  ];
  const local = [
    { id: 'case-116-08-01-x', progress: 25 },
    { id: 'case-other', progress: 50 }
  ];
  const merged = mergeCloudCasesRespectingDirty(
    cloud,
    local,
    new Set(['case-116-08-01-x'])
  );
  assert.equal(merged[0].progress, 25, 'dirty 案件應保留本機檢核結果');
  assert.equal(merged[1].progress, 50);
  assert.equal(
    mergeCloudCasesRespectingDirty(cloud, local, new Set())[0].progress,
    0,
    '無 dirty 時以雲端為準'
  );
  const withLocalOnly = mergeCloudCasesRespectingDirty(
    [{ id: 'case-other', progress: 50 }],
    local,
    new Set(['case-116-08-01-x'])
  );
  assert.equal(withLocalOnly.length, 2, '雲端尚無的 dirty 案件應保留');
}

// 表單整包存檔不得洗掉 Drive 檢核完成證據
{
  const existing: Array<{
    code: string;
    actualDate?: string;
    status?: string;
    driveMatchedFileName?: string;
    driveVerifiedAt?: string;
  }> = [
    {
      code: '1-1',
      actualDate: '2026-11-30',
      status: 'completed',
      driveMatchedFileName: '1-1需求簽辦與預算確認.pdf',
      driveVerifiedAt: '2026-12-21T02:13:00.000Z'
    },
    { code: '4-4', status: 'in_progress' }
  ];
  const incoming: typeof existing = [
    { code: '1-1', status: 'overdue' },
    { code: '4-4', status: 'in_progress' }
  ];
  const preserved = preserveCompletedNodeEvidence(existing, incoming)!;
  assert.equal(preserved[0].actualDate, '2026-11-30');
  assert.equal(preserved[0].status, 'completed');
  assert.equal(preserved[0].driveMatchedFileName, '1-1需求簽辦與預算確認.pdf');
  assert.equal(preserved[1].status, 'in_progress');
  // incoming 已有證據時不覆寫
  const incomingDone: typeof existing = [
    { code: '1-1', actualDate: '2026-12-01', status: 'completed' }
  ];
  assert.equal(
    preserveCompletedNodeEvidence(existing, incomingDone)![0].actualDate,
    '2026-12-01'
  );
}

console.log('ALL SYNC-GUARD TESTS PASSED');

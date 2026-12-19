import assert from 'node:assert/strict';
import {
  assessListShrink,
  filterPendingDeletedFromSnapshot,
  isUnderSharedRoot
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

console.log('ALL SYNC-GUARD TESTS PASSED');

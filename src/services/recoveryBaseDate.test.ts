/**
 * 還原路徑節點基準日測試（2026-12-21）。
 * 執行：npx tsx src/services/recoveryBaseDate.test.ts
 */
import assert from 'node:assert';
import {
  normalizeRecoveryDateOnly,
  resolveRecoveryBaseDate
} from './recoveryBaseDate';
import {
  buildCaseMasterSheetValues,
  parseCaseMasterSheetRows,
  reconcileSheetCaseMasterWithAppCases,
  SheetMasterSnapshot
} from './googleSheetsService';
import { CaseHistoryEntry, ProcurementCase } from '../types/procurement';
import { generateDefaultNodes } from './procurementDefaults';

const TODAY = '2026-12-21';

// 1. 日期正規化：純日期、斜線、UTC timestamp 換台北日期、無效值
assert.equal(normalizeRecoveryDateOnly('2026-11-30'), '2026-11-30');
assert.equal(normalizeRecoveryDateOnly('2026/11/5'), '2026-11-05');
assert.equal(normalizeRecoveryDateOnly('2026-11-30T17:30:00.000Z'), '2026-12-01');
assert.equal(normalizeRecoveryDateOnly('2026-13-40'), undefined);
assert.equal(normalizeRecoveryDateOnly(''), undefined);
assert.equal(normalizeRecoveryDateOnly(undefined), undefined);

// 2. 依可信度取第一個有效來源；未來日期跳過；全無效退回今天並標記推估
{
  const r = resolveRecoveryBaseDate(
    [
      { source: 'sheet-created-at', label: '總控表', value: undefined },
      { source: 'folder-created', label: '資料夾', value: '2026-12-01T02:00:00.000Z' },
      { source: 'earliest-file', label: '檔案', value: '2026-11-30' }
    ],
    TODAY
  );
  assert.equal(r.date, '2026-12-01');
  assert.equal(r.source, 'folder-created');
  assert.equal(r.isFallbackToday, false);
}
{
  const r = resolveRecoveryBaseDate(
    [{ source: 'sheet-created-at', label: '總控表', value: '2027-01-01' }],
    TODAY
  );
  assert.equal(r.date, TODAY);
  assert.equal(r.isFallbackToday, true);
}

// 3. Case_Master 建立日期欄匯出/解析往返
{
  const fakeCase = {
    fiscalYear: 116,
    caseNumber: '116-08-01',
    caseName: '測試案',
    category: '勞務',
    budgetAmount: 17064,
    currentStageName: '1. 準備/需求簽核',
    progressPercentage: 25,
    tenderMethod: '小額採購',
    awardMethod: '最低標',
    assignedToName: '段二哥',
    assignedToEmail: 'mybot1151120@gmail.com',
    createdAt: '2026-11-30',
    nodes: generateDefaultNodes('2026-11-30')
  } as unknown as ProcurementCase;
  const values = buildCaseMasterSheetValues([fakeCase], []);
  assert.equal(values[0][22], '案件建立日期');
  assert.equal(values[1][22], '2026-11-30');
  const { rows } = parseCaseMasterSheetRows(values);
  assert.equal(rows[0].createdAt, '2026-11-30');
}

function snapshotWithRow(createdAt?: string): SheetMasterSnapshot {
  return {
    spreadsheetId: 'sheet-1',
    spreadsheetUrl: 'https://example.com/sheet-1',
    caseMasterRows: [
      {
        fiscalYear: 116,
        caseNumber: '116-08-01',
        caseName: '還原測試案',
        category: '勞務',
        budgetAmount: 17064,
        currentStageName: '1. 準備/需求簽核',
        createdAt
      }
    ],
    budgets: [],
    deletedCaseNumbers: new Set<string>(),
    createdMissingTabs: []
  };
}

function historyEntry(action: CaseHistoryEntry['action'], timestamp: string): CaseHistoryEntry {
  return {
    id: `h-${action}-${timestamp}`,
    timestamp,
    rocDateTime: timestamp.replace('T', ' ').slice(0, 19),
    action,
    fiscalYear: 116,
    budgetCode: '未綁定',
    caseNumber: '116-08-01',
    caseName: '還原測試案',
    category: '勞務',
    budgetAmount: 17064,
    reimbursedAmount: 0,
    lastStageName: '1. 準備/需求簽核',
    driveCleanupStatus: ''
  } as CaseHistoryEntry;
}

// 4. reconcile 補回：Sheet 建立日期優先，節點與 createdAt 以建立日起算，不用今天
{
  const { mergedCases, addedFromSheetCount } = reconcileSheetCaseMasterWithAppCases({
    sheetSnapshot: snapshotWithRow('2026-11-30'),
    currentCases: [],
    currentBudgets: [],
    caseHistory: [historyEntry('created', '2026-12-05T01:00:00.000Z')]
  });
  assert.equal(addedFromSheetCount, 1);
  const restored = mergedCases[0];
  assert.equal(restored.createdAt, '2026-11-30');
  const expected = generateDefaultNodes('2026-11-30');
  assert.equal(restored.nodes[0].targetDate, expected[0].targetDate);
  assert.ok(restored.memo?.includes('總控表案件建立日期'));
}

// 5. reconcile 補回：無 Sheet 建立日期時用 Case_History created 事件
{
  const { mergedCases } = reconcileSheetCaseMasterWithAppCases({
    sheetSnapshot: snapshotWithRow(undefined),
    currentCases: [],
    currentBudgets: [],
    caseHistory: [historyEntry('created', '2026-12-01T02:00:00.000Z')]
  });
  assert.equal(mergedCases[0].createdAt, '2026-12-01');
  assert.ok(mergedCases[0].memo?.includes('Case_History 建立事件'));
}

// 6. reconcile 補回：完全無建立日來源才退回今天，memo 註明推估
{
  const { mergedCases } = reconcileSheetCaseMasterWithAppCases({
    sheetSnapshot: snapshotWithRow(undefined),
    currentCases: [],
    currentBudgets: [],
    caseHistory: []
  });
  const todayLocal = new Date();
  const todayStr = `${todayLocal.getFullYear()}-${String(todayLocal.getMonth() + 1).padStart(2, '0')}-${String(todayLocal.getDate()).padStart(2, '0')}`;
  // reconcile 內部以 UTC 日期退回，允許與本地日期差一天
  const diffDays = Math.abs(
    (new Date(mergedCases[0].createdAt).getTime() - new Date(todayStr).getTime()) / 86400000
  );
  assert.ok(diffDays <= 1, `退回日期應接近今天，實際 ${mergedCases[0].createdAt}`);
  assert.ok(mergedCases[0].memo?.includes('以還原當天推估'));
}

console.log('recoveryBaseDate.test.ts 全部通過');

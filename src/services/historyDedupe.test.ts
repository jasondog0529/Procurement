/**
 * B-09 follow-up 針對性測試（無 test runner 時以 tsx 直接執行）：
 *   npx tsx src/services/historyDedupe.test.ts
 * 涵蓋 Ko 已 Publish 第一版後舊重複列仍存在的失敗型態。
 */
import assert from 'node:assert/strict';
import { CaseHistoryEntry } from '../types/procurement';
import {
  dedupeCaseHistory,
  historyEventFingerprint,
  mergeCaseHistoryEntries,
  parseHistoryTime
} from './historyDedupe';
import { buildCaseHistorySheetValues } from './googleSheetsService';

const base: CaseHistoryEntry = {
  id: 'hist-185248',
  timestamp: '2026-12-18T10:52:48.000Z',
  rocDateTime: '2026-12-18 18:52:48',
  action: 'deleted',
  fiscalYear: 116,
  budgetCode: '測試用預算',
  caseNumber: '測試用預算',
  caseName: '測試用預算',
  category: '經常門',
  budgetAmount: 1000000,
  awardAmount: undefined,
  reimbursedAmount: 0,
  lastStageName: '預算項目',
  contractorName: undefined,
  driveCleanupStatus: '-',
  operatorEmail: undefined,
  note: '刪除預算項目 測試用預算 測試用預算 NT$1,000,000'
};

function variant(overrides: Partial<CaseHistoryEntry>): CaseHistoryEntry {
  return {
    ...base,
    id: 'hist-185604',
    timestamp: '2026-12-18T10:56:04.000Z',
    rocDateTime: '2026-12-18 18:56:04',
    ...overrides
  };
}

// 1. awardAmount undefined vs 0：顯示語意相同，不得造成指紋不同。
{
  const dup = variant({ awardAmount: 0, reimbursedAmount: undefined as unknown as number });
  assert.equal(historyEventFingerprint(base), historyEventFingerprint(dup));
  const values = buildCaseHistorySheetValues([dup, base]);
  assert.equal(values.length, 2, 'header + earliest only');
  assert.equal(values[1][0], '2026-12-18 18:52:48');
}

// 2. 前導單引號／全形／零寬字元／金額千分位寫法。
{
  const dup = variant({
    budgetCode: "'測試用預算",
    caseNumber: "''測試用預算",
    category: '經常門\u200B',
    note: '刪除預算項目 測試用預算 測試用預算 NT$1000000'
  });
  assert.equal(historyEventFingerprint(base), historyEventFingerprint(dup));
  assert.equal(dedupeCaseHistory([dup, base]).length, 1);
}

// 3. timestamp 格式差異：hidden timestamp 時區表示不同，顯示時間為準。
{
  const dup = variant({
    timestamp: '2026-12-18 18:56:04', // 無時區牆鐘時間
    rocDateTime: '2026/12/18 下午6:56:04'
  });
  assert.equal(
    parseHistoryTime(dup) - parseHistoryTime(base),
    (3 * 60 + 16) * 1000
  );
  assert.equal(dedupeCaseHistory([dup, base]).length, 1);
  const epochDup = variant({
    timestamp: String(Math.floor(Date.parse('2026-12-18T10:56:04.000Z') / 1000)),
    rocDateTime: ''
  });
  assert.equal(dedupeCaseHistory([epochDup, base]).length, 1);
}

// 4. 中間夾 updated 不應讓第二次刪除變合法；夾 created 才是合法重建再刪。
{
  const dup = variant({});
  const updatedBetween: CaseHistoryEntry = {
    ...base,
    id: 'hist-updated',
    action: 'updated',
    timestamp: '2026-12-18T10:54:00.000Z',
    rocDateTime: '2026-12-18 18:54:00',
    note: '更新預算項目 測試用預算'
  };
  assert.equal(
    dedupeCaseHistory([dup, updatedBetween, base]).filter((e) => e.action === 'deleted').length,
    1,
    'updated between deletes must not legitimize second delete'
  );

  const createdBetween: CaseHistoryEntry = {
    ...updatedBetween,
    id: 'hist-created',
    action: 'created',
    note: '新增預算項目 測試用預算'
  };
  assert.equal(
    dedupeCaseHistory([dup, createdBetween, base]).filter((e) => e.action === 'deleted').length,
    2,
    'recreate then delete again is legitimate'
  );
}

// 5. recent cutoff：未來時間戳不得讓舊重複列清不掉；隔天匯出也要清。
{
  const dup = variant({ awardAmount: 0 });
  const future: CaseHistoryEntry = {
    ...base,
    id: 'hist-future',
    action: 'created',
    budgetCode: '116-08-2000-2069-20',
    caseNumber: '116-08-2000-2069-20',
    caseName: '19919',
    timestamp: '2027-12-19T00:00:00.000Z',
    rocDateTime: '2027-12-19 08:00:00',
    note: '新增預算項目 19919'
  };
  const result = dedupeCaseHistory([future, dup, base], {
    nowMs: Date.parse('2026-12-20T00:00:00.000Z')
  });
  assert.equal(result.filter((e) => e.action === 'deleted').length, 1);
  // 即使呼叫端指定 recentMs，future newest 也不得推走 cutoff。
  const recentResult = dedupeCaseHistory([future, dup, base], {
    recentMs: 24 * 60 * 60 * 1000,
    nowMs: Date.parse('2026-12-19T01:00:00.000Z')
  });
  assert.equal(recentResult.filter((e) => e.action === 'deleted').length, 1);
}

// 6. 匯出端本機 history 不完整：既有 Sheet 兩列重複，incoming 只有新事件，
//    合併後仍只剩最早刪除列，且不洗掉其他歷程。
{
  const header = [
    '異動時間', '採購案號', '採購名稱', '作業類型', '變更明細', '操作人員',
    '所在階段', '預算科目代碼', '會計年度', '採購類別', '預算金額（NTD）',
    '決標金額（NTD）', '已核銷金額（NTD）', '得標廠商', 'Google Drive 清理狀態'
  ];
  const row = (time: string) => [
    time, '測試用預算', '測試用預算', '刪除採購案',
    '刪除預算項目 測試用預算 測試用預算 NT$1,000,000', '本機承辦人',
    '預算項目', '測試用預算', 116, '經常門', 1000000, '未決標', 0, '未確定', '-'
  ];
  const existing = [
    header,
    row('2026-12-18 18:56:04'),
    row('2026-12-18 18:52:48'),
    [
      '2026-12-16 11:30:39', '116-08-2000-2009-01', '一般事務費', '新增採購案',
      '批次匯入預算項目', '本機承辦人', '預算項目', '116-08-2000-2009-01',
      116, '經常門', 1000, '未決標', 0, '未確定', '-'
    ]
  ];
  const incomingNew: CaseHistoryEntry = {
    ...base,
    id: 'hist-19919-delete',
    action: 'deleted',
    budgetCode: '116-08-2000-2069-20',
    caseNumber: '116-08-2000-2069-20',
    caseName: '19919',
    timestamp: '2026-12-18T16:55:53.000Z',
    rocDateTime: '2026-12-19 00:55:53',
    note: '批次刪除預算項目 1 筆：116-08-2000-2069-20 19919 NT$1,000,000'
  };
  const values = buildCaseHistorySheetValues([incomingNew], existing);
  const times = values.slice(1).map((r) => String(r[0]));
  assert.ok(times.includes('2026-12-18 18:52:48'), 'earliest kept');
  assert.ok(!times.includes('2026-12-18 18:56:04'), 'duplicate removed');
  assert.ok(times.includes('2026-12-16 11:30:39'), 'other history preserved');
  assert.equal(times[0], '2026-12-19 00:55:53', 'newest first');
}

// 7. mergeCaseHistoryEntries：incoming 優先、既有補齊、最新在前。
{
  const merged = mergeCaseHistoryEntries([base], [variant({ awardAmount: 0 })]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'hist-185248');
}

console.log('historyDedupe.test.ts: all assertions passed');

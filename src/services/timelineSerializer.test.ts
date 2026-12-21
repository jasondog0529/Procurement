import assert from 'node:assert/strict';
import { generateDefaultNodes } from './procurementDefaults';
import {
  docDataToTimelineNode,
  serializeCaseTimelineNodeForFirestore
} from './firestoreSerializers';

// 2026-12-21 回歸：Drive 檢核後節點欄位 25 > 線上 rules update 上限 24，
// 更新被權限拒絕。序列化必須壓到 <=24 且保留檢核證據與使用者資料。
const caseItem = {
  id: 'case-116-08-01-i65m2q',
  caseNumber: '116-08-01',
  caseName: '116年度租用台北金融大樓股份有限公司無線電通訊站臺投保公共意外責任險',
  updatedAt: new Date().toISOString()
} as never;

const base = generateDefaultNodes('2026-12-20')[0];
const verified = {
  ...base,
  isEnabled: true,
  status: 'completed' as const,
  actualDate: '2026-12-15',
  driveMatchedFileName: '1-1需求簽辦與預算確認.pdf',
  driveMatchedFileUrl: 'https://drive.google.com/file/d/example/view',
  driveUrl: 'https://drive.google.com/file/d/example/view',
  driveVerifiedAt: new Date().toISOString(),
  notes: '承辦備註不可丟',
  calendarEventId: 'cal-1'
};

const serialized = serializeCaseTimelineNodeForFirestore(caseItem, verified);
assert.ok(Object.keys(serialized).length <= 24, `keys=${Object.keys(serialized).length}`);
assert.equal(serialized.actualDate, '2026-12-15');
assert.equal(serialized.driveMatchedFileName, '1-1需求簽辦與預算確認.pdf');
assert.equal(serialized.notes, '承辦備註不可丟');
assert.equal(serialized.calendarEventId, 'cal-1');
assert.equal(serialized.id, 'case-116-08-01-i65m2q__1-1');

// 捨棄的靜態欄位讀回時補回
const restored = docDataToTimelineNode(serialized);
assert.ok(restored.description.length > 0);
assert.ok(restored.legalReference.length > 0);
assert.equal(restored.driveSubfolderName, '01_需求簽核');
assert.equal(restored.driveUrl, 'https://drive.google.com/file/d/example/view');
assert.equal(restored.actualDate, '2026-12-15');

console.log('timelineSerializer.test.ts passed');

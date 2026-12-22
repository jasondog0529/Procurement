import assert from 'node:assert/strict';
import { applyCaseCreatedAtFix, resolveFormCreatedAt, validateCreatedAtFix } from './caseCreatedAtFix';
import { generateDefaultNodes } from './procurementDefaults';
import type { ProcurementCase } from '../types/procurement';

const nodes = generateDefaultNodes('2026-12-20');
const baseCase = {
  id: 'case-116-08-01-i65m2q',
  caseNumber: '116-08-01',
  caseName: '116年度租用台北金融大樓股份有限公司無線電通訊站臺投保公共意外責任險',
  createdAt: '2026-12-20',
  createdByEmail: 'jasondog83@gmail.com',
  assignedToEmail: 'mybot1151120@gmail.com',
  nodes
} as unknown as ProcurementCase;

// admin 可改：只改 createdAt，節點與歸屬不變，歷程 note 含舊→新
const ok = applyCaseCreatedAtFix(baseCase, '2026-12-11', 'admin', '2026-12-22');
assert.equal(ok.ok, true);
if (ok.ok) {
  assert.equal(ok.updatedCase.createdAt, '2026-12-11');
  assert.equal(ok.updatedCase.nodes, nodes);
  assert.equal(ok.updatedCase.createdByEmail, 'jasondog83@gmail.com');
  assert.equal(ok.updatedCase.assignedToEmail, 'mybot1151120@gmail.com');
  assert.match(ok.historyNote, /2026-12-20 → 2026-12-11/);
}

// handler / viewer 不可改
for (const role of ['handler', 'viewer', 'accountant', undefined]) {
  const denied = applyCaseCreatedAtFix(baseCase, '2026-12-11', role, '2026-12-22');
  assert.equal(denied.ok, false);
}

// 未來日期、格式錯誤、不存在日期、同日期皆擋
assert.ok(validateCreatedAtFix('2026-12-23', '2026-12-22'));
assert.ok(validateCreatedAtFix('2026/12/11', '2026-12-22'));
assert.ok(validateCreatedAtFix('2026-02-30', '2026-12-22'));
assert.equal(validateCreatedAtFix('2026-12-11', '2026-12-22'), null);
assert.equal(applyCaseCreatedAtFix(baseCase, '2026-12-20', 'admin', '2026-12-22').ok, false);

// 編輯表單起算基準日唯讀：編輯存檔 createdAt 原樣保留，不被表單 state 改寫
// （handler 編輯 payload 與雲端舊值相同，rules v4 不連帶擋整包存檔）
assert.equal(resolveFormCreatedAt(baseCase, '2026-12-22'), '2026-12-20');
assert.equal(resolveFormCreatedAt(baseCase, baseCase.createdAt), baseCase.createdAt);
// 新增案件：基準日可選，即建立日
assert.equal(resolveFormCreatedAt(null, '2026-12-22'), '2026-12-22');
assert.equal(resolveFormCreatedAt(undefined, '2026-12-01'), '2026-12-01');

console.log('caseCreatedAtFix tests passed');

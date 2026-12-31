import assert from 'node:assert/strict';
import type { ProcurementCase } from '../types/procurement';
import { buildProcurementMemo, createDefaultDecisionMemoState } from './procurementMemo';

const caseItem = {
  id: 'case-test',
  caseNumber: '116-TEST',
  caseName: '交換機維護採購案',
  category: '勞務',
  budgetAmount: 5_000_000,
  tenderMethod: '公開招標',
  awardMethod: '最低標',
  assignedToName: '段二哥',
  nodes: []
} as unknown as ProcurementCase;

// 事實未齊只能產草稿，且標待確認，不預設附件已檢陳
const draftState = createDefaultDecisionMemoState(caseItem);
draftState.decisionInput.schedule = { proposedTenderPeriodDays: 14 };
const draft = buildProcurementMemo(caseItem, draftState, new Date('2026-12-31T00:00:00Z'));
assert.equal(draft.isFormal, false);
assert.match(draft.title, /草稿／待確認/);
assert.match(draft.bodyText, /【待確認：需求緣起】/);
assert.match(draft.bodyText, /【待確認：附件對照】/);
assert.doesNotMatch(draft.bodyText, /預算項下勻支/);
assert.doesNotMatch(draft.bodyText, /95%/);

// 事實齊全且決策無 blocker 時可產正式版
const formalState = createDefaultDecisionMemoState(caseItem);
formalState.decisionInput.schedule = { proposedTenderPeriodDays: 14 };
formalState.facts = {
  origin: '既有交換機維護契約將屆期，須維持各分隊通聯。',
  scope: '六套交換機維護，履約期間一年。',
  existingRelation: '接續原維護契約，無新舊系統介接。',
  specialClauses: '無',
  budgetNote: '116年度業務費，已核定。',
  attachments: '附件一：維護規格書，證明採購範圍。\n附件二：預算資料，證明經費來源。',
  coSignUnits: '無',
  proposedAction: '奉核後陳請核定招標文件並公告招標。'
};
const formal = buildProcurementMemo(caseItem, formalState, new Date('2026-12-31T00:00:00Z'));
assert.equal(formal.isFormal, true);
assert.doesNotMatch(formal.title, /草稿/);
assert.match(formal.bodyText, /公告金額以上、未達查核金額/);
assert.match(formal.bodyText, /主（會）計及有關單位會同監辦/);
assert.match(formal.bodyText, /附件一：維護規格書/);

// 等標期低於下限時，即使事實齊全也只能產草稿並列攔阻事項
const blockedState = structuredClone(formalState);
blockedState.decisionInput.schedule = { proposedTenderPeriodDays: 4 };
const blocked = buildProcurementMemo(caseItem, blockedState, new Date('2026-12-31T00:00:00Z'));
assert.equal(blocked.isFormal, false);
assert.match(blocked.bodyText, /系統攔阻事項/);
assert.match(blocked.bodyText, /擬訂等標期低於法定下限/);

console.log('procurementMemo tests passed');

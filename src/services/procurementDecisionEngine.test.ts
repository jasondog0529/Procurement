import assert from 'node:assert/strict';
import {
  classifyAmountLevel,
  evaluateProcurementDecision,
  type ProcurementDecisionInput
} from './procurementDecisionEngine';

function baseInput(overrides: Partial<ProcurementDecisionInput> = {}): ProcurementDecisionInput {
  return {
    asOfDate: '2026-12-30',
    categoryMix: [{ category: '勞務', budgetAmount: 5_000_000 }],
    amountCalculation: { mode: 'standard', baseAmount: 5_000_000 },
    budget: { availableAmount: 5_000_000, status: 'approved' },
    tender: { selectedMethod: 'open' },
    award: { principle: 'lowest_with_base_price', evaluationMode: 'none' },
    schedule: { proposedTenderPeriodDays: 14 },
    ...overrides
  };
}

function hasBlocker(input: ProcurementDecisionInput, code: string): boolean {
  return evaluateProcurementDecision(input).validations.some(
    (item) => item.severity === 'blocker' && item.code === code
  );
}

// 金額邊界：等於門檻歸入上一級
assert.equal(classifyAmountLevel(150_000, '勞務'), 'small');
assert.equal(classifyAmountLevel(150_001, '勞務'), 'below_announcement');
assert.equal(classifyAmountLevel(1_499_999, '勞務'), 'below_announcement');
assert.equal(classifyAmountLevel(1_500_000, '勞務'), 'announcement');
assert.equal(classifyAmountLevel(9_999_999, '勞務'), 'announcement');
assert.equal(classifyAmountLevel(10_000_000, '勞務'), 'supervision');
assert.equal(classifyAmountLevel(20_000_000, '勞務'), 'large');
assert.equal(classifyAmountLevel(50_000_000, '工程'), 'supervision');
assert.equal(classifyAmountLevel(100_000_000, '財物'), 'large');
assert.equal(classifyAmountLevel(200_000_000, '工程'), 'large');

// 混合性質以占比最高者認定；並列攔阻，人工認定後放行
const mixed = evaluateProcurementDecision(baseInput({
  categoryMix: [
    { category: '勞務', budgetAmount: 800_000 },
    { category: '財物', budgetAmount: 200_000 }
  ]
}));
assert.equal(mixed.resolvedCategory, '勞務');
assert.match(mixed.categoryTrace.join(' '), /政府採購法第7條/);
assert.equal(hasBlocker(baseInput({
  categoryMix: [
    { category: '勞務', budgetAmount: 500_000 },
    { category: '財物', budgetAmount: 500_000 }
  ]
}), 'category.tie'), true);
const tieResolved = evaluateProcurementDecision(baseInput({
  categoryMix: [
    { category: '勞務', budgetAmount: 500_000 },
    { category: '財物', budgetAmount: 500_000 }
  ],
  categoryTieResolvedCategory: '勞務',
  categoryTieResolutionReason: '主要標的為系統維運服務，設備僅為附屬更換'
}));
assert.equal(tieResolved.resolvedCategory, '勞務');

// 後續擴充計入採購金額並跨級距
const expansion = evaluateProcurementDecision(baseInput({
  categoryMix: [{ category: '勞務', budgetAmount: 1_600_000 }],
  amountCalculation: {
    mode: 'standard',
    baseAmount: 1_400_000,
    expansionAmount: 200_000,
    expansionPeriod: '次年1年',
    expansionCeiling: '20萬元',
    expansionStatedInOriginalDocuments: true
  },
  budget: { availableAmount: 1_600_000, status: 'approved' }
}));
assert.equal(expansion.procurementAmount, 1_600_000);
assert.equal(expansion.amountLevel, 'announcement');

// 複數決標不同標的逐項認定，預算以總額檢查
const multiple = evaluateProcurementDecision(baseInput({
  categoryMix: [{ category: '財物', budgetAmount: 1_800_000 }],
  amountCalculation: {
    mode: 'multiple_different',
    items: [
      { name: '交換機模組', category: '財物', budgetAmount: 1_600_000 },
      { name: '維護服務', category: '勞務', budgetAmount: 200_000 }
    ]
  },
  budget: { availableAmount: 1_800_000, status: 'approved' },
  award: {
    principle: 'multiple_award',
    evaluationMode: 'none',
    multipleAwardBasePriceMethod: '分項訂底價',
    multipleAwardGuaranteeMethod: '分項計算',
    multipleAwardAcceptanceMethod: '分項驗收'
  }
}));
assert.equal(multiple.procurementAmount, 1_600_000);
assert.equal(multiple.budgetComparisonAmount, 1_800_000);
assert.equal(multiple.amountItems[0].level, 'announcement');
assert.equal(multiple.amountItems[1].level, 'below_announcement');

// 預算不足未說明攔阻；填理由後不再是 blocker
assert.equal(hasBlocker(baseInput({
  budget: { availableAmount: 4_000_000, status: 'approved' }
}), 'budget.insufficient'), true);
assert.equal(hasBlocker(baseInput({
  budget: {
    availableAmount: 4_000_000,
    status: 'approved',
    differenceReason: '不足部分由保留款支應，核准文號另附'
  }
}), 'budget.insufficient'), false);

// 等標期：電子領標扣3、電子投標扣2；併公開閱覽時下限取最大值
const electronic = evaluateProcurementDecision(baseInput({
  schedule: {
    proposedTenderPeriodDays: 9,
    reductions: {
      electronicDocumentAccess: { confirmed: true, statedInAnnouncement: true },
      electronicSubmission: { confirmed: true, statedInDocuments: true }
    }
  }
}));
assert.equal(electronic.tenderPeriod.baselineDays, 14);
assert.equal(electronic.tenderPeriod.reductionDays, 5);
assert.equal(electronic.tenderPeriod.legalMinimumDays, 9);
assert.equal(electronic.canGenerateFormalMemo, true);

const preview = evaluateProcurementDecision(baseInput({
  schedule: {
    proposedTenderPeriodDays: 9,
    reductions: {
      publicPreview: { confirmed: true, noMajorChange: true },
      electronicDocumentAccess: { confirmed: true, statedInAnnouncement: true },
      electronicSubmission: { confirmed: true, statedInDocuments: true }
    }
  }
}));
assert.equal(preview.tenderPeriod.legalMinimumDays, 10);
assert.equal(preview.validations.some((item) => item.code === 'period.below_minimum'), true);

// 緊急縮短公告以上不得低於10日
assert.equal(hasBlocker(baseInput({
  schedule: {
    proposedTenderPeriodDays: 9,
    reductions: {
      emergency: { confirmed: true, facts: '通訊系統故障須立即修復', approvalConfirmed: true }
    }
  }
}), 'period.below_minimum'), true);

// 流標重行公告以上不得少於7日；事實未齊不得縮短
assert.equal(hasBlocker(baseInput({
  schedule: {
    proposedTenderPeriodDays: 3,
    reductions: {
      retender: {
        eventType: 'failed_or_revoked_or_terminated',
        eventDate: '2026-12-01',
        retenderDate: '2026-12-20',
        noMajorChange: true
      }
    }
  }
}), 'period.below_minimum'), true);
assert.equal(hasBlocker(baseInput({
  schedule: {
    proposedTenderPeriodDays: 7,
    reductions: {
      retender: { eventType: 'failed_or_revoked_or_terminated', noMajorChange: true }
    }
  }
}), 'period.retender_facts'), true);

// 限制性招標事實未齊攔阻；齊全後放行
assert.equal(hasBlocker(baseInput({
  tender: { selectedMethod: 'restricted', restrictedClause: '22-1-4', facts: {} },
  schedule: {}
}), 'tender.restricted_fact'), true);
const restrictedOk = evaluateProcurementDecision(baseInput({
  tender: {
    selectedMethod: 'restricted',
    restrictedClause: '22-1-4',
    facts: {
      originalProcurement: true,
      compatibilityOrInteroperability: '新舊交換機須介接既有錄音與派遺系統',
      mustUseOriginalSupplier: true
    }
  },
  schedule: {}
}));
assert.equal(restrictedOk.canGenerateFormalMemo, true);
assert.equal(restrictedOk.tenderPeriod.applicable, false);

// 共同供應契約附加採購超限攔阻
assert.equal(hasBlocker(baseInput({
  tender: { selectedMethod: 'common_supply_contract' },
  schedule: {},
  commonSupplyContract: {
    contractNumber: 'TEST-001',
    applicableAgencyConfirmed: true,
    itemInContract: true,
    validUntil: '2027-12-31',
    orderLimit: 10_000_000,
    orderAmount: 5_000_000,
    additionalAmount: 200_000
  }
}), 'common.additional_limit'), true);

// 身心障礙優先、原住民地區、條約協定事實未齊攔阻
assert.equal(hasBlocker(baseInput({
  priorityScenarios: { disability: { selected: true } }
}), 'priority.disability_facts'), true);
assert.equal(hasBlocker(baseInput({
  priorityScenarios: {
    indigenous: {
      selected: true,
      locatedInIndigenousArea: true,
      vendorQualificationMethod: '查驗原住民廠商證明'
    }
  }
}), 'priority.indigenous_level'), true);
assert.equal(hasBlocker(baseInput({
  priorityScenarios: { treaty: { possible: true } }
}), 'treaty.pending'), true);

// 適用、準用、參考最有利標義務分開
const most = evaluateProcurementDecision(baseInput({
  award: {
    principle: 'most_advantageous',
    evaluationMode: 'most_advantageous',
    heterogeneousReason: '系統整合品質與維運能力差異重大，不宜只以價格決標'
  }
}));
assert.ok(most.obligations.some((item) => item.code === 'most.superior_approval'));
assert.ok(most.obligations.some((item) => item.code === 'most.committee'));
assert.equal(most.basePriceRequirement, 'optional_no_base');

const quasi = evaluateProcurementDecision(baseInput({
  tender: {
    selectedMethod: 'restricted',
    restrictedClause: '22-1-9',
    facts: { eligibleServiceType: '資訊服務', publicObjectiveSelection: true }
  },
  award: { principle: 'most_advantageous', evaluationMode: 'quasi_most_advantageous' }
}));
assert.ok(quasi.obligations.some((item) => item.code === 'quasi.committee'));
assert.equal(quasi.obligations.some((item) => item.code === 'most.superior_approval'), false);

const reference = evaluateProcurementDecision(baseInput({
  categoryMix: [{ category: '勞務', budgetAmount: 1_000_000 }],
  amountCalculation: { mode: 'standard', baseAmount: 1_000_000 },
  budget: { availableAmount: 1_000_000, status: 'approved' },
  tender: { selectedMethod: 'public_solicitation_49' },
  award: { principle: 'lowest_without_base_price', evaluationMode: 'reference_most_advantageous', noBasePriceReason: 'difficult' },
  schedule: { proposedTenderPeriodDays: 5 }
}));
assert.ok(reference.obligations.some((item) => item.code === 'reference.review_team'));
assert.equal(reference.tenderPeriod.baselineDays, 5);

// 查核以上與公告以上監辦義務
const supervision = evaluateProcurementDecision(baseInput({
  categoryMix: [{ category: '勞務', budgetAmount: 10_000_000 }],
  amountCalculation: { mode: 'standard', baseAmount: 10_000_000 },
  budget: { availableAmount: 10_000_000, status: 'approved' },
  schedule: { proposedTenderPeriodDays: 21 }
}));
assert.equal(supervision.amountLevel, 'supervision');
assert.ok(supervision.obligations.some((item) => item.code === 'supervision.superior'));
assert.ok(supervision.obligations.some((item) => item.code === 'supervision.internal'));
assert.equal(supervision.tenderPeriod.baselineDays, 21);

// 招標方式與級距不相容攔阻
assert.equal(hasBlocker(baseInput({
  tender: { selectedMethod: 'public_solicitation_49' },
  schedule: { proposedTenderPeriodDays: 5 }
}), 'tender.incompatible_level'), true);

console.log('procurementDecisionEngine tests passed');

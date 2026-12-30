/**
 * @file src/services/procurementDecisionEngine.ts
 * @description pro-gov 第一版採購決策表規則引擎核心（批次 A）。
 *
 * 設計原則：
 * 1. 單一規則來源：性質、採購金額、級距、招標候選、決標原則、底價需求、
 *    等標期、監辦／核准義務與簽文法源，全部由同一份結構化輸入產生。
 * 2. 事實先於結論：勾選特殊情境只開啟事實欄位，未填齊不得產正式簽呈。
 * 3. 硬性驗證：等標期下限、預算差異、法源事實缺漏以 blocker 攔阻。
 * 4. 本模組只做純函數判斷，不寫 Firestore、Sheet、日曆，也不呼叫 AI。
 */
import type { ProcurementCategory } from '../types/procurement';

export const PROCUREMENT_DECISION_RULE_VERSION = '2026-12-30.1';

export type AmountLevel =
  | 'small'
  | 'below_announcement'
  | 'announcement'
  | 'supervision'
  | 'large';

export type TenderMethod =
  | 'open'
  | 'selective'
  | 'restricted'
  | 'public_solicitation_49'
  | 'small_direct'
  | 'common_supply_contract';

export type AwardPrinciple =
  | 'lowest_with_base_price'
  | 'lowest_without_base_price'
  | 'most_advantageous'
  | 'multiple_award';

export type EvaluationMode =
  | 'none'
  | 'scoring_pass_lowest'
  | 'most_advantageous'
  | 'quasi_most_advantageous'
  | 'reference_most_advantageous';

export type ValidationSeverity = 'blocker' | 'warning' | 'info';
export type BudgetStatus =
  | 'approved'
  | 'unapproved'
  | 'reserved'
  | 'advance_payment'
  | 'multi_year'
  | 'other';

export type SelectiveReason =
  | 'recurring'
  | 'long_review'
  | 'high_bid_cost'
  | 'complex_qualification'
  | 'research_development';

export type RestrictedClause =
  | '22-1-1'
  | '22-1-2'
  | '22-1-3'
  | '22-1-4'
  | '22-1-7'
  | '22-1-9'
  | '22-1-10'
  | '22-1-11'
  | '22-1-12'
  | '22-1-16'
  | 'other';

export interface ThresholdRule {
  version: string;
  effectiveFrom: string;
  source: string;
  smallAmountLimit: number;
  smallAmountBasisConfirmed: boolean;
  announcementAmount: number;
  supervisionAmount: Record<ProcurementCategory, number>;
  largeAmount: Record<ProcurementCategory, number>;
}

export const DEFAULT_THRESHOLD_RULE: ThresholdRule = {
  version: PROCUREMENT_DECISION_RULE_VERSION,
  effectiveFrom: '2023-01-01',
  source: '工程會111年12月23日工程企字第1110100798號令；臺北市小額採購依據待管理員確認',
  smallAmountLimit: 150_000,
  smallAmountBasisConfirmed: false,
  announcementAmount: 1_500_000,
  supervisionAmount: { 工程: 50_000_000, 財物: 50_000_000, 勞務: 10_000_000 },
  largeAmount: { 工程: 200_000_000, 財物: 100_000_000, 勞務: 20_000_000 }
};

export interface CategoryMixItem {
  category: ProcurementCategory;
  budgetAmount: number;
}

export interface MultipleAwardItem {
  name: string;
  category: ProcurementCategory;
  budgetAmount: number;
}

export type AmountCalculationInput =
  | {
      mode: 'standard';
      baseAmount: number;
      optionalAmount?: number;
      expansionAmount?: number;
      expansionPeriod?: string;
      expansionCeiling?: string;
      expansionStatedInOriginalDocuments?: boolean;
    }
  | {
      mode: 'batches';
      totalAmount: number;
      batchReason?: string;
      superiorApprovalConfirmed?: boolean;
    }
  | { mode: 'multiple_same'; totalAmount: number }
  | { mode: 'multiple_different'; items: MultipleAwardItem[] }
  | {
      mode: 'unit_price';
      estimatedQuantity?: number;
      estimatedUnitPrice?: number;
      estimatedTotalAmount?: number;
    }
  | { mode: 'uncertain_lease'; monthlyRent: number }
  | {
      mode: 'qualified_list';
      phase: 'qualification' | 'invitation';
      listPeriodEstimatedAmount?: number;
      invitationBudgetAmount?: number;
    }
  | { mode: 'expenditure_income'; expenditureAmount: number; incomeAmount?: number }
  | { mode: 'use_value'; useValueAmount: number }
  | {
      mode: 'other';
      amount: number;
      calculationDescription?: string;
      legalBasis?: string;
      manualConfirmed?: boolean;
    };

export interface BudgetInput {
  availableAmount?: number;
  status?: BudgetStatus;
  differenceReason?: string;
  reserveOrAdvanceBasis?: string;
}

export interface TenderInput {
  selectedMethod?: TenderMethod;
  selectiveReason?: SelectiveReason;
  qualifiedSupplierCount?: number;
  restrictedClause?: RestrictedClause;
  /** 法源要件事實；值為 true 或非空字串才視為已確認。 */
  facts?: Record<string, boolean | string | undefined>;
}

export interface AwardInput {
  principle?: AwardPrinciple;
  evaluationMode?: EvaluationMode;
  heterogeneousReason?: string;
  noBasePriceReason?: 'difficult' | 'most_advantageous' | 'small' | 'fixed_price' | 'other';
  multipleAwardBasePriceMethod?: string;
  multipleAwardGuaranteeMethod?: string;
  multipleAwardAcceptanceMethod?: string;
}

export interface TenderPeriodReductionInput {
  publicPreview?: { confirmed: boolean; noMajorChange?: boolean };
  electronicDocumentAccess?: { confirmed: boolean; statedInAnnouncement?: boolean };
  electronicSubmission?: { confirmed: boolean; statedInDocuments?: boolean };
  emergency?: { confirmed: boolean; facts?: string; approvalConfirmed?: boolean };
  retender?: {
    eventType: 'cancelled_or_suspended' | 'failed_or_revoked_or_terminated';
    eventDate?: string;
    retenderDate?: string;
    noMajorChange?: boolean;
  };
}

export interface ScheduleInput {
  proposedTenderPeriodDays?: number;
  selectiveStage?: 'qualification' | 'invitation';
  publicSolicitationRound?: 'first' | 'second_or_later';
  reductions?: TenderPeriodReductionInput;
}

export interface CommonSupplyContractInput {
  contractNumber?: string;
  applicableAgencyConfirmed?: boolean;
  itemInContract?: boolean;
  validUntil?: string;
  orderLimit?: number;
  orderAmount?: number;
  additionalAmount?: number;
  superiorApprovalConfirmed?: boolean;
}

export interface PriorityScenarioInput {
  disability?: {
    selected: boolean;
    itemInScope?: boolean;
    institutionQualified?: boolean;
    reasonablePriceMethod?: string;
    amountLimitApplicable?: boolean;
    annualRatioNote?: string;
  };
  indigenous?: {
    selected: boolean;
    locatedInIndigenousArea?: boolean;
    vendorQualificationMethod?: string;
    unableToContractException?: string;
  };
  treaty?: {
    possible: boolean;
    agreementName?: string;
    agencyLevel?: string;
    thresholdAmount?: number;
    applicabilityBasis?: string;
    baselineDays?: number;
  };
}

export interface ProcurementDecisionInput {
  asOfDate?: string;
  thresholdRule?: ThresholdRule;
  categoryMix: CategoryMixItem[];
  categoryTieResolutionReason?: string;
  categoryTieResolvedCategory?: ProcurementCategory;
  amountCalculation: AmountCalculationInput;
  budget?: BudgetInput;
  tender?: TenderInput;
  award?: AwardInput;
  schedule?: ScheduleInput;
  commonSupplyContract?: CommonSupplyContractInput;
  priorityScenarios?: PriorityScenarioInput;
}

export interface ValidationIssue {
  severity: ValidationSeverity;
  code: string;
  field: string;
  title: string;
  detail: string;
  legalBasis?: string;
}

export interface DecisionCandidate {
  method: TenderMethod;
  label: string;
  legalBasis: string;
  conditions: string[];
}

export interface Obligation {
  code: string;
  title: string;
  legalBasis: string;
  owner: string;
  timing?: string;
  nodeCode?: string;
}

export interface TenderPeriodResult {
  applicable: boolean;
  baselineDays: number | null;
  reductionDays: number;
  legalMinimumDays: number | null;
  proposedDays: number | null;
  legalBasis: string;
  trace: string[];
}

export interface AmountItemResult extends MultipleAwardItem {
  level: AmountLevel;
}

export interface ProcurementDecisionResult {
  ruleVersion: string;
  resolvedCategory: ProcurementCategory | null;
  categoryTrace: string[];
  procurementAmount: number | null;
  budgetComparisonAmount: number | null;
  amountLevel: AmountLevel | null;
  amountCalculationTrace: string[];
  amountItems: AmountItemResult[];
  tenderCandidates: DecisionCandidate[];
  selectedTenderMethod: TenderMethod | null;
  awardPrinciple: AwardPrinciple | null;
  evaluationMode: EvaluationMode;
  basePriceRequirement: 'required' | 'optional_no_base' | 'manual_review';
  tenderPeriod: TenderPeriodResult;
  obligations: Obligation[];
  validations: ValidationIssue[];
  missingFacts: string[];
  legalCitations: string[];
  canGenerateFormalMemo: boolean;
}

const CATEGORIES: ProcurementCategory[] = ['工程', '財物', '勞務'];

const RESTRICTED_REQUIRED_FACTS: Record<RestrictedClause, string[]> = {
  '22-1-1': ['originalTenderMethod', 'noBidOrNoQualifiedBid', 'noMajorChange'],
  '22-1-2': ['exclusiveRightOrSoleSupply', 'noSuitableAlternative'],
  '22-1-3': ['unforeseeableEmergency', 'cannotUseOpenOrSelectiveInTime', 'necessaryScope'],
  '22-1-4': ['originalProcurement', 'compatibilityOrInteroperability', 'mustUseOriginalSupplier'],
  '22-1-7': ['originalProcurement', 'expansionStatedInOriginalDocuments', 'expansionPeriodAmountOrQuantity'],
  '22-1-9': ['eligibleServiceType', 'publicObjectiveSelection'],
  '22-1-10': ['designCompetition', 'publicObjectiveSelection'],
  '22-1-11': ['publicSolicitationBasis'],
  '22-1-12': ['eligibleNonprofitProductOrService', 'providerQualification'],
  '22-1-16': ['authorityRecognitionOrCaseReason'],
  other: ['clause', 'facts', 'legalBasis', 'manualConfirmed']
};

function issue(
  validations: ValidationIssue[],
  severity: ValidationSeverity,
  code: string,
  field: string,
  title: string,
  detail: string,
  legalBasis?: string
): void {
  validations.push({ severity, code, field, title, detail, legalBasis });
}

function isValidMoney(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function factConfirmed(value: boolean | string | undefined): boolean {
  return value === true || (typeof value === 'string' && value.trim() !== '');
}

export function classifyAmountLevel(
  amount: number,
  category: ProcurementCategory,
  rule: ThresholdRule = DEFAULT_THRESHOLD_RULE
): AmountLevel {
  if (amount <= rule.smallAmountLimit) return 'small';
  if (amount < rule.announcementAmount) return 'below_announcement';
  if (amount < rule.supervisionAmount[category]) return 'announcement';
  if (amount < rule.largeAmount[category]) return 'supervision';
  return 'large';
}

function resolveCategory(
  input: ProcurementDecisionInput,
  validations: ValidationIssue[]
): { category: ProcurementCategory | null; trace: string[] } {
  const totals = new Map<ProcurementCategory, number>(CATEGORIES.map((c) => [c, 0]));
  for (const item of input.categoryMix ?? []) {
    if (!CATEGORIES.includes(item.category) || !isValidMoney(item.budgetAmount)) {
      issue(validations, 'blocker', 'category.invalid', 'categoryMix', '採購性質金額不正確', '工程、財物、勞務金額須為零或正數。', '政府採購法第7條');
      continue;
    }
    totals.set(item.category, (totals.get(item.category) ?? 0) + item.budgetAmount);
  }
  const entries = CATEGORIES.map((category) => ({ category, amount: totals.get(category) ?? 0 }));
  const total = entries.reduce((sum, item) => sum + item.amount, 0);
  if (total <= 0) {
    issue(validations, 'blocker', 'category.empty', 'categoryMix', '尚未填採購性質金額', '至少一類工程、財物或勞務金額須大於零。', '政府採購法第7條');
    return { category: null, trace: [] };
  }
  const max = Math.max(...entries.map((item) => item.amount));
  const winners = entries.filter((item) => item.amount === max && max > 0);
  const trace = entries
    .filter((item) => item.amount > 0)
    .map((item) => `${item.category} ${item.amount.toLocaleString('zh-TW')} 元（${((item.amount / total) * 100).toFixed(1)}%）`);
  if (winners.length === 1) {
    trace.push(`依政府採購法第7條，以預算占比最高之${winners[0].category}認定。`);
    return { category: winners[0].category, trace };
  }
  if (
    input.categoryTieResolvedCategory &&
    winners.some((item) => item.category === input.categoryTieResolvedCategory) &&
    input.categoryTieResolutionReason?.trim()
  ) {
    trace.push(`性質占比並列，依人工認定理由歸屬${input.categoryTieResolvedCategory}。`);
    issue(validations, 'warning', 'category.tie_manual', 'categoryMix', '採購性質占比並列', '已依人工認定理由歸屬，簽文須保留認定理由。', '政府採購法第7條');
    return { category: input.categoryTieResolvedCategory, trace };
  }
  issue(validations, 'blocker', 'category.tie', 'categoryMix', '採購性質占比並列', '最高占比並列時，須填認定理由並確認歸屬，系統不自行挑選。', '政府採購法第7條');
  return { category: null, trace };
}

function calculateAmount(
  input: ProcurementDecisionInput,
  category: ProcurementCategory | null,
  rule: ThresholdRule,
  validations: ValidationIssue[]
): {
  procurementAmount: number | null;
  budgetComparisonAmount: number | null;
  trace: string[];
  items: AmountItemResult[];
} {
  const calc = input.amountCalculation;
  const trace: string[] = [];
  let amount: number | null = null;
  let budgetComparisonAmount: number | null = null;
  let items: AmountItemResult[] = [];

  const requireMoney = (value: unknown, field: string, label: string): number | null => {
    if (!isValidMoney(value)) {
      issue(validations, 'blocker', 'amount.invalid', field, `${label}不正確`, `${label}須為零或正數。`, '政府採購法施行細則第6條');
      return null;
    }
    return value;
  };

  switch (calc.mode) {
    case 'standard': {
      const base = requireMoney(calc.baseAmount, 'amountCalculation.baseAmount', '本期金額');
      const optional = requireMoney(calc.optionalAmount ?? 0, 'amountCalculation.optionalAmount', '選購金額');
      const expansion = requireMoney(calc.expansionAmount ?? 0, 'amountCalculation.expansionAmount', '後續擴充金額');
      if (base !== null && optional !== null && expansion !== null) {
        amount = base + optional + expansion;
        trace.push(`本期 ${base.toLocaleString('zh-TW')} 元＋選購 ${optional.toLocaleString('zh-TW')} 元＋後續擴充 ${expansion.toLocaleString('zh-TW')} 元＝採購金額 ${amount.toLocaleString('zh-TW')} 元。`);
      }
      if ((calc.expansionAmount ?? 0) > 0) {
        if (!calc.expansionPeriod?.trim() || !calc.expansionCeiling?.trim()) {
          issue(validations, 'blocker', 'amount.expansion_facts', 'amountCalculation.expansion', '後續擴充事實未齊', '有後續擴充時須填擴充期間與金額或數量上限。', '政府採購法施行細則第6條');
        }
        if (calc.expansionStatedInOriginalDocuments !== true) {
          issue(validations, 'warning', 'amount.expansion_not_stated', 'amountCalculation.expansionStatedInOriginalDocuments', '後續擴充原文件敘明情形待確認', '若日後依第22條第1項第7款辦理，原招標公告及文件須已敘明擴充期間、金額或數量。', '政府採購法第22條第1項第7款');
        }
      }
      break;
    }
    case 'batches': {
      amount = requireMoney(calc.totalAmount, 'amountCalculation.totalAmount', '全部批數總額');
      if (amount !== null) trace.push(`分批辦理以全部批數預算總額 ${amount.toLocaleString('zh-TW')} 元認定。`);
      if (!calc.batchReason?.trim()) {
        issue(validations, 'blocker', 'amount.batch_reason', 'amountCalculation.batchReason', '分批理由未填', '分批辦理須敘明理由，且不得意圖規避採購法。', '政府採購法施行細則第6條');
      }
      break;
    }
    case 'multiple_same': {
      amount = requireMoney(calc.totalAmount, 'amountCalculation.totalAmount', '複數決標全部項目總額');
      if (amount !== null) trace.push(`複數決標同一標的以全部項目或數量總額 ${amount.toLocaleString('zh-TW')} 元認定。`);
      break;
    }
    case 'multiple_different': {
      if (!calc.items?.length) {
        issue(validations, 'blocker', 'amount.multiple_items_empty', 'amountCalculation.items', '複數決標分項未填', '不同標的複數決標須逐項填名稱、性質與預算。', '政府採購法施行細則第6條');
        break;
      }
      let valid = true;
      items = calc.items.map((item, index) => {
        const value = requireMoney(item.budgetAmount, `amountCalculation.items.${index}.budgetAmount`, `第${index + 1}項預算`);
        if (!item.name?.trim() || !CATEGORIES.includes(item.category) || value === null || value <= 0) valid = false;
        return { ...item, level: classifyAmountLevel(value ?? 0, item.category, rule) };
      });
      if (valid) {
        amount = Math.max(...items.map((item) => item.budgetAmount));
        budgetComparisonAmount = items.reduce((sum, item) => sum + item.budgetAmount, 0);
        trace.push(`複數決標不同標的逐項認定；最高單項 ${amount.toLocaleString('zh-TW')} 元決定案件最高級距，分項總額 ${budgetComparisonAmount.toLocaleString('zh-TW')} 元供預算檢查。`);
      }
      break;
    }
    case 'unit_price': {
      if (isValidMoney(calc.estimatedTotalAmount) && calc.estimatedTotalAmount > 0) {
        amount = calc.estimatedTotalAmount;
        trace.push(`單價決標以預估採購所需總額 ${amount.toLocaleString('zh-TW')} 元認定。`);
      } else if (isValidMoney(calc.estimatedQuantity) && isValidMoney(calc.estimatedUnitPrice)) {
        amount = calc.estimatedQuantity * calc.estimatedUnitPrice;
        trace.push(`單價決標以預估數量 ${calc.estimatedQuantity}×預估單價 ${calc.estimatedUnitPrice.toLocaleString('zh-TW')} 元＝${amount.toLocaleString('zh-TW')} 元認定。`);
      } else {
        issue(validations, 'blocker', 'amount.unit_price_facts', 'amountCalculation', '單價決標預估量未齊', '須填預估總額，或同時填預估數量與預估單價。', '政府採購法施行細則第6條');
      }
      break;
    }
    case 'uncertain_lease': {
      const rent = requireMoney(calc.monthlyRent, 'amountCalculation.monthlyRent', '每月租金');
      if (rent !== null) {
        amount = rent * 48;
        trace.push(`租期不確定以每月租金 ${rent.toLocaleString('zh-TW')} 元×48＝${amount.toLocaleString('zh-TW')} 元認定。`);
      }
      break;
    }
    case 'qualified_list': {
      const value = calc.phase === 'qualification' ? calc.listPeriodEstimatedAmount : calc.invitationBudgetAmount;
      amount = requireMoney(value, 'amountCalculation', calc.phase === 'qualification' ? '名單有效期預估總額' : '本次邀標預算');
      if (amount !== null) trace.push(`合格廠商名單${calc.phase === 'qualification' ? '資格審查' : '邀標'}階段以 ${amount.toLocaleString('zh-TW')} 元認定。`);
      break;
    }
    case 'expenditure_income': {
      amount = requireMoney(calc.expenditureAmount, 'amountCalculation.expenditureAmount', '機關支出金額');
      if (amount !== null) trace.push(`支出與收入併列以機關支出 ${amount.toLocaleString('zh-TW')} 元認定，收入不扣減。`);
      break;
    }
    case 'use_value': {
      amount = requireMoney(calc.useValueAmount, 'amountCalculation.useValueAmount', '使用價值');
      if (amount !== null) trace.push(`以財物或權利使用價值 ${amount.toLocaleString('zh-TW')} 元認定。`);
      break;
    }
    case 'other': {
      amount = requireMoney(calc.amount, 'amountCalculation.amount', '採購金額');
      if (!calc.calculationDescription?.trim() || !calc.legalBasis?.trim() || calc.manualConfirmed !== true) {
        issue(validations, 'blocker', 'amount.other_manual', 'amountCalculation', '其他金額計算方式待人工確認', '須填計算說明、法源並完成人工確認。', '政府採購法施行細則第6條');
      }
      if (amount !== null) trace.push(`其他計算方式採購金額 ${amount.toLocaleString('zh-TW')} 元。`);
      break;
    }
  }

  if (amount !== null && amount <= 0) {
    issue(validations, 'blocker', 'amount.zero', 'amountCalculation', '採購金額須大於零', '採購金額為零時不得判斷級距或產正式簽呈。', '政府採購法施行細則第6條');
    amount = null;
  }
  if (budgetComparisonAmount === null) budgetComparisonAmount = amount;

  if (calc.mode === 'batches' && amount !== null && category) {
    const level = classifyAmountLevel(amount, category, rule);
    if ((level === 'announcement' || level === 'supervision' || level === 'large') && calc.superiorApprovalConfirmed !== true) {
      issue(validations, 'warning', 'amount.batch_approval', 'amountCalculation.superiorApprovalConfirmed', '分批辦理核准情形待確認', '公告金額以上分批辦理涉及上級機關核准時，須確認並留存核准紀錄。', '政府採購法施行細則第6條');
    }
  }
  return { procurementAmount: amount, budgetComparisonAmount, trace, items };
}

function validateBudget(
  input: ProcurementDecisionInput,
  comparisonAmount: number | null,
  validations: ValidationIssue[]
): void {
  const budget = input.budget;
  if (!budget || budget.availableAmount === undefined) {
    issue(validations, 'warning', 'budget.missing', 'budget.availableAmount', '可用預算尚未填寫', '正式簽呈前須確認預算金額、科目與核定狀態。');
    return;
  }
  if (!isValidMoney(budget.availableAmount)) {
    issue(validations, 'blocker', 'budget.invalid', 'budget.availableAmount', '可用預算不正確', '可用預算須為零或正數。');
    return;
  }
  if (comparisonAmount !== null && comparisonAmount > budget.availableAmount && !budget.differenceReason?.trim()) {
    issue(validations, 'blocker', 'budget.insufficient', 'budget.differenceReason', '採購金額高於可用預算', '須填差異理由與預算處理方式，未說明前不得產正式簽呈。');
  }
  if (budget.status === 'unapproved') {
    issue(validations, 'warning', 'budget.unapproved', 'budget.status', '預算尚未核定', '簽文須寫明未核定處理方式，不得寫成已核定。');
  }
  if ((budget.status === 'reserved' || budget.status === 'advance_payment') && !budget.reserveOrAdvanceBasis?.trim()) {
    issue(validations, 'blocker', 'budget.reserve_basis', 'budget.reserveOrAdvanceBasis', '保留款或墊付款依據未填', '須填保留款或墊付款依據。');
  }
}

function tenderCandidates(level: AmountLevel | null): DecisionCandidate[] {
  if (!level) return [];
  if (level === 'small') {
    return [
      { method: 'small_direct', label: '小額逕洽', legalBasis: '政府採購法第23條、第47條第3項', conditions: ['不得化整為零規避較高級距'] },
      { method: 'common_supply_contract', label: '共同供應契約訂購', legalBasis: '共同供應契約實施辦法', conditions: ['契約適用、品項與有效期符合'] }
    ];
  }
  if (level === 'below_announcement') {
    return [
      { method: 'public_solicitation_49', label: '公開取得報價或企劃書', legalBasis: '政府採購法第49條', conditions: ['公開取得三家以上書面報價或企劃書'] },
      { method: 'restricted', label: '限制性招標', legalBasis: '政府採購法第22條第1項', conditions: ['符合特定款次並備齊事實'] },
      { method: 'common_supply_contract', label: '共同供應契約訂購', legalBasis: '共同供應契約實施辦法', conditions: ['契約適用、品項與有效期符合'] }
    ];
  }
  return [
    { method: 'open', label: '公開招標', legalBasis: '政府採購法第18條、第19條', conditions: ['公告金額以上原則'] },
    { method: 'selective', label: '選擇性招標', legalBasis: '政府採購法第20條、第21條', conditions: ['符合第20條情形之一'] },
    { method: 'restricted', label: '限制性招標', legalBasis: '政府採購法第22條第1項', conditions: ['符合特定款次並備齊事實'] },
    { method: 'common_supply_contract', label: '共同供應契約訂購', legalBasis: '共同供應契約實施辦法', conditions: ['契約適用、品項、有效期與訂購上限符合'] }
  ];
}

function validateTender(
  input: ProcurementDecisionInput,
  level: AmountLevel | null,
  candidates: DecisionCandidate[],
  validations: ValidationIssue[],
  missingFacts: string[]
): void {
  const tender = input.tender;
  if (!tender?.selectedMethod) {
    issue(validations, 'warning', 'tender.not_selected', 'tender.selectedMethod', '尚未選定招標方式', '系統已產生候選方式，承辦選定後才可產正式簽呈。');
    missingFacts.push('招標方式');
    return;
  }
  if (level && !candidates.some((candidate) => candidate.method === tender.selectedMethod)) {
    issue(validations, 'blocker', 'tender.incompatible_level', 'tender.selectedMethod', '招標方式與金額級距不相容', '所選方式不在本級距候選方式內，須改選或補正法源事實。');
  }
  if (tender.selectedMethod === 'selective') {
    if (!tender.selectiveReason) {
      issue(validations, 'blocker', 'tender.selective_reason', 'tender.selectiveReason', '選擇性招標理由未填', '須符合經常性、審查費時、投標費用高、資格複雜或研究發展情形之一。', '政府採購法第20條');
      missingFacts.push('選擇性招標理由');
    }
    if (tender.selectiveReason === 'recurring' && (tender.qualifiedSupplierCount ?? 0) < 6) {
      issue(validations, 'warning', 'tender.qualified_list_count', 'tender.qualifiedSupplierCount', '經常性採購合格廠商名單家數待確認', '經常性採購應建立六家以上合格廠商名單。', '政府採購法第21條');
    }
  }
  if (tender.selectedMethod === 'restricted') {
    if (!tender.restrictedClause) {
      issue(validations, 'blocker', 'tender.restricted_clause', 'tender.restrictedClause', '限制性招標款次未選', '須選定第22條第1項款次並備齊該款事實。', '政府採購法第22條第1項');
      missingFacts.push('限制性招標款次');
    } else {
      for (const factKey of RESTRICTED_REQUIRED_FACTS[tender.restrictedClause]) {
        if (!factConfirmed(tender.facts?.[factKey])) {
          issue(validations, 'blocker', 'tender.restricted_fact', `tender.facts.${factKey}`, '限制性招標要件事實未齊', `款次 ${tender.restrictedClause} 缺少事實：${factKey}。`, '政府採購法第22條第1項');
          missingFacts.push(`${tender.restrictedClause}:${factKey}`);
        }
      }
    }
  }
}

function validateAward(
  input: ProcurementDecisionInput,
  level: AmountLevel | null,
  validations: ValidationIssue[],
  missingFacts: string[]
): { principle: AwardPrinciple | null; evaluationMode: EvaluationMode; basePriceRequirement: ProcurementDecisionResult['basePriceRequirement'] } {
  const award = input.award;
  const principle = award?.principle ?? null;
  const evaluationMode = award?.evaluationMode ?? 'none';
  const method = input.tender?.selectedMethod;
  const clause = input.tender?.restrictedClause;

  if (!principle) {
    issue(validations, 'warning', 'award.not_selected', 'award.principle', '尚未選定決標原則', '承辦選定決標原則後才可產正式簽呈。', '政府採購法第52條');
    missingFacts.push('決標原則');
  }

  if (evaluationMode === 'most_advantageous') {
    if (principle !== 'most_advantageous' || (method !== 'open' && method !== 'selective')) {
      issue(validations, 'blocker', 'award.most_advantageous_incompatible', 'award.evaluationMode', '適用最有利標組合不相容', '適用最有利標應搭配公開或選擇性招標及最有利標決標原則。', '政府採購法第52條第1項第3款、第56條');
    }
    if (!award?.heterogeneousReason?.trim()) {
      issue(validations, 'blocker', 'award.heterogeneous_reason', 'award.heterogeneousReason', '最有利標異質性理由未填', '須說明異質性及不宜以最低標辦理之理由。', '政府採購法第52條');
      missingFacts.push('最有利標異質性理由');
    }
  }
  if (evaluationMode === 'quasi_most_advantageous') {
    if (method !== 'restricted' || !['22-1-9', '22-1-10', '22-1-11'].includes(clause ?? '')) {
      issue(validations, 'blocker', 'award.quasi_incompatible', 'award.evaluationMode', '準用最有利標組合不相容', '準用最有利標應搭配限制性招標公開評選或公開徵求。', '政府採購法第22條第1項第9款至第11款');
    }
  }
  if (evaluationMode === 'reference_most_advantageous' && method !== 'public_solicitation_49') {
    issue(validations, 'blocker', 'award.reference_incompatible', 'award.evaluationMode', '參考最有利標精神組合不相容', '參考最有利標精神適用未達公告金額公開取得企劃書。', '政府採購法第49條');
  }
  if (evaluationMode === 'scoring_pass_lowest' && principle !== 'lowest_with_base_price' && principle !== 'lowest_without_base_price') {
    issue(validations, 'blocker', 'award.scoring_pass_incompatible', 'award.evaluationMode', '評分及格最低標組合不相容', '評分及格最低標最後仍以最低標決標。', '政府採購法施行細則第64條之2');
  }
  if (principle === 'multiple_award') {
    if (!award?.multipleAwardBasePriceMethod?.trim() || !award?.multipleAwardGuaranteeMethod?.trim() || !award?.multipleAwardAcceptanceMethod?.trim()) {
      issue(validations, 'blocker', 'award.multiple_facts', 'award', '複數決標分項規則未齊', '須填分項底價、保證金與驗收方式。', '政府採購法第52條第1項第4款、施行細則第64條之3');
      missingFacts.push('複數決標分項規則');
    }
  }

  let basePriceRequirement: ProcurementDecisionResult['basePriceRequirement'] = 'manual_review';
  if (principle === 'lowest_with_base_price') basePriceRequirement = 'required';
  if (principle === 'lowest_without_base_price' || principle === 'most_advantageous') basePriceRequirement = 'optional_no_base';
  if (level === 'small') basePriceRequirement = 'optional_no_base';
  if (principle === 'multiple_award') basePriceRequirement = 'manual_review';

  if (principle === 'lowest_without_base_price') {
    const allowed =
      level === 'small' ||
      award?.noBasePriceReason === 'difficult' ||
      award?.noBasePriceReason === 'most_advantageous' ||
      award?.noBasePriceReason === 'small';
    if (!allowed) {
      issue(validations, 'blocker', 'award.no_base_reason', 'award.noBasePriceReason', '不訂底價理由未符法定情形', '不訂底價限訂定確有困難、最有利標或小額採購，並須於招標文件敘明理由及決標條件與原則。', '政府採購法第47條');
      missingFacts.push('不訂底價理由');
    }
  }
  return { principle, evaluationMode, basePriceRequirement };
}

function openTenderBaseline(level: AmountLevel | null): number | null {
  switch (level) {
    case 'below_announcement': return 7;
    case 'announcement': return 14;
    case 'supervision': return 21;
    case 'large': return 28;
    default: return null;
  }
}

function monthsBetween(start: string, end: string): number | null {
  const startDate = new Date(`${start}T00:00:00Z`);
  const endDate = new Date(`${end}T00:00:00Z`);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime()) || endDate < startDate) return null;
  return (endDate.getUTCFullYear() - startDate.getUTCFullYear()) * 12 +
    (endDate.getUTCMonth() - startDate.getUTCMonth()) +
    (endDate.getUTCDate() >= startDate.getUTCDate() ? 0 : -1);
}

function calculateTenderPeriod(
  input: ProcurementDecisionInput,
  level: AmountLevel | null,
  validations: ValidationIssue[],
  missingFacts: string[]
): TenderPeriodResult {
  const method = input.tender?.selectedMethod;
  const clause = input.tender?.restrictedClause;
  const trace: string[] = [];
  let baseline: number | null = null;
  let legalBasis = '無公告等標期';

  if (method === 'open') {
    baseline = openTenderBaseline(level);
    legalBasis = '招標期限標準第2條';
  } else if (method === 'selective') {
    if ((input.schedule?.selectiveStage ?? 'qualification') === 'invitation') {
      baseline = openTenderBaseline(level);
      legalBasis = '招標期限標準第3條後續邀標準用第2條';
    } else {
      baseline = level === 'below_announcement' ? 7 : level === 'large' ? 14 : level ? 10 : null;
      legalBasis = '招標期限標準第3條';
    }
  } else if (method === 'restricted' && (clause === '22-1-9' || clause === '22-1-10')) {
    baseline = openTenderBaseline(level);
    legalBasis = '招標期限標準第4條準用公開招標級距';
  } else if (method === 'restricted' && clause === '22-1-11') {
    baseline = input.schedule?.publicSolicitationRound === 'second_or_later' ? 5 : 10;
    legalBasis = '招標期限標準第4條';
  } else if (method === 'public_solicitation_49') {
    baseline = 5;
    legalBasis = '招標期限標準第5條';
  }

  if (baseline === null) {
    return {
      applicable: false,
      baselineDays: null,
      reductionDays: 0,
      legalMinimumDays: null,
      proposedDays: input.schedule?.proposedTenderPeriodDays ?? null,
      legalBasis,
      trace: ['本招標方式不自動套用公告等標期；仍須控管核准、議價與契約節點。']
    };
  }

  trace.push(`基準等標期下限 ${baseline} 日（${legalBasis}）。`);
  let reductionDays = 0;
  const floors: number[] = [];
  const reductions = input.schedule?.reductions;

  if (reductions?.publicPreview?.confirmed) {
    if (reductions.publicPreview.noMajorChange === true) {
      reductionDays += 5;
      floors.push(10);
      trace.push('公開閱覽且文件未重大改變：得縮短5日，縮短後不得少於10日。');
    } else {
      issue(validations, 'blocker', 'period.preview_fact', 'schedule.reductions.publicPreview.noMajorChange', '公開閱覽縮短事實未齊', '須確認招標文件內容未經重大改變。', '招標期限標準第9條第1款');
      missingFacts.push('公開閱覽未重大改變確認');
    }
  }
  if (reductions?.electronicDocumentAccess?.confirmed) {
    if (reductions.electronicDocumentAccess.statedInAnnouncement === true) {
      reductionDays += 3;
      floors.push(5);
      trace.push('電子領標並於公告敘明：得縮短3日，縮短後不得少於5日。');
    } else {
      issue(validations, 'blocker', 'period.electronic_access_fact', 'schedule.reductions.electronicDocumentAccess.statedInAnnouncement', '電子領標縮短事實未齊', '須確認公告已敘明電子領標。', '招標期限標準第9條第2款');
      missingFacts.push('電子領標公告敘明確認');
    }
  }
  if (reductions?.electronicSubmission?.confirmed) {
    if (reductions.electronicSubmission.statedInDocuments === true) {
      reductionDays += 2;
      floors.push(5);
      trace.push('電子投標並於公告或招標文件敘明：得縮短2日，縮短後不得少於5日。');
    } else {
      issue(validations, 'blocker', 'period.electronic_submission_fact', 'schedule.reductions.electronicSubmission.statedInDocuments', '電子投標縮短事實未齊', '須確認公告或招標文件已敘明電子投標。', '招標期限標準第9條第3款');
      missingFacts.push('電子投標文件敘明確認');
    }
  }
  if (reductions?.emergency?.confirmed) {
    if (level === 'small' || level === 'below_announcement' || !level) {
      issue(validations, 'blocker', 'period.emergency_level', 'schedule.reductions.emergency', '緊急縮短不適用本級距', '招標期限標準第4條之1限公告金額以上採購。', '招標期限標準第4條之1');
    } else if (!reductions.emergency.facts?.trim() || reductions.emergency.approvalConfirmed !== true) {
      issue(validations, 'blocker', 'period.emergency_facts', 'schedule.reductions.emergency', '緊急縮短事實未齊', '須填緊急事實、原期限不符合實際需要之評估並完成核准。', '招標期限標準第4條之1');
      missingFacts.push('緊急縮短事實與核准');
    } else {
      floors.push(10);
      trace.push('公告金額以上緊急情事得縮短，併其他縮短原因仍不得少於10日。');
    }
  }
  if (reductions?.retender) {
    const retender = reductions.retender;
    const limitMonths = retender.eventType === 'cancelled_or_suspended' ? 6 : 3;
    const elapsed = retender.eventDate && retender.retenderDate ? monthsBetween(retender.eventDate, retender.retenderDate) : null;
    if (elapsed === null || elapsed > limitMonths || retender.noMajorChange !== true) {
      issue(validations, 'blocker', 'period.retender_facts', 'schedule.reductions.retender', '重行招標縮短事實未齊', `須確認事件後${limitMonths}個月內重行且招標文件未經重大改變。`, '招標期限標準第8條');
      missingFacts.push('重行招標日期與未重大改變確認');
    } else {
      const floor = level === 'small' || level === 'below_announcement' ? 3 : 7;
      floors.push(floor);
      trace.push(`重行招標縮短後不得少於${floor}日。`);
    }
  }

  const legalMinimum = Math.max(baseline - reductionDays, ...floors, 1);
  trace.push(`法定下限＝max(${baseline}－${reductionDays}${floors.length ? `，${floors.join('，')}` : ''})＝${legalMinimum}日。`);
  const proposed = input.schedule?.proposedTenderPeriodDays ?? null;
  if (proposed === null) {
    issue(validations, 'warning', 'period.proposed_missing', 'schedule.proposedTenderPeriodDays', '擬訂等標期尚未填寫', `擬訂等標期不得少於${legalMinimum}日。`, legalBasis);
    missingFacts.push('擬訂等標期');
  } else if (!Number.isInteger(proposed) || proposed < legalMinimum) {
    issue(validations, 'blocker', 'period.below_minimum', 'schedule.proposedTenderPeriodDays', '擬訂等標期低於法定下限', `擬訂${proposed}日低於法定下限${legalMinimum}日，不得產正式簽呈或送日期核准。`, legalBasis);
  }

  return {
    applicable: true,
    baselineDays: baseline,
    reductionDays,
    legalMinimumDays: legalMinimum,
    proposedDays: proposed,
    legalBasis,
    trace
  };
}

function validateSpecialScenarios(
  input: ProcurementDecisionInput,
  level: AmountLevel | null,
  rule: ThresholdRule,
  validations: ValidationIssue[],
  missingFacts: string[]
): void {
  if (input.tender?.selectedMethod === 'common_supply_contract' || input.commonSupplyContract) {
    const common = input.commonSupplyContract;
    if (!common?.contractNumber?.trim() || common.applicableAgencyConfirmed !== true || common.itemInContract !== true || !common.validUntil) {
      issue(validations, 'blocker', 'common.facts', 'commonSupplyContract', '共同供應契約事實未齊', '須填契約編號、適用機關、品項與有效期。', '共同供應契約實施辦法');
      missingFacts.push('共同供應契約適用事實');
    }
    if (common?.validUntil && input.asOfDate && common.validUntil < input.asOfDate) {
      issue(validations, 'blocker', 'common.expired', 'commonSupplyContract.validUntil', '共同供應契約已過期', '契約有效期早於辦理日期，不得訂購。', '共同供應契約實施辦法');
    }
    if (common?.orderAmount !== undefined && common.orderLimit !== undefined && common.orderAmount > common.orderLimit) {
      issue(validations, 'blocker', 'common.order_limit', 'commonSupplyContract.orderAmount', '共同供應契約訂購金額逾上限', '訂購金額不得超過契約訂購上限。', '共同供應契約實施辦法');
    }
    const additional = common?.additionalAmount ?? 0;
    if (additional > rule.smallAmountLimit || (common?.orderAmount !== undefined && additional > common.orderAmount)) {
      issue(validations, 'blocker', 'common.additional_limit', 'commonSupplyContract.additionalAmount', '共同供應契約附加採購超限', '附加採購不得逾公告金額十分之一或訂購標的金額，應另依法辦理。', '共同供應契約實施辦法第6條');
    }
    if ((level === 'supervision' || level === 'large') && common?.superiorApprovalConfirmed !== true) {
      issue(validations, 'blocker', 'common.superior_approval', 'commonSupplyContract.superiorApprovalConfirmed', '共契查核金額以上核准未確認', '查核金額以上利用共同供應契約須確認上級機關核准。', '共同供應契約實施辦法');
      missingFacts.push('共契上級核准');
    }
  }

  const disability = input.priorityScenarios?.disability;
  if (disability?.selected) {
    if (disability.itemInScope !== true || disability.institutionQualified !== true || !disability.reasonablePriceMethod?.trim() || disability.amountLimitApplicable === undefined || !disability.annualRatioNote?.trim()) {
      issue(validations, 'blocker', 'priority.disability_facts', 'priorityScenarios.disability', '身心障礙優先採購事實未齊', '須確認項目、機構資格、合理價格、一定金額與年度比率辦理情形。', '身心障礙者權益保障法第69條');
      missingFacts.push('身心障礙優先採購事實');
    }
  }

  const indigenous = input.priorityScenarios?.indigenous;
  if (indigenous?.selected) {
    if (level !== 'small' && level !== 'below_announcement') {
      issue(validations, 'blocker', 'priority.indigenous_level', 'priorityScenarios.indigenous', '原住民地區優先規則不適用本級距', '原住民族工作權保障法第11條限未達公告金額採購。', '原住民族工作權保障法第11條');
    }
    if (indigenous.locatedInIndigenousArea !== true || !indigenous.vendorQualificationMethod?.trim()) {
      issue(validations, 'blocker', 'priority.indigenous_facts', 'priorityScenarios.indigenous', '原住民地區採購事實未齊', '須確認原住民地區認定與廠商資格證明方式。', '原住民族工作權保障法第11條');
      missingFacts.push('原住民地區採購事實');
    }
  }

  const treaty = input.priorityScenarios?.treaty;
  if (treaty?.possible) {
    if (!treaty.agreementName?.trim() || !treaty.agencyLevel?.trim() || !treaty.thresholdAmount || !treaty.applicabilityBasis?.trim() || !treaty.baselineDays) {
      issue(validations, 'blocker', 'treaty.pending', 'priorityScenarios.treaty', '條約協定適用性待確認', '第一版不自動判斷 GPA 或其他協定，須人工確認協定、機關層級、門檻與等標期。');
      missingFacts.push('條約協定適用性');
    }
  }
}

function buildObligations(
  input: ProcurementDecisionInput,
  level: AmountLevel | null,
  evaluationMode: EvaluationMode,
  basePriceRequirement: ProcurementDecisionResult['basePriceRequirement']
): Obligation[] {
  const obligations: Obligation[] = [];
  const method = input.tender?.selectedMethod;
  if (level === 'supervision' || level === 'large') {
    obligations.push({
      code: 'supervision.superior',
      title: '報請上級機關派員監辦',
      legalBasis: '政府採購法第12條、施行細則第7條',
      owner: '承辦單位',
      timing: '等標期或截止收件日前5日檢送相關文件',
      nodeCode: '2-3'
    });
  }
  if (level === 'announcement' || level === 'supervision' || level === 'large') {
    obligations.push({
      code: 'supervision.internal',
      title: '主（會）計及有關單位會同監辦',
      legalBasis: '政府採購法第13條',
      owner: '承辦單位／主計／政風',
      nodeCode: '2-3'
    });
  }
  if (level === 'below_announcement') {
    obligations.push({
      code: 'supervision.below_announcement',
      title: '依臺北市未達公告金額監辦規定辦理',
      legalBasis: '臺北市政府未達公告金額採購監辦相關規定（實作前確認現行版本）',
      owner: '承辦單位／監辦單位',
      nodeCode: '2-3'
    });
  }
  if (evaluationMode === 'most_advantageous') {
    obligations.push(
      { code: 'most.superior_approval', title: '最有利標招標前報上級機關核准', legalBasis: '政府採購法第56條第3項', owner: '承辦單位', nodeCode: '1-1' },
      { code: 'most.committee', title: '成立採購評選委員會與工作小組', legalBasis: '政府採購法第94條', owner: '承辦單位', nodeCode: '1-2' }
    );
  }
  if (evaluationMode === 'quasi_most_advantageous') {
    obligations.push(
      { code: 'quasi.committee', title: '成立採購評選委員會與工作小組', legalBasis: '政府採購法第94條', owner: '承辦單位', nodeCode: '1-2' },
      { code: 'quasi.negotiation', title: '評選優勝廠商後議價', legalBasis: '政府採購法第22條第1項第9款至第11款', owner: '承辦單位', nodeCode: '3-1' }
    );
  }
  if (evaluationMode === 'reference_most_advantageous') {
    obligations.push({ code: 'reference.review_team', title: '成立評審小組擇符合需要者', legalBasis: '政府採購法第49條、中央機關未達公告金額採購招標辦法第2條', owner: '承辦單位', nodeCode: '2-5' });
  }
  if (evaluationMode === 'scoring_pass_lowest') {
    obligations.push({ code: 'scoring.committee', title: '成立審查委員會與工作小組並分段開標', legalBasis: '政府採購法施行細則第64條之2', owner: '承辦單位', nodeCode: '1-2' });
  }
  if (basePriceRequirement === 'required') {
    obligations.push({ code: 'base_price', title: '開標或議價前核定底價', legalBasis: '政府採購法第46條', owner: '機關首長或授權人員', nodeCode: '1-4' });
  }
  if (method === 'public_solicitation_49') {
    obligations.push({ code: 'solicitation.three', title: '公開取得三家以上報價或企劃書', legalBasis: '政府採購法第49條', owner: '承辦單位', nodeCode: '2-1' });
  }
  if (level === 'announcement' || level === 'supervision' || level === 'large') {
    obligations.push({ code: 'award.announcement', title: '決標日起30日內刊登決標公告', legalBasis: '政府採購法第61條', owner: '承辦單位', nodeCode: '3-3' });
  } else if (level === 'below_announcement') {
    obligations.push({ code: 'award.report', title: '決標資料定期彙送或公告確認', legalBasis: '政府採購法第62條', owner: '承辦單位', nodeCode: '3-3' });
  }
  return obligations;
}

export function evaluateProcurementDecision(input: ProcurementDecisionInput): ProcurementDecisionResult {
  const rule = input.thresholdRule ?? DEFAULT_THRESHOLD_RULE;
  const validations: ValidationIssue[] = [];
  const missingFacts: string[] = [];

  if (!rule.smallAmountBasisConfirmed) {
    issue(validations, 'info', 'threshold.small_basis_pending', 'thresholdRule.smallAmountLimit', '臺北市小額採購依據待確認', '目前以15萬元為預設，管理員確認臺北市現行依據後應更新規則版本來源。', '政府採購法第47條第3項');
  }

  const categoryResult = resolveCategory(input, validations);
  const amountResult = calculateAmount(input, categoryResult.category, rule, validations);
  const level =
    categoryResult.category && amountResult.procurementAmount !== null
      ? classifyAmountLevel(amountResult.procurementAmount, categoryResult.category, rule)
      : null;

  validateBudget(input, amountResult.budgetComparisonAmount, validations);
  const candidates = tenderCandidates(level);
  validateTender(input, level, candidates, validations, missingFacts);
  const awardResult = validateAward(input, level, validations, missingFacts);
  const tenderPeriod = calculateTenderPeriod(input, level, validations, missingFacts);
  validateSpecialScenarios(input, level, rule, validations, missingFacts);
  const obligations = buildObligations(input, level, awardResult.evaluationMode, awardResult.basePriceRequirement);

  const legalCitations = Array.from(new Set([
    '政府採購法第7條',
    '政府採購法施行細則第6條',
    ...candidates
      .filter((candidate) => candidate.method === input.tender?.selectedMethod)
      .map((candidate) => candidate.legalBasis),
    ...obligations.map((obligation) => obligation.legalBasis),
    tenderPeriod.applicable ? tenderPeriod.legalBasis : ''
  ].filter(Boolean)));

  return {
    ruleVersion: rule.version,
    resolvedCategory: categoryResult.category,
    categoryTrace: categoryResult.trace,
    procurementAmount: amountResult.procurementAmount,
    budgetComparisonAmount: amountResult.budgetComparisonAmount,
    amountLevel: level,
    amountCalculationTrace: amountResult.trace,
    amountItems: amountResult.items,
    tenderCandidates: candidates,
    selectedTenderMethod: input.tender?.selectedMethod ?? null,
    awardPrinciple: awardResult.principle,
    evaluationMode: awardResult.evaluationMode,
    basePriceRequirement: awardResult.basePriceRequirement,
    tenderPeriod,
    obligations,
    validations,
    missingFacts: Array.from(new Set(missingFacts)),
    legalCitations,
    canGenerateFormalMemo: !validations.some((item) => item.severity === 'blocker') &&
      Boolean(input.tender?.selectedMethod && awardResult.principle)
  };
}

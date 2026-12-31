/**
 * @file src/services/procurementMemo.ts
 * @description 1-1 需求／招標文件陳核簽呈事實表與草稿產生（批次 B）。
 * 只引用承辦已確認事實；缺資料標【待確認】，有 blocker 或必填事實缺漏時只能產草稿。
 */
import type { ProcurementCase } from '../types/procurement';
import {
  evaluateProcurementDecision,
  type AwardPrinciple,
  type EvaluationMode,
  type ProcurementDecisionInput,
  type ProcurementDecisionResult,
  type TenderMethod
} from './procurementDecisionEngine';

export interface MemoFacts {
  origin: string;
  scope: string;
  existingRelation: string;
  specialClauses: string;
  budgetNote: string;
  attachments: string;
  coSignUnits: string;
  proposedAction: string;
}

export interface DecisionMemoState {
  version: 1;
  decisionInput: ProcurementDecisionInput;
  facts: MemoFacts;
  updatedAt?: string;
}

export interface BuiltMemo {
  title: string;
  bodyText: string;
  isFormal: boolean;
  missingFacts: string[];
  result: ProcurementDecisionResult;
}

export const TENDER_METHOD_LABELS: Record<TenderMethod, string> = {
  open: '公開招標',
  selective: '選擇性招標',
  restricted: '限制性招標',
  public_solicitation_49: '公開取得報價或企劃書',
  small_direct: '小額逕洽',
  common_supply_contract: '共同供應契約訂購'
};

export const AWARD_PRINCIPLE_LABELS: Record<AwardPrinciple, string> = {
  lowest_with_base_price: '訂有底價最低標',
  lowest_without_base_price: '未訂底價最低標',
  most_advantageous: '最有利標',
  multiple_award: '複數決標'
};

export const EVALUATION_MODE_LABELS: Record<EvaluationMode, string> = {
  none: '無評選',
  scoring_pass_lowest: '評分及格最低標',
  most_advantageous: '適用最有利標',
  quasi_most_advantageous: '準用最有利標',
  reference_most_advantageous: '參考最有利標精神'
};

export const AMOUNT_LEVEL_LABELS = {
  small: '小額採購',
  below_announcement: '逾小額、未達公告金額',
  announcement: '公告金額以上、未達查核金額',
  supervision: '查核金額以上、未達巨額',
  large: '巨額採購'
} as const;

function inferTenderMethod(caseItem: ProcurementCase): TenderMethod {
  const text = caseItem.tenderMethod || '';
  if (text.includes('小額')) return 'small_direct';
  if (text.includes('公開取得')) return 'public_solicitation_49';
  if (text.includes('選擇性')) return 'selective';
  if (text.includes('限制性')) return 'restricted';
  if (text.includes('共同供應')) return 'common_supply_contract';
  return caseItem.budgetAmount <= 150_000
    ? 'small_direct'
    : caseItem.budgetAmount < 1_500_000
      ? 'public_solicitation_49'
      : 'open';
}

function inferAward(caseItem: ProcurementCase): {
  principle: AwardPrinciple;
  evaluationMode: EvaluationMode;
} {
  const text = caseItem.awardMethod || '';
  if (text.includes('準用最有利標')) return { principle: 'most_advantageous', evaluationMode: 'quasi_most_advantageous' };
  if (text.includes('取最有利標') || text.includes('參考最有利標')) {
    return { principle: 'lowest_without_base_price', evaluationMode: 'reference_most_advantageous' };
  }
  if (text.includes('最有利標')) return { principle: 'most_advantageous', evaluationMode: 'most_advantageous' };
  if (text.includes('複數決標')) return { principle: 'multiple_award', evaluationMode: 'none' };
  if (text.includes('不訂底價') || text.includes('固定價格') || caseItem.noReservePrice) {
    return { principle: 'lowest_without_base_price', evaluationMode: 'none' };
  }
  return { principle: 'lowest_with_base_price', evaluationMode: 'none' };
}

export function createDefaultDecisionMemoState(caseItem: ProcurementCase): DecisionMemoState {
  const award = inferAward(caseItem);
  const tenderMethod = inferTenderMethod(caseItem);
  return {
    version: 1,
    decisionInput: {
      asOfDate: new Date().toISOString().slice(0, 10),
      categoryMix: [{ category: caseItem.category, budgetAmount: caseItem.budgetAmount }],
      amountCalculation: {
        mode: 'standard',
        baseAmount: caseItem.budgetAmount,
        optionalAmount: 0,
        expansionAmount: caseItem.followOnExpansion?.expansionAmount ?? 0,
        expansionPeriod: caseItem.followOnExpansion?.expansionPeriodStart
          ? `${caseItem.followOnExpansion.expansionPeriodStart} 至 ${caseItem.followOnExpansion.expansionPeriodEnd || ''}`
          : '',
        expansionCeiling: caseItem.followOnExpansion?.maxExpansionAmount
          ? `${caseItem.followOnExpansion.maxExpansionAmount.toLocaleString('zh-TW')} 元`
          : '',
        expansionStatedInOriginalDocuments: Boolean(caseItem.hasFollowOnExpansion)
      },
      budget: { availableAmount: caseItem.budgetAmount, status: 'approved' },
      tender: {
        selectedMethod: tenderMethod,
        restrictedClause: caseItem.tenderMethod.includes('第4款') ? '22-1-4' : undefined,
        facts: {}
      },
      award: {
        principle: award.principle,
        evaluationMode: award.evaluationMode,
        noBasePriceReason: caseItem.budgetAmount <= 150_000 ? 'small' : undefined
      },
      schedule: {}
    },
    facts: {
      origin: '',
      scope: '',
      existingRelation: '',
      specialClauses: '',
      budgetNote: '',
      attachments: '',
      coSignUnits: '',
      proposedAction: ''
    }
  };
}

const FACT_LABELS: Array<[keyof MemoFacts, string]> = [
  ['origin', '需求緣起'],
  ['scope', '採購範圍'],
  ['existingRelation', '與既有系統或契約關係'],
  ['specialClauses', '特殊條款'],
  ['attachments', '附件對照'],
  ['coSignUnits', '會辦單位'],
  ['proposedAction', '擬辦']
];

function pending(value: string, label: string): string {
  return value.trim() ? value.trim() : `【待確認：${label}】`;
}

function money(value: number | null | undefined): string {
  return value === null || value === undefined ? '【待確認：金額】' : `新臺幣 ${value.toLocaleString('zh-TW')} 元`;
}

export function buildProcurementMemo(
  caseItem: ProcurementCase,
  state: DecisionMemoState,
  generatedAt = new Date()
): BuiltMemo {
  const result = evaluateProcurementDecision(state.decisionInput);
  const missingFacts = [
    ...result.missingFacts,
    ...FACT_LABELS.filter(([key]) => !state.facts[key].trim()).map(([, label]) => label)
  ];
  const blockers = result.validations.filter((item) => item.severity === 'blocker');
  const isFormal = result.canGenerateFormalMemo && missingFacts.length === 0;
  const dateText = generatedAt.toLocaleDateString('zh-TW', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  const title = `${isFormal ? '' : '【草稿／待確認】'}辦理「${caseItem.caseName}」採購需求及招標文件陳核簽`;
  const methodLabel = result.selectedTenderMethod
    ? TENDER_METHOD_LABELS[result.selectedTenderMethod]
    : '【待確認：招標方式】';
  const awardLabel = result.awardPrinciple
    ? AWARD_PRINCIPLE_LABELS[result.awardPrinciple]
    : '【待確認：決標原則】';
  const levelLabel = result.amountLevel ? AMOUNT_LEVEL_LABELS[result.amountLevel] : '【待確認：金額級距】';
  const periodText = result.tenderPeriod.applicable
    ? `基準等標期下限 ${result.tenderPeriod.baselineDays} 日，法定下限 ${result.tenderPeriod.legalMinimumDays} 日，擬訂 ${result.tenderPeriod.proposedDays ?? '【待確認：擬訂等標期】'} 日（${result.tenderPeriod.legalBasis}）。`
    : '本案無公告等標期，依核准、議價或訂購程序辦理。';
  const obligations = result.obligations.length
    ? result.obligations.map((item, index) => `    (${index + 1}) ${item.title}（${item.legalBasis}）。`).join('\n')
    : '    無系統自動產生之監辦或核准義務，仍應依機關內部規定確認。';
  const attachmentLines = state.facts.attachments.trim()
    ? state.facts.attachments.trim().split('\n').map((line) => `    ${line.trim()}`).join('\n')
    : '    【待確認：附件對照】';
  const validationText = blockers.length
    ? `\n【系統攔阻事項】\n${blockers.map((item) => `- ${item.title}：${item.detail}`).join('\n')}\n`
    : '';

  const bodyText = `${isFormal ? '' : '【草稿／待確認】\n'}機關簽稿會核單（簽）

主旨：為辦理「${caseItem.caseName}」（案號：${caseItem.caseNumber}）採購需求及招標文件陳核，簽請核示。

說明：
一、需求緣起：${pending(state.facts.origin, '需求緣起')}
二、採購範圍：${pending(state.facts.scope, '採購範圍')}
三、與既有系統或契約關係：${pending(state.facts.existingRelation, '與既有系統或契約關係')}
四、採購性質與金額：
    (一) 採購性質：${result.resolvedCategory ?? '【待確認：採購性質】'}。${result.categoryTrace.join(' ')}
    (二) 採購金額：${money(result.procurementAmount)}。${result.amountCalculationTrace.join(' ')}
    (三) 金額級距：${levelLabel}。
    (四) 預算：${money(state.decisionInput.budget?.availableAmount)}。${state.facts.budgetNote.trim() || '預算科目、門別與核定狀態由承辦於事實表確認。'}
五、招標及決標方式：
    (一) 招標方式：擬採「${methodLabel}」辦理。
    (二) 決標原則：擬採「${awardLabel}」；評選模式為「${EVALUATION_MODE_LABELS[result.evaluationMode]}」。
    (三) 法源：${result.legalCitations.join('、') || '【待確認：法源】'}。
    (四) 等標期：${periodText}
    (五) 底價：${result.basePriceRequirement === 'required' ? '應依政府採購法第46條於開標或議價前核定，底價金額不在本簽呈揭露。' : result.basePriceRequirement === 'optional_no_base' ? '擬依政府採購法第47條不訂底價，理由及決標條件與原則應載明於招標文件。' : '底價辦理方式待人工確認。'}
六、特殊條款：${pending(state.facts.specialClauses, '特殊條款')}
七、監辦、核准與委員會義務：
${obligations}
八、附件對照：
${attachmentLines}
九、會辦單位：${pending(state.facts.coSignUnits, '會辦單位')}

擬辦：${pending(state.facts.proposedAction, '擬辦')}
${validationText}
簽呈日期：${dateText}
承辦人：${caseItem.assignedToName || caseItem.assignedToEmail || ''}
科長／主管：
會辦單位：
機關首長核示：

【規則版本】${result.ruleVersion}
`;

  return {
    title,
    bodyText,
    isFormal,
    missingFacts: Array.from(new Set(missingFacts)),
    result
  };
}

export function decisionMemoStorageKey(caseId: string): string {
  return `pro-gov:decision-memo:${caseId}`;
}

export function loadDecisionMemoState(caseItem: ProcurementCase): DecisionMemoState {
  try {
    const raw = localStorage.getItem(decisionMemoStorageKey(caseItem.id));
    if (raw) {
      const parsed = JSON.parse(raw) as DecisionMemoState;
      if (parsed?.version === 1 && parsed.decisionInput && parsed.facts) return parsed;
    }
  } catch {
    // 本機草稿損壞時回復預設值，不阻擋案件開啟。
  }
  return createDefaultDecisionMemoState(caseItem);
}

export function saveDecisionMemoState(caseId: string, state: DecisionMemoState): void {
  localStorage.setItem(
    decisionMemoStorageKey(caseId),
    JSON.stringify({ ...state, updatedAt: new Date().toISOString() })
  );
}

/**
 * @file src/services/procurementRulesEngine.ts
 * @description 政府採購法上下位法規連動與 22 節點初步智能判斷引擎。
 * 依據《政府採購法》採購金額級距、招標方式（含第22條第1項第4款、公開評選、公開招標、公開取得、小額採購）、
 * 決標原則（最低標、最有利標、準用最有利標、取最有利標精神、固定價格／不訂底價）、
 * 第47條不訂底價、施行細則第92條初驗及履約付款週期，自動進行上位條件一致性檢核與 22 節點初步建議，
 * 同時完整保留使用者依實務需求手動切換任一節點「啟用／略過」之彈性。
 */
import {
  PaymentFrequency,
  ProcurementCase,
  ProcurementCategory,
  TimelineNode
} from '../types/procurement';
import { computeNodeStatus } from './procurementDefaults';

export interface SelectOption {
  value: string;
  label: string;
  hint: string;
}

export const TENDER_METHOD_OPTIONS: SelectOption[] = [
  {
    value: '公開招標',
    label: '公開招標（採購法第18、19條）',
    hint: '公告金額（150萬）以上原則適用，須上網公告並控管等標期'
  },
  {
    value: '公開取得報價單或企劃書',
    label: '公開取得報價單或企劃書（採購法第49條）',
    hint: '未達公告金額（逾15萬、未達150萬）適用，等標期至少5日'
  },
  {
    value: '限制性招標 (經公開評選)',
    label: '限制性招標－經公開評選（採購法第22條第1項第9/10款）',
    hint: '委託專業/資訊/技術服務公開評選，須成立評選委員會與工作小組'
  },
  {
    value: '限制性招標 (第22條第1項第4款)',
    label: '限制性招標－第22條第1項第4款（原有採購後續維修／相容擴充）',
    hint: '免公開招標公告、免評選；可依第47條採不訂底價或另核定底價議價'
  },
  {
    value: '限制性招標 (第22條第1項其他各款)',
    label: '限制性招標－第22條第1項其他各款（免公開評選議比價）',
    hint: '如第1款流標改採、第2款獨家供應、第3款緊急、第6/7款追加擴充'
  },
  {
    value: '選擇性招標',
    label: '選擇性招標（採購法第20、21條）',
    hint: '建立合格廠商名單後辦理經常性或特殊性招標'
  },
  {
    value: '小額採購 (15萬元以下)',
    label: '小額採購（採購法第23條｜15萬元以下逕洽廠商）',
    hint: '免公告、免訂底價、免開決標及派驗監辦，得逕洽廠商憑證核銷'
  }
];

export const AWARD_METHOD_OPTIONS: SelectOption[] = [
  {
    value: '最低標',
    label: '訂有底價最低標（採購法第52條第1項第1款）',
    hint: '開標／議價前應密核底價（須啟用 1-4 底價簽核）'
  },
  {
    value: '不訂底價最低標',
    label: '不訂底價最低標（採購法第52條第1項第2款、第47條）',
    hint: '訂定底價確有困難或以評審委員會審查價格，免辦 1-4 底價簽核'
  },
  {
    value: '固定價格／不訂底價議價',
    label: '固定價格／不訂底價議價（採購法第47條｜適用22-1-4或固定費率）',
    hint: '依原契約單價、固定費率或預算議價不訂底價，自動略過 1-4 底價簽核'
  },
  {
    value: '最有利標',
    label: '最有利標（採購法第52條第1項第3款、第56條）',
    hint: '須成立評選委員會及工作小組（啟用 1-2、2-4、2-5），常併不訂底價'
  },
  {
    value: '準用最有利標',
    label: '準用最有利標（採購法第22條第1項第9/10款）',
    hint: '公開評選限制性招標適用（啟用 1-2、2-4、2-5 與 3-1 議價）'
  },
  {
    value: '取最有利標精神',
    label: '取最有利標精神（採購法第49條｜擇符合需要者議價）',
    hint: '未達公告金額公開取得企劃書適用，免設法定評選會，由評審小組審查'
  }
];

export type ProcurementLevelKey =
  | 'micro'
  | 'below_announcement'
  | 'announcement'
  | 'audit'
  | 'huge';

export interface ProcurementLevelInfo {
  key: ProcurementLevelKey;
  label: string;
  supervision: string;
  badgeClass: string;
}

export interface LawConsistencyWarning {
  severity: 'error' | 'warning' | 'info';
  title: string;
  detail: string;
}

export interface NodeLawRecommendation {
  code: string;
  recommendedEnabled: boolean;
  categoryTag: '法定必要' | '條件適用' | '建議略過';
  reason: string;
}

export interface ProcurementRuleInput {
  category: ProcurementCategory;
  budgetAmount: number;
  tenderMethod: string;
  awardMethod: string;
  noReservePrice?: boolean;
  hasPreInspection?: boolean;
  paymentFrequency?: PaymentFrequency;
}

export interface ProcurementLawEvaluation {
  level: ProcurementLevelInfo;
  effectiveNoReservePrice: boolean;
  effectiveHasPreInspection: boolean;
  isMicroProcurement: boolean;
  isDirectRestricted: boolean;
  isSelectionRequired: boolean;
  warnings: LawConsistencyWarning[];
  nodeRecommendations: Record<string, NodeLawRecommendation>;
}

/** 判定採購金額級距與監辦門檻 */
export function classifyProcurementLevel(
  budgetAmount: number,
  category: ProcurementCategory
): ProcurementLevelInfo {
  const amt = Number(budgetAmount) || 0;
  if (amt <= 150000) {
    return {
      key: 'micro',
      label: '小額採購 (15萬元以下)',
      supervision: '承辦單位逕行辦理，免公告、免訂底價及免派員監辦',
      badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-300'
    };
  }
  if (amt < 1500000) {
    return {
      key: 'below_announcement',
      label: '未達公告金額 (15萬~150萬)',
      supervision: '主計／政風得採書面審核監辦或實地監辦',
      badgeClass: 'bg-blue-100 text-blue-800 border-blue-300'
    };
  }

  const auditLimit = category === '勞務' ? 10000000 : 50000000;
  const hugeLimit = category === '勞務' ? 20000000 : category === '財物' ? 100000000 : 200000000;

  if (amt >= hugeLimit) {
    return {
      key: 'huge',
      label: '巨額採購',
      supervision: '須報請上級機關派員監辦開標、決標及驗收，並提預期效益評估',
      badgeClass: 'bg-purple-100 text-purple-800 border-purple-300'
    };
  }
  if (amt >= auditLimit) {
    return {
      key: 'audit',
      label: '查核金額以上採購',
      supervision: '開標、決標及驗收須報請上級機關派員監辦',
      badgeClass: 'bg-amber-100 text-amber-800 border-amber-300'
    };
  }
  return {
    key: 'announcement',
    label: '公告金額以上 (150萬~查核前)',
    supervision: '機關主計及政風實地監辦開標、比減價、決標及驗收',
    badgeClass: 'bg-indigo-100 text-indigo-800 border-indigo-300'
  };
}

/** 判斷目前招決標組合是否隱含「不訂底價」或「需初驗」預設值 */
export function inferSuggestedLawFlags(input: {
  category: ProcurementCategory;
  budgetAmount: number;
  tenderMethod: string;
  awardMethod: string;
}): { noReservePrice: boolean; hasPreInspection: boolean } {
  const level = classifyProcurementLevel(input.budgetAmount, input.category);
  const isMicro =
    input.tenderMethod.includes('小額') ||
    (level.key === 'micro' &&
      !input.tenderMethod.includes('公開招標') &&
      !input.tenderMethod.includes('選擇性'));

  const noReservePrice =
    isMicro ||
    input.awardMethod.includes('不訂底價') ||
    input.awardMethod.includes('固定價格');

  const hasPreInspection =
    !isMicro &&
    (input.category === '工程' || level.key === 'audit' || level.key === 'huge');

  return { noReservePrice, hasPreInspection };
}

/** 核心判斷引擎：依採購法上下位條件檢核一致性並推算 22 節點啟用建議 */
export function evaluateProcurementNodeRules(
  input: ProcurementRuleInput
): ProcurementLawEvaluation {
  const {
    category,
    budgetAmount,
    tenderMethod,
    awardMethod,
    noReservePrice,
    hasPreInspection,
    paymentFrequency = 'once'
  } = input;

  const level = classifyProcurementLevel(budgetAmount, category);

  const isMicroProcurement =
    tenderMethod.includes('小額') ||
    (level.key === 'micro' &&
      !tenderMethod.includes('公開招標') &&
      !tenderMethod.includes('選擇性') &&
      !tenderMethod.includes('公開評選'));

  const isDirectRestricted =
    tenderMethod.includes('22條第1項第4款') ||
    tenderMethod.includes('22-1-4') ||
    tenderMethod.includes('其他各款') ||
    tenderMethod.includes('免公開評選');

  const isOpenSelectionTender = tenderMethod.includes('公開評選');
  const isMostAdvantageous =
    awardMethod === '最有利標' || awardMethod === '準用最有利標';
  const isEvaluationSpirit = awardMethod === '取最有利標精神';

  // 法定須依第94條設評選委員會暨工作小組者
  const isSelectionRequired = isOpenSelectionTender || isMostAdvantageous;
  const needsEvaluationMeeting = isSelectionRequired || isEvaluationSpirit;

  // 有效不訂底價判定（顯式勾選 或 決標方式含不訂底價/固定價格 或 小額採購）
  const effectiveNoReservePrice =
    noReservePrice !== undefined
      ? noReservePrice
      : awardMethod.includes('不訂底價') ||
        awardMethod.includes('固定價格') ||
        isMicroProcurement;

  // 有效初驗判定
  const effectiveHasPreInspection =
    hasPreInspection !== undefined
      ? hasPreInspection
      : !isMicroProcurement &&
        (category === '工程' || level.key === 'audit' || level.key === 'huge');

  // 公開閱覽（查核金額以上工程採購且非限制性/小額）
  const needsPublicPreview =
    !isMicroProcurement &&
    !isDirectRestricted &&
    category === '工程' &&
    budgetAmount >= 50000000;

  // 履約期中付款檢核（非小額且付款週期非一次結算）
  const needsMidtermBilling =
    !isMicroProcurement && paymentFrequency !== 'once';

  // 上下位法規衝突與一致性檢核
  const warnings: LawConsistencyWarning[] = [];

  if (budgetAmount >= 1500000 && tenderMethod.includes('公開取得')) {
    warnings.push({
      severity: 'error',
      title: '上位金額級距與招標方式衝突（採購法第49條）',
      detail:
        '預算已達公告金額（150萬元以上），依法不得採未達公告金額適用之「公開取得報價單或企劃書」，請改選「公開招標」、「選擇性招標」或符合第22條各款之「限制性招標」。'
    });
  }

  if (budgetAmount > 150000 && tenderMethod.includes('小額')) {
    warnings.push({
      severity: 'error',
      title: '金額超過小額採購上限（15萬元）',
      detail:
        '預算逾新臺幣 15 萬元，不得逕依小額採購（採購法第23條）免公告逕洽辦理，請改採公開取得報價單或對應招標方式。'
    });
  }

  if (budgetAmount <= 150000 && tenderMethod === '公開招標') {
    warnings.push({
      severity: 'info',
      title: '預算屬 15 萬元以下小額採購門檻',
      detail:
        '依採購法第23條及未達辦法第5條得逕洽廠商辦理，無須耗時辦理公開招標（若機關內規或首長指示仍需公告者可繼續保留）。'
    });
  }

  if (isDirectRestricted && isMostAdvantageous) {
    warnings.push({
      severity: 'error',
      title: '限制性議價（如 22-1-4）與最有利標／準用最有利標衝突',
      detail:
        '未經公開評選之第22條第1項各款限制性招標（例如 22-1-4 原有採購後續維修）係採議價或比價程序，不適用「最有利標／準用最有利標」（若需評選應選用第22條第1項第9/10款經公開評選）。'
    });
  }

  if (isOpenSelectionTender && awardMethod === '最低標') {
    warnings.push({
      severity: 'warning',
      title: '經公開評選之限制性招標應搭配「準用最有利標」',
      detail:
        '依政府採購法第22條第1項第9/10款經公開評選優勝廠商者，決標原則應選擇「準用最有利標」，而非純最低標。'
    });
  }

  if (awardMethod.includes('不訂底價') || awardMethod.includes('固定價格')) {
    if (!effectiveNoReservePrice) {
      warnings.push({
        severity: 'warning',
        title: '決標原則為不訂底價／固定價格，建議勾選「不訂底價 (§47)」',
        detail: '不訂底價案件免辦 1-4 底價簽核，建議勾選不訂底價以同步略過該節點。'
      });
    }
  } else if (
    awardMethod === '最低標' &&
    effectiveNoReservePrice &&
    !isMicroProcurement
  ) {
    warnings.push({
      severity: 'info',
      title: '最低標採不訂底價（採購法第47條第1項第1/2款）',
      detail:
        '依採購法第47條採不訂底價最低標時，須於招標文件載明不訂底價理由，並建議成立審查委員會提出建議金額或改採固定價格給付，節點 1-4 將預設略過。'
    });
  }

  if (
    tenderMethod.includes('22條第1項第4款') &&
    !effectiveNoReservePrice
  ) {
    warnings.push({
      severity: 'info',
      title: '22-1-4 限制性招標目前設定為「訂有底價」',
      detail:
        '若本案係依採購法第22條第1項第4款採不訂底價（如原契約固定費率／原廠維護費率）辦理，請勾選上方「不訂底價（採購法第47條）」，系統將自動略過「1-4 底價簽核」。'
    });
  }

  if (
    budgetAmount < 1500000 &&
    awardMethod === '最有利標' &&
    !tenderMethod.includes('公開招標')
  ) {
    warnings.push({
      severity: 'info',
      title: '未達公告金額實務建議採「取最有利標精神」',
      detail:
        '未達 150 萬元採購若以企劃書評審，依第49條實務常採「取最有利標精神」，可免依第94條成立法定評選委員會及報上級機關核准。'
    });
  }

  // 建立 22 節點逐一法規建議
  const recs: Record<string, NodeLawRecommendation> = {
    '1-1': {
      code: '1-1',
      recommendedEnabled: true,
      categoryTag: '法定必要',
      reason: '任何採購均須確認預算來源與採購需求簽核（第18~23條、預算法）'
    },
    '1-2': {
      code: '1-2',
      recommendedEnabled: isSelectionRequired,
      categoryTag: isSelectionRequired ? '法定必要' : '建議略過',
      reason: isSelectionRequired
        ? '採最有利標／準用最有利標（第94條），應於招標／開標前先簽核成立評選委員會及工作小組'
        : '非屬依採購法第94條成立評選委員會之案件（最低標、22-1-4議價、小額或取最有利標精神免設），建議略過'
    },
    '1-3': {
      code: '1-3',
      recommendedEnabled: needsPublicPreview,
      categoryTag: needsPublicPreview ? '法定必要' : '建議略過',
      reason: needsPublicPreview
        ? '查核金額（5,000萬）以上工程採購依第34條應辦理至少5個辦公日公開閱覽'
        : '非查核金額以上工程採購或屬限制性／小額採購，依規定免辦公開閱覽（特殊案件仍可自行啟用）'
    },
    '1-4': {
      code: '1-4',
      recommendedEnabled: !effectiveNoReservePrice,
      categoryTag: effectiveNoReservePrice ? '建議略過' : '法定必要',
      reason: effectiveNoReservePrice
        ? isMicroProcurement
          ? '15萬元以下小額採購免訂底價（採購法第23條、第47條），免辦底價簽核'
          : '已設定「不訂底價」（採購法第47條，如22-1-4不訂底價或固定價格給付），應略過 1-4 底價簽核'
        : '訂有底價之採購依採購法第46條須於開標／議價前密核底價'
    },
    '2-1': {
      code: '2-1',
      recommendedEnabled: !isMicroProcurement && !isDirectRestricted,
      categoryTag:
        !isMicroProcurement && !isDirectRestricted ? '法定必要' : '建議略過',
      reason: isMicroProcurement
        ? '15萬元以下小額採購逕洽廠商，免上網刊登招標公告（採購法第23條）'
        : isDirectRestricted
        ? '第22條非公開評選限制性招標（如 22-1-4）免上網公告，改寄送議價邀請書（如需控管邀標陳核可自行啟用）'
        : '公開招標／公開取得／公開評選案件須簽准招標文件並上網公告控管等標期（第27、28條）'
    },
    '2-2': {
      code: '2-2',
      recommendedEnabled: !isMicroProcurement && !isDirectRestricted,
      categoryTag:
        !isMicroProcurement && !isDirectRestricted ? '條件適用' : '建議略過',
      reason:
        isMicroProcurement || isDirectRestricted
          ? '非公開公告招標案件無等標期釋疑更正程序'
          : '公開公告招標案件於等標期1/4前應預留受理廠商釋疑及答復窗口（第41條）'
    },
    '2-3': {
      code: '2-3',
      recommendedEnabled: !isMicroProcurement,
      categoryTag: !isMicroProcurement ? '法定必要' : '建議略過',
      reason: isMicroProcurement
        ? '15萬元以下小額採購免正式開標審查程序'
        : isDirectRestricted
        ? '限制性招標仍須收受受邀廠商報價單並審查資格及規格文件（第45條）'
        : '投標截止與會同監辦開標、審查資格／規格標（第45、48條）'
    },
    '2-4': {
      code: '2-4',
      recommendedEnabled: isSelectionRequired,
      categoryTag: isSelectionRequired ? '法定必要' : '建議略過',
      reason: isSelectionRequired
        ? '評選會議召開前須由工作小組就服務建議書擬具初審意見（評選審議規則第3條）'
        : '無須成立法定評選委員會之採購案，免辦工作小組初審意見'
    },
    '2-5': {
      code: '2-5',
      recommendedEnabled: needsEvaluationMeeting,
      categoryTag: needsEvaluationMeeting ? '法定必要' : '建議略過',
      reason: isSelectionRequired
        ? '最有利標／準用最有利標案件須召開評選會議評定序位（第56條）'
        : isEvaluationSpirit
        ? '取最有利標精神案件應召開評審小組會議評定符合需要廠商'
        : '最低標、22-1-4議價或小額採購無評選／評審程序'
    },
    '3-1': {
      code: '3-1',
      recommendedEnabled: !isMicroProcurement,
      categoryTag: !isMicroProcurement ? '法定必要' : '建議略過',
      reason: isMicroProcurement
        ? '15萬元以下小額採購免正式比減價決標紀錄（若有議價需求仍可自行啟用）'
        : effectiveNoReservePrice
        ? '不訂底價案件依採購法第47、54條辦理議價／評審決標並製作決標紀錄'
        : '辦理比減價／議價程序並核對底價製作決標紀錄（第52~54條）'
    },
    '3-2': {
      code: '3-2',
      recommendedEnabled: !isMicroProcurement,
      categoryTag: !isMicroProcurement ? '法定必要' : '建議略過',
      reason: isMicroProcurement
        ? '小額採購免發決標異議通知書'
        : '書面通知各投標／議價廠商決標結果並控管10日異議期（第61、75條）'
    },
    '3-3': {
      code: '3-3',
      recommendedEnabled: !isMicroProcurement,
      categoryTag:
        !isMicroProcurement && budgetAmount >= 1500000
          ? '法定必要'
          : !isMicroProcurement
          ? '條件適用'
          : '建議略過',
      reason: isMicroProcurement
        ? '15萬元以下小額採購免刊登決標公告及定期彙送'
        : budgetAmount >= 1500000
        ? '公告金額（150萬）以上依第61條須於決標日起30日內強制刊登決標公告（含22條限制性招標）'
        : '未達公告金額（15萬~150萬）依第62條辦理決標資料定期彙送'
    },
    '3-4': {
      code: '3-4',
      recommendedEnabled: !isMicroProcurement,
      categoryTag: !isMicroProcurement ? '法定必要' : '建議略過',
      reason: isMicroProcurement
        ? '15萬元以下小額採購得免收履約保證金與簽訂正式契約（有需要仍可自行啟用）'
        : '確認履約保證金收訖並完成正式契約用印簽訂（施行細則第68條）'
    },
    '4-1': {
      code: '4-1',
      recommendedEnabled:
        !isMicroProcurement && (category !== '財物' || budgetAmount >= 1500000),
      categoryTag:
        !isMicroProcurement && (category !== '財物' || budgetAmount >= 1500000)
          ? '條件適用'
          : '建議略過',
      reason: isMicroProcurement
        ? '小額採購免辦啟動會議暨工作計畫書備查'
        : category === '財物' && budgetAmount < 1500000
        ? '未達公告金額一般財物交貨案件通常免辦啟動會議（若有安裝規劃需求可自行啟用）'
        : '勞務／工程或公告金額以上專案建議審核備查整體工作計畫書（第70條）'
    },
    '4-2': {
      code: '4-2',
      recommendedEnabled: needsMidtermBilling,
      categoryTag: needsMidtermBilling ? '條件適用' : '建議略過',
      reason: needsMidtermBilling
        ? '本案設定為分期／按月／按季／半年付款，須控管期中查驗與第73條之1 15日付款期限'
        : isMicroProcurement
        ? '小額採購一次核銷付款，免辦期中估驗'
        : '目前設定為「一次驗收結算付款」，預設免辦期中估驗（如有期中交付仍可自行啟用）'
    },
    '4-3': {
      code: '4-3',
      recommendedEnabled: false,
      categoryTag: '建議略過',
      reason: '僅於履約期間發生契約變更、數量加減帳或工期展延時，再手動啟用追蹤'
    },
    '4-4': {
      code: '4-4',
      recommendedEnabled: true,
      categoryTag: '法定必要',
      reason: '控管契約約定全部履約交付／竣工截止日及逾期違約金起算點（第70條）'
    },
    '5-1': {
      code: '5-1',
      recommendedEnabled: !isMicroProcurement,
      categoryTag: !isMicroProcurement ? '法定必要' : '建議略過',
      reason: isMicroProcurement
        ? '15萬元以下小額採購由承辦單位逕行查驗核銷，免派主驗／監驗（未達辦法第5條）'
        : '收到廠商報請竣工後7日內核對項目數量並簽派主驗及通知主計／政風監驗（細則第92條）'
    },
    '5-2': {
      code: '5-2',
      recommendedEnabled: effectiveHasPreInspection,
      categoryTag: effectiveHasPreInspection ? '條件適用' : '建議略過',
      reason: effectiveHasPreInspection
        ? '工程或查核金額以上採購（或已勾選辦理初驗）依細則第92條於30日內辦理初驗'
        : '一般純勞務、小額或未達查核金額財物通常簽准免初驗直接正驗（有需要可自行啟用）'
    },
    '5-3': {
      code: '5-3',
      recommendedEnabled: false,
      categoryTag: '建議略過',
      reason: '僅於初驗或正驗發現缺失須限期改善複驗時，再手動啟用追蹤（第72條）'
    },
    '5-4': {
      code: '5-4',
      recommendedEnabled: !isMicroProcurement,
      categoryTag: !isMicroProcurement ? '法定必要' : '建議略過',
      reason: isMicroProcurement
        ? '15萬元以下小額採購免派員正式驗收，由承辦及驗收人員書面核章即可（有需要可自行啟用）'
        : '依採購法第71條辦理正式驗收（含主計／政風監驗簽認）'
    },
    '5-5': {
      code: '5-5',
      recommendedEnabled: true,
      categoryTag: '法定必要',
      reason: '辦理經費請款核銷與保固管理（15萬以上應於驗收後15日內填具結算驗收證明書，第73條之1）'
    }
  };

  return {
    level,
    effectiveNoReservePrice,
    effectiveHasPreInspection,
    isMicroProcurement,
    isDirectRestricted,
    isSelectionRequired,
    warnings,
    nodeRecommendations: recs
  };
}

/** 依評估結果更新節點啟用狀態；保留已填寫之 actualDate／Drive 紀錄與使用者手動覆寫集合 */
export function applyLawRecommendationsToNodes(
  nodes: TimelineNode[],
  evaluation: ProcurementLawEvaluation,
  options?: {
    manualOverrideCodes?: Set<string>;
    preserveCompleted?: boolean;
  }
): TimelineNode[] {
  const manualCodes = options?.manualOverrideCodes;
  const preserveCompleted = options?.preserveCompleted ?? true;

  return nodes.map((node) => {
    if (manualCodes && manualCodes.has(node.code)) {
      return node;
    }
    if (preserveCompleted && node.actualDate && node.actualDate.trim() !== '') {
      return node;
    }
    const rec = evaluation.nodeRecommendations[node.code];
    if (!rec) return node;

    const updated: TimelineNode = {
      ...node,
      isEnabled: rec.recommendedEnabled
    };
    return {
      ...updated,
      status: computeNodeStatus(updated)
    };
  });
}

/** 計算目前案件的 22 節點與其上位採購法設定之間共有幾項差異（尚未完成且開關與法規建議不同） */
export function countLawMismatchedNodes(caseItem: ProcurementCase): {
  evaluation: ProcurementLawEvaluation;
  mismatchedNodes: Array<{
    node: TimelineNode;
    recommendation: NodeLawRecommendation;
  }>;
} {
  const evaluation = evaluateProcurementNodeRules({
    category: caseItem.category,
    budgetAmount: caseItem.budgetAmount,
    tenderMethod: caseItem.tenderMethod,
    awardMethod: caseItem.awardMethod,
    noReservePrice: caseItem.noReservePrice,
    hasPreInspection: caseItem.hasPreInspection,
    paymentFrequency: caseItem.paymentFrequency
  });

  const mismatchedNodes: Array<{
    node: TimelineNode;
    recommendation: NodeLawRecommendation;
  }> = [];

  for (const node of caseItem.nodes) {
    const rec = evaluation.nodeRecommendations[node.code];
    if (!rec) continue;
    // 若該節點已完成則不算異常；只有「尚未完成」且狀態與法規建議不同才提示
    const isCompleted = node.status === 'completed' || Boolean(node.actualDate);
    if (!isCompleted && node.isEnabled !== rec.recommendedEnabled) {
      mismatchedNodes.push({ node, recommendation: rec });
    }
  }

  return { evaluation, mismatchedNodes };
}

/**
 * @file src/services/budgetDefaults.ts
 * @description 機關年度預算管理、採購動支佔用、履約分期計價排程與核銷使用率彙算引擎。
 * 專為「臺北市政府消防局 救災救護指揮中心 電信股」業務實務設計：
 * - 內建 115 年度與 114 年度（去年度對照）消防通訊、119派遣系統與機房維運預算項目範本
 * - 提供「預算 → 採購 → 核銷」三層即時連動彙算函數
 * - 提供履約定期付款排程生成器（按月 12 期 / 按季 4 期 / 每半年 2 期 / 一次 / 里程碑）
 * - 提供主計 Excel 複製貼上解析器與標準 CSV 匯入匯出工具
 * - 收錄《預算法》、《臺北市政府各機關單位預算執行要點》及核銷法規
 */

import {
  BudgetAccountType,
  BudgetAllocationSummary,
  BudgetItem,
  InstallmentStatus,
  PaymentFrequency,
  PerformancePaymentInstallment,
  ProcurementCase,
  ProcurementCategory,
  StatutoryRuleGuide,
  VisualDashboardSummary
} from '../types/procurement';
import { addDays, formatDate, STAGES } from './procurementDefaults';

/**
 * 預算法規與經費核銷實務條文彙整（搭配採購法規共同檢視）
 */
export const BUDGET_STATUTORY_RULES: StatutoryRuleGuide[] = [
  {
    id: 'budget-1',
    title: '業務計畫及用途別科目流用上限（20%規定）',
    category: '預算流用與調整',
    lawCitation: '預算法第62條、第63條、臺北市政府各機關單位預算執行要點',
    ruleExplanation:
      '機關各用途別科目經費遇有不足時，除人事費不得流出流入、資本門與經常門不得相互流用外，同一工作計畫內一級用途別科目（如業務費、獎補助費等）流入數額不得超過原預算數額之 20%，流出數額亦不得超過原預算數額之 20%。',
    standardDays: '流入 ≤ +20% / 流出 ≤ -20%',
    recommendation: '電信股常見「通訊費」與「資訊設備維護費」於年度中後期調整，辦理流用簽核前務必先於系統試算 20% 限額並會辦會計室。'
  },
  {
    id: 'budget-2',
    title: '經常門與資本門經費互用限制',
    category: '預算流用與調整',
    lawCitation: '預算法第22條、第23條、中央及地方政府預算執行要點',
    ruleExplanation:
      '經常支出（如維護費、線路月租費、消耗品）與資本支出（如單價逾1萬元且耐用年限2年以上之無線電基地台、伺服器設備購置）不得相互流用。標案編列預算前應先確認財產歸屬屬經常門或資本門。',
    standardDays: '嚴格禁止跨門別流用',
    recommendation: '系統維護案若併案採購硬體伺服器或無線電主機，應拆列資本門與經常門分攤表，避免核銷遭主計退件。'
  },
  {
    id: 'budget-3',
    title: '採購契約公款審核與付款法定期限（15日）',
    category: '核銷與付款',
    lawCitation: '政府採購法第73條之1、公款支付時限及處理應行注意事項',
    ruleExplanation:
      '機關受理廠商提出之請款單據（統一發票或收據及各期查驗紀錄）後，契約未另定較短期限者，應於 15 日內完成審核程序並通知主計/出納撥付款項；公款支付時限一般案件主計及出納各階段審核原則不逾 5 工作日。',
    standardDays: '收據送達日起 15 日內撥付',
    recommendation: '按月或按季付款之通訊租費與系統維運案，於履約分期登記「廠商憑證送達日」後，系統將自動倒數 15 日法定付款期限。'
  },
  {
    id: 'budget-4',
    title: '歲出預算跨年度保留申請時限',
    category: '預算保留與結算',
    lawCitation: '預算法第72條、第76條、臺北市政府所屬各機關歲出應付款保留作業規定',
    ruleExplanation:
      '會計年度終了後（12月31日），尚未發生債務或契約責任之預算餘額即停止支用（繳庫）；已於12月31日前完成簽約發生契約責任而尚未完工或跨年度繼續履約者，須於次年 1 月中旬規定截止日前檢齊契約及相關文件申請「歲出保留」。',
    standardDays: '12/31 前須完成發包簽約發生權責',
    recommendation: '每年 Q4 務必檢視預算「發包動支率」與「實支執行率」，避免未決標案件跨年致經費遭收回。'
  },
  {
    id: 'budget-5',
    title: '小額採購（15萬元以下）核銷與禁止分批採購',
    category: '核銷與付款',
    lawCitation: '政府採購法第14條、中央機關未達公告金額採購招標辦法第5條、第6條',
    ruleExplanation:
      '15 萬元以下小額採購得免經招標程序逕洽廠商辦理並檢據核銷；惟同一預算項目、同一性質之標的（如分批添購無線電配件或同一機房零星修繕），不得為規避公告金額或未達公告金額招標程序而意圖分批辦理。',
    standardDays: '單筆 ≤ 15 萬元（累計受第14條規範）',
    recommendation: '年度相同屬性之電信耗材或維修零件，應優先合併辦理開口契約或共同供應契約，並透過預算佔用率控管累計金額。'
  },
  {
    id: 'budget-6',
    title: '發包標餘款控管與預算執行率目標',
    category: '預算保留與結算',
    lawCitation: '臺北市政府各機關單位預算執行要點、主計處執行率考核規範',
    ruleExplanation:
      '採購案決標後，「核定採購預算 - 實際決標金額」即為標餘款。標餘款原則回歸原預算科目餘額控管，除符合原核定計畫目的外，不得擅自擴充無關採購；年度預算實支執行率（含保留數）通常要求達 90%~95% 以上，以免影響下年度預算額度核列。',
    standardDays: '年度考核目標一般為 ≥ 90% ~ 95%',
    recommendation: '利用本系統即時監控「發包動支率」與「實支使用率」，於 Q3 提早盤點標餘款並規劃簽准運用或繳庫。'
  }
];

/**
 * 計算單一預算項目之「預算 → 採購 → 核銷」三層連動彙算統計
 */
export function computeBudgetSummary(
  budget: BudgetItem,
  allCases: ProcurementCase[]
): BudgetAllocationSummary {
  const totalBudget = (budget.approvedAmount || 0) + (budget.adjustedAmount || 0);
  const linkedCases = allCases.filter(c => c.budgetItemId === budget.id);

  // 採購動支佔用額：已決標採「決標金額」，尚未決標採「採購預算金額」
  const committedAmount = linkedCases.reduce((sum, c) => {
    const occupied = typeof c.awardAmount === 'number' && c.awardAmount > 0
      ? c.awardAmount
      : c.budgetAmount;
    return sum + occupied;
  }, 0);

  // 發包標餘款：僅計算已決標案件的 (採購預算 - 決標金額)
  const contractSavings = linkedCases.reduce((sum, c) => {
    if (typeof c.awardAmount === 'number' && c.awardAmount > 0 && c.budgetAmount > c.awardAmount) {
      return sum + (c.budgetAmount - c.awardAmount);
    }
    return sum;
  }, 0);

  // 累計已實支核銷金額：彙總所有關聯採購案的各期實支核銷金額
  const reimbursedAmount = linkedCases.reduce((sum, c) => {
    const caseReimbursed = (c.installments || []).reduce(
      (s, inst) => s + (inst.reimbursedAmount || 0),
      0
    );
    return sum + caseReimbursed;
  }, 0);

  const remainingAvailable = totalBudget - committedAmount;
  const unpaidCommitted = Math.max(0, committedAmount - reimbursedAmount);
  const commitRate = totalBudget > 0 ? Math.round((committedAmount / totalBudget) * 1000) / 10 : 0;
  const executionRate = totalBudget > 0 ? Math.round((reimbursedAmount / totalBudget) * 1000) / 10 : 0;

  let yoyDiffAmount: number | undefined;
  let yoyDiffPercent: number | undefined;
  let lastYearExecutionRate: number | undefined;

  if (typeof budget.lastYearApproved === 'number' && budget.lastYearApproved > 0) {
    yoyDiffAmount = totalBudget - budget.lastYearApproved;
    yoyDiffPercent = Math.round((yoyDiffAmount / budget.lastYearApproved) * 1000) / 10;
    if (typeof budget.lastYearExecuted === 'number') {
      lastYearExecutionRate = Math.round((budget.lastYearExecuted / budget.lastYearApproved) * 1000) / 10;
    }
  }

  return {
    budget,
    totalBudget,
    linkedCases,
    committedAmount,
    contractSavings,
    reimbursedAmount,
    unpaidCommitted,
    remainingAvailable,
    commitRate,
    executionRate,
    yoyDiffAmount,
    yoyDiffPercent,
    lastYearExecutionRate
  };
}

/**
 * 依指定會計年度計算整年度總體預算、動支與核銷使用率指標
 */
export function computeAnnualBudgetTotals(summaries: BudgetAllocationSummary[]) {
  const totalBudget = summaries.reduce((s, item) => s + item.totalBudget, 0);
  const totalLastYear = summaries.reduce((s, item) => s + (item.budget.lastYearApproved || 0), 0);
  const totalCommitted = summaries.reduce((s, item) => s + item.committedAmount, 0);
  const totalSavings = summaries.reduce((s, item) => s + item.contractSavings, 0);
  const totalReimbursed = summaries.reduce((s, item) => s + item.reimbursedAmount, 0);
  const totalRemaining = totalBudget - totalCommitted;
  const totalUnpaidCommitted = Math.max(0, totalCommitted - totalReimbursed);

  return {
    totalBudget,
    totalLastYear,
    totalCommitted,
    totalSavings,
    totalReimbursed,
    totalRemaining,
    totalUnpaidCommitted,
    overallCommitRate: totalBudget > 0 ? Math.round((totalCommitted / totalBudget) * 1000) / 10 : 0,
    overallExecutionRate: totalBudget > 0 ? Math.round((totalReimbursed / totalBudget) * 1000) / 10 : 0
  };
}

/**
 * 計算單一採購案之履約核銷統計（供案件清單、詳情與預算連動使用）
 */
export function computeCaseReimbursementStats(caseItem: ProcurementCase) {
  const contractTotal = caseItem.awardAmount && caseItem.awardAmount > 0
    ? caseItem.awardAmount
    : caseItem.budgetAmount;
  const installments = caseItem.installments || [];
  const totalReimbursed = installments.reduce((sum, i) => sum + (i.reimbursedAmount || 0), 0);
  const paidCount = installments.filter(i => i.status === 'paid').length;
  const reimbursingCount = installments.filter(i => i.status === 'reimbursing').length;
  const remainingUnpaid = Math.max(0, contractTotal - totalReimbursed);
  const reimbursementRate = contractTotal > 0 ? Math.round((totalReimbursed / contractTotal) * 1000) / 10 : 0;

  return {
    contractTotal,
    totalReimbursed,
    paidCount,
    totalPeriods: installments.length,
    reimbursingCount,
    remainingUnpaid,
    reimbursementRate
  };
}

/**
 * 彙算總庫視覺化儀表板（Visual_Dashboard）即時指標，對應 Google Sheet Visual_Dashboard 與 Firestore Visual_Dashboard/summary
 */
export function computeVisualDashboardSummary(
  cases: ProcurementCase[],
  budgets: BudgetItem[],
  workspaceId: string = 'tfd_telecom_main'
): VisualDashboardSummary {
  const summaries = budgets.map(b => computeBudgetSummary(b, cases));
  const totalApprovedBudget = budgets.reduce((sum, b) => sum + Math.max(0, b.approvedAmount || 0), 0);
  const totalAvailableBudget = summaries.reduce((sum, s) => sum + Math.max(0, s.totalBudget), 0);
  const totalCaseBudget = cases.reduce((sum, c) => sum + Math.max(0, c.budgetAmount || 0), 0);
  const totalAwardAmount = cases.reduce(
    (sum, c) => sum + (typeof c.awardAmount === 'number' && c.awardAmount > 0 ? c.awardAmount : 0),
    0
  );
  const totalContractSavings = cases.reduce((sum, c) => {
    if (typeof c.awardAmount === 'number' && c.awardAmount > 0 && c.budgetAmount > c.awardAmount) {
      return sum + (c.budgetAmount - c.awardAmount);
    }
    return sum;
  }, 0);
  const totalReimbursedAmount = cases.reduce((sum, c) => {
    const instSum = (c.installments || []).reduce((s, i) => s + Math.max(0, i.reimbursedAmount || 0), 0);
    return sum + instSum;
  }, 0);
  const totalRemainingAvailable = summaries.reduce((sum, s) => sum + s.remainingAvailable, 0);
  const avgProgressPercentage =
    cases.length > 0
      ? Math.min(
          100,
          Math.max(
            0,
            Math.round((cases.reduce((sum, c) => sum + (c.progressPercentage || 0), 0) / cases.length) * 10) / 10
          )
        )
      : 0;
  const reimbursementRate =
    totalAvailableBudget > 0
      ? Math.round((totalReimbursedAmount / totalAvailableBudget) * 1000) / 10
      : totalCaseBudget > 0
        ? Math.round((totalReimbursedAmount / totalCaseBudget) * 1000) / 10
        : 0;

  const stageDistribution = STAGES.map(st => {
    const stageCases = cases.filter(c => c.currentStageId === st.id);
    const budgetAmount = stageCases.reduce((sum, c) => sum + Math.max(0, c.budgetAmount || 0), 0);
    const reimbursed = stageCases.reduce(
      (sum, c) => sum + (c.installments || []).reduce((s, i) => s + Math.max(0, i.reimbursedAmount || 0), 0),
      0
    );
    return {
      stageId: st.id,
      stageName: st.name,
      caseCount: stageCases.length,
      budgetAmount,
      reimbursedAmount: reimbursed
    };
  });

  const categories: ProcurementCategory[] = ['勞務', '財物', '工程'];
  const categoryDistribution = categories.map(category => {
    const catCases = cases.filter(c => c.category === category);
    const budgetAmount = catCases.reduce((sum, c) => sum + Math.max(0, c.budgetAmount || 0), 0);
    const reimbursed = catCases.reduce(
      (sum, c) => sum + (c.installments || []).reduce((s, i) => s + Math.max(0, i.reimbursedAmount || 0), 0),
      0
    );
    return {
      category,
      caseCount: catCases.length,
      budgetAmount,
      reimbursedAmount: reimbursed
    };
  });

  const accountTypes: BudgetAccountType[] = ['經常門', '資本門'];
  const accountTypeSummary = accountTypes.map(accountType => {
    const matched = summaries.filter(s => s.budget.accountType === accountType);
    return {
      accountType,
      availableBudget: matched.reduce((sum, s) => sum + s.totalBudget, 0),
      committedAmount: matched.reduce((sum, s) => sum + s.committedAmount, 0),
      reimbursedAmount: matched.reduce((sum, s) => sum + s.reimbursedAmount, 0)
    };
  });

  return {
    id: 'summary',
    workspaceId,
    totalCasesCount: cases.length,
    totalBudgetCount: budgets.length,
    totalApprovedBudget,
    totalAvailableBudget,
    totalCaseBudget,
    totalAwardAmount,
    totalContractSavings,
    totalReimbursedAmount,
    totalRemainingAvailable,
    avgProgressPercentage,
    reimbursementRate,
    stageDistribution,
    categoryDistribution,
    accountTypeSummary,
    updatedAt: new Date().toISOString()
  };
}

/**
 * 依付款週期（一次/按月/按季/每半年/自訂里程碑）自動產生履約分期計價與核銷排程
 * - 自動將契約總額均分至各期，並把整除尾差併入最後一期，確保總金額完全相符
 */
export function generateInstallmentSchedule(params: {
  caseId: string;
  frequency: PaymentFrequency;
  totalAmount: number;
  startDate: string;
  endDate?: string;
}): PerformancePaymentInstallment[] {
  const { caseId, frequency, totalAmount, startDate } = params;
  const baseStart = startDate || formatDate(new Date());

  let count = 1;
  let stepDays = 180;

  switch (frequency) {
    case 'monthly':
      count = 12;
      stepDays = 30;
      break;
    case 'quarterly':
      count = 4;
      stepDays = 90;
      break;
    case 'semiannual':
      count = 2;
      stepDays = 180;
      break;
    case 'milestone':
      count = 3; // 預設 3 期：開工備查(30%) / 期中檢核(30%) / 驗收結算(40%)
      stepDays = 60;
      break;
    case 'once':
    default:
      count = 1;
      stepDays = 30;
      break;
  }

  const results: PerformancePaymentInstallment[] = [];

  if (frequency === 'milestone') {
    const weights = [0.3, 0.3, 0.4];
    const labels = ['第1期｜開工工作計畫書備查款 (30%)', '第2期｜期中里程碑交付款 (30%)', '第3期｜正式驗收合格結算尾款 (40%)'];
    let accumulated = 0;

    for (let i = 0; i < 3; i++) {
      const amount = i === 2 ? Math.max(0, totalAmount - accumulated) : Math.round(totalAmount * weights[i]);
      accumulated += amount;
      results.push({
        id: `${caseId}-inst-${i + 1}-${Date.now()}`,
        periodIndex: i + 1,
        periodLabel: labels[i],
        dueDate: addDays(baseStart, (i + 1) * stepDays),
        plannedAmount: amount,
        reimbursedAmount: 0,
        status: 'scheduled'
      });
    }
    return results;
  }

  const basePerPeriod = Math.floor(totalAmount / count);
  let distributed = 0;

  for (let i = 0; i < count; i++) {
    const isLast = i === count - 1;
    const plannedAmount = isLast ? Math.max(0, totalAmount - distributed) : basePerPeriod;
    distributed += plannedAmount;

    let periodLabel = '一次驗收結算請款';
    if (frequency === 'monthly') {
      const monthNum = String(i + 1).padStart(2, '0');
      periodLabel = `第 ${monthNum} 月定期查驗計價`;
    } else if (frequency === 'quarterly') {
      const quarterRanges = ['1-3月', '4-6月', '7-9月', '10-12月'];
      periodLabel = `第 ${i + 1} 季查驗請款 (${quarterRanges[i]})`;
    } else if (frequency === 'semiannual') {
      periodLabel = i === 0 ? '上半年（第1期）查驗請款' : '下半年（第2期）結算請款';
    }

    // 按月／季計算預設查驗請款日
    const offsetDays = frequency === 'once' ? 180 : (i + 1) * stepDays;
    results.push({
      id: `${caseId}-inst-${i + 1}-${Date.now()}`,
      periodIndex: i + 1,
      periodLabel,
      dueDate: addDays(baseStart, offsetDays),
      plannedAmount,
      reimbursedAmount: 0,
      status: 'scheduled'
    });
  }

  return results;
}

/**
 * 計算《政府採購法》第73條之1 法定 15 日付款截止日
 */
export function computeStatutoryPaymentDeadline(invoiceReceivedDate?: string): string | undefined {
  if (!invoiceReceivedDate) return undefined;
  return addDays(invoiceReceivedDate, 15);
}

/**
 * 更新分期清單中單一期別明細；發票收訖日變更時同步重算 15 日法定付款期限。
 * CaseDetailModal 與 useProcurementStore 共用此實作（D3 瘦身，2026-12-14），
 * 避免兩處逐字複製的 patch 邏輯日後改版不一致。
 */
export function patchInstallmentInList(
  installments: PerformancePaymentInstallment[],
  installmentId: string,
  patch: Partial<PerformancePaymentInstallment>
): PerformancePaymentInstallment[] {
  return installments.map((inst) => {
    if (inst.id !== installmentId) return inst;
    const merged: PerformancePaymentInstallment = { ...inst, ...patch };
    if (patch.invoiceReceivedDate !== undefined) {
      merged.statutoryPayDeadline = computeStatutoryPaymentDeadline(patch.invoiceReceivedDate);
    }
    return merged;
  });
}

/**
 * 116 年度消防局 PDF 階層結構預設常數
 */
export const PDF_116_DEFAULT_PREFIX = '消防業務-消防工作';
export const PDF_116_DEFAULT_BRANCH = '08救災救護指揮業務';
export const PDF_116_DEFAULT_PRIMARY = '2000業務費';
export const PDF_116_SECONDARY_OPTIONS = [
  '2009通訊費',
  '2021其他業務租金',
  '2036按日按件計資酬金',
  '2051物品',
  '2054一般事務費',
  '2069設施及機械設備養護費'
] as const;

/**
 * 依 PDF 結構自動組合完整支應階層路徑：
 * 例：消防業務-消防工作-08救災救護指揮業務-2000業務費-2069設施及機械設備養護費-本局交換機維護費
 */
export function buildBudgetHierarchySource(parts: {
  planPrefix?: string;
  branchPlan?: string;
  primaryCategory?: string;
  secondaryCategory?: string;
  subjectName?: string;
}): string {
  return [
    parts.planPrefix?.trim(),
    parts.branchPlan?.trim(),
    parts.primaryCategory?.trim(),
    parts.secondaryCategory?.trim(),
    parts.subjectName?.trim()
  ]
    .filter(Boolean)
    .join('-');
}

/**
 * 依據使用者上傳之「中華民國116年度 臺北市政府消防局 歲出計畫說明提要與各項費用明細表 (p.63-64)」
 * 建置 08救災救護指揮業務（電信股）全部 15 筆預算項目
 */
export function get116FireTelcomBudgetItems(): BudgetItem[] {
  const nowIso = new Date().toISOString();

  const rawItems: Array<{
    id: string;
    code: string;
    secondary: string;
    subject: string;
    unit: string;
    quantity: number;
    unitPrice: number;
    approved: number;
    recurring: boolean;
    notes: string;
  }> = [
    // 2009 通訊費 (小計 11,603,304)
    {
      id: 'budget-116-08-2000-2009-01',
      code: '116-08-2000-2009-01',
      secondary: '2009通訊費',
      subject: '數據通信費',
      unit: '年',
      quantity: 1,
      unitPrice: 2066224,
      approved: 2066224,
      recurring: true,
      notes:
        '(一)119網路350,400元[簡訊費(派遣簡訊發送及視訊119App簡訊發送)]；(二)救災行動電話行動數據費292,752元(80門)；(三)救護網路651,296元(電子化救護紀錄表行動數據96門568,160元、FTTB/10M專線1路79,200元、備援系統頻寬3,936元)；(四)安管行動數據751,760元(FTTB/10M專線1路、4G行動數據111門)；(五)行動語音筆錄建置系統行動數據費用20,016元。'
    },
    {
      id: 'budget-116-08-2000-2009-02',
      code: '116-08-2000-2009-02',
      secondary: '2009通訊費',
      subject: '本局新式無線電傳輸系統鏈路費',
      unit: '月',
      quantity: 12,
      unitPrice: 139340,
      approved: 1672080,
      recurring: true,
      notes: '單位：月 × 12個月 × 單價 139,340 元（按月查驗核銷 12 期）。'
    },
    {
      id: 'budget-116-08-2000-2009-03',
      code: '116-08-2000-2009-03',
      secondary: '2009通訊費',
      subject: '本局電訊通信費',
      unit: '年',
      quantity: 1,
      unitPrice: 7865000,
      approved: 7865000,
      recurring: true,
      notes: '含市話、行動電話、傳真機、數據專線、防災通訊衛星手提臺通訊費等之申請費用與月租費。'
    },

    // 2021 其他業務租金 (小計 252,960)
    {
      id: 'budget-116-08-2000-2021-01',
      code: '116-08-2000-2021-01',
      secondary: '2021其他業務租金',
      subject: '萬里無線電通訊站租金',
      unit: '年',
      quantity: 1,
      unitPrice: 252960,
      approved: 252960,
      recurring: true,
      notes: '萬里無線電通訊站租金（1年 252,960 元）。'
    },

    // 2036 按日按件計資酬金 (小計 20,000)
    {
      id: 'budget-116-08-2000-2036-01',
      code: '116-08-2000-2036-01',
      secondary: '2036按日按件計資酬金',
      subject: '受理派遣及各項勤務執行等教育訓練外聘講授鐘點費',
      unit: '節',
      quantity: 10,
      unitPrice: 2000,
      approved: 20000,
      recurring: true,
      notes: '單位：節 × 10節 × 單價 2,000 元。'
    },

    // 2051 物品 (小計 143,536)
    {
      id: 'budget-116-08-2000-2051-01',
      code: '116-08-2000-2051-01',
      secondary: '2051物品',
      subject: '無線電、有線電話維修裝配消耗性材料工具及手提臺機套肩帶汰換等',
      unit: '年',
      quantity: 1,
      unitPrice: 143536,
      approved: 143536,
      recurring: true,
      notes: '無線電、有線電話維修、裝配所需消耗性材料與工具、無線電手提臺機套及肩帶汰換等。'
    },

    // 2054 一般事務費 (小計 748,200)
    {
      id: 'budget-116-08-2000-2054-01',
      code: '116-08-2000-2054-01',
      secondary: '2054一般事務費',
      subject: '竹仔山警政署民防中心無線電中繼臺(8臺)看管維護費',
      unit: '年',
      quantity: 1,
      unitPrice: 48000,
      approved: 48000,
      recurring: true,
      notes: '本局無線電中繼臺設於竹仔山警政署民防中心中繼站內計8臺，委請該中心值班人員看管維護費。'
    },
    {
      id: 'budget-116-08-2000-2054-02',
      code: '116-08-2000-2054-02',
      secondary: '2054一般事務費',
      subject: '臺北101國際金融中心無線電通訊站臺管理費、電費及保險費等',
      unit: '年',
      quantity: 1,
      unitPrice: 692000,
      approved: 692000,
      recurring: true,
      notes: '臺北101國際金融中心無線電通訊站臺管理費、電費及保險費等。'
    },
    {
      id: 'budget-116-08-2000-2054-03',
      code: '116-08-2000-2054-03',
      secondary: '2054一般事務費',
      subject: '本局無線電執照審驗費及架設許可費',
      unit: '張',
      quantity: 2,
      unitPrice: 500,
      approved: 1000,
      recurring: true,
      notes: '單位：張 × 2張 × 單價 500 元。'
    },
    {
      id: 'budget-116-08-2000-2054-04',
      code: '116-08-2000-2054-04',
      secondary: '2054一般事務費',
      subject: '有線、無線電及網路系統業務督導逾時誤餐餐盒費用',
      unit: '人次',
      quantity: 60,
      unitPrice: 120,
      approved: 7200,
      recurring: true,
      notes:
        '有線、無線電及網路系統業務(各中繼台、轉播站及各駐地電話總機、通信設施、電腦、網路等系統設備之保養維護、調校測試、移機裝機、臨時故障排除等)督導逾時誤餐餐盒費用（60人次 × 120元）。'
    },

    // 2069 設施及機械設備養護費 (p.64 計 5,980,000)
    {
      id: 'budget-116-08-2000-2069-01',
      code: '116-08-2000-2069-01',
      secondary: '2069設施及機械設備養護費',
      subject: '本局交換機維護費',
      unit: '年',
      quantity: 1,
      unitPrice: 1840000,
      approved: 1840000,
      recurring: true,
      notes: '本局交換機維護費（1年 1,840,000 元）。'
    },
    {
      id: 'budget-116-08-2000-2069-02',
      code: '116-08-2000-2069-02',
      secondary: '2069設施及機械設備養護費',
      subject: '本局所屬各大隊用多頻道數位錄音機維護費',
      unit: '年',
      quantity: 1,
      unitPrice: 506000,
      approved: 506000,
      recurring: true,
      notes: '本局所屬各大隊用多頻道數位錄音機維護費（1年 506,000 元）。'
    },
    {
      id: 'budget-116-08-2000-2069-03',
      code: '116-08-2000-2069-03',
      secondary: '2069設施及機械設備養護費',
      subject: '手提臺無線電話機電池汰換費',
      unit: '年',
      quantity: 1,
      unitPrice: 2000000,
      approved: 2000000,
      recurring: true,
      notes: '手提臺無線電話機電池汰換費（1年 2,000,000 元）。'
    },
    {
      id: 'budget-116-08-2000-2069-04',
      code: '116-08-2000-2069-04',
      secondary: '2069設施及機械設備養護費',
      subject: '有線電及無線電通訊系統相關設施設備機臺附屬配件維護及維修費',
      unit: '年',
      quantity: 1,
      unitPrice: 1250000,
      approved: 1250000,
      recurring: true,
      notes: '有線電及無線電通訊系統等相關各項設施、設備、機臺附屬配件等之維護及維修費（1年 1,250,000 元）。'
    },
    {
      id: 'budget-116-08-2000-2069-05',
      code: '116-08-2000-2069-05',
      secondary: '2069設施及機械設備養護費',
      subject: '119救災救護指揮中心電視牆設備維護費',
      unit: '年',
      quantity: 1,
      unitPrice: 384000,
      approved: 384000,
      recurring: true,
      notes: '119救災救護指揮中心電視牆設備維護費（1年 384,000 元）。'
    }
  ];

  return rawItems.map(item => ({
    id: item.id,
    fiscalYear: 116,
    budgetCode: item.code,
    subjectName: item.subject,
    accountType: '經常門',
    planPrefix: PDF_116_DEFAULT_PREFIX,
    branchPlan: PDF_116_DEFAULT_BRANCH,
    primaryCategory: PDF_116_DEFAULT_PRIMARY,
    secondaryCategory: item.secondary,
    budgetSource: buildBudgetHierarchySource({
      planPrefix: PDF_116_DEFAULT_PREFIX,
      branchPlan: PDF_116_DEFAULT_BRANCH,
      primaryCategory: PDF_116_DEFAULT_PRIMARY,
      secondaryCategory: item.secondary,
      subjectName: item.subject
    }),
    unit: item.unit,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    approvedAmount: item.approved,
    adjustedAmount: 0,
    targetUtilizationRate: 95,
    isRecurring: item.recurring,
    notes: item.notes,
    updatedAt: nowIso
  }));
}

/**
 * 臺北市政府消防局 救災救護指揮中心 電信股
 * 預設預算項目範本（涵蓋 116 年度 PDF 清冊、115 年度與 114 年度跨年度參照資料）
 */
export function getInitialBudgetItems(): BudgetItem[] {
  const nowIso = new Date().toISOString();

  return [
    // ==================== 116 年度（依消防局歲出明細表 PDF 建置 15 項） ====================
    ...get116FireTelcomBudgetItems(),

    // ==================== 115 年度（本年度） ====================
    {
      id: 'budget-115-tele-01',
      fiscalYear: 115,
      budgetCode: '115-TELE-01',
      subjectName: '119救災救護指揮派遣系統暨核心機房資安維護費',
      accountType: '經常門',
      budgetSource: '業務費 - 資訊軟硬體設備維護費',
      approvedAmount: 1450000,
      adjustedAmount: 0,
      lastYearApproved: 1400000,
      lastYearExecuted: 1358000,
      targetUtilizationRate: 95,
      isRecurring: true,
      notes: '辦理指揮中心核心機房防火牆、交換器與派遣備援維護，採按季查驗付款。',
      updatedAt: nowIso
    },
    {
      id: 'budget-115-tele-02',
      fiscalYear: 115,
      budgetCode: '115-TELE-02',
      subjectName: '指揮中心資安端點偵測 (EDR) 及網通防護設備購置',
      accountType: '資本門',
      budgetSource: '設備及投資 - 資訊及通訊設備費',
      approvedAmount: 920000,
      adjustedAmount: 0,
      lastYearApproved: 850000,
      lastYearExecuted: 842000,
      targetUtilizationRate: 95,
      isRecurring: false,
      notes: '配合資安法規購置 250 套端點防護授權與邊際防護模組（資本門不可流用至經常門）。',
      updatedAt: nowIso
    },
    {
      id: 'budget-115-tele-03',
      fiscalYear: 115,
      budgetCode: '115-TELE-03',
      subjectName: '智慧報案定位暨消防派遣微服務系統增修建置',
      accountType: '經常門',
      budgetSource: '業務費 - 委辦暨系統開發服務費',
      approvedAmount: 3200000,
      adjustedAmount: 0,
      lastYearApproved: 2800000,
      lastYearExecuted: 2710000,
      targetUtilizationRate: 92,
      isRecurring: false,
      notes: '119報案手機AML定位介接及分隊出勤派車看板系統重構。',
      updatedAt: nowIso
    },
    {
      id: 'budget-115-tele-04',
      fiscalYear: 115,
      budgetCode: '115-TELE-04',
      subjectName: '救災無線電中繼站及119光纖數據專線維運租賃費',
      accountType: '經常門',
      budgetSource: '業務費 - 通訊費及電路租費',
      approvedAmount: 2520000,
      adjustedAmount: 0,
      lastYearApproved: 2460000,
      lastYearExecuted: 2436000,
      targetUtilizationRate: 98,
      isRecurring: true,
      notes: '大屯山/南港山/陽明山無線電中繼台電路與各分隊雙備援專線，依實作按月計價核銷。',
      updatedAt: nowIso
    },
    {
      id: 'budget-115-tele-05',
      fiscalYear: 115,
      budgetCode: '115-TELE-05',
      subjectName: '119指揮中心備援電力(UPS)暨機房節能空調汰換工程',
      accountType: '資本門',
      budgetSource: '設備及投資 - 營建及機電設備工程費',
      approvedAmount: 6800000,
      adjustedAmount: 0,
      lastYearApproved: 5200000,
      lastYearExecuted: 5080000,
      targetUtilizationRate: 90,
      isRecurring: false,
      notes: '搭配機房電力冗餘升級，屬於工程採購（公開閱覽及查核標準控管）。',
      updatedAt: nowIso
    },

    // ==================== 114 年度（去年度歷史對照） ====================
    {
      id: 'budget-114-tele-01',
      fiscalYear: 114,
      budgetCode: '114-TELE-01',
      subjectName: '119救災救護指揮派遣系統暨核心機房資安維護費',
      accountType: '經常門',
      budgetSource: '業務費 - 資訊軟硬體設備維護費',
      approvedAmount: 1400000,
      adjustedAmount: 0,
      lastYearApproved: 1360000,
      lastYearExecuted: 1358000,
      targetUtilizationRate: 95,
      isRecurring: true,
      notes: '114年度已決標並完成全年度4季驗收核銷（實支率 97.0%）。',
      updatedAt: nowIso
    },
    {
      id: 'budget-114-tele-04',
      fiscalYear: 114,
      budgetCode: '114-TELE-04',
      subjectName: '救災無線電中繼站及119光纖數據專線維運租賃費',
      accountType: '經常門',
      budgetSource: '業務費 - 通訊費及電路租費',
      approvedAmount: 2460000,
      adjustedAmount: 0,
      lastYearApproved: 2400000,
      lastYearExecuted: 2436000,
      targetUtilizationRate: 98,
      isRecurring: true,
      notes: '114年度按月核銷 12 期全數結案（實支率 99.0%）。',
      updatedAt: nowIso
    },
    {
      id: 'budget-114-tele-06',
      fiscalYear: 114,
      budgetCode: '114-TELE-06',
      subjectName: '數位無線電手持機及車裝台電池配件汰換',
      accountType: '經常門',
      budgetSource: '業務費 - 一般事務及消耗品費',
      approvedAmount: 650000,
      adjustedAmount: -30000,
      lastYearApproved: 620000,
      lastYearExecuted: 605000,
      targetUtilizationRate: 95,
      isRecurring: true,
      notes: '114年度流出 30,000 元支應線路緊急搶修（符合 20% 流用規定）。',
      updatedAt: nowIso
    }
  ];
}

/**
 * 解析從 Excel / 主計系統複製貼上的 TSV（Tab 分隔）或 CSV 文字成為預算匯入預覽列
 * 支援欄位順序：年度 | 預算科目代碼 | 預算項目名稱 | 門別(經常門/資本門) | 用途別 | 核定預算額度 | 去年度核定額 | 去年度實支額 | 是否經常性(是/否) | 備註
 */
export interface ParsedBudgetRow {
  fiscalYear: number;
  budgetCode: string;
  subjectName: string;
  accountType: '經常門' | '資本門';
  budgetSource: string;
  approvedAmount: number;
  lastYearApproved?: number;
  lastYearExecuted?: number;
  isRecurring: boolean;
  notes?: string;
}

function splitCsvOrTsvLine(line: string, delimiter: '\t' | ','): string[] {
  if (delimiter === '\t') {
    return line.split('\t').map(s => s.trim().replace(/^"|"$/g, ''));
  }
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function parseNumericAmount(raw?: string): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[,$\sNT元]/gi, '');
  const num = Number(cleaned);
  return Number.isFinite(num) ? Math.round(num) : 0;
}

export function parseBudgetImportText(
  rawText: string,
  defaultYear: number = 115
): { rows: ParsedBudgetRow[]; errors: string[] } {
  const lines = rawText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  const rows: ParsedBudgetRow[] = [];
  const errors: string[] = [];

  lines.forEach((line, idx) => {
    const delimiter: '\t' | ',' = line.includes('\t') ? '\t' : ',';
    const cols = splitCsvOrTsvLine(line, delimiter);

    // 跳過標題列
    if (
      idx === 0 &&
      (cols[0]?.includes('年度') || cols[1]?.includes('代碼') || cols[2]?.includes('名稱') || cols[0]?.includes('科目'))
    ) {
      return;
    }

    if (cols.length < 3) {
      errors.push(`第 ${idx + 1} 列欄位不足（至少需包含年度/代碼、項目名稱與金額）`);
      return;
    }

    // 判斷第一欄是會計年度還是直接為科目代碼
    const firstAsNum = Number(cols[0]);
    const hasYearCol = Number.isInteger(firstAsNum) && firstAsNum >= 100 && firstAsNum <= 150;

    const fiscalYear = hasYearCol ? firstAsNum : defaultYear;
    const offset = hasYearCol ? 0 : -1;

    const budgetCode = cols[1 + offset] || `${fiscalYear}-IMP-${String(idx + 1).padStart(2, '0')}`;
    const subjectName = cols[2 + offset] || '';
    const accountRaw = cols[3 + offset] || '經常門';
    const accountType: '經常門' | '資本門' = accountRaw.includes('資本') ? '資本門' : '經常門';
    const budgetSource = cols[4 + offset] || (accountType === '資本門' ? '設備及投資 - 資訊通訊設備費' : '業務費 - 一般事務及維護費');
    const approvedAmount = parseNumericAmount(cols[5 + offset]);
    const lastYearApproved = cols[6 + offset] ? parseNumericAmount(cols[6 + offset]) : undefined;
    const lastYearExecuted = cols[7 + offset] ? parseNumericAmount(cols[7 + offset]) : undefined;
    const recurringRaw = cols[8 + offset] || '是';
    const isRecurring = !recurringRaw.includes('否') && recurringRaw.toLowerCase() !== 'false';
    const notes = cols[9 + offset] || '';

    if (!subjectName) {
      errors.push(`第 ${idx + 1} 列缺少預算項目名稱`);
      return;
    }
    if (approvedAmount <= 0) {
      errors.push(`第 ${idx + 1} 列「${subjectName}」核定預算金額需大於 0`);
      return;
    }

    rows.push({
      fiscalYear,
      budgetCode,
      subjectName,
      accountType,
      budgetSource,
      approvedAmount,
      lastYearApproved,
      lastYearExecuted,
      isRecurring,
      notes
    });
  });

  return { rows, errors };
}

/**
 * 產生標準預算 CSV 匯入範本內容（含 UTF-8 BOM，Excel 開啟不亂碼）
 */
export function generateBudgetCsvTemplate(fiscalYear: number = 115): string {
  const headers = [
    '會計年度',
    '預算科目代碼',
    '預算項目名稱',
    '門別(經常門/資本門)',
    '用途別科目',
    '本年度核定預算(NTD)',
    '去年度核定預算(NTD)',
    '去年度實支金額(NTD)',
    '是否經常性(是/否)',
    '備註說明'
  ];

  const sampleRows = [
    [
      fiscalYear,
      `${fiscalYear}-TELE-07`,
      '119異地備援中心通信線路暨微波設備維運費',
      '經常門',
      '業務費 - 通訊及網路維護費',
      980000,
      950000,
      932000,
      '是',
      '每半年查驗付款一次'
    ],
    [
      fiscalYear,
      `${fiscalYear}-TELE-08`,
      '救災救護指揮中心無線電調度台主機升級採購',
      '資本門',
      '設備及投資 - 通訊機械設備費',
      1850000,
      0,
      0,
      '否',
      '115年新增資本門採購計畫'
    ]
  ];

  return '\uFEFF' + [headers.join(','), ...sampleRows.map(r => r.join(','))].join('\n');
}

/**
 * 將目前年度預算執行彙算表匯出為 CSV 報表（含去年度對照、動支率與核銷使用率）
 */
export function exportBudgetsToCsv(summaries: BudgetAllocationSummary[], fiscalYear: number): string {
  const headers = [
    '會計年度',
    '預算科目代碼',
    '預算項目名稱',
    '門別',
    '用途別科目',
    '本年度核定預算',
    '追加減/流用調整',
    '可用預算總額',
    '去年度核定額',
    '去年度實支額',
    '採購動支佔用額',
    '發包標餘款',
    '已實支核銷金額',
    '尚可新動支餘額',
    '發包動支率(%)',
    '預算實支使用率(%)',
    '關聯採購案數',
    '備註'
  ];

  const rows = summaries.map(s => [
    s.budget.fiscalYear,
    `"${s.budget.budgetCode}"`,
    `"${s.budget.subjectName.replace(/"/g, '""')}"`,
    `"${s.budget.accountType}"`,
    `"${s.budget.budgetSource}"`,
    s.budget.approvedAmount,
    s.budget.adjustedAmount,
    s.totalBudget,
    s.budget.lastYearApproved || 0,
    s.budget.lastYearExecuted || 0,
    s.committedAmount,
    s.contractSavings,
    s.reimbursedAmount,
    s.remainingAvailable,
    `${s.commitRate}%`,
    `${s.executionRate}%`,
    s.linkedCases.length,
    `"${(s.budget.notes || '').replace(/"/g, '""')}"`
  ]);

  return '\uFEFF' + [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
}

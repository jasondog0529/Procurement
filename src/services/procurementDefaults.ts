/**
 * @file src/services/procurementDefaults.ts
 * @description 政府採購生命週期核心引擎與預設法規常數。
 * 包含：
 * - 五大採購階段定義（STAGES）與 22 個標準法定檢核節點（STANDARD_NODES_CONFIG）
 * - 《政府採購法》12 大核心法規與期限速查（STATUTORY_RULES_REFERENCE）
 * - 節點狀態自動計算（computeNodeStatus）、案件進度與下一截止日重算（recalculateCase）
 * - 舊版 15 節點案件自動升級相容轉換器（migrateCaseToLatestNodes）
 * - 臺北市政府消防局 救災救護指揮中心 電信股 預設採購案件與履約分期範例資料
 */
import {
  FollowOnMilestone,
  ProcurementCase,
  StageDefinition,
  StageId,
  TimelineNode,
  StatutoryRuleGuide
} from '../types/procurement';

/** 採購生命週期五大標準階段設定 */
export const STAGES: StageDefinition[] = [
  {
    id: 'stage_1_prep',
    code: '1',
    name: '1. 準備/需求階段',
    description: '需求簽辦、評選委員會簽核、公開閱覽與底價核定',
    color: 'emerald',
    badgeBg: 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300',
    badgeText: 'text-emerald-700 dark:text-emerald-300',
    nodeIds: ['1-1', '1-2', '1-3', '1-4']
  },
  {
    id: 'stage_2_tender',
    code: '2',
    name: '2. 招標階段',
    description: '招標公告、領標釋疑更正、開標審查、工作小組初審與評選',
    color: 'blue',
    badgeBg: 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300',
    badgeText: 'text-blue-700 dark:text-blue-300',
    nodeIds: ['2-1', '2-2', '2-3', '2-4', '2-5']
  },
  {
    id: 'stage_3_award',
    code: '3',
    name: '3. 決標階段',
    description: '議價比減價、書面通知與異議期控管、決標公告及契約簽訂',
    color: 'purple',
    badgeBg: 'bg-purple-50 dark:bg-purple-950/40 border-purple-200 dark:border-purple-800 text-purple-700 dark:text-purple-300',
    badgeText: 'text-purple-700 dark:text-purple-300',
    nodeIds: ['3-1', '3-2', '3-3', '3-4']
  },
  {
    id: 'stage_4_execution',
    code: '4',
    name: '4. 履約管理',
    description: '工作計畫備查、期中估驗付款、契約變更展延與履約期限管控',
    color: 'amber',
    badgeBg: 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300',
    badgeText: 'text-amber-700 dark:text-amber-300',
    nodeIds: ['4-1', '4-2', '4-3', '4-4']
  },
  {
    id: 'stage_5_acceptance',
    code: '5',
    name: '5. 驗收結案',
    description: '竣工報驗、初驗、缺失複驗、正式驗收與結算請款保固',
    color: 'rose',
    badgeBg: 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300',
    badgeText: 'text-rose-700 dark:text-rose-300',
    nodeIds: ['5-1', '5-2', '5-3', '5-4', '5-5']
  }
];

export const STANDARD_NODES_CONFIG = [
  // ================= 階段 1：準備/需求階段 =================
  {
    code: '1-1',
    name: '需求簽辦與預算確認',
    stageId: 'stage_1_prep' as const,
    stageName: '1. 準備/需求階段',
    description: '規格訂定、廠商市場詢價訪價、經費來源核定與採購計畫簽陳',
    legalReference: '政府採購法第18條至第23條、第26條、預算法相關規定',
    isRequired: true,
    driveSubfolderName: '01_需求簽核',
    defaultDaysOffset: 0,
    alertDaysAhead: 5,
  },
  {
    code: '1-2',
    name: '評選委員會暨工作小組簽核',
    stageId: 'stage_1_prep' as const,
    stageName: '1. 準備/需求階段',
    description: '有評選／評審案件應先上簽核定成立採購評選委員會（委員5~17人，外聘學者專家不得少於1/3）及工作小組名單，並於開標前密件發聘',
    legalReference: '政府採購法第94條、採購評選委員會組織準則第3條、第4條',
    isRequired: false,
    driveSubfolderName: '01_需求簽核',
    defaultDaysOffset: 3,
    alertDaysAhead: 5,
  },
  {
    code: '1-3',
    name: '招標文件公開閱覽',
    stageId: 'stage_1_prep' as const,
    stageName: '1. 準備/需求階段',
    description: '巨額或特殊重要工程/財物/勞務採購，於正式招標公告前辦理公開閱覽至少5個辦公日，並彙整處理閱覽意見',
    legalReference: '政府採購法第34條第1項、公共工程招標文件公開閱覽制度實施要點',
    isRequired: false,
    driveSubfolderName: '01_需求簽核',
    defaultDaysOffset: 6,
    alertDaysAhead: 3,
  },
  {
    code: '1-4',
    name: '底價簽核',
    stageId: 'stage_1_prep' as const,
    stageName: '1. 準備/需求階段',
    description: '開標前密陳機關首長或其授權人員核定底價（不訂底價之最有利標可略過）',
    legalReference: '政府採購法第46條、施行細則第52條至第54條',
    isRequired: true,
    driveSubfolderName: '01_需求簽核',
    defaultDaysOffset: 10,
    alertDaysAhead: 3,
  },

  // ================= 階段 2：招標階段 =================
  {
    code: '2-1',
    name: '招標文件陳核及上網公告',
    stageId: 'stage_2_tender' as const,
    stageName: '2. 招標階段',
    description: '簽准招標文件（投標須知、契約草案、評選須知）並刊登政府電子採購網公告，控管法定等標期',
    legalReference: '政府採購法第27條、第28條、招標期限標準第2條至第9條',
    isRequired: true,
    driveSubfolderName: '02_招標公告',
    defaultDaysOffset: 14,
    alertDaysAhead: 5,
  },
  {
    code: '2-2',
    name: '廠商請求釋疑與文件補充/更正',
    stageId: 'stage_2_tender' as const,
    stageName: '2. 招標階段',
    description: '受理廠商於等標期1/4前提出之書面釋疑，並於截止投標前1日書面答復；若變更或補充招標文件應視需要延長等標期',
    legalReference: '政府採購法第41條、施行細則第43條、招標期限標準第7條',
    isRequired: false,
    driveSubfolderName: '02_招標公告',
    defaultDaysOffset: 22,
    alertDaysAhead: 3,
  },
  {
    code: '2-3',
    name: '廠商投標截止與開標審查',
    stageId: 'stage_2_tender' as const,
    stageName: '2. 招標階段',
    description: '截止收件、會同主計/政風監辦人員開標，審查資格標與規格標文件（及押標金），製作開標紀錄',
    legalReference: '政府採購法第45條、第48條、第50條、施行細則第51條',
    isRequired: true,
    driveSubfolderName: '02_招標公告',
    defaultDaysOffset: 28,
    alertDaysAhead: 3,
  },
  {
    code: '2-4',
    name: '工作小組初審意見與會辦',
    stageId: 'stage_2_tender' as const,
    stageName: '2. 招標階段',
    description: '召開評選會議前，由工作小組就受評廠商服務建議書擬具初審意見，連同廠商資料於會議前送達評選委員參閱',
    legalReference: '採購評選委員會審議規則第3條、第3條之1',
    isRequired: false,
    driveSubfolderName: '03_評選決標',
    defaultDaysOffset: 32,
    alertDaysAhead: 3,
  },
  {
    code: '2-5',
    name: '評選／評審會議',
    stageId: 'stage_2_tender' as const,
    stageName: '2. 招標階段',
    description: '召開評選/評審會議（出席委員須達1/2且外聘專家學者不得少於2人）、廠商簡報詢答、評定序位或分數並製作評選紀錄',
    legalReference: '政府採購法第52條第1項第3款、第56條、評選委員會審議規則第9條',
    isRequired: false,
    driveSubfolderName: '03_評選決標',
    defaultDaysOffset: 36,
    alertDaysAhead: 5,
  },

  // ================= 階段 3：決標階段 =================
  {
    code: '3-1',
    name: '議價／比減價與決標記錄',
    stageId: 'stage_3_award' as const,
    stageName: '3. 決標階段',
    description: '辦理價格標開標、優先減價/比減價或最有利標議價程序，核對底價並製作決標紀錄，通知得標廠商繳交履約保證金',
    legalReference: '政府採購法第52條、第53條、第54條、施行細則第68條',
    isRequired: true,
    driveSubfolderName: '03_評選決標',
    defaultDaysOffset: 41,
    alertDaysAhead: 3,
  },
  {
    code: '3-2',
    name: '書面通知各投標廠商及異議控管',
    stageId: 'stage_3_award' as const,
    stageName: '3. 決標階段',
    description: '將決標結果以書面通知各投標廠商（含未得標理由及最有利標評選結果），控管廠商接獲通知次日起10日內異議期限',
    legalReference: '政府採購法第61條、第75條第1項第3款、施行細則第84條',
    isRequired: true,
    driveSubfolderName: '03_評選決標',
    defaultDaysOffset: 44,
    alertDaysAhead: 3,
  },
  {
    code: '3-3',
    name: '刊登決標公告',
    stageId: 'stage_3_award' as const,
    stageName: '3. 決標階段',
    description: '決標日起 30 日內於政府電子採購網刊登決標公告（逾公告金額案件法定強制時限，未達公告金額亦建議傳輸彙送）',
    legalReference: '政府採購法第61條、第62條、施行細則第84條第3項',
    isRequired: true,
    driveSubfolderName: '03_評選決標',
    defaultDaysOffset: 50,
    alertDaysAhead: 7,
  },
  {
    code: '3-4',
    name: '履約保證金收訖與契約簽訂',
    stageId: 'stage_3_award' as const,
    stageName: '3. 決標階段',
    description: '確認廠商繳清履約保證金（及退還押標金），於決標日起約定期間（通常10~15日內）完成正式契約書裝訂用印',
    legalReference: '政府採購法施行細則第68條、押標金保證金暨其他擔保作業辦法',
    isRequired: true,
    driveSubfolderName: '04_契約履約',
    defaultDaysOffset: 54,
    alertDaysAhead: 5,
  },

  // ================= 階段 4：履約管理 =================
  {
    code: '4-1',
    name: '開工／啟動會議暨工作計畫備查',
    stageId: 'stage_4_execution' as const,
    stageName: '4. 履約管理',
    description: '廠商提送整體工作計畫書、專案人力名冊、施工日誌或保險單據送機關審核備查，並確認起算履約日期',
    legalReference: '政府採購法第70條、契約履約管理條款',
    isRequired: false,
    driveSubfolderName: '04_契約履約',
    defaultDaysOffset: 65,
    alertDaysAhead: 7,
  },
  {
    code: '4-2',
    name: '期中里程碑檢核與估驗付款',
    stageId: 'stage_4_execution' as const,
    stageName: '4. 履約管理',
    description: '交付期中報告、分批交貨查驗或估驗計價審核；機關受理廠商請款單據後原則應於15日內完成審核與付款',
    legalReference: '政府採購法第70條、第73條之1（付款期限15日內）',
    isRequired: false,
    driveSubfolderName: '04_契約履約',
    defaultDaysOffset: 120,
    alertDaysAhead: 14,
  },
  {
    code: '4-3',
    name: '契約變更或工期展延簽核（若有）',
    stageId: 'stage_4_execution' as const,
    stageName: '4. 履約管理',
    description: '履約期間如有規格變更、數量加減帳或不可抗力/機關因素需展延工期，應於履約期限屆滿前完成變更議價與簽核',
    legalReference: '政府採購法第22條第1項第6/7款、採購契約變更或加減價核准監辦備查規定',
    isRequired: false,
    driveSubfolderName: '04_契約履約',
    defaultDaysOffset: 155,
    alertDaysAhead: 7,
  },
  {
    code: '4-4',
    name: '履約期限截止',
    stageId: 'stage_4_execution' as const,
    stageName: '4. 履約管理',
    description: '契約約定全部履約標的交付或竣工截止日；逾期未完成者將依契約每日按契約價金總額計罰逾期違約金（上限20%）',
    legalReference: '政府採購法第70條、採購契約要項第45條至第48條',
    isRequired: true,
    driveSubfolderName: '04_契約履約',
    defaultDaysOffset: 180,
    alertDaysAhead: 14,
  },

  // ================= 階段 5：驗收結案 =================
  {
    code: '5-1',
    name: '廠商竣工報驗查驗與派驗簽核',
    stageId: 'stage_5_acceptance' as const,
    stageName: '5. 驗收結案',
    description: '收到廠商書面報請竣工/履約完成，承辦單位於7日內會同廠商核對履約項目數量並簽准指派主驗人及通知主計/政風監驗',
    legalReference: '政府採購法施行細則第92條第1項',
    isRequired: true,
    driveSubfolderName: '05_驗收結案',
    defaultDaysOffset: 185,
    alertDaysAhead: 3,
  },
  {
    code: '5-2',
    name: '初驗（若有）',
    stageId: 'stage_5_acceptance' as const,
    stageName: '5. 驗收結案',
    description: '有初驗程序者，應於收受全部資料日起 30 日內辦理初驗並作成初驗紀錄（純勞務或小額常簽准略過初驗直接正驗）',
    legalReference: '政府採購法施行細則第92條第2項',
    isRequired: false,
    driveSubfolderName: '05_驗收結案',
    defaultDaysOffset: 200,
    alertDaysAhead: 7,
  },
  {
    code: '5-3',
    name: '缺失改善與複驗追蹤（若有）',
    stageId: 'stage_5_acceptance' as const,
    stageName: '5. 驗收結案',
    description: '若初驗或驗收發現與契約不符，通知廠商限期改善、拆除重作或減價收受，並於廠商報請複驗後追蹤改善結果',
    legalReference: '政府採購法第72條、施行細則第97條、第98條',
    isRequired: false,
    driveSubfolderName: '05_驗收結案',
    defaultDaysOffset: 208,
    alertDaysAhead: 5,
  },
  {
    code: '5-4',
    name: '正式驗收（含主計/政風監驗）',
    stageId: 'stage_5_acceptance' as const,
    stageName: '5. 驗收結案',
    description: '有初驗者於初驗合格後 20 日內辦理；無初驗者於收件日起 30 日內辦理正式驗收，主驗/會驗/監驗人員簽認驗收紀錄',
    legalReference: '政府採購法第71條至第73條、施行細則第92條第2項、第93條',
    isRequired: true,
    driveSubfolderName: '05_驗收結案',
    defaultDaysOffset: 215,
    alertDaysAhead: 7,
  },
  {
    code: '5-5',
    name: '結算驗收證明書、請款核銷與保固',
    stageId: 'stage_5_acceptance' as const,
    stageName: '5. 驗收結案',
    description: '驗收完畢後 15 日內填具結算驗收證明書；收到廠商請款憑證後 15 日內撥付尾款、無息退還履約保證金（或轉保固保證金）',
    legalReference: '政府採購法第73條、第73條之1、施行細則第101條',
    isRequired: true,
    driveSubfolderName: '05_驗收結案',
    defaultDaysOffset: 225,
    alertDaysAhead: 5,
  }
];

// Alias for backward compatibility
export const STANDARD_15_NODES_CONFIG = STANDARD_NODES_CONFIG;

export const STATUTORY_RULES_REFERENCE: StatutoryRuleGuide[] = [
  {
    id: 'threshold-levels',
    title: '政府採購金額級距界定與監辦門檻',
    category: '級距劃分',
    lawCitation: '政府採購法第12條、第13條、第49條及未達公告金額招標辦法',
    ruleExplanation: '小額採購：15 萬元以下；未達公告金額：逾 15 萬元未達 150 萬元；公告金額以上：150 萬元以上；查核金額：工程及財物 5,000 萬元、勞務 1,000 萬元；巨額採購：工程 2 億元、財物 1 億元、勞務 2,000 萬元。',
    standardDays: '依預算級距適用',
    recommendation: '未達公告金額（15萬~150萬）採公開取得3家書面報價或企劃書，首次公告未滿3家可當場簽准改採限制性招標。'
  },
  {
    id: 'public-preview',
    title: '招標文件公開閱覽法定期間',
    category: '準備與公開閱覽',
    lawCitation: '政府採購法第34條第1項、公共工程招標文件公開閱覽制度實施要點',
    ruleExplanation: '機關辦理查核金額或巨額之工程採購，應於公告招標前辦理招標文件公開閱覽，閱覽期間不得少於 5 個辦公日；民眾或廠商意見之提出期限不得少於閱覽截止日後 3 個辦公日。',
    standardDays: '至少 5 個辦公日',
    recommendation: '閱覽期間應扣除週末與國定假日（採辦公日計算），並應於彙整處理完閱覽意見後方得辦理正式上網公告。'
  },
  {
    id: 'committee-setup',
    title: '採購評選委員會成立時機與組成比例',
    category: '準備與評選',
    lawCitation: '政府採購法第94條、採購評選委員會組織準則第3條、第4條',
    ruleExplanation: '最有利標或準用/取最有利標精神案件（成立評選委員會者），原則應於招標前成立（至遲於開標前成立）。委員總額 5 至 17 人，其中外聘專家學者人數不得少於三分之一；且應於評選會議前成立工作小組擬具初審意見。',
    standardDays: '招標前簽准成立',
    recommendation: '實務上建議在「1-1 需求簽辦」後即先上簽核定委員建議名單與工作小組，避免公告後急於發聘導致時程延誤或洩密風險。'
  },
  {
    id: 'tender-period',
    title: '招標等標期與電子領投標縮短計算',
    category: '招標公告',
    lawCitation: '政府採購法第28條、招標期限標準第2條至第9條',
    ruleExplanation: '未達公告金額公開取得：至少 5 日（提供電子領標減 1 日、電子投標減 1 日，最多減至 3 日）；公告金額以上公開招標：至少 14 日（電子領投各減 1 日）；查核金額以上：至少 21 日；巨額採購：至少 28 日。',
    standardDays: '3 ~ 28 日',
    recommendation: '等標期自刊登政府採購公報「次日」起算至截標日止；截止日如遇例假日、颱風停班，順延至次一辦公日。'
  },
  {
    id: 'clarification-deadline',
    title: '廠商請求釋疑及招標文件變更時效',
    category: '招標公告',
    lawCitation: '政府採購法第41條、施行細則第43條、招標期限標準第7條',
    ruleExplanation: '廠商對招標文件內容有疑義者，應於招標文件規定之日期前（不得少於等標期之四分之一，不足1日以1日計）以書面請求釋疑；機關應於截止投標日前1日以書面答復。若變更或補充招標文件對廠商備標有重大影響，應視需要延長等標期（至少5日或重行計期）。',
    standardDays: '等標期 1/4 前提出；截標前1日答復',
    recommendation: '重大變更（如規格大幅修改、預算變動）建議重新公告或依規定延長合理等標期，避免遭廠商提出招標文件異議。'
  },
  {
    id: 'award-announcement',
    title: '決標公告刊登期限（關鍵稽核紅線）',
    category: '決標作業',
    lawCitation: '政府採購法第61條、第62條、施行細則第84條',
    ruleExplanation: '機關辦理公告金額以上採購之決標，除有特殊情形外，應於「決標日起 30 日內」，將決標結果之公告刊登於政府採購公報，並以書面通知各投標廠商（含得標與未得標廠商）。',
    standardDays: '決標日起 30 日內',
    recommendation: '決標當週即應登入政府電子採購網傳輸決標公告並發文通知各投標廠商，超過 30 日將被列入採購稽核重大缺失。'
  },
  {
    id: 'contract-signing',
    title: '契約簽訂與履約保證金繳納期限',
    category: '決標作業',
    lawCitation: '政府採購法施行細則第68條、押標金保證金暨其他擔保作業辦法',
    ruleExplanation: '得標廠商應於決標日起或接獲通知之一定期限內（通常約定 10 至 15 日內）繳納履約保證金並完成正式契約用印簽訂；未得標廠商之押標金應依規定無息發還。',
    standardDays: '決標日起 10~15 日內',
    recommendation: '未繳納履約保證金前不得簽訂契約或核發開工通知；若廠商逾期未繳保證金拒簽約，應依採購法第31條沒收押標金。'
  },
  {
    id: 'protest-appeal',
    title: '廠商異議與申訴法定救濟時效',
    category: '爭議與異議時效',
    lawCitation: '政府採購法第75條、第76條',
    ruleExplanation: '對招標文件異議：自公告或邀標之次日起等標期之 1/4（不少於 10 日）；對審標、評選或決標結果異議：自接獲通知或公告之次日起 10 日內。機關應自「收受異議之次日起 15 日內」為適當處理並書面通知；廠商對異議處理結果不服，得於收受通知次日起 15 日內向採購申訴審議委員會申訴。',
    standardDays: '異議 10 日 / 機關處理 15 日 / 申訴 15 日',
    recommendation: '收受廠商書面異議後務必於 15 日法定期限內函復；對未得標廠商之決標通知書亦應儘早寄發，以確定 10 日異議起算點。'
  },
  {
    id: 'suspension-101',
    title: '不良廠商停權通知（第101條）異議時效',
    category: '爭議與異議時效',
    lawCitation: '政府採購法第101條、第102條',
    ruleExplanation: '廠商有採購法第101條第1項各款情事（如借牌圍標、無正當理由不履約、查驗或驗收不合格情節重大），機關通知廠商將刊登政府採購公報前應給予陳述意見機會；廠商對通知不服，得於「接獲通知之次日起 20 日內」提出書面異議，機關應於收受異議次日起 15 日內處理。',
    standardDays: '廠商異議 20 日 / 機關處理 15 日',
    recommendation: '若廠商逾期未提異議或申訴，機關應即依採購法第102條第3項將該廠商名稱及相關情形刊登政府採購公報。'
  },
  {
    id: 'inspection-pre',
    title: '初驗與竣工查驗法定辦理期限',
    category: '驗收作業',
    lawCitation: '政府採購法施行細則第92條第1項、第2項',
    ruleExplanation: '廠商報請竣工後，機關應於收到通知之日起「7 日內」會同核對竣工項目及數量；有初驗程序者，應於收受全部竣工圖表及資料之日起「30 日內」辦理初驗並作成初驗紀錄。',
    standardDays: '竣工核對 7 日 / 初驗 30 日內',
    recommendation: '純勞務採購或小額財物無須初驗者，經簽奉核准可直接辦理正式驗收（收件日起 30 日內）。'
  },
  {
    id: 'inspection-final',
    title: '正式驗收與減價收受規定',
    category: '驗收作業',
    lawCitation: '政府採購法第72條、施行細則第92條、第93條、第97條',
    ruleExplanation: '有初驗者，應於初驗合格後「20 日內」辦理正式驗收；無初驗者，應於收受全部資料日起「30 日內」辦理驗收。驗收不合格限期改善逾期未改者計罰違約金；不妨礙安全及使用需求者，經簽奉核准得採「減價收受」。',
    standardDays: '初驗合格後 20 日 / 無初驗 30 日內',
    recommendation: '派員通知需預留主計與政風監辦人員排程時間；正式驗收紀錄需由主驗人、會驗人、監驗人及廠商共同簽認。'
  },
  {
    id: 'settlement-payment',
    title: '結算驗收證明書與公款付款法定時效',
    category: '驗收與付款',
    lawCitation: '政府採購法第73條之1、施行細則第101條、公款支付時限規定',
    ruleExplanation: '主驗人應於驗收完畢後「15 日內」填具結算驗收證明書。依採購法第73條之1，機關受理廠商請款之審核及付款期限，契約未另定較短期限者，應於「15 日內」完成審核並撥付款項（公款支付時限規定一般案件審核不逾 5 工作日）。',
    standardDays: '結算證明書 15 日 / 付款審核 15 日內',
    recommendation: '驗收合格後儘速請廠商開立統一發票及保固切結書，避免因行政內部核銷延宕違反採購法第73條之1延遲付款規定。'
  }
];

// Helper to parse YYYY-MM-DD safely in local timezone (avoiding JS UTC midnight shift)
export function parseLocalDate(dateStr: string): Date {
  const m = dateStr.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) {
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  const d = new Date(dateStr);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

// Helper to format Date to YYYY-MM-DD in local timezone
export function formatDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// Format a Google Drive ISO modifiedTime timestamp to local YYYY-MM-DD
export function formatDriveModifiedDate(modifiedTime?: string): string {
  if (!modifiedTime) return formatDate(new Date());
  const d = new Date(modifiedTime);
  if (Number.isNaN(d.getTime())) return formatDate(new Date());
  return formatDate(d);
}

// Add days to date string
export function addDays(dateStr: string, days: number): string {
  const d = parseLocalDate(dateStr);
  d.setDate(d.getDate() + days);
  return formatDate(d);
}

// Calculate diff in days between today and target date
export function getDaysDiff(targetDateStr: string): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = parseLocalDate(targetDateStr);
  target.setHours(0, 0, 0, 0);
  const diffTime = target.getTime() - today.getTime();
  return Math.round(diffTime / (1000 * 60 * 60 * 24));
}

// Compute individual node status
export function computeNodeStatus(node: Partial<TimelineNode>): TimelineNode['status'] {
  if (node.isEnabled === false) {
    return 'skipped';
  }
  if (node.actualDate && node.actualDate.trim() !== '') {
    return 'completed';
  }
  if (!node.targetDate) {
    return 'in_progress';
  }
  const diff = getDaysDiff(node.targetDate);
  if (diff < 0) {
    return 'overdue';
  }
  if (diff <= (node.alertDaysAhead ?? 7)) {
    return 'upcoming';
  }
  return 'in_progress';
}

const STAGE_ORDER: Record<StageId, number> = {
  stage_1_prep: 1,
  stage_2_tender: 2,
  stage_3_award: 3,
  stage_4_execution: 4,
  stage_5_acceptance: 5
};

/**
 * 由採購案號解析歸屬民國會計年度（支援如 "116-08-01"、"115-A01"、"2026-01" 自動轉民國年）
 */
export function extractFiscalYearFromCaseNumber(
  caseNumber?: string,
  fallbackYear = 116
): number {
  const raw = (caseNumber || '').trim().replace(/[－—–]/g, '-');
  const rocMatch = raw.match(/^(1\d{2}|\d{2})(?=[\s\-_/]|$)/);
  if (rocMatch) {
    const parsed = Number(rocMatch[1]);
    if (parsed >= 90 && parsed <= 250) return parsed;
  }
  const adMatch = raw.match(/^(20\d{2})(?=[\s\-_/]|$)/);
  if (adMatch) {
    const roc = Number(adMatch[1]) - 1911;
    if (roc >= 90 && roc <= 250) return roc;
  }
  return fallbackYear;
}

/**
 * 產生驗收後「後續擴充（採購法第22條第1項第7款）」6 階段預設里程碑
 */
export function generateDefaultFollowOnMilestones(
  baseStartDate?: string,
  endDate?: string
): FollowOnMilestone[] {
  const start = baseStartDate && baseStartDate.trim() ? baseStartDate.trim() : formatDate(new Date());
  let execMidDate = addDays(start, 60);
  let acceptDate = addDays(start, 90);
  let payDate = addDays(start, 100);

  if (endDate && endDate.trim()) {
    const startMs = parseLocalDate(start).getTime();
    const endMs = parseLocalDate(endDate.trim()).getTime();
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      const spanDays = Math.max(21, Math.round((endMs - startMs) / 86400000));
      execMidDate = addDays(start, Math.max(20, Math.round(spanDays * 0.65)));
      acceptDate = endDate.trim();
      payDate = addDays(acceptDate, 10);
    }
  }

  return [
    {
      id: 'fe-1',
      code: 'FE-1',
      name: '簽核後續擴充需求',
      targetDate: start,
      notes: '依原契約保留後續擴充條款檢討需求與預算簽准'
    },
    {
      id: 'fe-2',
      code: 'FE-2',
      name: '依採購法第22條第1項第7款議價決標',
      targetDate: addDays(start, 10),
      notes: '沿用原契約條件或單價辦理限制性招標議價決標'
    },
    {
      id: 'fe-3',
      code: 'FE-3',
      name: '訂立補充契約/變更協議',
      targetDate: addDays(start, 17),
      notes: '簽訂後續擴充補充契約並調整履約保證金'
    },
    {
      id: 'fe-4',
      code: 'FE-4',
      name: '後續擴充履約執行',
      targetDate: execMidDate,
      notes: '追蹤擴充標的交付、增設或維運工期進度'
    },
    {
      id: 'fe-5',
      code: 'FE-5',
      name: '後續擴充驗收結算',
      targetDate: acceptDate,
      notes: '辦理擴充部分正式驗收並填具結算驗收證明書'
    },
    {
      id: 'fe-6',
      code: 'FE-6',
      name: '擴充款項核銷撥付',
      targetDate: payDate,
      notes: '收據/發票送審並於採購法第73條之1 15日內撥付'
    }
  ];
}

/**
 * 判斷案件是否為「上年度／前期未履約完成採購案件」，可供跨年度代入與接續追蹤
 */
export function isCaseUncompletedForCarryover(
  caseItem: ProcurementCase,
  targetFiscalYear?: number
): boolean {
  const caseYear =
    caseItem.fiscalYear || extractFiscalYearFromCaseNumber(caseItem.caseNumber, 115);

  if (typeof targetFiscalYear === 'number' && caseYear >= targetFiscalYear) {
    return false;
  }

  const notInFinalStage = caseItem.currentStageId !== 'stage_5_acceptance';
  const progressIncomplete = (caseItem.progressPercentage ?? 0) < 100;
  const hasUnpaidInstallment = (caseItem.installments || []).some(
    (inst) => inst.status !== 'paid'
  );
  const hasActiveExpansion = Boolean(
    caseItem.followOnExpansion?.enabled &&
      !['completed', 'waived'].includes(caseItem.followOnExpansion.status)
  );

  return notInFinalStage || progressIncomplete || hasUnpaidInstallment || hasActiveExpansion;
}

// Recalculate whole case metadata based on active nodes.
// Preserves `currentStageId` unless `options.syncStageFromNodes` is explicitly true!
export function recalculateCase(
  caseItem: ProcurementCase,
  options?: { syncStageFromNodes?: boolean; preserveUpdatedAt?: boolean }
): ProcurementCase {
  const nodes = caseItem.nodes.map(node => ({
    ...node,
    status: computeNodeStatus(node)
  }));

  const enabledNodes = nodes.filter(n => n.isEnabled);
  const completedNodes = enabledNodes.filter(n => n.status === 'completed');
  
  const progressPercentage = enabledNodes.length > 0 
    ? Math.round((completedNodes.length / enabledNodes.length) * 100) 
    : 0;

  // Determine next incomplete enabled node
  const pendingNodes = enabledNodes
    .filter(n => n.status !== 'completed')
    .sort((a, b) => parseLocalDate(a.targetDate).getTime() - parseLocalDate(b.targetDate).getTime());

  let nextDeadlineNode = '全部節點已完成';
  let nextDeadlineDate: string | undefined = undefined;
  let daysRemaining: number | undefined = undefined;

  let currentStageId = caseItem.currentStageId || 'stage_1_prep';
  let currentStageName = caseItem.currentStageName || STAGES.find(s => s.id === currentStageId)?.name || '1. 準備/需求階段';

  if (options?.syncStageFromNodes) {
    if (pendingNodes.length > 0) {
      currentStageId = pendingNodes[0].stageId;
      currentStageName = pendingNodes[0].stageName;
    } else if (enabledNodes.length > 0) {
      currentStageId = 'stage_5_acceptance';
      currentStageName = '5. 驗收結案';
    }
  }

  // Pick next deadline node prioritizing current or future stage pending nodes, fallback to any pending node
  const currentStageOrder = STAGE_ORDER[currentStageId] || 1;
  const currentOrFuturePending = pendingNodes.filter(n => (STAGE_ORDER[n.stageId] || 1) >= currentStageOrder);
  const focusNode = currentOrFuturePending[0] || pendingNodes[0];

  if (focusNode) {
    nextDeadlineNode = `${focusNode.code} ${focusNode.name}`;
    nextDeadlineDate = focusNode.targetDate;
    daysRemaining = getDaysDiff(focusNode.targetDate);
  } else if (
    caseItem.followOnExpansion?.enabled &&
    (caseItem.followOnExpansion.status === 'planned' ||
      caseItem.followOnExpansion.status === 'in_progress')
  ) {
    const pendingFollowOn = [...(caseItem.followOnExpansion.milestones || [])]
      .filter(m => !m.actualDate || m.actualDate.trim() === '')
      .sort((a, b) => parseLocalDate(a.targetDate).getTime() - parseLocalDate(b.targetDate).getTime());
    if (pendingFollowOn.length > 0) {
      const m = pendingFollowOn[0];
      nextDeadlineNode = `[後續擴充] ${m.code} ${m.name}`;
      nextDeadlineDate = m.targetDate;
      daysRemaining = getDaysDiff(m.targetDate);
    } else {
      nextDeadlineNode = '後續擴充排程已全部完成';
    }
  } else if (enabledNodes.length > 0) {
    nextDeadlineNode = '已全數驗收結案';
  }

  const normalizedFiscalYear =
    caseItem.fiscalYear || extractFiscalYearFromCaseNumber(caseItem.caseNumber, 116);
  const hasFollowOnExpansion =
    typeof caseItem.hasFollowOnExpansion === 'boolean'
      ? caseItem.hasFollowOnExpansion
      : Boolean(caseItem.followOnExpansion?.enabled);

  return {
    ...caseItem,
    fiscalYear: normalizedFiscalYear,
    hasFollowOnExpansion,
    nodes,
    progressPercentage,
    nextDeadlineNode,
    nextDeadlineDate,
    daysRemaining,
    currentStageId,
    currentStageName,
    updatedAt:
      options?.preserveUpdatedAt &&
      typeof caseItem.updatedAt === 'string' &&
      caseItem.updatedAt.trim() !== ''
        ? caseItem.updatedAt
        : new Date().toISOString()
  };
}

// Generate full 22 nodes based on a start base date
export function generateDefaultNodes(baseStartDate?: string): TimelineNode[] {
  const start = baseStartDate ? parseLocalDate(baseStartDate) : new Date();
  
  return STANDARD_NODES_CONFIG.map(config => {
    const target = new Date(start);
    target.setDate(target.getDate() + config.defaultDaysOffset);
    const targetDate = formatDate(target);

    const nodePartial: Partial<TimelineNode> = {
      code: config.code,
      name: config.name,
      stageId: config.stageId,
      stageName: config.stageName,
      description: config.description,
      legalReference: config.legalReference,
      isRequired: config.isRequired,
      isEnabled: true, // Default enabled; user can toggle
      targetDate,
      actualDate: undefined,
      alertDaysAhead: config.alertDaysAhead,
      driveSubfolderName: config.driveSubfolderName,
    };

    return {
      ...nodePartial,
      status: computeNodeStatus(nodePartial)
    } as TimelineNode;
  });
}

// Alias for compatibility
export const generateDefault15Nodes = generateDefaultNodes;

/**
 * Seamlessly migrates older 15-node cached cases to the expanded 22-node workflow,
 * preserving user's existing targetDates, actualDates, and enable/skip toggles.
 */
export function migrateCaseToLatestNodes(
  caseItem: ProcurementCase,
  options?: { preserveUpdatedAt?: boolean }
): ProcurementCase {
  // 補齊預設歸屬預算科目（針對系統範例案件）與預設年度
  const defaultBudgetMap: Record<string, string> = {
    'case-116-08-01': 'budget-116-08-2000-2069-01',
    'case-116-08-02': 'budget-116-08-2000-2009-02',
    'case-116-08-03': 'budget-116-08-2000-2009-03',
    'case-115-a01': 'budget-115-tele-01',
    'case-115-a02': 'budget-115-tele-02',
    'case-115-a03': 'budget-115-tele-03',
    'case-115-a04': 'budget-115-tele-05',
    'case-115-a05': 'budget-115-tele-04'
  };

  // Already on the 22-node schema (contains 1-4, 2-5, 4-4, 5-5)
  if (caseItem.nodes && caseItem.nodes.some(n => n.code === '5-5')) {
    return recalculateCase(
      {
        ...caseItem,
        fiscalYear: caseItem.fiscalYear || extractFiscalYearFromCaseNumber(caseItem.caseNumber, 115),
        budgetItemId: caseItem.budgetItemId || defaultBudgetMap[caseItem.id]
      },
      { preserveUpdatedAt: options?.preserveUpdatedAt }
    );
  }

  // Mapping from old 15-node codes to new 22-node codes
  const oldToNewCodeMap: Record<string, string> = {
    '1-1': '1-1',
    '1-2': '1-4', // 底價簽核
    '2-1': '2-1',
    '2-2': '2-3', // 開標
    '2-3': '2-5', // 評選會議
    '3-1': '3-1',
    '3-2': '3-3', // 決標公告
    '3-3': '3-4', // 契約簽訂
    '4-1': '4-1',
    '4-2': '4-2',
    '4-3': '4-4', // 履約期限截止
    '5-1': '5-1',
    '5-2': '5-2', // 初驗
    '5-3': '5-4', // 正式驗收
    '5-4': '5-5'  // 結算驗收證明書與請款
  };

  const baseNodes = generateDefaultNodes(caseItem.createdAt);
  const oldByNewCode = new Map<string, TimelineNode>();

  (caseItem.nodes || []).forEach(oldNode => {
    const mappedCode = oldToNewCodeMap[oldNode.code];
    if (mappedCode) {
      oldByNewCode.set(mappedCode, oldNode);
    }
  });

  const isSelectionMethod = caseItem.tenderMethod.includes('評選') || caseItem.awardMethod.includes('最有利標');

  const upgradedNodes = baseNodes.map(newNode => {
    const oldMatch = oldByNewCode.get(newNode.code);
    if (oldMatch) {
      return {
        ...newNode,
        isEnabled: oldMatch.isEnabled,
        targetDate: oldMatch.targetDate,
        actualDate: oldMatch.actualDate,
        alertDaysAhead: oldMatch.alertDaysAhead,
        notes: oldMatch.notes,
        driveUrl: oldMatch.driveUrl,
        calendarEventId: oldMatch.calendarEventId
      };
    }

    // For newly added intermediate nodes, auto-configure smartly based on case type & stage progress
    let isEnabled = newNode.isEnabled;
    let actualDate = undefined;

    if (newNode.code === '1-2' || newNode.code === '2-4') {
      isEnabled = isSelectionMethod;
    }
    if (newNode.code === '1-3' || newNode.code === '4-3' || newNode.code === '5-3') {
      // Optional special workflows default to false unless budget >= 50M or user enables them
      isEnabled = newNode.code === '1-3' ? caseItem.budgetAmount >= 50000000 : false;
    }

    // If later nodes in the same stage are already completed, mark newly added required intermediate nodes completed if appropriate
    const stageOrder = STAGE_ORDER[newNode.stageId];
    const currentOrder = STAGE_ORDER[caseItem.currentStageId] || 1;
    if (isEnabled && stageOrder < currentOrder) {
      actualDate = newNode.targetDate;
    }

    return {
      ...newNode,
      isEnabled,
      actualDate
    };
  });

  return recalculateCase(
    {
      ...caseItem,
      fiscalYear: caseItem.fiscalYear || extractFiscalYearFromCaseNumber(caseItem.caseNumber, 115),
      budgetItemId: caseItem.budgetItemId || defaultBudgetMap[caseItem.id],
      nodes: upgradedNodes
    },
    { preserveUpdatedAt: options?.preserveUpdatedAt }
  );
}

// Helper to mark nodes by code inside sample generators
function setNode(
  nodes: TimelineNode[],
  code: string,
  patch: Partial<TimelineNode>
) {
  const idx = nodes.findIndex(n => n.code === code);
  if (idx !== -1) {
    nodes[idx] = { ...nodes[idx], ...patch };
  }
}

// 建立臺北市政府消防局救災救護指揮中心電信股之寫實範例採購案件（含預算串接與分期核銷排程）
export function getInitialProcurementCases(): ProcurementCase[] {
  const today = new Date();
  
  // Case 1: 115-A01 119派遣系統暨核心機房網路資安維護勞務採購案 (按季付款 4 期，已核銷2季、第3季審核中)
  const case1Start = new Date(today);
  case1Start.setDate(today.getDate() - 170);
  const nodes1 = generateDefaultNodes(formatDate(case1Start));
  setNode(nodes1, '1-1', { actualDate: formatDate(new Date(case1Start.getTime() + 2 * 86400000)) });
  setNode(nodes1, '1-2', { isEnabled: false });
  setNode(nodes1, '1-3', { isEnabled: false });
  setNode(nodes1, '1-4', { actualDate: formatDate(new Date(case1Start.getTime() + 8 * 86400000)) });
  setNode(nodes1, '2-1', { actualDate: formatDate(new Date(case1Start.getTime() + 14 * 86400000)) });
  setNode(nodes1, '2-2', { actualDate: formatDate(new Date(case1Start.getTime() + 20 * 86400000)) });
  setNode(nodes1, '2-3', { actualDate: formatDate(new Date(case1Start.getTime() + 28 * 86400000)) });
  setNode(nodes1, '2-4', { isEnabled: false });
  setNode(nodes1, '2-5', { isEnabled: false });
  setNode(nodes1, '3-1', { actualDate: formatDate(new Date(case1Start.getTime() + 39 * 86400000)) });
  setNode(nodes1, '3-2', { actualDate: formatDate(new Date(case1Start.getTime() + 42 * 86400000)) });
  setNode(nodes1, '3-3', { actualDate: formatDate(new Date(case1Start.getTime() + 49 * 86400000)) });
  setNode(nodes1, '3-4', { actualDate: formatDate(new Date(case1Start.getTime() + 54 * 86400000)) });
  setNode(nodes1, '4-1', { actualDate: formatDate(new Date(case1Start.getTime() + 66 * 86400000)) });
  setNode(nodes1, '4-2', { actualDate: formatDate(new Date(case1Start.getTime() + 122 * 86400000)) });
  setNode(nodes1, '4-3', { isEnabled: false });
  const node1_44Date = formatDate(new Date(today.getTime() + 9 * 86400000));
  setNode(nodes1, '4-4', { targetDate: node1_44Date });
  setNode(nodes1, '5-1', { targetDate: addDays(node1_44Date, 5) });
  setNode(nodes1, '5-2', { isEnabled: false });
  setNode(nodes1, '5-3', { isEnabled: false });
  setNode(nodes1, '5-4', { targetDate: addDays(node1_44Date, 25) });
  setNode(nodes1, '5-5', { targetDate: addDays(node1_44Date, 39) });

  const q3InvoiceDate = formatDate(new Date(today.getTime() - 6 * 86400000));

  const rawCase1: ProcurementCase = {
    id: 'case-115-a01',
    caseNumber: '115-A01',
    caseName: '119救災救護指揮派遣系統暨核心機房網路資安維護勞務採購案',
    category: '勞務',
    fiscalYear: 115,
    budgetItemId: 'budget-115-tele-01',
    budgetAmount: 1450000,
    awardAmount: 1380000,
    tenderMethod: '公開招標',
    awardMethod: '最低標',
    contractorName: '宏碁雲端科技股份有限公司',
    contractorContact: '陳志遠 經理 / (02) 2788-1234 #502',
    contractorEmail: 'chihyuan.chen@acer-cloud.example.com',
    contractStartDate: '2026-01-01',
    contractEndDate: '2026-12-31',
    paymentFrequency: 'quarterly',
    installments: [
      {
        id: '115-a01-q1',
        periodIndex: 1,
        periodLabel: '第 1 季查驗請款 (1-3月)',
        dueDate: '2026-04-05',
        plannedAmount: 345000,
        inspectionDate: '2026-04-08',
        invoiceReceivedDate: '2026-04-10',
        statutoryPayDeadline: '2026-04-25',
        reimbursedDate: '2026-04-21',
        reimbursedAmount: 345000,
        voucherNo: '消指電-115-0418',
        status: 'paid',
        notes: '第1季機房防火牆檢修與駐點巡檢紀錄齊備，已如期核銷撥付。'
      },
      {
        id: '115-a01-q2',
        periodIndex: 2,
        periodLabel: '第 2 季查驗請款 (4-6月)',
        dueDate: '2026-07-05',
        plannedAmount: 345000,
        inspectionDate: '2026-07-07',
        invoiceReceivedDate: '2026-07-09',
        statutoryPayDeadline: '2026-07-24',
        reimbursedDate: '2026-07-20',
        reimbursedAmount: 345000,
        voucherNo: '消指電-115-0721',
        status: 'paid',
        notes: '第2季派遣備援切換演練合格，已核銷完成。'
      },
      {
        id: '115-a01-q3',
        periodIndex: 3,
        periodLabel: '第 3 季查驗請款 (7-9月)',
        dueDate: formatDate(new Date(today.getTime() - 10 * 86400000)),
        plannedAmount: 345000,
        inspectionDate: formatDate(new Date(today.getTime() - 8 * 86400000)),
        invoiceReceivedDate: q3InvoiceDate,
        statutoryPayDeadline: addDays(q3InvoiceDate, 15),
        reimbursedAmount: 0,
        voucherNo: '消指電-115-送審中',
        status: 'reimbursing',
        notes: '請款憑證已送會計室審核中，須於15日法定期限內完成撥付。'
      },
      {
        id: '115-a01-q4',
        periodIndex: 4,
        periodLabel: '第 4 季查驗請款 (10-12月)',
        dueDate: formatDate(new Date(today.getTime() + 9 * 86400000)),
        plannedAmount: 345000,
        reimbursedAmount: 0,
        status: 'pending_review',
        notes: '待年度期末總驗收合格後併同結算核銷。'
      }
    ],
    currentStageId: 'stage_4_execution',
    currentStageName: '4. 履約管理',
    progressPercentage: 0,
    nodes: nodes1,
    createdAt: formatDate(case1Start),
    updatedAt: new Date().toISOString(),
    tags: ['電信股', '119機房維運', '按季付款'],
    memo: '電信股 119 核心機房維運合約，含 7x24 小時待命與防火牆韌體升級，採按季查驗計價核銷（節餘標餘款 70,000 元）。'
  };

  // Case 2: 115-A02 救災救護指揮中心資安端點偵測 (EDR) 採購案 (資本門，一次驗收付款)
  const case2Start = new Date(today);
  case2Start.setDate(today.getDate() - 195);
  const nodes2 = generateDefaultNodes(formatDate(case2Start));
  setNode(nodes2, '1-3', { isEnabled: false });
  setNode(nodes2, '4-3', { isEnabled: false });
  setNode(nodes2, '5-3', { isEnabled: false });
  nodes2.forEach(n => {
    if (n.isEnabled && !['5-4', '5-5'].includes(n.code)) {
      n.actualDate = n.targetDate;
    }
  });
  setNode(nodes2, '5-2', { actualDate: formatDate(new Date(today.getTime() - 3 * 86400000)) });
  const node2_54Date = formatDate(new Date(today.getTime() + 4 * 86400000));
  setNode(nodes2, '5-4', { targetDate: node2_54Date });
  setNode(nodes2, '5-5', { targetDate: addDays(node2_54Date, 12) });

  const rawCase2: ProcurementCase = {
    id: 'case-115-a02',
    caseNumber: '115-A02',
    caseName: '指揮中心資安防護與端點偵測系統 (EDR) 購置採購案',
    category: '財物',
    fiscalYear: 115,
    budgetItemId: 'budget-115-tele-02',
    budgetAmount: 880000,
    awardAmount: 820000,
    tenderMethod: '公開取得報價單或企劃書',
    awardMethod: '取最有利標精神',
    contractorName: '數聯資安科技股份有限公司',
    contractorContact: '張雅雯 專案副理 / (02) 8751-9988',
    contractorEmail: 'yawen.chang@issduo.example.tw',
    contractStartDate: formatDate(case2Start),
    contractEndDate: addDays(node2_54Date, 12),
    paymentFrequency: 'once',
    installments: [
      {
        id: '115-a02-once',
        periodIndex: 1,
        periodLabel: '正式驗收合格一次結算付款',
        dueDate: addDays(node2_54Date, 5),
        plannedAmount: 820000,
        reimbursedAmount: 0,
        status: 'pending_review',
        notes: '初驗已完成250台主機部署核對，待正式驗收合格後一次辦理資本門核銷。'
      }
    ],
    currentStageId: 'stage_5_acceptance',
    currentStageName: '5. 驗收結案',
    progressPercentage: 0,
    nodes: nodes2,
    createdAt: formatDate(case2Start),
    updatedAt: new Date().toISOString(),
    tags: ['電信股', '資本門', '一次付款'],
    memo: '資本門採購案，含 250 份端點代理人授權與雲端中控台，待下週正式驗收後一次請款核銷。'
  };

  // Case 3: 115-A03 智慧報案定位暨消防派遣微服務系統增修建置案 (招標中，含評選前簽核與里程碑分期)
  const case3Start = new Date(today);
  case3Start.setDate(today.getDate() - 25);
  const nodes3 = generateDefaultNodes(formatDate(case3Start));
  setNode(nodes3, '1-1', { actualDate: formatDate(new Date(case3Start.getTime() + 2 * 86400000)) });
  setNode(nodes3, '1-2', { isRequired: true, actualDate: formatDate(new Date(case3Start.getTime() + 5 * 86400000)) });
  setNode(nodes3, '1-3', { isEnabled: false });
  setNode(nodes3, '1-4', { actualDate: formatDate(new Date(case3Start.getTime() + 10 * 86400000)) });
  setNode(nodes3, '2-1', { actualDate: formatDate(new Date(case3Start.getTime() + 14 * 86400000)) });
  setNode(nodes3, '2-2', { actualDate: formatDate(new Date(case3Start.getTime() + 20 * 86400000)) });
  const node3_23Date = formatDate(new Date(today.getTime() + 2 * 86400000));
  setNode(nodes3, '2-3', { targetDate: node3_23Date });
  setNode(nodes3, '2-4', { isRequired: true, targetDate: addDays(node3_23Date, 4) });
  setNode(nodes3, '2-5', { isRequired: true, targetDate: addDays(node3_23Date, 8) });
  setNode(nodes3, '4-3', { isEnabled: false });
  setNode(nodes3, '5-3', { isEnabled: false });

  const rawCase3: ProcurementCase = {
    id: 'case-115-a03',
    caseNumber: '115-A03',
    caseName: '智慧報案定位暨119消防派遣微服務系統增修建置採購案',
    category: '勞務',
    fiscalYear: 115,
    budgetItemId: 'budget-115-tele-03',
    budgetAmount: 3200000,
    awardAmount: undefined,
    tenderMethod: '限制性招標 (經公開評選)',
    awardMethod: '準用最有利標',
    contractorName: '待評選決標後確定',
    contractorContact: '尚未簽約',
    contractorEmail: '',
    paymentFrequency: 'milestone',
    installments: [
      {
        id: '115-a03-m1',
        periodIndex: 1,
        periodLabel: '第1期｜系統分析及工作計畫書備查款 (30%)',
        dueDate: addDays(node3_23Date, 45),
        plannedAmount: 960000,
        reimbursedAmount: 0,
        status: 'scheduled'
      },
      {
        id: '115-a03-m2',
        periodIndex: 2,
        periodLabel: '第2期｜AML定位介接期中測試交付款 (30%)',
        dueDate: addDays(node3_23Date, 105),
        plannedAmount: 960000,
        reimbursedAmount: 0,
        status: 'scheduled'
      },
      {
        id: '115-a03-m3',
        periodIndex: 3,
        periodLabel: '第3期｜全案正式驗收結算尾款 (40%)',
        dueDate: addDays(node3_23Date, 180),
        plannedAmount: 1280000,
        reimbursedAmount: 0,
        status: 'scheduled'
      }
    ],
    currentStageId: 'stage_2_tender',
    currentStageName: '2. 招標階段',
    progressPercentage: 0,
    nodes: nodes3,
    createdAt: formatDate(case3Start),
    updatedAt: new Date().toISOString(),
    tags: ['電信股', '公告金額以上', '評選委員會', '分期里程碑'],
    memo: '已先上簽核定成立 7 人採購評選委員會（內聘 3 人、外聘 4 人）及 3 人工作小組，等標期屆滿即將開資格標並送工作小組初審。'
  };

  // Case 4: 115-A04 指揮中心備援電力(UPS)暨機房節能空調汰換工程 (工程, 準備階段)
  const case4Start = new Date(today);
  case4Start.setDate(today.getDate() - 5);
  const nodes4 = generateDefaultNodes(formatDate(case4Start));
  setNode(nodes4, '1-1', { actualDate: formatDate(case4Start) });
  setNode(nodes4, '1-2', { isEnabled: false });
  setNode(nodes4, '1-3', { isEnabled: true, targetDate: formatDate(new Date(today.getTime() + 1 * 86400000)) });
  setNode(nodes4, '1-4', { targetDate: formatDate(new Date(today.getTime() + 4 * 86400000)) });
  setNode(nodes4, '2-4', { isEnabled: false });
  setNode(nodes4, '2-5', { isEnabled: false });
  setNode(nodes4, '4-3', { isEnabled: false });
  setNode(nodes4, '5-3', { isEnabled: false });

  const rawCase4: ProcurementCase = {
    id: 'case-115-a04',
    caseNumber: '115-A04',
    caseName: '119指揮中心備援電力(UPS)暨機房節能空調汰換工程',
    category: '工程',
    fiscalYear: 115,
    budgetItemId: 'budget-115-tele-05',
    budgetAmount: 6800000,
    awardAmount: undefined,
    tenderMethod: '公開招標',
    awardMethod: '最低標',
    contractorName: '招標文件準備中',
    contractorContact: '招標中',
    contractorEmail: '',
    paymentFrequency: 'milestone',
    currentStageId: 'stage_1_prep',
    currentStageName: '1. 準備/需求階段',
    progressPercentage: 0,
    nodes: nodes4,
    createdAt: formatDate(case4Start),
    updatedAt: new Date().toISOString(),
    tags: ['電信股', '工程採購', '資本門', '公開閱覽'],
    memo: '119指揮中心電力備援升級工程案，正辦理招標文件公開閱覽（5辦公日）並簽陳底價中。'
  };

  // Case 5: 115-A05 救災無線電中繼站及119光纖數據專線維運租賃案 (電信股典型按月付款 12 期範例!)
  const case5Start = new Date(today);
  case5Start.setDate(today.getDate() - 280);
  const nodes5 = generateDefaultNodes(formatDate(case5Start));
  nodes5.forEach(n => {
    if (['1-2', '1-3', '2-4', '2-5', '4-3', '5-2', '5-3'].includes(n.code)) {
      n.isEnabled = false;
    } else if (n.stageId !== 'stage_5_acceptance' && n.code !== '4-4') {
      n.actualDate = n.targetDate;
    }
  });
  const node5_44Date = formatDate(new Date(today.getTime() + 48 * 86400000));
  setNode(nodes5, '4-2', { actualDate: formatDate(new Date(today.getTime() - 15 * 86400000)) });
  setNode(nodes5, '4-4', { targetDate: node5_44Date });
  setNode(nodes5, '5-1', { targetDate: addDays(node5_44Date, 4) });
  setNode(nodes5, '5-4', { targetDate: addDays(node5_44Date, 18) });
  setNode(nodes5, '5-5', { targetDate: addDays(node5_44Date, 30) });

  const monthlyInstallments = Array.from({ length: 12 }, (_, idx) => {
    const monthNum = idx + 1;
    const monthStr = String(monthNum).padStart(2, '0');
    const dueDate = `2026-${monthStr}-28`;
    if (monthNum <= 9) {
      const invDate = `2026-${monthStr}-30`;
      return {
        id: `115-a05-m${monthStr}`,
        periodIndex: monthNum,
        periodLabel: `115年${monthNum}月 電路暨中繼台月租查驗`,
        dueDate,
        plannedAmount: 205000,
        inspectionDate: `2026-${monthStr}-29`,
        invoiceReceivedDate: invDate,
        statutoryPayDeadline: addDays(invDate, 15),
        reimbursedDate: addDays(invDate, 9),
        reimbursedAmount: 205000,
        voucherNo: `消指電-115-M${monthStr}`,
        status: 'paid' as const,
        notes: '線路妥善率達 99.98%，依實作月結核銷完成。'
      };
    }
    if (monthNum === 10) {
      const octInvDate = formatDate(new Date(today.getTime() - 11 * 86400000));
      return {
        id: `115-a05-m${monthStr}`,
        periodIndex: monthNum,
        periodLabel: `115年${monthNum}月 電路暨中繼台月租查驗`,
        dueDate: formatDate(new Date(today.getTime() - 14 * 86400000)),
        plannedAmount: 205000,
        inspectionDate: formatDate(new Date(today.getTime() - 12 * 86400000)),
        invoiceReceivedDate: octInvDate,
        statutoryPayDeadline: addDays(octInvDate, 15),
        reimbursedAmount: 0,
        voucherNo: '消指電-115-M10待核',
        status: 'reimbursing' as const,
        notes: '第10月電信帳單已送主計室審核（剩 4 天屆滿採購法第73條之1 15日期限）。'
      };
    }
    return {
      id: `115-a05-m${monthStr}`,
      periodIndex: monthNum,
      periodLabel: `115年${monthNum}月 電路暨中繼台月租查驗`,
      dueDate,
      plannedAmount: 205000,
      reimbursedAmount: 0,
      status: (monthNum === 11 ? 'pending_review' : 'scheduled') as 'pending_review' | 'scheduled'
    };
  });

  const rawCase5: ProcurementCase = {
    id: 'case-115-a05',
    caseNumber: '115-A05',
    caseName: '臺北市救災無線電中繼站暨119光纖數據專線按月維運租賃案',
    category: '勞務',
    fiscalYear: 115,
    budgetItemId: 'budget-115-tele-04',
    budgetAmount: 2520000,
    awardAmount: 2460000,
    tenderMethod: '公開招標',
    awardMethod: '最低標',
    contractorName: '中華電信股份有限公司企業客戶分公司',
    contractorContact: '林建志 專案經理 / (02) 2344-5678',
    contractorEmail: 'chienchih.lin@cht.example.com.tw',
    contractStartDate: '2026-01-01',
    contractEndDate: '2026-12-31',
    paymentFrequency: 'monthly',
    installments: monthlyInstallments,
    currentStageId: 'stage_4_execution',
    currentStageName: '4. 履約管理',
    progressPercentage: 0,
    nodes: nodes5,
    createdAt: formatDate(case5Start),
    updatedAt: new Date().toISOString(),
    tags: ['電信股', '通訊線路', '按月付款', '15日撥付控管'],
    memo: '電信股核心通訊電路採購案，每月按實查驗線路妥善率後分 12 期請款核銷（每月 205,000 元）。'
  };

  return [
    ...get116StarterProcurementCases(),
    recalculateCase(rawCase1),
    recalculateCase(rawCase2),
    recalculateCase(rawCase3),
    recalculateCase(rawCase4),
    recalculateCase(rawCase5)
  ];
}

/**
 * 建置 116 年度消防局「08救災救護指揮業務」預設對應採購與核銷管理業務（可隨時編輯、新增或連帶 Drive/Sheet 刪除）
 */
export function get116StarterProcurementCases(): ProcurementCase[] {
  const base116Start = '2026-11-15';

  // 116-08-01：本局交換機維護費 (由 消防業務-消防工作-08救災救護指揮業務-2000業務費-2069設施及機械設備養護費-本局交換機維護費 支應)
  const nodes116_1 = generateDefaultNodes(base116Start);
  setNode(nodes116_1, '1-2', { isEnabled: false });
  setNode(nodes116_1, '1-3', { isEnabled: false });
  setNode(nodes116_1, '2-4', { isEnabled: false });
  setNode(nodes116_1, '2-5', { isEnabled: false });
  setNode(nodes116_1, '4-3', { isEnabled: false });
  setNode(nodes116_1, '5-2', { isEnabled: false });
  setNode(nodes116_1, '5-3', { isEnabled: false });

  const case116_1: ProcurementCase = {
    id: 'case-116-08-01',
    caseNumber: '116-08-01',
    caseName: '116年度本局交換機維護費採購案',
    category: '勞務',
    fiscalYear: 116,
    budgetItemId: 'budget-116-08-2000-2069-01',
    budgetAmount: 1840000,
    tenderMethod: '公開招標',
    awardMethod: '最低標',
    contractStartDate: '2027-01-01',
    contractEndDate: '2027-12-31',
    paymentFrequency: 'quarterly',
    installments: [
      {
        id: '116-08-01-q1',
        periodIndex: 1,
        periodLabel: '116年第 1 季查驗請款 (1-3月)',
        dueDate: '2027-04-05',
        plannedAmount: 460000,
        reimbursedAmount: 0,
        status: 'scheduled',
        notes: '第1季交換機駐點巡檢與保養維護合格後請款。'
      },
      {
        id: '116-08-01-q2',
        periodIndex: 2,
        periodLabel: '116年第 2 季查驗請款 (4-6月)',
        dueDate: '2027-07-05',
        plannedAmount: 460000,
        reimbursedAmount: 0,
        status: 'scheduled'
      },
      {
        id: '116-08-01-q3',
        periodIndex: 3,
        periodLabel: '116年第 3 季查驗請款 (7-9月)',
        dueDate: '2027-10-05',
        plannedAmount: 460000,
        reimbursedAmount: 0,
        status: 'scheduled'
      },
      {
        id: '116-08-01-q4',
        periodIndex: 4,
        periodLabel: '116年第 4 季結算請款 (10-12月)',
        dueDate: '2027-12-20',
        plannedAmount: 460000,
        reimbursedAmount: 0,
        status: 'scheduled'
      }
    ],
    currentStageId: 'stage_1_prep',
    currentStageName: '1. 準備/需求階段',
    progressPercentage: 0,
    nodes: nodes116_1,
    createdAt: base116Start,
    updatedAt: new Date().toISOString(),
    tags: ['116年度', '2069設施養護費', '按季付款'],
    memo: '支應科目：消防業務-消防工作-08救災救護指揮業務-2000業務費-2069設施及機械設備養護費-本局交換機維護費。'
  };

  // 116-08-02：本局新式無線電傳輸系統鏈路費 (按月 12 期 × 139,340 元)
  const nodes116_2 = generateDefaultNodes(base116Start);
  setNode(nodes116_2, '1-2', { isEnabled: false });
  setNode(nodes116_2, '1-3', { isEnabled: false });
  setNode(nodes116_2, '2-4', { isEnabled: false });
  setNode(nodes116_2, '2-5', { isEnabled: false });
  setNode(nodes116_2, '4-3', { isEnabled: false });
  setNode(nodes116_2, '5-2', { isEnabled: false });
  setNode(nodes116_2, '5-3', { isEnabled: false });

  const monthly116Installments = Array.from({ length: 12 }, (_, idx) => {
    const m = idx + 1;
    const mStr = String(m).padStart(2, '0');
    return {
      id: `116-08-02-m${mStr}`,
      periodIndex: m,
      periodLabel: `116年${m}月 無線電傳輸系統鏈路費`,
      dueDate: `2027-${mStr}-28`,
      plannedAmount: 139340,
      reimbursedAmount: 0,
      status: 'scheduled' as const,
      notes: '依每月實際鏈路月租單據查驗核銷（139,340元/月）。'
    };
  });

  const case116_2: ProcurementCase = {
    id: 'case-116-08-02',
    caseNumber: '116-08-02',
    caseName: '116年度本局新式無線電傳輸系統鏈路費採購案',
    category: '勞務',
    fiscalYear: 116,
    budgetItemId: 'budget-116-08-2000-2009-02',
    budgetAmount: 1672080,
    tenderMethod: '公開招標',
    awardMethod: '最低標',
    contractStartDate: '2027-01-01',
    contractEndDate: '2027-12-31',
    paymentFrequency: 'monthly',
    installments: monthly116Installments,
    currentStageId: 'stage_1_prep',
    currentStageName: '1. 準備/需求階段',
    progressPercentage: 0,
    nodes: nodes116_2,
    createdAt: base116Start,
    updatedAt: new Date().toISOString(),
    tags: ['116年度', '2009通訊費', '按月付款'],
    memo: '支應科目：消防業務-消防工作-08救災救護指揮業務-2000業務費-2009通訊費-本局新式無線電傳輸系統鏈路費（每月139,340元）。'
  };

  return [recalculateCase(case116_1), recalculateCase(case116_2)];
}


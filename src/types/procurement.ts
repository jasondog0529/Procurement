/**
 * @file src/types/procurement.ts
 * @description 政府採購、年度預算與履約核銷三合一管理系統之核心資料型別定義（TypeScript Interfaces & Types）。
 * 涵蓋：
 * 1. 政府採購五階段與 22 個關鍵法定節點架構
 * 2. 機關年度預算項目（含跨年度參照、經常門/資本門分類）
 * 3. 履約管理定期／分期付款（按月、按季、每半年、一次、里程碑）與憑證核銷明細
 * 4. 預算動支佔用率與實支核銷使用率統計結構
 */

/** 採購性質類別（對應政府採購法第7條） */
export type ProcurementCategory = '勞務' | '財物' | '工程';

/** 採購生命週期五大標準階段識別碼 */
export type StageId = 
  | 'stage_1_prep'
  | 'stage_2_tender'
  | 'stage_3_award'
  | 'stage_4_execution'
  | 'stage_5_acceptance';

/** 階段定義中繼資料（供看板欄位、配色、節點映射使用） */
export interface StageDefinition {
  id: StageId;
  code: string;
  name: string;
  description: string;
  color: string;
  badgeBg: string;
  badgeText: string;
  nodeIds: string[];
}

/** 採購流程節點之即時執行狀態 */
export type NodeStatus = 'completed' | 'in_progress' | 'upcoming' | 'overdue' | 'skipped';

/** 單一採購關鍵節點結構 */
export interface TimelineNode {
  code: string;                // 節點代碼，例如 "1-1", "2-3", "4-4"
  name: string;                // 節點名稱，例如 "需求簽辦與預算確認"
  stageId: StageId;            // 所屬階段識別碼
  stageName: string;           // 所屬階段名稱
  description: string;         // 實務作業說明
  legalReference: string;      // 法定依據條文（例如 "政府採購法第46條"）
  isRequired: boolean;         // 是否為法定必要節點（相對於選配節點）
  isEnabled: boolean;          // 使用者是否啟用此節點（支援依標案類型開關略過）
  targetDate: string;          // 預定／法定完成日 (YYYY-MM-DD)
  actualDate?: string;         // 實際完成日 (YYYY-MM-DD)
  alertDaysAhead: number;      // 警示提前天數（預設 7 天，可供機器人推播提醒）
  status: NodeStatus;          // 自動計算狀態
  notes?: string;              // 辦理備註說明
  driveSubfolderName?: string; // 對應 Google Drive 歸檔子目錄名稱
  driveUrl?: string;           // 雲端硬碟檔案或目錄超連結
  driveMatchedFileName?: string; // 經 Google Drive 子資料夾檢核符合之檔名（如 1-1需求簽辦與預算）
  driveMatchedFileUrl?: string;  // 經 Google Drive 檢核符合之檔案超連結
  driveVerifiedAt?: string;      // 最近一次 Google Drive 檔案檢核完成時間 (ISO)
  calendarEventId?: string;    // 已同步之 Google Calendar 事件 ID
}

/** 履約付款週期類型（因應電信股維運租費按月/季/半年付款實務） */
export type PaymentFrequency = 'once' | 'monthly' | 'quarterly' | 'semiannual' | 'milestone';

/** 單期履約付款與預算核銷狀態 */
export type InstallmentStatus = 'scheduled' | 'pending_review' | 'reimbursing' | 'paid';

/** 履約分期計價與核銷明細結構 */
export interface PerformancePaymentInstallment {
  id: string;                    // 唯一分期識別碼
  periodIndex: number;           // 期別序號 (1, 2, 3...)
  periodLabel: string;           // 期別名稱（例如 "第1季 (1-3月)"、"第01月"、"驗收尾款"）
  dueDate: string;               // 預定查驗／請款日 (YYYY-MM-DD)
  plannedAmount: number;         // 本期契約預估應付金額 (NTD)
  inspectionDate?: string;       // 實際查驗／驗收合格日 (YYYY-MM-DD)
  invoiceReceivedDate?: string;  // 廠商請款憑證送達日（採購法第73條之1：15日內撥付起算基準）
  statutoryPayDeadline?: string; // 法定15日付款截止日（自動推算）
  reimbursedDate?: string;       // 實際核銷撥付／傳票開立日 (YYYY-MM-DD)
  reimbursedAmount: number;      // 本期實際核銷金額 (NTD)
  voucherNo?: string;            // 黏貼憑證編號／動支簽號／會計傳票號
  status: InstallmentStatus;     // 分期核銷狀態
  notes?: string;                // 扣罰違約金、減價收受或驗收備註
}

/** 驗收後後續擴充狀態 */
export type FollowOnExpansionStatus = 'planned' | 'in_progress' | 'completed' | 'waived';

/** 後續擴充階段性里程碑 */
export interface FollowOnMilestone {
  id: string;
  code: string;                  // 例如 "FE-1" ~ "FE-6"
  name: string;                  // 里程碑名稱
  description?: string;          // 作業說明
  isEnabled?: boolean;           // 是否啟用（預設 true）
  status?: NodeStatus;           // 狀態
  targetDate: string;            // 預定完成日 (YYYY-MM-DD)
  actualDate?: string;           // 實際完成日 (YYYY-MM-DD)
  notes?: string;                // 辦理備註
}

/** 採購法第22條第1項第7款 驗收後後續擴充與期程 */
export interface FollowOnExpansionInfo {
  enabled: boolean;
  status: FollowOnExpansionStatus;
  expansionNumber?: string;      // 後續擴充案號或契約變更文號
  statutoryBasis: string;        // 法定依據（預設：政府採購法第22條第1項第7款）
  maxExpansionAmount?: number;   // 原招標文件核准後續擴充上限金額 (NTD)
  expansionAmount?: number;      // 本次/預估後續擴充金額 (NTD)
  expansionPeriodStart?: string; // 後續擴充履約起日 (YYYY-MM-DD)
  expansionPeriodEnd?: string;   // 後續擴充履約迄日 (YYYY-MM-DD)
  notes?: string;                // 後續擴充條件、單價沿用或備註
  milestones: FollowOnMilestone[];
}

/** 採購標案主檔資料結構 */
export interface ProcurementCase {
  id: string;                    // 唯一識別碼
  caseNumber: string;            // 採購案號，例如 "115-A01"
  caseName: string;              // 採購標案名稱
  category: ProcurementCategory; // 勞務 / 財物 /工程
  fiscalYear?: number;           // 歸屬會計年度（民國年，如 115、116）
  budgetItemId?: string;         // 關聯預算科目識別碼（實現「預算 → 採購 → 核銷」串接）
  budgetCode?: string;           // 關聯上層 Budget_Master 之預算科目代碼快取
  budgetAmount: number;          // 預算金額 (NTD)
  awardAmount?: number;          // 決標金額 (NTD，未決標前為 undefined)
  reimbursedAmount?: number;     // 累計實支核銷金額快取 (由 Payment_Reimbursement 彙算)
  reimbursementRate?: number;    // 實支核銷率快取 (%)
  tenderMethod: string;          // 招標方式（公開招標 / 限制性招標(第22條第1項第4款) / 公開取得報價單等）
  awardMethod: string;           // 決標原則（最低標 / 最有利標 / 準用最有利標 / 不訂底價議價等）
  noReservePrice?: boolean;      // 是否採「不訂底價」（採購法第47條，例如22-1-4不訂底價、固定價格給付），建議略過 1-4 底價簽核
  hasPreInspection?: boolean;    // 是否須辦理「初驗」程序（施行細則第92條），連動 5-2 初驗節點
  legalBasisArticle?: string;    // 補充法條依據說明
  contractorName?: string;       // 得標廠商名稱
  contractorContact?: string;    // 得標廠商聯絡人及電話
  contractorEmail?: string;      // 廠商聯絡電子信箱
  contractStartDate?: string;    // 契約履約起日 (YYYY-MM-DD)
  contractEndDate?: string;      // 契約履約迄日 (YYYY-MM-DD)
  paymentFrequency?: PaymentFrequency; // 履約付款週期設定
  installments?: PerformancePaymentInstallment[]; // 履約分期付款與核銷明細表
  driveRootFolderId?: string;    // Google Drive 案號資料夾 ID
  driveRootFolderUrl?: string;   // Google Drive 案號資料夾連結
  spreadsheetId?: string;        // 關聯 Google Sheet ID
  spreadsheetUrl?: string;       // 關聯 Google Sheet URL
  currentStageId: StageId;       // 當前所在五大階段識別碼
  currentStageName: string;      // 當前階段名稱
  nextDeadlineNode?: string;     // 下一個待完成截止節點名稱
  nextDeadlineDate?: string;     // 下一個預計截止日 (YYYY-MM-DD)
  daysRemaining?: number;        // 距離下一截止日剩餘天數（負數表示逾期）
  progressPercentage: number;    // 依啟用節點計算之流程完成百分比 (0-100)
  nodes: TimelineNode[];         // 政府採購關鍵節點清單（完整 22 節點模組化）
  createdAt: string;             // 起算基準日 / 建立日
  updatedAt: string;             // 最後更新時間 ISO 字串
  tags?: string[];               // 分類標籤（例如：機房維運、電信線路）
  memo?: string;                 // 備註與階段推進/退回歷程紀錄
  hasFollowOnExpansion?: boolean;// 是否保留或執行驗收後後續擴充（快速旗標）
  followOnExpansion?: FollowOnExpansionInfo; // 驗收後後續擴充期程與明細
  isCarryover?: boolean;         // 是否為自上年度／跨年度代入之未履約完成案件
  sourceFiscalYear?: number;     // 原採購案歸屬年度（民國年，例如 115）
  parentCaseId?: string;         // 母案識別碼（跨年度代入或衍生後續擴充子案）
  parentCaseNumber?: string;     // 母案採購案號（例如 "115-A01"）
  createdByUid?: string;         // 建立者 Firebase UID
  createdByEmail?: string;       // 建立者 Google Email（小寫）
  createdByName?: string;        // 建立者顯示姓名
  assignedToEmail?: string;      // 指派承辦人員 Email（小寫）
  assignedToName?: string;       // 指派承辦人員姓名
}

/** 總庫視覺化儀表板即時彙總文件結構（對應 Sheet/Firestore Visual_Dashboard） */
export interface VisualDashboardSummary {
  id: 'summary';
  workspaceId: string;
  totalCasesCount: number;
  totalBudgetCount: number;
  totalApprovedBudget: number;
  totalAvailableBudget: number;
  totalCaseBudget: number;
  totalAwardAmount: number;
  totalContractSavings: number;
  totalReimbursedAmount: number;
  totalRemainingAvailable: number;
  avgProgressPercentage: number;
  reimbursementRate: number;
  stageDistribution: Array<{
    stageId: StageId;
    stageName: string;
    caseCount: number;
    budgetAmount: number;
    reimbursedAmount: number;
  }>;
  categoryDistribution: Array<{
    category: ProcurementCategory;
    caseCount: number;
    budgetAmount: number;
    reimbursedAmount: number;
  }>;
  accountTypeSummary: Array<{
    accountType: BudgetAccountType;
    availableBudget: number;
    committedAmount: number;
    reimbursedAmount: number;
  }>;
  updatedAt: string;
}

/** 年度預算門別 */
export type BudgetAccountType = '經常門' | '資本門';

/** 年度預算項目主檔結構（臺北市政府消防局救災救護指揮中心電信股適用） */
export interface BudgetItem {
  id: string;                    // 唯一預算項目識別碼
  fiscalYear: number;            // 會計年度（民國年，例如 116、115、114）
  budgetCode: string;            // 預算科目數字代碼（例如 "116-08-2000-2069-01"）
  subjectName: string;           // 支應細目中文名稱（例如 "本局交換機維護費"）
  accountType: BudgetAccountType;// 門別（經常門 / 資本門，受預算法流用限制）
  budgetSource: string;          // 完整支應階層路徑（例如 "消防業務-消防工作-08救災救護指揮業務-2000業務費-2069設施及機械設備養護費-本局交換機維護費"）
  planPrefix?: string;           // 業務計畫-工作計畫（最左邊欄位，例如 "消防業務-消防工作"）
  branchPlan?: string;           // 分支計畫代碼與名稱（例如 "08救災救護指揮業務"）
  primaryCategory?: string;      // 一級用途別代碼與名稱（例如 "2000業務費"）
  secondaryCategory?: string;    // 二級用途別代碼與名稱（例如 "2069設施及機械設備養護費"）
  unit?: string;                 // PDF 預算單位（例如 年 / 月 / 節 / 張 / 人次）
  quantity?: number;             // PDF 預算數量
  unitPrice?: number;            // PDF 預算單價 (NTD)
  approvedAmount: number;        // 本年度法定核定預算額度 (NTD)
  adjustedAmount: number;        // 追加減預算或科目流用調整數 (NTD，可正可負)
  lastYearApproved?: number;     // 去年度核定預算額度 (NTD，供跨年度編列及比較參照)
  lastYearExecuted?: number;     // 去年度實際執行／核銷金額 (NTD)
  targetUtilizationRate: number; // 年度預算執行率目標 (%)，預設 95%
  isRecurring: boolean;          // 是否為跨年度經常性項目（支援一鍵結轉至下年度）
  notes?: string;                // 預算編列說明或用途註記
  updatedAt: string;             // 最後異動時間 ISO 字串
}

/** 預算與採購、核銷三層即時彙算統計結果 */
export interface BudgetAllocationSummary {
  budget: BudgetItem;
  totalBudget: number;           // 本年度可用預算總額（核定 + 調整數）
  linkedCases: ProcurementCase[];// 關聯之所有採購案件
  committedAmount: number;       // 採購動支佔用額（已決標計決標金額，招標中計採購預算金額）
  contractSavings: number;       // 標餘款（已決標案件「採購預算 - 決標金額」之節餘）
  reimbursedAmount: number;      // 累計已實支核銷金額 (NTD)
  unpaidCommitted: number;       // 已動支但尚未核銷之應付餘額 (NTD)
  remainingAvailable: number;    // 尚可新動支／發包餘額（totalBudget - committedAmount）
  commitRate: number;            // 預算發包佔用率 (%)
  executionRate: number;         // 預算實支使用率 / 核銷率 (%)
  yoyDiffAmount?: number;        // 與去年度核定額度之增減金額
  yoyDiffPercent?: number;       // 與去年度核定額度之增減百分比
  lastYearExecutionRate?: number;// 去年度實支執行率 (%)
}

/** 採購／預算法規速查條目結構 */
export interface StatutoryRuleGuide {
  id: string;
  title: string;
  category: string;
  lawCitation: string;
  ruleExplanation: string;
  standardDays: string;
  recommendation: string;
}

/** 採購案件異動／刪除歷程紀錄（供 Google Sheets Case_History 與本機稽核留存） */
export interface CaseHistoryEntry {
  id: string;                    // 歷程紀錄唯一碼
  timestamp: string;             // ISO 時間戳記
  rocDateTime: string;           // 格式化日期時間 (YYYY-MM-DD HH:mm:ss)
  action: 'deleted' | 'created' | 'updated';
  fiscalYear: number;            // 會計年度（民國年）
  budgetCode: string;            // 關聯預算科目代碼（未綁定則為 '未綁定'）
  caseNumber: string;            // 採購案號
  caseName: string;              // 採購名稱
  category: string;              // 採購類別
  budgetAmount: number;          // 採購預算金額 (NTD)
  awardAmount?: number;          // 決標金額 (NTD)
  reimbursedAmount: number;      // 刪除前累計已核銷金額 (NTD)
  lastStageName: string;         // 刪除前所在階段
  contractorName?: string;       // 得標廠商
  driveCleanupStatus: string;    // Google Drive 資料夾清理結果說明
  operatorEmail?: string;        // 執行人員帳號 Email
  note?: string;                 // 刪除備註說明
}


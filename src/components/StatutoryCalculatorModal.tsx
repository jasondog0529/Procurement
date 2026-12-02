/**
 * @file src/components/StatutoryCalculatorModal.tsx
 * @description 政府採購與預算核銷法規試算與速查工具視窗。
 * 涵蓋 6 大功能分頁：採購級距與監辦、等標期與釋疑日、驗收核對與結算、決標/異議/付款時效、採購法規條文速查、預算法與核銷法規。
 */
import React, { useEffect, useState } from 'react';
import { ProcurementCategory } from '../types/procurement';
import { STATUTORY_RULES_REFERENCE, addDays, formatDate } from '../services/procurementDefaults';
import { BUDGET_STATUTORY_RULES } from '../services/budgetDefaults';
import { 
  Calculator, 
  Scale, 
  Calendar, 
  HelpCircle, 
  CheckCircle, 
  AlertCircle,
  FileText,
  X,
  Sparkles,
  Clock,
  ShieldAlert
} from 'lucide-react';

export type CalculatorTab = 'level' | 'tender' | 'acceptance' | 'dispute' | 'rules' | 'budget';

interface StatutoryCalculatorModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: CalculatorTab;
}

export const StatutoryCalculatorModal: React.FC<StatutoryCalculatorModalProps> = ({
  isOpen,
  onClose,
  initialTab = 'level'
}) => {
  const [activeTab, setActiveTab] = useState<CalculatorTab>(initialTab);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  // Tab 1 State: Budget Level
  const [budgetInput, setBudgetInput] = useState<number>(1450000);
  const [categoryInput, setCategoryInput] = useState<ProcurementCategory>('勞務');

  // Tab 2 State: Tender Period
  const [tenderMethod, setTenderMethod] = useState<'open_quote' | 'open_tender' | 'audit_tender' | 'huge_tender'>('open_tender');
  const [hasElectronicTender, setHasElectronicTender] = useState<boolean>(true);
  const [hasElectronicSubmission, setHasElectronicSubmission] = useState<boolean>(true);
  const [announcementDate, setAnnouncementDate] = useState<string>(formatDate(new Date()));

  // Tab 3 State: Acceptance Dates
  const [completionDate, setCompletionDate] = useState<string>(formatDate(new Date()));
  const [hasPreInspection, setHasPreInspection] = useState<boolean>(false);

  // Tab 4 State: Dispute / Award / Payment Statutory Deadlines
  const [awardNoticeDate, setAwardNoticeDate] = useState<string>(formatDate(new Date()));
  const [invoiceDate, setInvoiceDate] = useState<string>(formatDate(new Date()));
  const [suspensionNoticeDate, setSuspensionNoticeDate] = useState<string>(formatDate(new Date()));

  // Tab 5 State: Rule Category Filter
  const [ruleCategoryFilter, setRuleCategoryFilter] = useState<string>('all');

  if (!isOpen) return null;

  // Level Calculation Logic
  const calculateLevel = (amount: number, category: ProcurementCategory) => {
    if (amount <= 150000) {
      return {
        levelName: '小額採購 (15萬元以下)',
        badgeColor: 'bg-emerald-100 text-emerald-800 border-emerald-300',
        thresholdNote: '依中央機關未達公告金額採購招標辦法第5條，得逕洽廠商採購，免刊登公告及免收押標金/履約保證金。',
        supervision: '由承辦單位逕行辦理，免派員監辦（首長或授權人另有規定者除外）。',
        legalArticle: '政府採購法第23條、未達公告金額招標辦法第5條'
      };
    } else if (amount < 1500000) {
      return {
        levelName: '未達公告金額採購 (15萬 ~ 150萬元)',
        badgeColor: 'bg-blue-100 text-blue-800 border-blue-300',
        thresholdNote: '得以公開取得3家以上廠商之書面報價或企劃書辦理（等標期至少5日，電子領投可縮至3日），並可簽准未滿3家當場改採限制性招標。',
        supervision: '主計及政風單位得採「書面審核監辦」或「實地監辦」。',
        legalArticle: '政府採購法第49條、未達公告金額招標辦法第2條、第3條'
      };
    } else {
      const auditLimit = category === '勞務' ? 10000000 : 50000000;
      const hugeLimit = category === '勞務' ? 20000000 : (category === '財物' ? 100000000 : 200000000);

      if (amount >= hugeLimit) {
        return {
          levelName: '巨額採購',
          badgeColor: 'bg-purple-100 text-purple-800 border-purple-300',
          thresholdNote: `巨額標準：${category}採購為新台幣 ${hugeLimit.toLocaleString()} 元整。須編寫預期使用效益評估報告陳報上級機關，等標期至少 28 日，工程案須辦理公開閱覽至少 5 個辦公日。`,
          supervision: '上級機關應派員監辦開標、決標及驗收（含機關主計/政風實地監辦）。',
          legalArticle: '政府採購法第12條、第34條、第111條、巨額工程採購效益評估要點'
        };
      } else if (amount >= auditLimit) {
        return {
          levelName: '查核金額以上採購',
          badgeColor: 'bg-amber-100 text-amber-800 border-amber-300',
          thresholdNote: `查核金額標準：${category}採購為新台幣 ${auditLimit.toLocaleString()} 元整。等標期至少 21 日，開標、決標及驗收均須於規定期限前報請上級機關派員監辦。`,
          supervision: '上級機關「監辦開標、決標及驗收」，且須事先報請核備。',
          legalArticle: '政府採購法第12條、施行細則第8條至第11條'
        };
      } else {
        return {
          levelName: '公告金額以上、未達查核金額採購',
          badgeColor: 'bg-indigo-100 text-indigo-800 border-indigo-300',
          thresholdNote: '原則採公開招標（等標期至少14日）或經公開評選限制性招標，須先成立評選委員會（若有評選），且於決標日起30日內刊登決標公告。',
          supervision: '機關會計（主計）及政風單位「實地監辦」開標、比減價、決標及驗收。',
          legalArticle: '政府採購法第13條、第18條、第19條、第61條'
        };
      }
    }
  };

  const levelResult = calculateLevel(budgetInput, categoryInput);

  // Tender Period Calculation Logic
  const calculateTenderPeriod = () => {
    let baseDays = 14;
    let desc = '公告金額以上公開招標基本等標期 14 日';
    let minLimit = 7;

    if (tenderMethod === 'open_quote') {
      baseDays = 5;
      desc = '未達公告金額公開取得報價單或企劃書基本等標期 5 日';
      minLimit = 3;
    } else if (tenderMethod === 'audit_tender') {
      baseDays = 21;
      desc = '查核金額以上公開招標基本等標期 21 日';
      minLimit = 14;
    } else if (tenderMethod === 'huge_tender') {
      baseDays = 28;
      desc = '巨額採購公開招標基本等標期 28 日';
      minLimit = 14;
    }

    let discount = 0;
    if (hasElectronicTender) discount += 1;
    if (hasElectronicSubmission) discount += 1;

    const finalDays = Math.max(minLimit, baseDays - discount);
    const earliestBidCloseDate = addDays(announcementDate, finalDays);
    // 廠商請求釋疑期限：等標期 1/4（採購法第41條）
    const clarificationDays = Math.max(1, Math.floor(finalDays / 4));
    const clarificationDeadline = addDays(announcementDate, clarificationDays);

    return {
      baseDays,
      discount,
      finalDays,
      desc,
      earliestBidCloseDate,
      clarificationDays,
      clarificationDeadline
    };
  };

  const tenderResult = calculateTenderPeriod();

  // Acceptance Timeline Calculation Logic
  const calcAcceptanceDates = () => {
    const reportDate = completionDate;
    const verifyCountDeadline = addDays(reportDate, 7); // 施行細則第92條第1項：收到報請竣工通知日起7日內會同核對

    if (hasPreInspection) {
      const preInspectionDeadline = addDays(reportDate, 30);
      const finalInspectionDeadline = addDays(preInspectionDeadline, 20);
      const certDeadline = addDays(finalInspectionDeadline, 15);
      const paymentDeadline = addDays(certDeadline, 15);
      return {
        reportDate,
        verifyCountDeadline,
        preInspectionDeadline,
        finalInspectionDeadline,
        certDeadline,
        paymentDeadline
      };
    } else {
      const finalInspectionDeadline = addDays(reportDate, 30);
      const certDeadline = addDays(finalInspectionDeadline, 15);
      const paymentDeadline = addDays(certDeadline, 15);
      return {
        reportDate,
        verifyCountDeadline,
        finalInspectionDeadline,
        certDeadline,
        paymentDeadline
      };
    }
  };

  const acceptanceDates = calcAcceptanceDates();

  // Dispute & Payment Calculation
  const awardAnnouncementDeadline = addDays(awardNoticeDate, 30);
  const contractSigningDeadline = addDays(awardNoticeDate, 14);
  const protestDeadline = addDays(awardNoticeDate, 10);
  const agencyReplyDeadline = addDays(protestDeadline, 15);
  const suspensionProtestDeadline = addDays(suspensionNoticeDate, 20);
  const paymentDeadline = addDays(invoiceDate, 15);

  const categories = ['all', ...Array.from(new Set(STATUTORY_RULES_REFERENCE.map(r => r.category)))];
  const filteredRules = STATUTORY_RULES_REFERENCE.filter(r => ruleCategoryFilter === 'all' || r.category === ruleCategoryFilter);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="bg-white rounded-2xl sm:rounded-3xl max-w-4xl w-full shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col">
        
        {/* Header */}
        <div className="p-4 sm:p-5 bg-linear-to-r from-indigo-700 via-indigo-800 to-slate-900 text-white flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 sm:p-2.5 rounded-xl bg-white/10 text-white backdrop-blur-xs shrink-0">
              <Scale className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-sm sm:text-base truncate">政府採購法規與法定期程試算小助手</h3>
              <p className="text-xs text-indigo-200 truncate">
                金額級距 ‧ 等標期 ‧ 驗收結算 ‧ 異議申訴與付款時效 ‧ 全法規速查
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 hover:bg-white/10 rounded-xl text-white/80 hover:text-white transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab switcher */}
        <div className="flex items-center gap-2 p-3 bg-slate-100 border-b border-slate-200 text-xs shrink-0 overflow-x-auto">
          <button
            onClick={() => setActiveTab('level')}
            className={`px-3 py-1.5 rounded-xl font-bold transition-all whitespace-nowrap ${
              activeTab === 'level' ? 'bg-indigo-600 text-white shadow-xs' : 'bg-white text-slate-700 hover:bg-slate-200'
            }`}
          >
            1. 採購級距與監辦
          </button>
          <button
            onClick={() => setActiveTab('tender')}
            className={`px-3 py-1.5 rounded-xl font-bold transition-all whitespace-nowrap ${
              activeTab === 'tender' ? 'bg-indigo-600 text-white shadow-xs' : 'bg-white text-slate-700 hover:bg-slate-200'
            }`}
          >
            2. 等標期與釋疑日
          </button>
          <button
            onClick={() => setActiveTab('acceptance')}
            className={`px-3 py-1.5 rounded-xl font-bold transition-all whitespace-nowrap ${
              activeTab === 'acceptance' ? 'bg-indigo-600 text-white shadow-xs' : 'bg-white text-slate-700 hover:bg-slate-200'
            }`}
          >
            3. 驗收核對與結算
          </button>
          <button
            onClick={() => setActiveTab('dispute')}
            className={`px-3 py-1.5 rounded-xl font-bold transition-all whitespace-nowrap ${
              activeTab === 'dispute' ? 'bg-indigo-600 text-white shadow-xs' : 'bg-white text-slate-700 hover:bg-slate-200'
            }`}
          >
            4. 決標/異議/付款時效
          </button>
          <button
            onClick={() => setActiveTab('rules')}
            className={`px-3 py-1.5 rounded-xl font-bold transition-all whitespace-nowrap ${
              activeTab === 'rules' ? 'bg-indigo-600 text-white shadow-xs' : 'bg-white text-slate-700 hover:bg-slate-200'
            }`}
          >
            5. 採購法規條文速查 ({STATUTORY_RULES_REFERENCE.length})
          </button>
          <button
            onClick={() => setActiveTab('budget')}
            className={`px-3 py-1.5 rounded-xl font-bold transition-all whitespace-nowrap ${
              activeTab === 'budget' ? 'bg-indigo-600 text-white shadow-xs' : 'bg-white text-slate-700 hover:bg-slate-200'
            }`}
          >
            6. 預算與核銷法規 ({BUDGET_STATUTORY_RULES.length})
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto space-y-6 flex-1 text-slate-800 text-xs">
          
          {/* TAB 1: Level */}
          {activeTab === 'level' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    預算金額 (新臺幣元)：
                  </label>
                  <input
                    type="number"
                    value={budgetInput}
                    onChange={(e) => setBudgetInput(Number(e.target.value))}
                    step="10000"
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl font-mono text-sm font-bold text-slate-900 focus:ring-2 focus:ring-indigo-500"
                  />
                  <div className="text-[11px] text-slate-500 mt-1">
                    參考門檻：15萬 (小額) / 150萬 (公告) / 1,000萬或5,000萬 (查核)
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    採購類別：
                  </label>
                  <select
                    value={categoryInput}
                    onChange={(e) => setCategoryInput(e.target.value as ProcurementCategory)}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-sm font-bold text-slate-900 focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="勞務">勞務採購 (查核 1000萬 / 巨額 2000萬)</option>
                    <option value="財物">財物採購 (查核 5000萬 / 巨額 1億)</option>
                    <option value="工程">工程採購 (查核 5000萬 / 巨額 2億)</option>
                  </select>
                </div>
              </div>

              {/* Output Card */}
              <div className="p-5 bg-slate-50 rounded-2xl border border-slate-200 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-500">判定級距結果：</span>
                  <span className={`px-3 py-1 rounded-full text-xs font-bold border ${levelResult.badgeColor}`}>
                    {levelResult.levelName}
                  </span>
                </div>

                <div className="p-3 bg-white rounded-xl border border-slate-200/80 space-y-2">
                  <div className="font-semibold text-slate-900 text-sm">
                    📜 招標與作業要點：
                  </div>
                  <p className="text-slate-600 leading-relaxed text-xs">
                    {levelResult.thresholdNote}
                  </p>
                </div>

                <div className="p-3 bg-white rounded-xl border border-slate-200/80 space-y-2">
                  <div className="font-semibold text-slate-900 text-sm">
                    🛡️ 主計、政風及上級機關監辦程序：
                  </div>
                  <p className="text-slate-600 leading-relaxed text-xs">
                    {levelResult.supervision}
                  </p>
                </div>

                <div className="text-[11px] text-indigo-700 font-mono">
                  依據條文：{levelResult.legalArticle}
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: Tender Period */}
          {activeTab === 'tender' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    招標方式與級距：
                  </label>
                  <select
                    value={tenderMethod}
                    onChange={(e) => setTenderMethod(e.target.value as any)}
                    className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold text-slate-900"
                  >
                    <option value="open_quote">未達公告金額公開取得 (基本 5 日)</option>
                    <option value="open_tender">公告金額以上公開招標 (基本 14 日)</option>
                    <option value="audit_tender">查核金額以上公開招標 (基本 21 日)</option>
                    <option value="huge_tender">巨額採購公開招標 (基本 28 日)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    預計上網公告刊登日：
                  </label>
                  <input
                    type="date"
                    value={announcementDate}
                    onChange={(e) => setAnnouncementDate(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-mono text-xs font-bold text-slate-900"
                  />
                </div>

                <div className="space-y-2 pt-2">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={hasElectronicTender}
                      onChange={(e) => setHasElectronicTender(e.target.checked)}
                      className="w-4 h-4 text-indigo-600 rounded"
                    />
                    <span className="font-medium text-slate-800">提供電子領標 (縮短 1 日)</span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={hasElectronicSubmission}
                      onChange={(e) => setHasElectronicSubmission(e.target.checked)}
                      className="w-4 h-4 text-indigo-600 rounded"
                    />
                    <span className="font-medium text-slate-800">允許電子投標 (縮短 1 日)</span>
                  </label>
                </div>
              </div>

              <div className="p-5 bg-indigo-50/70 rounded-2xl border border-indigo-200 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-indigo-900 text-sm">法定最短等標期試算結果：</span>
                  <span className="text-xl font-black text-indigo-700 font-mono">
                    至少 {tenderResult.finalDays} 日
                  </span>
                </div>
                <div className="text-xs text-indigo-800 leading-relaxed">
                  {tenderResult.desc}，扣除電子領投標優惠 {tenderResult.discount} 日，法定等標期不得少於 {tenderResult.finalDays} 日。
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div className="p-3 bg-white rounded-xl border border-indigo-200 flex items-center justify-between">
                    <div>
                      <div className="font-bold text-slate-800">廠商請求釋疑截止日</div>
                      <div className="text-[10px] text-slate-500">採購法第41條：等標期 1/4 前（{tenderResult.clarificationDays} 日）</div>
                    </div>
                    <span className="font-mono font-bold text-indigo-700">{tenderResult.clarificationDeadline}</span>
                  </div>

                  <div className="p-3 bg-white rounded-xl border border-indigo-200 flex items-center justify-between">
                    <div>
                      <div className="font-bold text-slate-800">最早合法截標／開標日</div>
                      <div className="text-[10px] text-slate-500">公告次日起算滿 {tenderResult.finalDays} 日（遇假日順延）</div>
                    </div>
                    <span className="font-mono font-bold text-emerald-700">{tenderResult.earliestBidCloseDate}</span>
                  </div>
                </div>

                <div className="p-3 bg-white/80 rounded-xl text-[11px] text-slate-600 space-y-1">
                  <div>⚠️ 實務注意：</div>
                  <div>1. 截止投標日如遇週末例假日或颱風停班，依採購法第48條順延至次一辦公日。</div>
                  <div>2. 若有變更或補充招標文件且對備標有重大影響，依招標期限標準第7條應視需要延長等標期（至少5日）。</div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: Acceptance Reverse Dates */}
          {activeTab === 'acceptance' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    廠商申報竣工 / 成果交付收件日：
                  </label>
                  <input
                    type="date"
                    value={completionDate}
                    onChange={(e) => setCompletionDate(e.target.value)}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl font-mono text-sm font-bold text-slate-900"
                  />
                </div>

                <div className="pt-2">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={hasPreInspection}
                      onChange={(e) => setHasPreInspection(e.target.checked)}
                      className="w-4 h-4 text-indigo-600 rounded"
                    />
                    <span className="font-medium text-slate-800">
                      是否有「初驗」程序？（工程常有；純勞務/小額財物通常無）
                    </span>
                  </label>
                </div>
              </div>

              <div className="p-5 bg-slate-50 rounded-2xl border border-slate-200 space-y-3">
                <div className="font-bold text-slate-800 text-sm flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-amber-500" />
                  <span>依法定最長限期反推各階段截止日期</span>
                </div>

                <div className="space-y-2.5">
                  <div className="p-3 bg-white rounded-xl border border-slate-200 flex items-center justify-between">
                    <div>
                      <div className="font-bold text-slate-800">1. 竣工項目數量核對最遲期限</div>
                      <div className="text-[11px] text-slate-500">施行細則第92條第1項：收到報驗通知日起 7 日內會同核對</div>
                    </div>
                    <span className="font-mono font-bold text-indigo-600">{acceptanceDates.verifyCountDeadline}</span>
                  </div>

                  {hasPreInspection && (
                    <div className="p-3 bg-white rounded-xl border border-blue-200 flex items-center justify-between">
                      <div>
                        <div className="font-bold text-blue-900">2. 初驗法定最遲截止日</div>
                        <div className="text-[11px] text-blue-600">施行細則第92條第2項：收件日起 30 日內辦理初驗</div>
                      </div>
                      <span className="font-mono font-bold text-blue-700">
                        {acceptanceDates.preInspectionDeadline}
                      </span>
                    </div>
                  )}

                  <div className="p-3 bg-white rounded-xl border border-emerald-200 flex items-center justify-between">
                    <div>
                      <div className="font-bold text-emerald-900">
                        {hasPreInspection ? '3. 正式驗收法定最遲截止日' : '2. 正式驗收法定最遲截止日 (無初驗)'}
                      </div>
                      <div className="text-[11px] text-emerald-600">
                        {hasPreInspection ? '施行細則第93條：初驗合格後 20 日內辦理' : '施行細則第92條第2項：收件日起 30 日內辦理'}
                      </div>
                    </div>
                    <span className="font-mono font-bold text-emerald-700">
                      {acceptanceDates.finalInspectionDeadline}
                    </span>
                  </div>

                  <div className="p-3 bg-white rounded-xl border border-purple-200 flex items-center justify-between">
                    <div>
                      <div className="font-bold text-purple-900">
                        {hasPreInspection ? '4. 填具結算驗收證明書最遲期限' : '3. 填具結算驗收證明書最遲期限'}
                      </div>
                      <div className="text-[11px] text-purple-600">施行細則第101條：驗收完畢後 15 日內填具完成</div>
                    </div>
                    <span className="font-mono font-bold text-purple-700">
                      {acceptanceDates.certDeadline}
                    </span>
                  </div>

                  <div className="p-3 bg-white rounded-xl border border-amber-200 flex items-center justify-between">
                    <div>
                      <div className="font-bold text-amber-900">
                        {hasPreInspection ? '5. 尾款審核暨撥付法定最遲日' : '4. 尾款審核暨撥付法定最遲日'}
                      </div>
                      <div className="text-[11px] text-amber-700">採購法第73條之1：受理請款憑證後 15 日內完成付款</div>
                    </div>
                    <span className="font-mono font-bold text-amber-700">
                      {acceptanceDates.paymentDeadline}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: Dispute, Award, Suspension & Payment Timelines */}
          {activeTab === 'dispute' && (
            <div className="space-y-5">
              {/* Section A: Award & Protest */}
              <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h4 className="font-bold text-slate-900 text-sm">A. 決標後續作業與異議救濟時效</h4>
                    <p className="text-[11px] text-slate-500">依據政府採購法第61條、第75條、第76條及施行細則第68條、第84條</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-slate-700">決標日 / 通知送達日：</span>
                    <input
                      type="date"
                      value={awardNoticeDate}
                      onChange={(e) => setAwardNoticeDate(e.target.value)}
                      className="px-3 py-1.5 bg-white border border-slate-300 rounded-xl font-mono text-xs font-bold"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="p-3 bg-white rounded-xl border border-slate-200 flex items-center justify-between">
                    <div>
                      <div className="font-bold text-slate-800">契約簽訂參考期限 (14日)</div>
                      <div className="text-[10px] text-slate-500">細則第68條：繳納履約保證金並完成簽約</div>
                    </div>
                    <span className="font-mono font-bold text-indigo-700">{contractSigningDeadline}</span>
                  </div>

                  <div className="p-3 bg-white rounded-xl border border-rose-200 flex items-center justify-between">
                    <div>
                      <div className="font-bold text-rose-900">刊登決標公告死線 (30日內)</div>
                      <div className="text-[10px] text-rose-600">採購法第61條：逾30日將列為稽核缺失</div>
                    </div>
                    <span className="font-mono font-bold text-rose-700">{awardAnnouncementDeadline}</span>
                  </div>

                  <div className="p-3 bg-white rounded-xl border border-amber-200 flex items-center justify-between">
                    <div>
                      <div className="font-bold text-amber-900">廠商提出決標異議期限 (10日)</div>
                      <div className="text-[10px] text-amber-700">採購法第75條：接獲通知或公告次日起10日</div>
                    </div>
                    <span className="font-mono font-bold text-amber-700">{protestDeadline}</span>
                  </div>

                  <div className="p-3 bg-white rounded-xl border border-blue-200 flex items-center justify-between">
                    <div>
                      <div className="font-bold text-blue-900">機關函復異議最遲期限 (15日)</div>
                      <div className="text-[10px] text-blue-600">採購法第75條第2項：收受異議次日起15日內</div>
                    </div>
                    <span className="font-mono font-bold text-blue-700">{agencyReplyDeadline}</span>
                  </div>
                </div>
              </div>

              {/* Section B: Payment & 101 Suspension */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-4 bg-emerald-50/60 rounded-2xl border border-emerald-200 space-y-3">
                  <div className="font-bold text-emerald-900 text-sm">B. 廠商請款審核及付款時效</div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-emerald-800 font-semibold">收受廠商請款單據日：</span>
                    <input
                      type="date"
                      value={invoiceDate}
                      onChange={(e) => setInvoiceDate(e.target.value)}
                      className="px-2.5 py-1 bg-white border border-emerald-300 rounded-lg font-mono text-xs font-bold"
                    />
                  </div>
                  <div className="p-3 bg-white rounded-xl border border-emerald-200 flex items-center justify-between">
                    <div>
                      <div className="font-bold text-emerald-900">法定最遲撥款日 (15日內)</div>
                      <div className="text-[10px] text-emerald-700">採購法第73條之1（無特別約定時）</div>
                    </div>
                    <span className="font-mono font-bold text-emerald-700 text-sm">{paymentDeadline}</span>
                  </div>
                </div>

                <div className="p-4 bg-rose-50/60 rounded-2xl border border-rose-200 space-y-3">
                  <div className="font-bold text-rose-900 text-sm">C. 不良廠商停權通知異議 (§101)</div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-rose-800 font-semibold">停權通知函送達廠商日：</span>
                    <input
                      type="date"
                      value={suspensionNoticeDate}
                      onChange={(e) => setSuspensionNoticeDate(e.target.value)}
                      className="px-2.5 py-1 bg-white border border-rose-300 rounded-lg font-mono text-xs font-bold"
                    />
                  </div>
                  <div className="p-3 bg-white rounded-xl border border-rose-200 flex items-center justify-between">
                    <div>
                      <div className="font-bold text-rose-900">廠商提出異議屆滿日 (20日)</div>
                      <div className="text-[10px] text-rose-700">採購法第102條：未異議得刊登拒絕往來公報</div>
                    </div>
                    <span className="font-mono font-bold text-rose-700 text-sm">{suspensionProtestDeadline}</span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 5: Rules Reference */}
          {activeTab === 'rules' && (
            <div className="space-y-4">
              {/* Category filter chips */}
              <div className="flex flex-wrap items-center gap-1.5 pb-1">
                {categories.map(cat => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setRuleCategoryFilter(cat)}
                    className={`px-3 py-1 rounded-full text-[11px] font-bold transition-all ${
                      ruleCategoryFilter === cat
                        ? 'bg-indigo-600 text-white shadow-2xs'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {cat === 'all' ? '全部法規條目' : cat}
                  </button>
                ))}
              </div>

              <div className="space-y-3">
                {filteredRules.map(rule => (
                  <div key={rule.id} className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="font-bold text-slate-900 text-sm">{rule.title}</h4>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200 font-mono">
                          {rule.standardDays}
                        </span>
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                          {rule.category}
                        </span>
                      </div>
                    </div>
                    <div className="text-[11px] font-mono text-indigo-700 font-semibold">
                      條文依據：{rule.lawCitation}
                    </div>
                    <p className="text-slate-700 leading-relaxed text-xs">
                      {rule.ruleExplanation}
                    </p>
                    <div className="p-2.5 bg-white rounded-xl border border-slate-200 text-[11px] text-slate-600">
                      <span className="font-bold text-slate-800">實務防雷建議：</span>{rule.recommendation}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 6: Budget & Reimbursement Statutory Rules */}
          {activeTab === 'budget' && (
            <div className="space-y-3">
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl text-xs text-slate-700">
                <span className="font-bold text-slate-900">臺北市政府消防局主計與預算執行規範摘要：</span>
                涵蓋《預算法》第62/63條流用 20% 上限、經常門與資本門互用禁令、第72條跨年度保留、以及《採購法》第73條之1公款15日撥付期限與小額採購核銷限制。
              </div>

              {BUDGET_STATUTORY_RULES.map(rule => (
                <div key={rule.id} className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="font-bold text-slate-900 text-sm">{rule.title}</h4>
                    <div className="flex flex-wrap items-center gap-2 shrink-0 text-[11px] font-mono">
                      <span className="font-bold text-amber-800">{rule.standardDays}</span>
                      <span aria-hidden="true">·</span>
                      <span className="text-indigo-700 font-semibold">{rule.category}</span>
                    </div>
                  </div>
                  <div className="text-[11px] font-mono text-indigo-700 font-semibold">
                    條文依據：{rule.lawCitation}
                  </div>
                  <p className="text-slate-700 leading-relaxed text-xs">
                    {rule.ruleExplanation}
                  </p>
                  <div className="p-2.5 bg-white rounded-xl border border-slate-200 text-[11px] text-slate-600">
                    <span className="font-bold text-slate-800">電信股實務控管建議：</span>{rule.recommendation}
                  </div>
                </div>
              ))}
            </div>
          )}

        </div>

        {/* Footer */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-800 transition-colors"
          >
            關閉計算小助手
          </button>
        </div>

      </div>
    </div>
  );
};

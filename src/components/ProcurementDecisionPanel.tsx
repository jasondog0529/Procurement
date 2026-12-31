import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Copy, Download, FileText, Save } from 'lucide-react';
import type { ProcurementCase, ProcurementCategory } from '../types/procurement';
import type {
  AwardPrinciple,
  BudgetStatus,
  EvaluationMode,
  RestrictedClause,
  TenderMethod
} from '../services/procurementDecisionEngine';
import {
  AMOUNT_LEVEL_LABELS,
  AWARD_PRINCIPLE_LABELS,
  buildProcurementMemo,
  EVALUATION_MODE_LABELS,
  loadDecisionMemoState,
  saveDecisionMemoState,
  TENDER_METHOD_LABELS,
  type DecisionMemoState,
  type MemoFacts
} from '../services/procurementMemo';

interface Props {
  caseItem: ProcurementCase;
  canEdit?: boolean;
  onCreateDoc: (caseItem: ProcurementCase, title: string, bodyText: string, isFormal: boolean) => void;
}

const RESTRICTED_FACT_LABELS: Record<string, string> = {
  originalTenderMethod: '原招標方式',
  noBidOrNoQualifiedBid: '無廠商投標或無合格標情形',
  noMajorChange: '原定內容條件未重大改變確認',
  exclusiveRightOrSoleSupply: '專屬權利、獨家製造或供應事實',
  noSuitableAlternative: '無其他合適替代標的評估',
  unforeseeableEmergency: '不可預見緊急事故事實',
  cannotUseOpenOrSelectiveInTime: '無法以公開或選擇性招標適時辦理評估',
  necessaryScope: '緊急採購必要範圍',
  originalProcurement: '原有採購或原契約關係',
  compatibilityOrInteroperability: '相容或互通性需要',
  mustUseOriginalSupplier: '必須向原供應廠商採購理由',
  expansionStatedInOriginalDocuments: '原公告及文件已敘明後續擴充確認',
  expansionPeriodAmountOrQuantity: '擴充期間、金額或數量上限',
  eligibleServiceType: '專業、技術、資訊或社會福利服務類型',
  publicObjectiveSelection: '公開客觀評選程序',
  designCompetition: '設計競賽事實',
  publicSolicitationBasis: '公開徵求依據',
  eligibleNonprofitProductOrService: '特定非營利產品或勞務',
  providerQualification: '提供者資格',
  authorityRecognitionOrCaseReason: '主管機關認定或個案理由',
  clause: '款次',
  facts: '事實',
  legalBasis: '法源',
  manualConfirmed: '人工確認'
};

const RESTRICTED_FACT_KEYS: Record<RestrictedClause, string[]> = {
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

const inputClass = 'w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold text-slate-900 focus:ring-2 focus:ring-indigo-500 disabled:opacity-60';
const labelClass = 'block text-[11px] font-bold text-slate-600 mb-1';

function NumberField(props: {
  label: string;
  value?: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <label>
      <span className={labelClass}>{props.label}</span>
      <input
        type="number"
        min="0"
        value={props.value ?? 0}
        disabled={props.disabled}
        onChange={(event) => props.onChange(Math.max(0, Number(event.target.value) || 0))}
        className={inputClass}
      />
    </label>
  );
}

export const ProcurementDecisionPanel: React.FC<Props> = ({ caseItem, canEdit = true, onCreateDoc }) => {
  const [state, setState] = useState<DecisionMemoState>(() => loadDecisionMemoState(caseItem));
  const [savedAt, setSavedAt] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const built = useMemo(() => buildProcurementMemo(caseItem, state), [caseItem, state]);
  const result = built.result;
  const input = state.decisionInput;
  const standardAmount = input.amountCalculation.mode === 'standard' ? input.amountCalculation : null;

  const update = (patch: Partial<DecisionMemoState>) => setState((prev) => ({ ...prev, ...patch }));
  const updateInput = (patch: Partial<DecisionMemoState['decisionInput']>) =>
    setState((prev) => ({ ...prev, decisionInput: { ...prev.decisionInput, ...patch } }));
  const updateFact = (key: keyof MemoFacts, value: string) =>
    setState((prev) => ({ ...prev, facts: { ...prev.facts, [key]: value } }));

  const categoryAmount = (category: ProcurementCategory) =>
    input.categoryMix.find((item) => item.category === category)?.budgetAmount ?? 0;
  const setCategoryAmount = (category: ProcurementCategory, amount: number) => {
    const next = (['工程', '財物', '勞務'] as ProcurementCategory[]).map((item) => ({
      category: item,
      budgetAmount: item === category ? amount : categoryAmount(item)
    }));
    updateInput({ categoryMix: next });
  };

  const save = () => {
    saveDecisionMemoState(caseItem.id, state);
    setSavedAt(new Date().toLocaleTimeString('zh-TW'));
  };

  const copyMemo = async () => {
    await navigator.clipboard.writeText(built.bodyText);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const downloadMemo = () => {
    const blob = new Blob([built.bodyText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${built.title}.txt`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const restrictedClause = input.tender?.restrictedClause;
  const factFields: Array<[keyof MemoFacts, string, string]> = [
    ['origin', '需求緣起 *', '為什麼現在要辦？現況問題是什麼？'],
    ['scope', '採購範圍 *', '買什麼、數量、規格重點、履約期間與地點'],
    ['existingRelation', '與既有系統或契約關係 *', '新購、汰換、續約、擴充或銜接其他計畫；無則填「無」'],
    ['specialClauses', '特殊條款 *', '付款、保固、資安、個資、監督、驗收；無則填「無」'],
    ['budgetNote', '預算說明', '預算科目、門別、核定狀態、以前年度執行情形'],
    ['attachments', '附件對照 *', '每行一份附件，並說明證明哪一件事'],
    ['coSignUnits', '會辦單位 *', '資訊、會計、政風或其他單位；無則填「無」'],
    ['proposedAction', '擬辦 *', '核准後送誰、下一步做什麼']
  ];

  return (
    <div className="space-y-4">
      <div className="p-4 bg-indigo-50 border border-indigo-200 rounded-2xl">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h4 className="font-bold text-indigo-950 text-sm">採購決策表與 1-1 簽呈事實表</h4>
            <p className="text-[11px] text-indigo-700 mt-1">
              規則即時判斷；事實未齊只能產草稿。草稿先存本機，產出 Google Doc 後歸檔至 01_需求簽核。
            </p>
          </div>
          <span className={`px-3 py-1 rounded-full text-xs font-bold border ${built.isFormal ? 'bg-emerald-100 text-emerald-800 border-emerald-300' : 'bg-amber-100 text-amber-800 border-amber-300'}`}>
            {built.isFormal ? '可產正式版' : '草稿／待確認'}
          </span>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 mt-3 text-[11px]">
          <div className="p-2 bg-white rounded-xl border border-indigo-100">性質<br /><strong>{result.resolvedCategory ?? '待確認'}</strong></div>
          <div className="p-2 bg-white rounded-xl border border-indigo-100">採購金額<br /><strong>{result.procurementAmount?.toLocaleString('zh-TW') ?? '待確認'} 元</strong></div>
          <div className="p-2 bg-white rounded-xl border border-indigo-100">級距<br /><strong>{result.amountLevel ? AMOUNT_LEVEL_LABELS[result.amountLevel] : '待確認'}</strong></div>
          <div className="p-2 bg-white rounded-xl border border-indigo-100">等標期下限<br /><strong>{result.tenderPeriod.applicable ? `${result.tenderPeriod.legalMinimumDays} 日` : '不適用'}</strong></div>
        </div>
      </div>

      <section className="p-4 bg-white border border-slate-200 rounded-2xl space-y-3">
        <h5 className="font-bold text-slate-900 text-xs">一、採購性質與金額組成</h5>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {(['工程', '財物', '勞務'] as ProcurementCategory[]).map((category) => (
            <NumberField key={category} label={`${category}預算金額`} value={categoryAmount(category)} disabled={!canEdit} onChange={(value) => setCategoryAmount(category, value)} />
          ))}
        </div>
        {standardAmount ? (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <NumberField label="本期金額" value={standardAmount.baseAmount} disabled={!canEdit} onChange={(value) => updateInput({ amountCalculation: { ...standardAmount, baseAmount: value } })} />
            <NumberField label="選購金額" value={standardAmount.optionalAmount} disabled={!canEdit} onChange={(value) => updateInput({ amountCalculation: { ...standardAmount, optionalAmount: value } })} />
            <NumberField label="後續擴充金額" value={standardAmount.expansionAmount} disabled={!canEdit} onChange={(value) => updateInput({ amountCalculation: { ...standardAmount, expansionAmount: value } })} />
            {(standardAmount.expansionAmount ?? 0) > 0 && (
              <>
                <label><span className={labelClass}>擴充期間</span><input value={standardAmount.expansionPeriod ?? ''} disabled={!canEdit} onChange={(e) => updateInput({ amountCalculation: { ...standardAmount, expansionPeriod: e.target.value } })} className={inputClass} /></label>
                <label><span className={labelClass}>擴充上限</span><input value={standardAmount.expansionCeiling ?? ''} disabled={!canEdit} onChange={(e) => updateInput({ amountCalculation: { ...standardAmount, expansionCeiling: e.target.value } })} className={inputClass} /></label>
                <label className="flex items-center gap-2 pt-5 text-xs font-semibold"><input type="checkbox" checked={Boolean(standardAmount.expansionStatedInOriginalDocuments)} disabled={!canEdit} onChange={(e) => updateInput({ amountCalculation: { ...standardAmount, expansionStatedInOriginalDocuments: e.target.checked } })} />原文件已敘明擴充</label>
              </>
            )}
          </div>
        ) : (
          <p className="text-[11px] text-amber-700">本案已使用其他金額計算模式；批次 B 畫面先支援一般採購組成，其他模式保留引擎判斷結果。</p>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <NumberField label="可用預算" value={input.budget?.availableAmount} disabled={!canEdit} onChange={(value) => updateInput({ budget: { ...input.budget, availableAmount: value } })} />
          <label>
            <span className={labelClass}>預算狀態</span>
            <select value={input.budget?.status ?? 'approved'} disabled={!canEdit} onChange={(e) => updateInput({ budget: { ...input.budget, status: e.target.value as BudgetStatus } })} className={inputClass}>
              <option value="approved">已核定</option><option value="unapproved">未核定</option><option value="reserved">保留款</option><option value="advance_payment">墊付款</option><option value="multi_year">跨年度</option><option value="other">其他</option>
            </select>
          </label>
          <label><span className={labelClass}>預算差異理由</span><input value={input.budget?.differenceReason ?? ''} disabled={!canEdit} onChange={(e) => updateInput({ budget: { ...input.budget, differenceReason: e.target.value } })} className={inputClass} /></label>
        </div>
        <p className="text-[11px] text-slate-500">{result.amountCalculationTrace.join(' ')}</p>
      </section>

      <section className="p-4 bg-white border border-slate-200 rounded-2xl space-y-3">
        <h5 className="font-bold text-slate-900 text-xs">二、招標、決標與等標期</h5>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <label><span className={labelClass}>招標方式</span>
            <select value={input.tender?.selectedMethod ?? ''} disabled={!canEdit} onChange={(e) => updateInput({ tender: { ...input.tender, selectedMethod: e.target.value as TenderMethod } })} className={inputClass}>
              {Object.entries(TENDER_METHOD_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label><span className={labelClass}>決標原則</span>
            <select value={input.award?.principle ?? ''} disabled={!canEdit} onChange={(e) => updateInput({ award: { ...input.award, principle: e.target.value as AwardPrinciple } })} className={inputClass}>
              {Object.entries(AWARD_PRINCIPLE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label><span className={labelClass}>評選模式</span>
            <select value={input.award?.evaluationMode ?? 'none'} disabled={!canEdit} onChange={(e) => updateInput({ award: { ...input.award, evaluationMode: e.target.value as EvaluationMode } })} className={inputClass}>
              {Object.entries(EVALUATION_MODE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <NumberField label="擬訂等標期（日）" value={input.schedule?.proposedTenderPeriodDays} disabled={!canEdit} onChange={(value) => updateInput({ schedule: { ...input.schedule, proposedTenderPeriodDays: value } })} />
        </div>

        {input.tender?.selectedMethod === 'restricted' && (
          <div className="space-y-3 p-3 bg-amber-50 border border-amber-200 rounded-xl">
            <label className="block max-w-sm"><span className={labelClass}>限制性招標款次</span>
              <select value={restrictedClause ?? ''} disabled={!canEdit} onChange={(e) => updateInput({ tender: { ...input.tender, restrictedClause: e.target.value as RestrictedClause } })} className={inputClass}>
                <option value="">請選擇</option>
                {Object.keys(RESTRICTED_FACT_KEYS).map((clause) => <option key={clause} value={clause}>{clause}</option>)}
              </select>
            </label>
            {restrictedClause && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {RESTRICTED_FACT_KEYS[restrictedClause].map((key) => (
                  <label key={key}><span className={labelClass}>{RESTRICTED_FACT_LABELS[key] ?? key} *</span>
                    <input
                      value={typeof input.tender?.facts?.[key] === 'string' ? String(input.tender.facts[key]) : input.tender?.facts?.[key] === true ? '已確認' : ''}
                      disabled={!canEdit}
                      onChange={(e) => updateInput({ tender: { ...input.tender, facts: { ...input.tender?.facts, [key]: e.target.value } } })}
                      className={inputClass}
                    />
                  </label>
                ))}
              </div>
            )}
          </div>
        )}

        {(input.award?.evaluationMode === 'most_advantageous') && (
          <label className="block"><span className={labelClass}>最有利標異質性與不宜最低標理由 *</span>
            <textarea value={input.award.heterogeneousReason ?? ''} disabled={!canEdit} onChange={(e) => updateInput({ award: { ...input.award, heterogeneousReason: e.target.value } })} className={inputClass} rows={2} />
          </label>
        )}

        <div className="flex flex-wrap gap-4 text-xs font-semibold text-slate-700">
          <label className="flex items-center gap-2"><input type="checkbox" disabled={!canEdit} checked={Boolean(input.schedule?.reductions?.publicPreview?.confirmed)} onChange={(e) => updateInput({ schedule: { ...input.schedule, reductions: { ...input.schedule?.reductions, publicPreview: { confirmed: e.target.checked, noMajorChange: e.target.checked } } } })} />公開閱覽且未重大改變（-5，下限10）</label>
          <label className="flex items-center gap-2"><input type="checkbox" disabled={!canEdit} checked={Boolean(input.schedule?.reductions?.electronicDocumentAccess?.confirmed)} onChange={(e) => updateInput({ schedule: { ...input.schedule, reductions: { ...input.schedule?.reductions, electronicDocumentAccess: { confirmed: e.target.checked, statedInAnnouncement: e.target.checked } } } })} />電子領標（-3，下限5）</label>
          <label className="flex items-center gap-2"><input type="checkbox" disabled={!canEdit} checked={Boolean(input.schedule?.reductions?.electronicSubmission?.confirmed)} onChange={(e) => updateInput({ schedule: { ...input.schedule, reductions: { ...input.schedule?.reductions, electronicSubmission: { confirmed: e.target.checked, statedInDocuments: e.target.checked } } } })} />電子投標（-2，下限5）</label>
        </div>
        <p className="text-[11px] text-slate-500">{result.tenderPeriod.trace.join(' ')}</p>
      </section>

      <section className="p-4 bg-white border border-slate-200 rounded-2xl space-y-3">
        <h5 className="font-bold text-slate-900 text-xs">三、1-1 簽呈事實</h5>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {factFields.map(([key, label, placeholder]) => (
            <label key={key}><span className={labelClass}>{label}</span>
              <textarea value={state.facts[key]} disabled={!canEdit} placeholder={placeholder} onChange={(e) => updateFact(key, e.target.value)} className={inputClass} rows={key === 'attachments' ? 4 : 3} />
            </label>
          ))}
        </div>
      </section>

      {(result.validations.length > 0 || built.missingFacts.length > 0) && (
        <section className="p-4 bg-amber-50 border border-amber-200 rounded-2xl space-y-2">
          <h5 className="font-bold text-amber-900 text-xs flex items-center gap-2"><AlertTriangle className="w-4 h-4" />待確認與攔阻事項</h5>
          {result.validations.map((item, index) => (
            <p key={`${item.code}-${index}`} className={`text-[11px] ${item.severity === 'blocker' ? 'text-rose-700 font-bold' : 'text-amber-800'}`}>
              {item.severity === 'blocker' ? '攔阻' : item.severity === 'warning' ? '警告' : '提醒'}：{item.title}－{item.detail}
            </p>
          ))}
          {built.missingFacts.length > 0 && <p className="text-[11px] text-amber-800">缺漏：{built.missingFacts.join('、')}</p>}
        </section>
      )}

      <section className="p-4 bg-slate-50 border border-slate-200 rounded-2xl space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h5 className="font-bold text-slate-900 text-xs flex items-center gap-2"><FileText className="w-4 h-4" />簽呈預覽</h5>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={save} disabled={!canEdit} className="px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-bold flex items-center gap-1 disabled:opacity-50"><Save className="w-3.5 h-3.5" />存本機草稿</button>
            <button type="button" onClick={copyMemo} className="px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-bold flex items-center gap-1"><Copy className="w-3.5 h-3.5" />{copied ? '已複製' : '複製'}</button>
            <button type="button" onClick={downloadMemo} className="px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-bold flex items-center gap-1"><Download className="w-3.5 h-3.5" />下載 txt</button>
            <button type="button" disabled={!canEdit} onClick={() => { save(); onCreateDoc(caseItem, built.title, built.bodyText, built.isFormal); }} className="px-3 py-1.5 bg-indigo-600 text-white rounded-xl text-xs font-bold flex items-center gap-1 disabled:opacity-50"><CheckCircle2 className="w-3.5 h-3.5" />產生 Google Doc</button>
          </div>
        </div>
        {savedAt && <p className="text-[11px] text-emerald-700">已存本機草稿：{savedAt}</p>}
        <pre className="whitespace-pre-wrap text-xs leading-relaxed text-slate-800 bg-white border border-slate-200 rounded-xl p-4 max-h-[520px] overflow-y-auto">{built.bodyText}</pre>
      </section>
    </div>
  );
};

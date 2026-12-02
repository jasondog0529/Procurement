/**
 * @file src/components/AlertRadarView.tsx
 * @description 法定期限預警雷達面板。
 * 自動掃描所有進行中採購案件之 22 個節點，依「已逾期」、「7天內到期」、「即將預警」進行分級警示，並提供一鍵同步行事曆與設定 GAS 推播。
 */
import React, { useMemo, useState } from 'react';
import { ProcurementCase, StageId, TimelineNode } from '../types/procurement';
import { extractFiscalYearFromCaseNumber, getDaysDiff } from '../services/procurementDefaults';
import { 
  AlertTriangle, 
  Clock, 
  Calendar, 
  ShieldAlert, 
  CheckCircle2, 
  ChevronRight, 
  ExternalLink, 
  Send, 
  Bot,
  Scale
} from 'lucide-react';

interface AlertRadarViewProps {
  cases: ProcurementCase[];
  onSelectCase: (caseItem: ProcurementCase) => void;
  onOpenGasModal: () => void;
  onSyncAllCalendar: () => void;
  canSyncCalendar?: boolean;
  canExportWorkspace?: boolean;
}

interface AlertItem {
  caseItem: ProcurementCase;
  node: TimelineNode;
  diffDays: number;
}

export const AlertRadarView: React.FC<AlertRadarViewProps> = ({
  cases,
  onSelectCase,
  onOpenGasModal,
  onSyncAllCalendar,
  canSyncCalendar = true,
  canExportWorkspace = true
}) => {
  const [yearFilter, setYearFilter] = useState<string>('all');

  const availableYears = useMemo(() => {
    const set = new Set<number>();
    cases.forEach((c) => set.add(c.fiscalYear || extractFiscalYearFromCaseNumber(c.caseNumber)));
    return Array.from(set).sort((a, b) => b - a);
  }, [cases]);

  const filteredCases = useMemo(() => {
    if (yearFilter === 'all') return cases;
    return cases.filter(
      (c) => String(c.fiscalYear || extractFiscalYearFromCaseNumber(c.caseNumber)) === yearFilter
    );
  }, [cases, yearFilter]);

  // Aggregate all pending enabled nodes AND active follow-on expansion milestones across filtered cases
  const allAlerts: AlertItem[] = [];

  filteredCases.forEach(caseItem => {
    caseItem.nodes.forEach(node => {
      if (node.isEnabled && node.status !== 'completed' && node.status !== 'skipped' && node.targetDate) {
        const diff = getDaysDiff(node.targetDate);
        allAlerts.push({
          caseItem,
          node,
          diffDays: diff
        });
      }
    });

    if (
      caseItem.followOnExpansion?.enabled &&
      (caseItem.followOnExpansion.status === 'planned' || caseItem.followOnExpansion.status === 'in_progress')
    ) {
      (caseItem.followOnExpansion.milestones || []).forEach(m => {
        if (m.isEnabled !== false && m.status !== 'completed' && m.status !== 'skipped' && !m.actualDate && m.targetDate) {
          const diff = getDaysDiff(m.targetDate);
          allAlerts.push({
            caseItem,
            node: {
              code: m.code,
              stageId: 'stage_5_acceptance' as StageId,
              stageName: '驗收後後續擴充',
              name: `[後續擴充] ${m.name}`,
              description: m.description || m.notes || '',
              legalReference: caseItem.followOnExpansion?.statutoryBasis || '政府採購法第22條第1項第7款',
              isRequired: false,
              alertDaysAhead: 7,
              targetDate: m.targetDate,
              status: diff < 0 ? 'overdue' : diff <= 7 ? 'upcoming' : 'in_progress',
              isEnabled: true
            },
            diffDays: diff
          });
        }
      });
    }
  });

  // Sort by diffDays ascending (most overdue first)
  allAlerts.sort((a, b) => a.diffDays - b.diffDays);

  const overdueItems = allAlerts.filter(a => a.diffDays < 0);
  const imminentItems = allAlerts.filter(a => a.diffDays >= 0 && a.diffDays <= 7);
  const upcomingItems = allAlerts.filter(a => a.diffDays > 7 && a.diffDays <= 14);
  const safeItems = allAlerts.filter(a => a.diffDays > 14);

  return (
    <div className="space-y-6">
      {/* Top Warning Banner / Stats */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className={`p-3 rounded-xl ${
              overdueItems.length > 0 ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'
            }`}>
              <ShieldAlert className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <span>政府採購法定期程雷達監控中心</span>
                {overdueItems.length > 0 && (
                  <span className="px-2 py-0.5 rounded-md text-xs font-bold bg-rose-600 text-white font-mono tabular-nums">
                    {overdueItems.length} 項逾期
                  </span>
                )}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                即時追蹤《政府採購法》法定天數與驗收後後續擴充期程（含跨年度案件查核）
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={yearFilter}
              onChange={(e) => setYearFilter(e.target.value)}
              aria-label="篩選雷達年度"
              className="px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold text-slate-800 font-mono"
            >
              <option value="all">全部年度 ({cases.length})</option>
              {availableYears.map((y) => (
                <option key={y} value={String(y)}>
                  {y} 年度
                </option>
              ))}
            </select>

            {canExportWorkspace && (
              <button
                type="button"
                onClick={onOpenGasModal}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-xl text-xs font-bold transition-all border border-indigo-200"
              >
                <Bot className="w-4 h-4 shrink-0" />
                <span>設定 LINE / Telegram 晨報推播</span>
              </button>
            )}

            {canSyncCalendar && (
              <button
                type="button"
                onClick={onSyncAllCalendar}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition-all shadow-xs"
              >
                <Calendar className="w-4 h-4 shrink-0" />
                <span>將關鍵期限批次匯入 Google Calendar</span>
              </button>
            )}
          </div>
        </div>

        {/* 4 Cards Summary */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-5 pt-4 border-t border-slate-100">
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
            <div className="text-[11px] font-bold text-rose-700">法定逾期危急</div>
            <div className="text-2xl font-black text-rose-800 mt-1">{overdueItems.length}</div>
            <div className="text-[10px] text-rose-600 mt-0.5">可能面臨審計缺失</div>
          </div>

          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
            <div className="text-[11px] font-bold text-amber-700">7 天內即將到期</div>
            <div className="text-2xl font-black text-amber-800 mt-1">{imminentItems.length}</div>
            <div className="text-[10px] text-amber-600 mt-0.5">需儘速簽陳備辦</div>
          </div>

          <div className="p-3 rounded-xl bg-blue-50 border border-blue-200">
            <div className="text-[11px] font-bold text-blue-700">14 天內中程注意</div>
            <div className="text-2xl font-black text-blue-800 mt-1">{upcomingItems.length}</div>
            <div className="text-[10px] text-blue-600 mt-0.5">提早準備投標/驗收紀錄</div>
          </div>

          <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
            <div className="text-[11px] font-bold text-emerald-700">正常期程控管</div>
            <div className="text-2xl font-black text-emerald-800 mt-1">{safeItems.length}</div>
            <div className="text-[10px] text-emerald-600 mt-0.5">時間充裕</div>
          </div>
        </div>
      </div>

      {/* Overdue Section (If any) */}
      {overdueItems.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-rose-700 font-bold text-sm">
            <AlertTriangle className="w-4 h-4 text-rose-600" />
            <span>⚠️ 逾期案件節點清單（最高優先處理）</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {overdueItems.map(({ caseItem, node, diffDays }) => (
              <div 
                key={`${caseItem.id}-${node.code}`}
                onClick={() => onSelectCase(caseItem)}
                className="bg-white rounded-2xl p-4 border-2 border-rose-300 shadow-sm hover:shadow-md transition-all cursor-pointer group relative overflow-hidden"
              >
                <div className="absolute top-0 right-0 bg-rose-600 text-white font-mono text-[10px] font-bold px-3 py-1 rounded-bl-xl">
                  已逾期 {Math.abs(diffDays)} 天
                </div>

                <div className="flex flex-wrap items-center gap-2 mb-2 pr-20">
                  <span className="font-mono font-bold text-xs px-2 py-0.5 rounded bg-slate-100 text-slate-800 shrink-0">
                    {caseItem.caseNumber}
                  </span>
                  <span className="text-xs text-slate-500 truncate min-w-0 flex-1">
                    {caseItem.caseName}
                  </span>
                </div>

                <h4 className="text-sm font-bold text-slate-900 group-hover:text-rose-600 transition-colors mb-1">
                  {node.code} {node.name}
                </h4>

                <p className="text-xs text-slate-600 mb-3">
                  {node.description}
                </p>

                <div className="p-2.5 bg-rose-50 rounded-xl border border-rose-200 text-xs text-rose-900 space-y-1">
                  <div className="font-bold flex items-center gap-1">
                    <Scale className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                    <span>法定依據：{node.legalReference}</span>
                  </div>
                  <div className="text-[11px] text-rose-700">
                    💡 建議行動：請即刻檢視是否已逾法定時限，必要時簽陳機關首長同意展延或儘速辦理驗收決算。
                  </div>
                </div>

                <div className="mt-3 pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
                  <span>原預定期限：{node.targetDate}</span>
                  <span className="font-bold text-indigo-600 group-hover:translate-x-1 transition-transform inline-flex items-center gap-1">
                    開啟案件詳情 <ChevronRight className="w-3.5 h-3.5" />
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Imminent Section (<= 7 days) */}
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-amber-800 font-bold text-sm">
          <Clock className="w-4 h-4 text-amber-600" />
          <span>🔔 7 天內即將到期節點（即時提醒）</span>
        </div>

        {imminentItems.length === 0 ? (
          <div className="bg-white p-6 rounded-2xl border text-center text-xs text-slate-400">
            未來 7 天內無即將到期之採購節點
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {imminentItems.map(({ caseItem, node, diffDays }) => (
              <div 
                key={`${caseItem.id}-${node.code}`}
                onClick={() => onSelectCase(caseItem)}
                className="bg-white rounded-2xl p-4 border border-amber-300 shadow-2xs hover:shadow-md transition-all cursor-pointer group"
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="font-mono font-bold text-xs px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                    {caseItem.caseNumber}
                  </span>
                  <span className="font-bold text-xs px-2 py-0.5 rounded-full bg-amber-500 text-white">
                    剩餘 {diffDays} 天
                  </span>
                </div>

                <h4 className="text-sm font-bold text-slate-900 group-hover:text-indigo-600 transition-colors mb-1 truncate">
                  {node.code} {node.name}
                </h4>

                <div className="text-xs text-slate-500 truncate mb-2">
                  {caseItem.caseName}
                </div>

                <div className="p-2 bg-slate-50 rounded-lg text-xs text-slate-600 mb-3 space-y-1">
                  <div className="font-medium text-[11px] text-slate-700">法定依據：{node.legalReference}</div>
                  <div className="text-[11px] text-slate-500">截止日：{node.targetDate}</div>
                </div>

                <div className="flex items-center justify-between text-xs text-slate-500 pt-2 border-t border-slate-100">
                  <span>得標廠商：{caseItem.contractorName || '招標中'}</span>
                  <span className="font-semibold text-indigo-600 inline-flex items-center gap-0.5">
                    查看 <ChevronRight className="w-3.5 h-3.5" />
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Upcoming Section (8 ~ 14 days) */}
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-slate-700 font-bold text-sm">
          <Calendar className="w-4 h-4 text-blue-600" />
          <span>📅 14 天內預定進行之里程碑</span>
        </div>

        {upcomingItems.length === 0 ? (
          <div className="bg-white p-4 rounded-xl border text-center text-xs text-slate-400">
            未來 8~14 天內無其他排程節點
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
            {upcomingItems.map(({ caseItem, node, diffDays }) => (
              <div 
                key={`${caseItem.id}-${node.code}`}
                onClick={() => onSelectCase(caseItem)}
                className="p-3.5 hover:bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-4 cursor-pointer text-xs"
              >
                <div className="flex items-start sm:items-center gap-2.5 sm:gap-3 min-w-0">
                  <span className="font-mono font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-700 shrink-0">
                    {caseItem.caseNumber}
                  </span>
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900">{node.code} {node.name}</div>
                    <div className="text-slate-500 truncate">{caseItem.caseName}</div>
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                  <span className="text-slate-500 font-mono">{node.targetDate}</span>
                  <span className="px-2 py-0.5 rounded-full font-bold bg-blue-50 text-blue-700 border border-blue-200">
                    剩餘 {diffDays} 天
                  </span>
                  <ChevronRight className="w-4 h-4 text-slate-400" />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

    </div>
  );
};

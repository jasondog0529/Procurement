/**
 * @file src/components/MasterTableView.tsx
 * @description 總庫視覺化報表 (Sheet) 整合檢視元件。
 * 合併「案件總庫清單」與「動態視覺化分析 (Sheet Analytics)」：
 * - 上方精簡多維度篩選列（會計年度、採購類別、承辦人員、採購階段、關鍵字搜尋）與圖表開關
 * - 4 項核心指標 KPI 條（tabular-nums 垂直對齊）
 * - 可收合 D3.js 動態視覺化分析區（頁籤切換：月度現金流 S-Curve／經常資本門對比 ＆ 5大階段點擊漏斗／類別占比圓環）
 * - 桌機高密度可排序總控表 ＋ 手機/PWA 響應式卡片清單（支援詳情、分期核銷、編輯、刪除與 Drive 直達）
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as d3 from 'd3';
import {
  ArrowUpDown,
  BarChart3,
  ChevronDown,
  ChevronUp,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FolderOpen,
  FolderSearch,
  GitBranch,
  History,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  Sheet,
  Trash2,
  TrendingUp
} from 'lucide-react';
import { BudgetItem, ProcurementCase, StageId } from '../types/procurement';
import { computeBudgetSummary, computeCaseReimbursementStats } from '../services/budgetDefaults';
import {
  STAGES,
  extractFiscalYearFromCaseNumber,
  isCaseUncompletedForCarryover
} from '../services/procurementDefaults';

interface MasterTableViewProps {
  cases: ProcurementCase[];
  budgets?: BudgetItem[];
  createdSheetUrl?: string;
  onSelectCase: (caseItem: ProcurementCase, tab?: 'overview' | 'billing' | 'expansion') => void;
  onEditCase: (caseItem: ProcurementCase) => void;
  onDeleteCase: (caseId: string) => void;
  onExportGoogleSheet: () => void;
  onSyncSheetCaseMaster?: () => void;
  onImportCarryoverCase?: () => void;
  onAuditOtherYearCases?: (targetFiscalYear?: number) => void;
  isSheetExporting?: boolean;
  canCreateCase?: boolean;
  canEditCase?: (caseItem: ProcurementCase) => boolean;
  canDeleteCase?: boolean;
  canExportWorkspace?: boolean;
}

type SortKey = 'caseNumber' | 'budgetAmount' | 'awardAmount' | 'reimbursed' | 'progressPercentage';
type LeftChartTab = 'cashflow' | 'account_type';
type RightChartTab = 'stage' | 'category';

interface MonthlyCashflowPoint {
  month: string;
  planned: number;
  reimbursed: number;
  cumulativePlanned: number;
  cumulativeReimbursed: number;
  installmentCount: number;
}

interface StageBucket {
  stageId: StageId;
  stageName: string;
  shortLabel: string;
  count: number;
  budgetTotal: number;
  reimbursedTotal: number;
  color: string;
}

interface CategoryBucket {
  category: '勞務' | '財物' | '工程';
  count: number;
  budgetTotal: number;
  reimbursedTotal: number;
  color: string;
}

const STAGE_COLOR_MAP: Record<StageId, string> = {
  stage_1_prep: '#10b981',
  stage_2_tender: '#2563eb',
  stage_3_award: '#7c3aed',
  stage_4_execution: '#d97706',
  stage_5_acceptance: '#e11d48'
};

const STAGE_SHORT_MAP: Record<StageId, string> = {
  stage_1_prep: '1. 準備需求',
  stage_2_tender: '2. 招標階段',
  stage_3_award: '3. 決標階段',
  stage_4_execution: '4. 履約管理',
  stage_5_acceptance: '5. 驗收結案'
};

const CATEGORY_COLOR_MAP: Record<'勞務' | '財物' | '工程', string> = {
  勞務: '#2563eb',
  財物: '#7c3aed',
  工程: '#d97706'
};

function formatCompactMoney(amount: number): string {
  if (amount >= 100000000) return `${(amount / 100000000).toFixed(2)}億`;
  if (amount >= 10000) return `${Math.round(amount / 10000).toLocaleString()}萬`;
  return amount.toLocaleString();
}

export const MasterTableView: React.FC<MasterTableViewProps> = ({
  cases,
  budgets = [],
  createdSheetUrl,
  onSelectCase,
  onEditCase,
  onDeleteCase,
  onExportGoogleSheet,
  onSyncSheetCaseMaster,
  onImportCarryoverCase,
  onAuditOtherYearCases,
  isSheetExporting = false,
  canCreateCase = true,
  canEditCase,
  canDeleteCase = true,
  canExportWorkspace = true
}) => {
  const [yearFilter, setYearFilter] = useState<string>('all');
  const [specialFilter, setSpecialFilter] = useState<'all' | 'carryover_uncompleted' | 'follow_on'>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | '勞務' | '財物' | '工程'>('all');
  const [assigneeFilter, setAssigneeFilter] = useState<string>('all');
  const [stageFilter, setStageFilter] = useState<StageId | 'all'>('all');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [sortKey, setSortKey] = useState<SortKey>('caseNumber');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [showCharts, setShowCharts] = useState<boolean>(true);
  const [leftChartTab, setLeftChartTab] = useState<LeftChartTab>('cashflow');
  const [rightChartTab, setRightChartTab] = useState<RightChartTab>('stage');

  const cashflowContainerRef = useRef<HTMLDivElement | null>(null);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const donutContainerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidths, setContainerWidths] = useState({
    cashflow: 540,
    stage: 400,
    donut: 172
  });

  const [tooltip, setTooltip] = useState<{
    visible: boolean;
    x: number;
    y: number;
    title: string;
    lines: string[];
  }>({ visible: false, x: 0, y: 0, title: '', lines: [] });

  useEffect(() => {
    if (!showCharts) return;
    const updateWidths = () => {
      setContainerWidths({
        cashflow: Math.max(260, cashflowContainerRef.current?.clientWidth || 540),
        stage: Math.max(240, stageContainerRef.current?.clientWidth || 400),
        donut: Math.max(150, Math.min(184, donutContainerRef.current?.clientWidth || 172))
      });
    };
    updateWidths();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateWidths) : null;
    if (observer) {
      if (cashflowContainerRef.current) observer.observe(cashflowContainerRef.current);
      if (stageContainerRef.current) observer.observe(stageContainerRef.current);
      if (donutContainerRef.current) observer.observe(donutContainerRef.current);
    }
    window.addEventListener('resize', updateWidths);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateWidths);
    };
  }, [showCharts, leftChartTab, rightChartTab]);

  const availableYears = useMemo(() => {
    const set = new Set<number>();
    cases.forEach((c) => set.add(c.fiscalYear || extractFiscalYearFromCaseNumber(c.caseNumber)));
    budgets.forEach((b) => set.add(b.fiscalYear));
    return Array.from(set).sort((a, b) => b - a);
  }, [cases, budgets]);

  const availableAssignees = useMemo(() => {
    const set = new Set<string>();
    cases.forEach((c) => {
      const name = (c.assignedToName || c.assignedToEmail || c.createdByName || '').trim();
      if (name) set.add(name);
    });
    return Array.from(set).sort();
  }, [cases]);

  const baseFilteredCases = useMemo(() => {
    const kw = searchTerm.trim().toLowerCase();
    return cases.filter((c) => {
      const caseYr = c.fiscalYear || extractFiscalYearFromCaseNumber(c.caseNumber);
      if (yearFilter !== 'all' && String(caseYr) !== yearFilter) return false;
      if (specialFilter === 'carryover_uncompleted' && !c.isCarryover && !isCaseUncompletedForCarryover(c)) {
        return false;
      }
      if (specialFilter === 'follow_on' && !c.followOnExpansion?.enabled && !c.hasFollowOnExpansion) {
        return false;
      }
      if (categoryFilter !== 'all' && c.category !== categoryFilter) return false;
      const ownerName = (c.assignedToName || c.assignedToEmail || c.createdByName || '').trim();
      if (assigneeFilter !== 'all' && ownerName !== assigneeFilter) return false;
      if (kw) {
        const linkedBudget = budgets.find((b) => b.id === c.budgetItemId);
        const hay = `${c.caseNumber} ${c.caseName} ${c.contractorName || ''} ${linkedBudget?.budgetCode || ''} ${ownerName} ${c.parentCaseNumber || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }, [cases, budgets, yearFilter, specialFilter, categoryFilter, assigneeFilter, searchTerm]);

  const filteredCases = useMemo(() => {
    if (stageFilter === 'all') return baseFilteredCases;
    return baseFilteredCases.filter((c) => c.currentStageId === stageFilter);
  }, [baseFilteredCases, stageFilter]);

  const filteredBudgets = useMemo(() => {
    return budgets.filter((b) => yearFilter === 'all' || String(b.fiscalYear) === yearFilter);
  }, [budgets, yearFilter]);

  const kpis = useMemo(() => {
    let totalCaseBudget = 0;
    let totalAward = 0;
    let totalReimbursed = 0;
    let totalSavings = 0;
    let progressSum = 0;

    filteredCases.forEach((c) => {
      totalCaseBudget += c.budgetAmount || 0;
      const stats = computeCaseReimbursementStats(c);
      totalReimbursed += stats.totalReimbursed;
      if (c.awardAmount && c.awardAmount > 0) {
        totalAward += c.awardAmount;
        if (c.budgetAmount > c.awardAmount) {
          totalSavings += c.budgetAmount - c.awardAmount;
        }
      }
      progressSum += c.progressPercentage || 0;
    });

    const totalApprovedBudget = filteredBudgets.reduce(
      (sum, b) => sum + b.approvedAmount + b.adjustedAmount,
      0
    );
    const budgetDenominator = totalApprovedBudget > 0 ? totalApprovedBudget : totalCaseBudget;
    const commitRate =
      budgetDenominator > 0 ? Math.round((totalCaseBudget / budgetDenominator) * 1000) / 10 : 0;
    const executionRate =
      budgetDenominator > 0 ? Math.round((totalReimbursed / budgetDenominator) * 1000) / 10 : 0;
    const avgProgress =
      filteredCases.length > 0 ? Math.round((progressSum / filteredCases.length) * 10) / 10 : 0;

    return {
      caseCount: filteredCases.length,
      avgProgress,
      totalApprovedBudget,
      totalCaseBudget,
      commitRate,
      totalAward,
      totalSavings,
      totalReimbursed,
      executionRate
    };
  }, [filteredCases, filteredBudgets]);

  const monthlyCashflow = useMemo<MonthlyCashflowPoint[]>(() => {
    const map = new Map<string, { planned: number; reimbursed: number; count: number }>();
    filteredCases.forEach((c) => {
      (c.installments || []).forEach((inst) => {
        const dateStr = inst.reimbursedDate || inst.dueDate || '';
        const ym = dateStr.length >= 7 ? dateStr.slice(0, 7) : '';
        if (!ym) return;
        const curr = map.get(ym) || { planned: 0, reimbursed: 0, count: 0 };
        curr.planned += inst.plannedAmount || 0;
        curr.reimbursed += inst.reimbursedAmount || 0;
        curr.count += 1;
        map.set(ym, curr);
      });
    });

    const sortedMonths = Array.from(map.keys()).sort();
    let cumPlanned = 0;
    let cumReimbursed = 0;

    return sortedMonths.map((month) => {
      const entry = map.get(month)!;
      cumPlanned += entry.planned;
      cumReimbursed += entry.reimbursed;
      return {
        month,
        planned: entry.planned,
        reimbursed: entry.reimbursed,
        cumulativePlanned: cumPlanned,
        cumulativeReimbursed: cumReimbursed,
        installmentCount: entry.count
      };
    });
  }, [filteredCases]);

  const stageBuckets = useMemo<StageBucket[]>(() => {
    return STAGES.map((st) => {
      const matched = baseFilteredCases.filter((c) => c.currentStageId === st.id);
      const budgetTotal = matched.reduce((acc, c) => acc + (c.budgetAmount || 0), 0);
      const reimbursedTotal = matched.reduce(
        (acc, c) => acc + computeCaseReimbursementStats(c).totalReimbursed,
        0
      );
      return {
        stageId: st.id,
        stageName: st.name,
        shortLabel: STAGE_SHORT_MAP[st.id],
        count: matched.length,
        budgetTotal,
        reimbursedTotal,
        color: STAGE_COLOR_MAP[st.id]
      };
    });
  }, [baseFilteredCases]);

  const categoryBuckets = useMemo<CategoryBucket[]>(() => {
    const categories: Array<'勞務' | '財物' | '工程'> = ['勞務', '財物', '工程'];
    return categories.map((cat) => {
      const matched = filteredCases.filter((c) => c.category === cat);
      const budgetTotal = matched.reduce((acc, c) => acc + (c.budgetAmount || 0), 0);
      const reimbursedTotal = matched.reduce(
        (acc, c) => acc + computeCaseReimbursementStats(c).totalReimbursed,
        0
      );
      return {
        category: cat,
        count: matched.length,
        budgetTotal,
        reimbursedTotal,
        color: CATEGORY_COLOR_MAP[cat]
      };
    });
  }, [filteredCases]);

  const accountComparison = useMemo(() => {
    const types: Array<'經常門' | '資本門'> = ['經常門', '資本門'];
    return types.map((accountType) => {
      const items = filteredBudgets.filter((b) => b.accountType === accountType);
      let totalBudget = 0;
      let committed = 0;
      let reimbursed = 0;
      items.forEach((b) => {
        const s = computeBudgetSummary(b, cases);
        totalBudget += s.totalBudget;
        committed += s.committedAmount;
        reimbursed += s.reimbursedAmount;
      });
      const commitRate = totalBudget > 0 ? Math.min(100, Math.round((committed / totalBudget) * 1000) / 10) : 0;
      const execRate = totalBudget > 0 ? Math.min(100, Math.round((reimbursed / totalBudget) * 1000) / 10) : 0;
      return {
        accountType,
        count: items.length,
        totalBudget,
        committed,
        reimbursed,
        commitRate,
        execRate
      };
    });
  }, [filteredBudgets, cases]);

  const sortedCases = useMemo(() => {
    const rows = [...filteredCases];
    rows.sort((a, b) => {
      let va: string | number = 0;
      let vb: string | number = 0;
      if (sortKey === 'caseNumber') {
        va = a.caseNumber;
        vb = b.caseNumber;
      } else if (sortKey === 'budgetAmount') {
        va = a.budgetAmount || 0;
        vb = b.budgetAmount || 0;
      } else if (sortKey === 'awardAmount') {
        va = a.awardAmount || 0;
        vb = b.awardAmount || 0;
      } else if (sortKey === 'reimbursed') {
        va = computeCaseReimbursementStats(a).totalReimbursed;
        vb = computeCaseReimbursementStats(b).totalReimbursed;
      } else {
        va = a.progressPercentage || 0;
        vb = b.progressPercentage || 0;
      }
      if (typeof va === 'string' && typeof vb === 'string') {
        return sortDir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va);
      }
      return sortDir === 'asc' ? Number(va) - Number(vb) : Number(vb) - Number(va);
    });
    return rows;
  }, [filteredCases, sortKey, sortDir]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'caseNumber' ? 'asc' : 'desc');
    }
  };

  // D3 Chart 1: Compact Monthly Cashflow & S-Curve (206px)
  const cashflowSvgRef = useRef<SVGSVGElement | null>(null);
  useEffect(() => {
    if (!showCharts || leftChartTab !== 'cashflow') return;
    const svgEl = cashflowSvgRef.current;
    if (!svgEl) return;
    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    if (monthlyCashflow.length === 0) return;

    const width = containerWidths.cashflow;
    const height = 206;
    const margin = { top: 14, right: 48, bottom: 28, left: 48 };
    const innerW = Math.max(120, width - margin.left - margin.right);
    const innerH = height - margin.top - margin.bottom;

    svg.attr('viewBox', `0 0 ${width} ${height}`).attr('width', width).attr('height', height);
    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    const x0 = d3
      .scaleBand()
      .domain(monthlyCashflow.map((d) => d.month))
      .range([0, innerW])
      .padding(0.28);

    const x1 = d3
      .scaleBand()
      .domain(['planned', 'reimbursed'])
      .range([0, x0.bandwidth()])
      .padding(0.12);

    const maxBar = d3.max(monthlyCashflow, (d) => Math.max(d.planned, d.reimbursed)) || 1;
    const maxCum = d3.max(monthlyCashflow, (d) => Math.max(d.cumulativePlanned, d.cumulativeReimbursed)) || 1;

    const yBar = d3.scaleLinear().domain([0, maxBar * 1.15]).nice().range([innerH, 0]);
    const yCum = d3.scaleLinear().domain([0, maxCum * 1.15]).nice().range([innerH, 0]);

    g.append('g')
      .attr('class', 'grid')
      .call(d3.axisLeft(yBar).ticks(4).tickSize(-innerW).tickFormat(() => ''))
      .selectAll('line')
      .attr('stroke', '#e2e8f0')
      .attr('stroke-dasharray', '3,3');
    g.select('.grid path.domain').remove();

    g.append('g')
      .attr('transform', `translate(0,${innerH})`)
      .call(
        d3.axisBottom(x0).tickFormat((val: string) => {
          const step = monthlyCashflow.length > 8 ? 2 : 1;
          const idx = monthlyCashflow.findIndex((m) => m.month === val);
          return idx % step === 0 ? val.slice(2) : '';
        })
      )
      .call((ax) => ax.select('.domain').attr('stroke', '#cbd5e1'))
      .selectAll('text')
      .attr('font-size', '10px')
      .attr('fill', '#64748b')
      .attr('font-family', 'JetBrains Mono, monospace');

    g.append('g')
      .call(d3.axisLeft(yBar).ticks(4).tickFormat((d) => `${Math.round(Number(d) / 10000)}萬`))
      .call((ax) => ax.select('.domain').remove())
      .selectAll('text')
      .attr('font-size', '10px')
      .attr('fill', '#64748b')
      .attr('font-family', 'JetBrains Mono, monospace');

    g.append('g')
      .attr('transform', `translate(${innerW},0)`)
      .call(d3.axisRight(yCum).ticks(4).tickFormat((d) => `${Math.round(Number(d) / 10000)}萬`))
      .call((ax) => ax.select('.domain').remove())
      .selectAll('text')
      .attr('font-size', '10px')
      .attr('fill', '#4f46e5')
      .attr('font-family', 'JetBrains Mono, monospace');

    const groups = g
      .selectAll('.month-group')
      .data(monthlyCashflow)
      .enter()
      .append('g')
      .attr('transform', (d) => `translate(${x0(d.month)},0)`);

    groups
      .append('rect')
      .attr('x', x1('planned') || 0)
      .attr('y', (d) => yBar(d.planned))
      .attr('width', x1.bandwidth())
      .attr('height', (d) => Math.max(0, innerH - yBar(d.planned)))
      .attr('rx', 2)
      .attr('fill', '#cbd5e1');

    groups
      .append('rect')
      .attr('x', x1('reimbursed') || 0)
      .attr('y', (d) => yBar(d.reimbursed))
      .attr('width', x1.bandwidth())
      .attr('height', (d) => Math.max(0, innerH - yBar(d.reimbursed)))
      .attr('rx', 2)
      .attr('fill', '#10b981');

    const line = d3
      .line<MonthlyCashflowPoint>()
      .x((d) => (x0(d.month) || 0) + x0.bandwidth() / 2)
      .y((d) => yCum(d.cumulativeReimbursed))
      .curve(d3.curveMonotoneX);

    g.append('path')
      .datum(monthlyCashflow)
      .attr('fill', 'none')
      .attr('stroke', '#4f46e5')
      .attr('stroke-width', 2)
      .attr('d', line);

    g.selectAll('.cum-dot')
      .data(monthlyCashflow)
      .enter()
      .append('circle')
      .attr('cx', (d) => (x0(d.month) || 0) + x0.bandwidth() / 2)
      .attr('cy', (d) => yCum(d.cumulativeReimbursed))
      .attr('r', 3)
      .attr('fill', '#4f46e5')
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 1.5);

    groups
      .append('rect')
      .attr('x', 0)
      .attr('y', 0)
      .attr('width', x0.bandwidth())
      .attr('height', innerH)
      .attr('fill', 'transparent')
      .style('cursor', 'crosshair')
      .on('mousemove', (event, d) => {
        setTooltip({
          visible: true,
          x: event.clientX,
          y: event.clientY,
          title: `${d.month} 月（共 ${d.installmentCount} 期）`,
          lines: [
            `當月契約應付：NT$ ${d.planned.toLocaleString()}`,
            `當月實支核銷：NT$ ${d.reimbursed.toLocaleString()}`,
            `累計實支總額：NT$ ${d.cumulativeReimbursed.toLocaleString()}`
          ]
        });
      })
      .on('mouseleave', () => setTooltip((prev) => ({ ...prev, visible: false })));
  }, [monthlyCashflow, containerWidths.cashflow, showCharts, leftChartTab]);

  // D3 Chart 2: Compact 5 Stages Horizontal Funnel (206px, clickable)
  const stageSvgRef = useRef<SVGSVGElement | null>(null);
  useEffect(() => {
    if (!showCharts || rightChartTab !== 'stage') return;
    const svgEl = stageSvgRef.current;
    if (!svgEl) return;
    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    const width = containerWidths.stage;
    const height = 206;
    const margin = { top: 4, right: 82, bottom: 6, left: 78 };
    const innerW = Math.max(90, width - margin.left - margin.right);
    const innerH = height - margin.top - margin.bottom;

    svg.attr('viewBox', `0 0 ${width} ${height}`).attr('width', width).attr('height', height);
    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    const y = d3
      .scaleBand()
      .domain(stageBuckets.map((d) => d.shortLabel))
      .range([0, innerH])
      .padding(0.28);

    const maxBudget = d3.max(stageBuckets, (d) => d.budgetTotal) || 1;
    const x = d3.scaleLinear().domain([0, maxBudget]).nice().range([0, innerW]);

    g.append('g')
      .call(d3.axisLeft(y).tickSize(0))
      .call((ax) => ax.select('.domain').remove())
      .selectAll('text')
      .attr('font-size', '11px')
      .attr('font-weight', '600')
      .attr('fill', (label) => {
        const matched = stageBuckets.find((s) => s.shortLabel === label);
        if (stageFilter !== 'all' && matched?.stageId === stageFilter) return '#4f46e5';
        return '#334155';
      });

    const rows = g
      .selectAll('.stage-row')
      .data(stageBuckets)
      .enter()
      .append('g')
      .style('cursor', 'pointer')
      .on('click', (_, d) => {
        setStageFilter((prev) => (prev === d.stageId ? 'all' : d.stageId));
      })
      .on('mousemove', (event, d) => {
        setTooltip({
          visible: true,
          x: event.clientX,
          y: event.clientY,
          title: `${d.stageName}（點擊切換篩選）`,
          lines: [
            `案件數量：${d.count} 件`,
            `階段預算總額：NT$ ${d.budgetTotal.toLocaleString()}`,
            `已累計核銷：NT$ ${d.reimbursedTotal.toLocaleString()}`
          ]
        });
      })
      .on('mouseleave', () => setTooltip((prev) => ({ ...prev, visible: false })));

    rows
      .append('rect')
      .attr('x', 0)
      .attr('y', (d) => y(d.shortLabel) || 0)
      .attr('width', innerW)
      .attr('height', y.bandwidth())
      .attr('rx', 5)
      .attr('fill', (d) => (stageFilter === d.stageId ? '#eef2ff' : '#f1f5f9'))
      .attr('stroke', (d) => (stageFilter === d.stageId ? '#6366f1' : 'transparent'))
      .attr('stroke-width', 1.5);

    rows
      .append('rect')
      .attr('x', 0)
      .attr('y', (d) => y(d.shortLabel) || 0)
      .attr('width', (d) => (d.budgetTotal > 0 ? Math.max(4, x(d.budgetTotal)) : 0))
      .attr('height', y.bandwidth())
      .attr('rx', 5)
      .attr('fill', (d) => d.color)
      .attr('opacity', (d) => (stageFilter === 'all' || stageFilter === d.stageId ? 0.9 : 0.35));

    rows
      .append('text')
      .attr('x', innerW + 6)
      .attr('y', (d) => (y(d.shortLabel) || 0) + y.bandwidth() / 2 + 4)
      .attr('font-size', '10.5px')
      .attr('font-weight', '700')
      .attr('font-family', 'JetBrains Mono, monospace')
      .attr('fill', '#334155')
      .text((d) => `${d.count}件 · ${formatCompactMoney(d.budgetTotal)}`);
  }, [stageBuckets, stageFilter, containerWidths.stage, showCharts, rightChartTab]);

  // D3 Chart 3: Compact Category Donut (172px)
  const donutSvgRef = useRef<SVGSVGElement | null>(null);
  useEffect(() => {
    if (!showCharts || rightChartTab !== 'category') return;
    const svgEl = donutSvgRef.current;
    if (!svgEl) return;
    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    const size = containerWidths.donut;
    const radius = size / 2 - 6;
    svg.attr('viewBox', `0 0 ${size} ${size}`).attr('width', size).attr('height', size);

    const g = svg.append('g').attr('transform', `translate(${size / 2},${size / 2})`);
    const total = categoryBuckets.reduce((sum, b) => sum + b.budgetTotal, 0);

    if (total === 0) {
      g.append('circle')
        .attr('r', radius * 0.78)
        .attr('fill', 'none')
        .attr('stroke', '#e2e8f0')
        .attr('stroke-width', radius * 0.28);
      g.append('text')
        .attr('text-anchor', 'middle')
        .attr('dy', '0.35em')
        .attr('font-size', '11px')
        .attr('fill', '#94a3b8')
        .text('無預算資料');
      return;
    }

    const pie = d3
      .pie<CategoryBucket>()
      .value((d) => d.budgetTotal)
      .sort(null);

    const arc = d3
      .arc<d3.PieArcDatum<CategoryBucket>>()
      .innerRadius(radius * 0.6)
      .outerRadius(radius);

    g.selectAll('path')
      .data(pie(categoryBuckets.filter((b) => b.budgetTotal > 0)))
      .enter()
      .append('path')
      .attr('d', arc)
      .attr('fill', (d) => d.data.color)
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 2)
      .style('cursor', 'pointer')
      .on('click', (_, d) => {
        setCategoryFilter((prev) => (prev === d.data.category ? 'all' : d.data.category));
      })
      .on('mousemove', (event, d) => {
        const pct = total > 0 ? Math.round((d.data.budgetTotal / total) * 1000) / 10 : 0;
        setTooltip({
          visible: true,
          x: event.clientX,
          y: event.clientY,
          title: `${d.data.category}採購（${pct}%）`,
          lines: [
            `案件數量：${d.data.count} 件`,
            `採購預算：NT$ ${d.data.budgetTotal.toLocaleString()}`,
            `實支核銷：NT$ ${d.data.reimbursedTotal.toLocaleString()}`
          ]
        });
      })
      .on('mouseleave', () => setTooltip((prev) => ({ ...prev, visible: false })));

    g.append('text')
      .attr('text-anchor', 'middle')
      .attr('dy', '-0.25em')
      .attr('font-size', '10px')
      .attr('fill', '#64748b')
      .text('案件預算');

    g.append('text')
      .attr('text-anchor', 'middle')
      .attr('dy', '1.1em')
      .attr('font-size', '12px')
      .attr('font-weight', '800')
      .attr('font-family', 'JetBrains Mono, monospace')
      .attr('fill', '#0f172a')
      .text(formatCompactMoney(total));
  }, [categoryBuckets, containerWidths.donut, showCharts, rightChartTab]);

  const handleExportCSV = () => {
    const headers = [
      '會計年度',
      '採購案號',
      '採購名稱',
      '採購類別',
      '預算金額(NTD)',
      '決標金額(NTD)',
      '累計核銷(NTD)',
      '得標廠商',
      '目前階段',
      '下一個截止節點',
      '預計截止日',
      '距離天數',
      '完成進度(%)',
      'Google Drive 連結'
    ];

    const rows = sortedCases.map((c) => {
      const billing = computeCaseReimbursementStats(c);
      return [
        c.fiscalYear || 115,
        `"${c.caseNumber}"`,
        `"${c.caseName.replace(/"/g, '""')}"`,
        `"${c.category}"`,
        c.budgetAmount,
        c.awardAmount || '',
        billing.totalReimbursed,
        `"${c.contractorName || ''}"`,
        `"${c.currentStageName}"`,
        `"${c.nextDeadlineNode || ''}"`,
        `"${c.nextDeadlineDate || ''}"`,
        c.daysRemaining !== undefined ? c.daysRemaining : '',
        `${c.progressPercentage}%`,
        `"${c.driveRootFolderUrl || ''}"`
      ];
    });

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `採購總庫視覺化報表_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const hasActiveFilter =
    yearFilter !== 'all' ||
    categoryFilter !== 'all' ||
    assigneeFilter !== 'all' ||
    stageFilter !== 'all' ||
    specialFilter !== 'all' ||
    searchTerm.trim() !== '';

  const resetAllFilters = () => {
    setYearFilter('all');
    setCategoryFilter('all');
    setAssigneeFilter('all');
    setStageFilter('all');
    setSpecialFilter('all');
    setSearchTerm('');
  };

  return (
    <div className="space-y-3.5">
      {/* Header, Filters & Sheet Sync Controls */}
      <div className="bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-extrabold text-slate-900 flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>案件總庫明細暨動態視覺化報表 (Sheet)</span>
            </h2>
            <p className="text-[11px] text-slate-500 mt-0.5">
              即時聯動採購案件與預算科目 · 點擊圖表階段或類別即可篩選下方總控明細表
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 text-xs">
            <button
              type="button"
              onClick={() => setShowCharts((prev) => !prev)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200/80 text-slate-700 rounded-xl font-semibold transition-colors whitespace-nowrap"
            >
              {showCharts ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              <span>{showCharts ? '收合視覺圖表' : '展開視覺圖表'}</span>
            </button>

            {onImportCarryoverCase && canCreateCase && (
              <button
                type="button"
                onClick={onImportCarryoverCase}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-xl font-bold transition-colors whitespace-nowrap"
              >
                <History className="w-3.5 h-3.5" />
                <span>代入上年度未履約</span>
              </button>
            )}

            {onAuditOtherYearCases && canCreateCase && (
              <button
                type="button"
                onClick={() =>
                  onAuditOtherYearCases(yearFilter === 'all' ? undefined : Number(yearFilter))
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-xl font-bold transition-colors whitespace-nowrap"
                title="從 Google Drive 掃描查核其他年度採購案"
              >
                <FolderSearch className="w-3.5 h-3.5" />
                <span>{yearFilter === 'all' ? '查核他年度 Drive' : `查核 ${yearFilter} 年 Drive`}</span>
              </button>
            )}

            {createdSheetUrl && (
              <a
                href={createdSheetUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-50 hover:bg-slate-100 text-slate-800 border border-slate-300 rounded-xl font-bold transition-colors whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5 text-emerald-600" />
                <span className="hidden sm:inline">開啟 Google Sheet</span>
                <span className="sm:hidden">Sheet</span>
              </a>
            )}

            {canExportWorkspace && onSyncSheetCaseMaster && (
              <button
                type="button"
                onClick={onSyncSheetCaseMaster}
                disabled={isSheetExporting}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 rounded-xl font-bold transition-colors disabled:opacity-50 whitespace-nowrap"
                title="從「採購管理總目錄 / 00_系統資料庫與歷程 / 📊 消防局電信股_採購預算核銷總控庫」Case_Master 雙向同步並初始化 Firestore Case_Master"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSheetExporting ? 'animate-spin' : ''}`} />
                <span>同步總控 Sheet ⇄ Firestore</span>
              </button>
            )}

            {canExportWorkspace && (
              <button
                type="button"
                onClick={onExportGoogleSheet}
                disabled={isSheetExporting}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold transition-colors disabled:opacity-50 whitespace-nowrap"
                title="同步建立包含【Visual_Dashboard】動態圖表分頁之 6 表 Google Sheet 總控庫"
              >
                <Sheet className="w-3.5 h-3.5" />
                <span>{isSheetExporting ? '同步中...' : '同步 Google Sheets'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleExportCSV}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-xl font-semibold transition-colors whitespace-nowrap"
              title="匯出為 CSV 試算表檔案"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">匯出 CSV</span>
              <span className="sm:hidden">CSV</span>
            </button>
          </div>
        </div>

        {/* Multi-dimensional filter controls */}
        <div className="pt-2.5 border-t border-slate-100 grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 text-xs">
          <select
            value={yearFilter}
            onChange={(e) => setYearFilter(e.target.value)}
            aria-label="篩選會計年度"
            className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800 font-mono"
          >
            <option value="all">全部年度</option>
            {availableYears.map((y) => (
              <option key={y} value={String(y)}>
                {y} 年度
              </option>
            ))}
          </select>

          <select
            value={specialFilter}
            onChange={(e) => setSpecialFilter(e.target.value as 'all' | 'carryover_uncompleted' | 'follow_on')}
            aria-label="篩選跨年度或後續擴充"
            className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-xl font-semibold text-slate-700"
          >
            <option value="all">全部屬性</option>
            <option value="carryover_uncompleted">未履約／跨年度續辦</option>
            <option value="follow_on">含後續擴充 (22-1-7)</option>
          </select>

          <select
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value as StageId | 'all')}
            aria-label="篩選目前階段"
            className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-xl font-semibold text-slate-700"
          >
            <option value="all">全部階段</option>
            <option value="stage_1_prep">1. 準備/需求</option>
            <option value="stage_2_tender">2. 招標階段</option>
            <option value="stage_3_award">3. 決標階段</option>
            <option value="stage_4_execution">4. 履約管理</option>
            <option value="stage_5_acceptance">5. 驗收結案</option>
          </select>

          <div className="col-span-2 inline-flex items-center bg-slate-100 p-0.5 rounded-xl border border-slate-200 w-full sm:w-auto">
            {(['all', '勞務', '財物', '工程'] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`flex-1 sm:flex-initial px-2.5 py-1 rounded-lg font-bold transition-colors whitespace-nowrap ${
                  categoryFilter === cat
                    ? 'bg-white text-indigo-700 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {cat === 'all' ? '全部類別' : cat}
              </button>
            ))}
          </div>

          {availableAssignees.length > 0 && (
            <select
              value={assigneeFilter}
              onChange={(e) => setAssigneeFilter(e.target.value)}
              aria-label="篩選承辦人員"
              className="col-span-2 sm:col-span-1 px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-xl font-semibold text-slate-700"
            >
              <option value="all">全部承辦人</option>
              {availableAssignees.map((name) => (
                <option key={name} value={name}>
                  承辦：{name}
                </option>
              ))}
            </select>
          )}

          <div className="col-span-2 relative sm:flex-1 sm:min-w-[180px] sm:max-w-xs">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="搜尋案號、標案名稱或廠商..."
              className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          {hasActiveFilter && (
            <button
              type="button"
              onClick={resetAllFilters}
              className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl font-semibold whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>重設篩選</span>
            </button>
          )}
        </div>
      </div>

      {/* Compact 4-KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200">
          <div className="text-[11px] font-semibold text-slate-500">列管案件 · 平均進度</div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-lg sm:text-xl font-black text-slate-900 font-mono tabular-nums">
              {kpis.caseCount} 件
            </span>
            <span className="text-[11px] font-bold text-indigo-700 font-mono tabular-nums">
              平均 {kpis.avgProgress}%
            </span>
          </div>
          <div className="mt-2 w-full bg-slate-100 h-1.5 rounded-full overflow-hidden">
            <div className="bg-indigo-600 h-1.5 rounded-full" style={{ width: `${Math.min(100, kpis.avgProgress)}%` }} />
          </div>
        </div>

        <div className="bg-white p-3.5 rounded-2xl border border-slate-200">
          <div className="text-[11px] font-semibold text-slate-500">案件預算 · 發包動支率</div>
          <div className="mt-1 text-base sm:text-lg font-black text-slate-900 font-mono tabular-nums truncate">
            NT$ {kpis.totalCaseBudget.toLocaleString()}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums truncate">
            可用 NT$ {formatCompactMoney(kpis.totalApprovedBudget || kpis.totalCaseBudget)} · 動支 {kpis.commitRate}%
          </div>
        </div>

        <div className="bg-white p-3.5 rounded-2xl border border-slate-200">
          <div className="text-[11px] font-semibold text-slate-500">決標契約 · 標餘款結存</div>
          <div className="mt-1 text-base sm:text-lg font-black text-slate-900 font-mono tabular-nums truncate">
            NT$ {kpis.totalAward.toLocaleString()}
          </div>
          <div className="mt-1 text-[11px] text-emerald-700 font-semibold font-mono tabular-nums truncate">
            標餘款 NT$ {kpis.totalSavings.toLocaleString()}
          </div>
        </div>

        <div className="bg-white p-3.5 rounded-2xl border border-slate-200">
          <div className="text-[11px] font-semibold text-slate-500">累計實支核銷 · 實支率</div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-base sm:text-lg font-black text-emerald-700 font-mono tabular-nums truncate">
              NT$ {kpis.totalReimbursed.toLocaleString()}
            </span>
            <span className="text-[11px] font-bold text-emerald-700 font-mono tabular-nums shrink-0">
              {kpis.executionRate}%
            </span>
          </div>
          <div className="mt-2 w-full bg-slate-100 h-1.5 rounded-full overflow-hidden">
            <div className="bg-emerald-600 h-1.5 rounded-full" style={{ width: `${Math.min(100, kpis.executionRate)}%` }} />
          </div>
        </div>
      </div>

      {/* Collapsible Compact D3 Visual Analytics Row (2 tabbed panels -> keeps vertical height concise) */}
      {showCharts && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
          {/* Left 7 Cols: Monthly Cashflow S-Curve OR AccountType Budget Comparison */}
          <div className="lg:col-span-7 bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200 flex flex-col">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-xl border border-slate-200 text-[11px]">
                <button
                  type="button"
                  onClick={() => setLeftChartTab('cashflow')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-bold transition-colors whitespace-nowrap ${
                    leftChartTab === 'cashflow'
                      ? 'bg-white text-indigo-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <TrendingUp className="w-3.5 h-3.5" />
                  <span>月度核銷現金流 S-Curve</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLeftChartTab('account_type')}
                  className={`px-2.5 py-1 rounded-lg font-bold transition-colors whitespace-nowrap ${
                    leftChartTab === 'account_type'
                      ? 'bg-white text-indigo-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  經常/資本門對比
                </button>
              </div>

              {leftChartTab === 'cashflow' && (
                <div className="flex items-center gap-2.5 text-[10.5px] font-semibold text-slate-600">
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 rounded-xs bg-slate-300 inline-block" /> 預定應付
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 rounded-xs bg-emerald-500 inline-block" /> 實支核銷
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-0.5 bg-indigo-600 inline-block" /> 累計實支
                  </span>
                </div>
              )}
            </div>

            {leftChartTab === 'cashflow' ? (
              <div ref={cashflowContainerRef} className="w-full flex-1 min-h-[206px] flex items-center justify-center">
                {monthlyCashflow.length === 0 ? (
                  <div className="text-xs text-slate-400 text-center py-8">
                    目前篩選條件下尚無已設定分期排程之履約付款資料
                  </div>
                ) : (
                  <svg ref={cashflowSvgRef} className="w-full overflow-visible" />
                )}
              </div>
            ) : (
              <div className="space-y-3 py-1 flex-1 flex flex-col justify-center">
                {accountComparison.map((acc) => (
                  <div key={acc.accountType} className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="font-bold text-slate-900">
                        {acc.accountType} · {acc.count} 項科目
                      </div>
                      <div className="font-mono tabular-nums text-slate-600">
                        可用總額 NT$ {acc.totalBudget.toLocaleString()}
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px]">
                      <div>
                        <div className="flex justify-between font-mono tabular-nums text-slate-600 mb-0.5">
                          <span>動支 NT$ {formatCompactMoney(acc.committed)}</span>
                          <span className="font-bold text-indigo-700">{acc.commitRate}%</span>
                        </div>
                        <div className="w-full bg-slate-200 h-1.5 rounded-full overflow-hidden">
                          <div className="bg-indigo-600 h-1.5 rounded-full" style={{ width: `${acc.commitRate}%` }} />
                        </div>
                      </div>
                      <div>
                        <div className="flex justify-between font-mono tabular-nums text-slate-600 mb-0.5">
                          <span>實支 NT$ {formatCompactMoney(acc.reimbursed)}</span>
                          <span className="font-bold text-emerald-700">{acc.execRate}%</span>
                        </div>
                        <div className="w-full bg-slate-200 h-1.5 rounded-full overflow-hidden">
                          <div className="bg-emerald-600 h-1.5 rounded-full" style={{ width: `${acc.execRate}%` }} />
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Right 5 Cols: 5 Stages Funnel OR Category Donut */}
          <div className="lg:col-span-5 bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200 flex flex-col">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-xl border border-slate-200 text-[11px]">
                <button
                  type="button"
                  onClick={() => setRightChartTab('stage')}
                  className={`px-2.5 py-1 rounded-lg font-bold transition-colors whitespace-nowrap ${
                    rightChartTab === 'stage'
                      ? 'bg-white text-indigo-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  5大階段分佈（點擊篩選）
                </button>
                <button
                  type="button"
                  onClick={() => setRightChartTab('category')}
                  className={`px-2.5 py-1 rounded-lg font-bold transition-colors whitespace-nowrap ${
                    rightChartTab === 'category'
                      ? 'bg-white text-indigo-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  採購類別占比
                </button>
              </div>
            </div>

            {rightChartTab === 'stage' ? (
              <div ref={stageContainerRef} className="w-full flex-1 min-h-[206px] flex items-center">
                <svg ref={stageSvgRef} className="w-full overflow-visible" />
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row items-center gap-4 flex-1 min-h-[206px]">
                <div ref={donutContainerRef} className="w-40 shrink-0 flex items-center justify-center">
                  <svg ref={donutSvgRef} />
                </div>
                <div className="flex-1 w-full space-y-2 text-xs">
                  {categoryBuckets.map((b) => {
                    const total = categoryBuckets.reduce((s, item) => s + item.budgetTotal, 0);
                    const share = total > 0 ? Math.round((b.budgetTotal / total) * 1000) / 10 : 0;
                    const active = categoryFilter === b.category;
                    return (
                      <button
                        key={b.category}
                        type="button"
                        onClick={() => setCategoryFilter((prev) => (prev === b.category ? 'all' : b.category))}
                        className={`w-full text-left px-3 py-2 rounded-xl border transition-colors ${
                          active
                            ? 'bg-indigo-50/80 border-indigo-300'
                            : 'bg-slate-50/70 border-slate-200 hover:bg-slate-100/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 font-bold text-slate-900">
                            <span className="w-2.5 h-2.5 rounded-xs shrink-0" style={{ backgroundColor: b.color }} />
                            {b.category}
                          </span>
                          <span className="font-mono tabular-nums font-bold text-slate-700">
                            {b.count}件 · {share}%
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums flex items-center justify-between">
                          <span>預算 {formatCompactMoney(b.budgetTotal)}</span>
                          <span className="text-emerald-700">核銷 {formatCompactMoney(b.reimbursedTotal)}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Unified Spreadsheet Ledger (Desktop Table + Mobile Responsive Cards) */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70">
          <div className="text-xs font-bold text-slate-800">
            案件總庫明細清單 · 共{' '}
            <span className="font-mono tabular-nums text-indigo-700">{sortedCases.length}</span> 筆
          </div>
          <div className="text-[11px] text-slate-500 hidden sm:block">
            點擊欄位標題可排序 · 點擊列內「核銷」可直接進入履約計價管理
          </div>
        </div>

        {/* Desktop Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
              <tr>
                <th className="px-3.5 py-2.5 whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => handleSort('caseNumber')}
                    className="inline-flex items-center gap-1 hover:text-slate-900"
                  >
                    <span>案號 / 年度科目</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="px-3.5 py-2.5 min-w-[200px]">標案名稱 / 承辦 · 廠商</th>
                <th className="px-2.5 py-2.5 whitespace-nowrap">類別</th>
                <th className="px-2.5 py-2.5 text-right whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => handleSort('budgetAmount')}
                    className="inline-flex items-center gap-1 hover:text-slate-900"
                  >
                    <span>預算金額</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="px-2.5 py-2.5 text-right whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => handleSort('reimbursed')}
                    className="inline-flex items-center gap-1 hover:text-slate-900"
                  >
                    <span>決標 / 已核銷</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="px-2.5 py-2.5 whitespace-nowrap">目前階段 · 截止日</th>
                <th className="px-2.5 py-2.5 whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => handleSort('progressPercentage')}
                    className="inline-flex items-center gap-1 hover:text-slate-900"
                  >
                    <span>進度</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="px-3.5 py-2.5 text-right whitespace-nowrap">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sortedCases.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                    查無符合目前條件之採購案件
                  </td>
                </tr>
              ) : (
                sortedCases.map((c) => {
                  const days = c.daysRemaining;
                  const isOverdue = days !== undefined && days < 0;
                  const isImminent = days !== undefined && days >= 0 && days <= 7;
                  const linkedBudget = budgets.find((b) => b.id === c.budgetItemId);
                  const billingStats = computeCaseReimbursementStats(c);

                  return (
                    <tr
                      key={c.id}
                      onClick={() => onSelectCase(c, 'overview')}
                      className="hover:bg-indigo-50/30 transition-colors cursor-pointer group"
                    >
                      <td className="px-3.5 py-2.5 font-mono whitespace-nowrap">
                        <div className="font-bold text-slate-900">{c.caseNumber}</div>
                        <div className="text-[10px] text-slate-500">
                          {c.fiscalYear || extractFiscalYearFromCaseNumber(c.caseNumber)}年 · {linkedBudget?.budgetCode || '未綁定'}
                        </div>
                      </td>

                      <td className="px-3.5 py-2.5">
                        <div className="font-semibold text-slate-900 group-hover:text-indigo-700 transition-colors">
                          {c.caseName}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 truncate max-w-md flex flex-wrap items-center gap-1.5">
                          <span>承辦：{c.assignedToName || c.assignedToEmail || c.createdByName || '未指派'} · 廠商：{c.contractorName || '招標中'}</span>
                          {(c.isCarryover || c.parentCaseNumber) && (
                            <span className="inline-flex items-center gap-0.5 text-indigo-700 font-semibold">
                              · <History className="w-3 h-3" /> {c.sourceFiscalYear ? `轉入自${c.sourceFiscalYear}年` : '跨年度'}
                            </span>
                          )}
                          {c.followOnExpansion?.enabled && (
                            <span className="inline-flex items-center gap-0.5 text-teal-700 font-semibold">
                              · <GitBranch className="w-3 h-3" /> 後續擴充{c.followOnExpansion.expansionPeriodEnd ? `至${c.followOnExpansion.expansionPeriodEnd}` : ''}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-2.5 py-2.5 whitespace-nowrap text-slate-700 font-semibold">
                        {c.category}
                      </td>

                      <td className="px-2.5 py-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        ${(c.budgetAmount || 0).toLocaleString()}
                      </td>

                      <td className="px-2.5 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className="font-semibold text-slate-800">
                          {c.awardAmount ? `$${c.awardAmount.toLocaleString()}` : <span className="text-slate-400">待決標</span>}
                        </div>
                        <div className="text-[10.5px] text-emerald-700">
                          實支 ${billingStats.totalReimbursed.toLocaleString()} ({billingStats.reimbursementRate}%)
                        </div>
                      </td>

                      <td className="px-2.5 py-2.5 whitespace-nowrap">
                        <div className="font-semibold text-slate-800">{c.currentStageName}</div>
                        <div className="text-[10.5px] font-mono tabular-nums mt-0.5 flex items-center gap-1.5">
                          <span className="text-slate-500">{c.nextDeadlineDate || '-'}</span>
                          {days !== undefined && (
                            <span
                              className={
                                isOverdue
                                  ? 'text-rose-700 font-bold'
                                  : isImminent
                                  ? 'text-amber-700 font-bold'
                                  : 'text-slate-500'
                              }
                            >
                              · {isOverdue ? `逾期 ${Math.abs(days)} 天` : `剩 ${days} 天`}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-2.5 py-2.5 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <div className="w-12 bg-slate-200 h-1.5 rounded-full overflow-hidden">
                            <div className="bg-indigo-600 h-1.5 rounded-full" style={{ width: `${c.progressPercentage}%` }} />
                          </div>
                          <span className="font-mono tabular-nums text-[11px] text-slate-700">
                            {c.progressPercentage}%
                          </span>
                        </div>
                      </td>

                      <td className="px-3.5 py-2.5 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex items-center gap-0.5">
                          {c.driveRootFolderUrl && (
                            <a
                              href={c.driveRootFolderUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded-lg"
                              title="開啟 Google Drive 資料夾"
                            >
                              <FolderOpen className="w-3.5 h-3.5" />
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => onSelectCase(c, 'overview')}
                            className="p-1.5 text-slate-500 hover:text-indigo-700 hover:bg-indigo-50 rounded-lg"
                            title="檢視採購詳情"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onSelectCase(c, 'billing')}
                            className="p-1.5 text-emerald-700 hover:bg-emerald-50 rounded-lg"
                            title="開啟履約分期核銷"
                          >
                            <Receipt className="w-3.5 h-3.5" />
                          </button>
                          {(canEditCase ? canEditCase(c) : true) && (
                            <button
                              type="button"
                              onClick={() => onEditCase(c)}
                              className="p-1.5 text-slate-500 hover:text-amber-600 hover:bg-amber-50 rounded-lg"
                              title="編輯基本資料"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {canDeleteCase && (
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); onDeleteCase(c.id); }}
                              className="p-1.5 text-slate-500 hover:text-rose-600 hover:bg-rose-50 rounded-lg"
                              title="刪除採購案"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile / PWA Responsive Card List */}
        <div className="md:hidden divide-y divide-slate-100">
          {sortedCases.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              查無符合目前條件之採購案件
            </div>
          ) : (
            sortedCases.map((c) => {
              const days = c.daysRemaining;
              const isOverdue = days !== undefined && days < 0;
              const isImminent = days !== undefined && days >= 0 && days <= 7;
              const linkedBudget = budgets.find((b) => b.id === c.budgetItemId);
              const billingStats = computeCaseReimbursementStats(c);

              return (
                <div
                  key={c.id}
                  onClick={() => onSelectCase(c, 'overview')}
                  className="p-3.5 space-y-2.5 active:bg-slate-50 transition-colors cursor-pointer"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[11px] font-mono text-slate-500 flex flex-wrap items-center gap-1.5">
                        <span className="font-bold text-slate-900">{c.caseNumber}</span>
                        <span aria-hidden="true">·</span>
                        <span>{c.fiscalYear || extractFiscalYearFromCaseNumber(c.caseNumber)}年</span>
                        <span aria-hidden="true">·</span>
                        <span>{c.category}</span>
                        {linkedBudget && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-indigo-700 font-semibold">{linkedBudget.budgetCode}</span>
                          </>
                        )}
                      </div>
                      <h4 className="text-sm font-bold text-slate-900 mt-0.5 leading-snug">
                        {c.caseName}
                      </h4>
                      <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                        {c.currentStageName} · 承辦：{c.assignedToName || c.assignedToEmail || c.createdByName || '未指派'}
                        {(c.isCarryover || c.parentCaseNumber) ? ` · 轉入自${c.sourceFiscalYear || ''}年` : ''}
                        {c.followOnExpansion?.enabled ? ' · 含後續擴充' : ''}
                      </div>
                    </div>

                    {days !== undefined && (
                      <div
                        className={`text-[11px] font-mono tabular-nums font-bold shrink-0 ${
                          isOverdue ? 'text-rose-700' : isImminent ? 'text-amber-700' : 'text-slate-600'
                        }`}
                      >
                        {isOverdue ? `逾${Math.abs(days)}天` : `剩${days}天`}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-1.5 border-t border-slate-100 text-[11px] font-mono tabular-nums">
                    <div>
                      <div className="text-slate-400 text-[10px] font-sans">預算</div>
                      <div className="font-bold text-slate-800">${formatCompactMoney(c.budgetAmount || 0)}</div>
                    </div>
                    <div>
                      <div className="text-slate-400 text-[10px] font-sans">決標</div>
                      <div className="font-bold text-slate-800">
                        {c.awardAmount ? `$${formatCompactMoney(c.awardAmount)}` : '待決標'}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400 text-[10px] font-sans">已核銷</div>
                      <div className="font-bold text-emerald-700">
                        ${formatCompactMoney(billingStats.totalReimbursed)} ({billingStats.reimbursementRate}%)
                      </div>
                    </div>
                  </div>

                  <div
                    className="flex items-center justify-between gap-2 pt-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <div className="flex-1 max-w-[100px] bg-slate-200 h-1.5 rounded-full overflow-hidden">
                        <div className="bg-indigo-600 h-1.5 rounded-full" style={{ width: `${c.progressPercentage}%` }} />
                      </div>
                      <span className="text-[11px] font-mono tabular-nums text-slate-600">
                        {c.progressPercentage}%
                      </span>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onSelectCase(c, 'billing')}
                        className="px-2.5 py-1.5 text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg"
                      >
                        核銷
                      </button>
                      {(canEditCase ? canEditCase(c) : true) && (
                        <button
                          type="button"
                          onClick={() => onEditCase(c)}
                          className="p-1.5 text-slate-600 hover:bg-slate-100 rounded-lg"
                          aria-label="編輯"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                      )}
                      {canDeleteCase && (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); onDeleteCase(c.id); }}
                          className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg"
                          aria-label="刪除"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Floating Tooltip for D3 Charts */}
      {tooltip.visible && (
        <div
          className="fixed z-50 pointer-events-none bg-slate-900 text-white px-3 py-2 rounded-xl shadow-lg text-[11px] max-w-xs"
          style={{
            left: Math.min(window.innerWidth - 240, tooltip.x + 14),
            top: Math.max(12, tooltip.y - 16)
          }}
        >
          <div className="font-bold text-indigo-300 mb-1">{tooltip.title}</div>
          <div className="space-y-0.5 font-mono tabular-nums text-slate-100">
            {tooltip.lines.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

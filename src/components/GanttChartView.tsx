/**
 * @file src/components/GanttChartView.tsx
 * @description 基於 D3.js 的互動式採購時程甘特圖檢視元件。
 * 支援「單案 22 節點預定 vs 實際完成時間軸」與「全年度多案跨案里程碑對比」雙模式，並支援時間區間縮放與 SVG 匯出。
 */
import React, { useEffect, useRef, useState, useMemo } from 'react';
import * as d3 from 'd3';
import { ProcurementCase, TimelineNode, StageId } from '../types/procurement';
import { STAGES, extractFiscalYearFromCaseNumber, getDaysDiff } from '../services/procurementDefaults';
import { 
  CalendarRange, 
  ZoomIn, 
  ZoomOut, 
  Maximize2, 
  Download, 
  Filter, 
  Clock, 
  CheckCircle2, 
  AlertCircle, 
  Sparkles,
  Layers,
  ArrowRight
} from 'lucide-react';

interface GanttChartViewProps {
  cases: ProcurementCase[];
  selectedCaseId?: string;
  onSelectCaseId: (id: string) => void;
  onUpdateNode: (caseId: string, nodeCode: string, patch: Partial<TimelineNode>) => void;
  onSelectCaseDetail: (caseItem: ProcurementCase) => void;
}

export const GanttChartView: React.FC<GanttChartViewProps> = ({
  cases,
  selectedCaseId,
  onSelectCaseId,
  onUpdateNode,
  onSelectCaseDetail
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // View modes
  const [viewMode, setViewMode] = useState<'single' | 'compare'>('single');
  const [yearFilter, setYearFilter] = useState<string>('all');
  const [selectedStageFilter, setSelectedStageFilter] = useState<string>('all');
  const [showSkipped, setShowSkipped] = useState<boolean>(true);
  const [includeFollowOn, setIncludeFollowOn] = useState<boolean>(true);
  const [timeSpanDays, setTimeSpanDays] = useState<number>(365); // 90, 180, 365 days

  // Tooltip state
  const [tooltip, setTooltip] = useState<{
    visible: boolean;
    x: number;
    y: number;
    title: string;
    stage: string;
    legal: string;
    targetDate: string;
    actualDate?: string;
    statusText: string;
    statusColor: string;
    diffDays: number;
  }>({
    visible: false,
    x: 0,
    y: 0,
    title: '',
    stage: '',
    legal: '',
    targetDate: '',
    statusText: '',
    statusColor: '',
    diffDays: 0
  });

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

  const currentCase = filteredCases.find(c => c.id === selectedCaseId) || filteredCases[0];

  // D3 Chart Drawing Effect
  useEffect(() => {
    if (!svgRef.current || !containerRef.current) return;

    // Clear previous SVG contents
    d3.select(svgRef.current).selectAll('*').remove();

    const containerWidth = containerRef.current.clientWidth || 980;
    const margin = { top: 60, right: 60, bottom: 50, left: 240 };
    const width = Math.max(containerWidth - margin.left - margin.right, 720);

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Prepare data
    if (viewMode === 'single') {
      if (!currentCase) return;

      const baseNodes = currentCase.nodes.filter(n => {
        if (!showSkipped && !n.isEnabled) return false;
        if (selectedStageFilter !== 'all' && n.stageId !== selectedStageFilter) return false;
        return true;
      });

      const expansionNodes: Array<TimelineNode & { isFollowOn?: boolean }> =
        includeFollowOn &&
        currentCase.followOnExpansion?.enabled &&
        (selectedStageFilter === 'all' || selectedStageFilter === 'follow_on')
          ? (currentCase.followOnExpansion.milestones || [])
              .filter((m) => showSkipped || m.isEnabled !== false)
              .map((m) => {
                const isMilestoneEnabled = m.isEnabled !== false;
                return {
                  code: m.code,
                  stageId: 'stage_5_acceptance' as StageId,
                  stageName: '驗收後後續擴充 (22-1-7)',
                  name: `[擴充] ${m.name}`,
                  description: m.description || m.notes || '',
                  legalReference: currentCase.followOnExpansion?.statutoryBasis || '政府採購法第22條第1項第7款',
                  isRequired: false,
                  alertDaysAhead: 7,
                  targetDate: m.targetDate,
                  actualDate: m.actualDate,
                  status: !isMilestoneEnabled
                    ? 'skipped'
                    : m.actualDate || m.status === 'completed'
                    ? 'completed'
                    : m.targetDate && getDaysDiff(m.targetDate) < 0
                    ? 'overdue'
                    : m.targetDate && getDaysDiff(m.targetDate) <= 7
                    ? 'upcoming'
                    : 'in_progress',
                  isEnabled: isMilestoneEnabled,
                  isFollowOn: true
                };
              })
          : [];

      const nodes: Array<TimelineNode & { isFollowOn?: boolean }> = [...baseNodes, ...expansionNodes];

      if (nodes.length === 0) return;

      const rowHeight = 36;
      const height = nodes.length * rowHeight;
      const totalSvgHeight = height + margin.top + margin.bottom;

      // Find time domain
      const caseStart = new Date(currentCase.createdAt || today);
      const dates: Date[] = [caseStart, today];

      nodes.forEach(n => {
        if (n.targetDate) dates.push(new Date(n.targetDate));
        if (n.actualDate) dates.push(new Date(n.actualDate));
      });
      if (includeFollowOn && currentCase.followOnExpansion?.enabled && currentCase.followOnExpansion.expansionPeriodEnd) {
        dates.push(new Date(currentCase.followOnExpansion.expansionPeriodEnd));
      }

      let minDate = d3.min(dates) || new Date(today.getTime() - 30 * 86400000);
      let maxDate = d3.max(dates) || new Date(today.getTime() + 180 * 86400000);

      // Add padding to dates (15 days before min, 20 days after max)
      minDate = new Date(minDate.getTime() - 15 * 86400000);
      maxDate = new Date(maxDate.getTime() + 25 * 86400000);

      // Setup SVG
      const svg = d3.select(svgRef.current)
        .attr('width', width + margin.left + margin.right)
        .attr('height', totalSvgHeight);

      const g = svg.append('g')
        .attr('transform', `translate(${margin.left},${margin.top})`);

      // Time Scale (X-axis)
      const xScale = d3.scaleTime()
        .domain([minDate, maxDate])
        .range([0, width]);

      // Y Scale
      const yScale = d3.scaleBand()
        .domain(nodes.map(d => d.code))
        .range([0, height])
        .padding(0.25);

      // Gridlines
      const xGrid = d3.axisBottom(xScale)
        .ticks(d3.timeMonth.every(1))
        .tickSize(height)
        .tickFormat(() => '');

      g.append('g')
        .attr('class', 'grid')
        .call(xGrid)
        .selectAll('line')
        .attr('stroke', '#f1f5f9')
        .attr('stroke-dasharray', '3,3');

      // Stage Group Backgrounds
      nodes.forEach((node, idx) => {
        const y = yScale(node.code) || 0;
        const h = yScale.bandwidth() + 6;

        const stageColors: Record<string, string> = {
          stage_1_prep: '#ecfdf5',
          stage_2_tender: '#eff6ff',
          stage_3_award: '#faf5ff',
          stage_4_execution: '#fffbeb',
          stage_5_acceptance: '#fff1f2'
        };

        g.append('rect')
          .attr('x', -margin.left + 10)
          .attr('y', y - 3)
          .attr('width', width + margin.left - 10)
          .attr('height', h)
          .attr('fill', node.isFollowOn ? '#f0fdfa' : idx % 2 === 0 ? '#ffffff' : (stageColors[node.stageId] || '#f8fafc'))
          .attr('opacity', node.isFollowOn ? 0.85 : 0.6)
          .attr('rx', 6);
      });

      // Draw Today Vertical Line
      const todayX = xScale(today);
      if (todayX >= 0 && todayX <= width) {
        const todayGroup = g.append('g').attr('class', 'today-marker');

        todayGroup.append('line')
          .attr('x1', todayX)
          .attr('x2', todayX)
          .attr('y1', -15)
          .attr('y2', height)
          .attr('stroke', '#ef4444')
          .attr('stroke-width', 2)
          .attr('stroke-dasharray', '4,4');

        todayGroup.append('rect')
          .attr('x', todayX - 32)
          .attr('y', -32)
          .attr('width', 64)
          .attr('height', 20)
          .attr('fill', '#ef4444')
          .attr('rx', 10);

        todayGroup.append('text')
          .attr('x', todayX)
          .attr('y', -18)
          .attr('text-anchor', 'middle')
          .attr('fill', '#ffffff')
          .attr('font-size', '10px')
          .attr('font-weight', 'bold')
          .text('📍 今日');
      }

      // X Axis
      const xAxis = d3.axisTop(xScale)
        .ticks(d3.timeMonth.every(1))
        .tickFormat(d => d3.timeFormat('%Y年%m月')(d as Date));

      const xAxisGroup = g.append('g')
        .call(xAxis)
        .attr('color', '#64748b');

      xAxisGroup.selectAll('text')
        .attr('font-size', '11px')
        .attr('font-weight', '600')
        .attr('dy', '-8px');

      // Node Rows (Left labels + Gantt Bars)
      nodes.forEach((node) => {
        const y = yScale(node.code) || 0;
        const barHeight = yScale.bandwidth();
        const targetD = node.targetDate ? new Date(node.targetDate) : null;
        const actualD = node.actualDate ? new Date(node.actualDate) : null;
        const diffDays = node.targetDate ? getDaysDiff(node.targetDate) : 0;

        // Left Label: Node Code & Name
        const labelGroup = g.append('g')
          .attr('transform', `translate(-15, ${y + barHeight / 2 + 4})`)
          .attr('cursor', 'pointer')
          .on('click', () => {
            onSelectCaseDetail(currentCase);
          });

        // Stage indicator badge dot
        const stageDotColor: Record<string, string> = {
          stage_1_prep: '#10b981',
          stage_2_tender: '#3b82f6',
          stage_3_award: '#a855f7',
          stage_4_execution: '#f59e0b',
          stage_5_acceptance: '#f43f5e'
        };

        labelGroup.append('circle')
          .attr('cx', -margin.left + 25)
          .attr('cy', -4)
          .attr('r', 4.5)
          .attr('fill', node.isFollowOn ? '#0d9488' : (stageDotColor[node.stageId] || '#94a3b8'));

        // Node code
        labelGroup.append('text')
          .attr('x', -margin.left + 36)
          .attr('y', 0)
          .attr('font-size', '11px')
          .attr('font-family', 'monospace')
          .attr('font-weight', 'bold')
          .attr('fill', '#1e293b')
          .text(node.code);

        // Node Name
        labelGroup.append('text')
          .attr('x', -margin.left + 68)
          .attr('y', 0)
          .attr('font-size', '11.5px')
          .attr('font-weight', '600')
          .attr('fill', node.isEnabled ? '#334155' : '#94a3b8')
          .attr('text-decoration', node.isEnabled ? 'none' : 'line-through')
          .text(node.name.length > 12 ? node.name.substring(0, 11) + '…' : node.name);

        if (!node.isEnabled) {
          // Skipped node
          return;
        }

        if (targetD) {
          const targetX = xScale(targetD);
          // Range starting from previous or case start
          const startX = Math.max(0, targetX - 40);
          const barWidth = Math.max(targetX - startX, 24);

          let barColor = '#3b82f6'; // in_progress blue
          let statusText = '進行中';

          if (node.status === 'completed') {
            barColor = '#10b981'; // completed green
            statusText = '已完成';
          } else if (node.status === 'overdue') {
            barColor = '#e11d48'; // overdue crimson
            statusText = `已逾期 ${Math.abs(diffDays)} 天`;
          } else if (node.status === 'upcoming') {
            barColor = '#f59e0b'; // upcoming amber
            statusText = `剩餘 ${diffDays} 天`;
          }

          // Main timeline scheduled bar
          const bar = g.append('rect')
            .attr('x', startX)
            .attr('y', y + (barHeight - 16) / 2)
            .attr('width', barWidth)
            .attr('height', 16)
            .attr('rx', 8)
            .attr('fill', barColor)
            .attr('opacity', 0.85)
            .attr('cursor', 'pointer')
            .on('mouseenter', (event) => {
              setTooltip({
                visible: true,
                x: event.clientX + 10,
                y: event.clientY - 20,
                title: `${node.code} ${node.name}`,
                stage: node.stageName,
                legal: node.legalReference,
                targetDate: node.targetDate,
                actualDate: node.actualDate,
                statusText,
                statusColor: barColor,
                diffDays
              });
            })
            .on('mousemove', (event) => {
              setTooltip(prev => ({
                ...prev,
                x: event.clientX + 10,
                y: event.clientY - 20
              }));
            })
            .on('mouseleave', () => {
              setTooltip(prev => ({ ...prev, visible: false }));
            });

          // Milestone target deadline pin/diamond
          g.append('circle')
            .attr('cx', targetX)
            .attr('cy', y + barHeight / 2)
            .attr('r', 6)
            .attr('fill', barColor)
            .attr('stroke', '#ffffff')
            .attr('stroke-width', 2);

          // Target date text next to pin
          g.append('text')
            .attr('x', targetX + 10)
            .attr('y', y + barHeight / 2 + 3.5)
            .attr('font-size', '10px')
            .attr('font-family', 'monospace')
            .attr('font-weight', '600')
            .attr('fill', barColor)
            .text(node.targetDate.substring(5)); // e.g. "11-20"

          // Actual completion marker (if finished)
          if (actualD) {
            const actualX = xScale(actualD);
            g.append('rect')
              .attr('x', actualX - 6)
              .attr('y', y + barHeight / 2 - 6)
              .attr('width', 12)
              .attr('height', 12)
              .attr('transform', `rotate(45, ${actualX}, ${y + barHeight / 2})`)
              .attr('fill', '#059669')
              .attr('stroke', '#ffffff')
              .attr('stroke-width', 1.5);
          }

          // If Overdue extension line to today
          if (node.status === 'overdue' && todayX > targetX) {
            g.append('line')
              .attr('x1', targetX)
              .attr('x2', todayX)
              .attr('y1', y + barHeight / 2)
              .attr('y2', y + barHeight / 2)
              .attr('stroke', '#ef4444')
              .attr('stroke-width', 2.5)
              .attr('stroke-dasharray', '2,2');

            g.append('text')
              .attr('x', (targetX + todayX) / 2)
              .attr('y', y + barHeight / 2 - 5)
              .attr('text-anchor', 'middle')
              .attr('font-size', '9px')
              .attr('font-weight', 'bold')
              .attr('fill', '#ef4444')
              .text(`延宕 ${Math.abs(diffDays)} 天`);
          }
        }
      });

    } else {
      // Comparison View across filtered cases
      if (filteredCases.length === 0) return;
      const rowHeight = 60;
      const height = filteredCases.length * rowHeight;
      const totalSvgHeight = height + margin.top + margin.bottom;

      // Find global min and max dates
      const allDates: Date[] = [today];
      filteredCases.forEach(c => {
        allDates.push(new Date(c.createdAt || today));
        c.nodes.forEach(n => {
          if (n.targetDate) allDates.push(new Date(n.targetDate));
          if (n.actualDate) allDates.push(new Date(n.actualDate));
        });
        if (includeFollowOn && c.followOnExpansion?.enabled) {
          if (c.followOnExpansion.expansionPeriodEnd) {
            allDates.push(new Date(c.followOnExpansion.expansionPeriodEnd));
          }
          (c.followOnExpansion.milestones || []).forEach(m => {
            if (m.targetDate) allDates.push(new Date(m.targetDate));
          });
        }
      });

      let minDate = d3.min(allDates) || new Date(today.getTime() - 90 * 86400000);
      let maxDate = d3.max(allDates) || new Date(today.getTime() + 180 * 86400000);
      minDate = new Date(minDate.getTime() - 20 * 86400000);
      maxDate = new Date(maxDate.getTime() + 30 * 86400000);

      const svg = d3.select(svgRef.current)
        .attr('width', width + margin.left + margin.right)
        .attr('height', totalSvgHeight);

      const g = svg.append('g')
        .attr('transform', `translate(${margin.left},${margin.top})`);

      const xScale = d3.scaleTime().domain([minDate, maxDate]).range([0, width]);
      const yScale = d3.scaleBand().domain(filteredCases.map(c => c.id)).range([0, height]).padding(0.3);

      // Grid
      const xGrid = d3.axisBottom(xScale).ticks(d3.timeMonth.every(1)).tickSize(height).tickFormat(() => '');
      g.append('g').attr('class', 'grid').call(xGrid).selectAll('line').attr('stroke', '#f1f5f9');

      // Today line
      const todayX = xScale(today);
      if (todayX >= 0 && todayX <= width) {
        g.append('line')
          .attr('x1', todayX)
          .attr('x2', todayX)
          .attr('y1', 0)
          .attr('y2', height)
          .attr('stroke', '#ef4444')
          .attr('stroke-width', 2)
          .attr('stroke-dasharray', '4,4');
      }

      // Axis
      const xAxis = d3.axisTop(xScale).ticks(d3.timeMonth.every(1)).tickFormat(d => d3.timeFormat('%Y/%m')(d as Date));
      g.append('g').call(xAxis).attr('color', '#64748b').selectAll('text').attr('font-size', '11px').attr('font-weight', '600');

      // Draw each case's overall span
      filteredCases.forEach((c) => {
        const y = yScale(c.id) || 0;
        const barH = yScale.bandwidth();

        // Left Label
        const labelG = g.append('g')
          .attr('transform', `translate(-15, ${y + barH / 2})`)
          .attr('cursor', 'pointer')
          .on('click', () => {
            onSelectCaseId(c.id);
            setViewMode('single');
          });

        labelG.append('text')
          .attr('x', -margin.left + 20)
          .attr('y', -4)
          .attr('font-size', '11px')
          .attr('font-family', 'monospace')
          .attr('font-weight', 'bold')
          .attr('fill', '#4338ca')
          .text(`${c.caseNumber} (${c.fiscalYear || extractFiscalYearFromCaseNumber(c.caseNumber)}年)`);

        labelG.append('text')
          .attr('x', -margin.left + 20)
          .attr('y', 14)
          .attr('font-size', '11.5px')
          .attr('font-weight', 'bold')
          .attr('fill', '#1e293b')
          .text(c.caseName.length > 14 ? c.caseName.substring(0, 13) + '…' : c.caseName);

        // Case duration bar (From creation to 4-4 / 5-5)
        const startD = new Date(c.createdAt || today);
        const nodeEnd = c.nodes.find(n => n.code === '5-5') || c.nodes[c.nodes.length - 1];
        const endD = new Date(nodeEnd?.targetDate || today.getTime() + 180 * 86400000);

        const x1 = xScale(startD);
        const x2 = xScale(endD);

        // Background project bar
        g.append('rect')
          .attr('x', x1)
          .attr('y', y)
          .attr('width', Math.max(x2 - x1, 20))
          .attr('height', barH)
          .attr('rx', 6)
          .attr('fill', '#e0e7ff')
          .attr('opacity', 0.6);

        // Follow-on Expansion continuation bar
        if (includeFollowOn && c.followOnExpansion?.enabled) {
          const expStartD = c.followOnExpansion.expansionPeriodStart
            ? new Date(c.followOnExpansion.expansionPeriodStart)
            : endD;
          const expEndD = c.followOnExpansion.expansionPeriodEnd
            ? new Date(c.followOnExpansion.expansionPeriodEnd)
            : new Date(expStartD.getTime() + 120 * 86400000);
          const ex1 = xScale(expStartD);
          const ex2 = xScale(expEndD);
          g.append('rect')
            .attr('x', Math.min(ex1, x2))
            .attr('y', y + 4)
            .attr('width', Math.max(ex2 - Math.min(ex1, x2), 28))
            .attr('height', Math.max(barH - 8, 12))
            .attr('rx', 5)
            .attr('fill', '#99f6e4')
            .attr('stroke', '#0d9488')
            .attr('stroke-width', 1)
            .attr('stroke-dasharray', '3,2')
            .attr('opacity', 0.85);
        }

        // Key Milestones circles on the bar
        // 2-3 開標, 4-4 履約期限, 5-4 正驗
        const milestones = [
          { code: '2-3', color: '#3b82f6' },
          { code: '4-4', color: '#f59e0b' },
          { code: '5-4', color: '#10b981' }
        ];

        milestones.forEach(m => {
          const node = c.nodes.find(n => n.code === m.code);
          if (node && node.targetDate) {
            const mx = xScale(new Date(node.targetDate));
            g.append('circle')
              .attr('cx', mx)
              .attr('cy', y + barH / 2)
              .attr('r', 6)
              .attr('fill', node.status === 'completed' ? '#10b981' : (node.status === 'overdue' ? '#ef4444' : m.color))
              .attr('stroke', '#ffffff')
              .attr('stroke-width', 2);
          }
        });
      });
    }

  }, [viewMode, currentCase, filteredCases, selectedStageFilter, showSkipped, includeFollowOn, timeSpanDays]);

  // Export SVG to PNG / SVG
  const handleExportSvg = () => {
    if (!svgRef.current) return;
    const serializer = new XMLSerializer();
    const source = serializer.serializeToString(svgRef.current);
    const blob = new Blob([source], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `採購期程甘特圖_${currentCase?.caseNumber || '總覽'}.svg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Controller & Switcher Header */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex flex-wrap items-center justify-between gap-4">
        
        {/* Left: View Mode Toggle & Case Selector */}
        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 w-full lg:w-auto min-w-0">
          <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl shrink-0">
            <button
              onClick={() => setViewMode('single')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap ${
                viewMode === 'single'
                  ? 'bg-white text-indigo-700 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              單案 22 節點詳情
            </button>
            <button
              onClick={() => setViewMode('compare')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap ${
                viewMode === 'compare'
                  ? 'bg-white text-indigo-700 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              跨案跨年度對比
            </button>
          </div>

          <select
            value={yearFilter}
            onChange={(e) => setYearFilter(e.target.value)}
            aria-label="篩選會計年度"
            className="px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold text-slate-900 font-mono"
          >
            <option value="all">全部年度 ({cases.length})</option>
            {availableYears.map((y) => (
              <option key={y} value={String(y)}>
                {y} 年度
              </option>
            ))}
          </select>

          {viewMode === 'single' && (
            <select
              value={currentCase?.id || ''}
              onChange={(e) => onSelectCaseId(e.target.value)}
              className="w-full sm:w-auto sm:max-w-sm min-w-0 px-3 py-1.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold text-slate-900 truncate"
            >
              {filteredCases.map(c => (
                <option key={c.id} value={c.id}>
                  [{c.caseNumber}] {c.caseName}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Right: Stage Filter & Options */}
        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 text-xs w-full lg:w-auto">
          {viewMode === 'single' && (
            <>
              <select
                value={selectedStageFilter}
                onChange={(e) => setSelectedStageFilter(e.target.value)}
                className="flex-1 sm:flex-initial min-w-0 px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-700 font-medium"
              >
                <option value="all">所有階段節點</option>
                <option value="stage_1_prep">1. 準備/需求</option>
                <option value="stage_2_tender">2. 招標階段</option>
                <option value="stage_3_award">3. 決標階段</option>
                <option value="stage_4_execution">4. 履約管理</option>
                <option value="stage_5_acceptance">5. 驗收結案</option>
                <option value="follow_on">驗收後後續擴充 (22-1-7)</option>
              </select>

              <label className="flex items-center gap-1.5 cursor-pointer text-slate-600 whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={showSkipped}
                  onChange={(e) => setShowSkipped(e.target.checked)}
                  className="w-3.5 h-3.5 text-indigo-600 rounded"
                />
                <span>顯示已略過節點</span>
              </label>
            </>
          )}

          <label className="flex items-center gap-1.5 cursor-pointer text-teal-800 font-semibold whitespace-nowrap">
            <input
              type="checkbox"
              checked={includeFollowOn}
              onChange={(e) => setIncludeFollowOn(e.target.checked)}
              className="w-3.5 h-3.5 accent-teal-600 rounded"
            />
            <span>顯示後續擴充期程</span>
          </label>

          <button
            onClick={handleExportSvg}
            className="inline-flex items-center gap-1 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-bold transition-colors whitespace-nowrap"
            title="匯出高解析度 SVG 向量圖"
          >
            <Download className="w-3.5 h-3.5" />
            <span>匯出圖表</span>
          </button>
        </div>

      </div>

      {/* Legend & Stats Bar */}
      <div className="bg-white px-4 sm:px-5 py-3 rounded-2xl border border-slate-200/80 shadow-2xs flex flex-wrap items-center justify-between gap-3 sm:gap-4 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-slate-600">
          <span className="font-bold text-slate-800">圖例說明：</span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-emerald-500"></span>
            <span>已完成節點</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-blue-500"></span>
            <span>進行中</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-amber-500"></span>
            <span>即將到期 (≤7日)</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-rose-600"></span>
            <span>法定已逾期</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-full bg-teal-600"></span>
            <span>後續擴充 (22-1-7)</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-slate-300"></span>
            <span>已略過</span>
          </span>
          <span className="inline-flex items-center gap-1 text-emerald-700 font-bold ml-1">
            <span>◆ 實際完成日</span>
          </span>
        </div>

        {viewMode === 'single' && currentCase && (
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <span className="text-slate-500">當前階段：</span>
            <span className="font-bold text-indigo-700 px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200">
              {currentCase.currentStageName}
            </span>
            <span className="text-slate-500">完成率：</span>
            <span className="font-bold text-emerald-700 font-mono">
              {currentCase.progressPercentage}%
            </span>
          </div>
        )}
      </div>

      {/* D3 Canvas Container */}
      <div 
        ref={containerRef}
        className="bg-white rounded-3xl border border-slate-200/90 shadow-xs p-3 sm:p-6 overflow-x-auto relative min-h-[380px] sm:min-h-[480px]"
      >
        <svg ref={svgRef} className="w-full"></svg>

        {/* Floating Tooltip */}
        {tooltip.visible && (
          <div 
            className="fixed z-50 pointer-events-none p-3.5 bg-slate-900/95 text-white rounded-2xl shadow-xl border border-slate-700/80 text-xs space-y-1.5 backdrop-blur-xs max-w-[calc(100vw-24px)] sm:max-w-xs transition-opacity duration-150"
            style={{
              left: `${Math.max(12, Math.min(tooltip.x, typeof window !== 'undefined' ? window.innerWidth - 280 : tooltip.x))}px`,
              top: `${Math.max(12, tooltip.y)}px`
            }}
          >
            <div className="font-bold text-sm flex items-center justify-between gap-2 border-b border-slate-700 pb-1">
              <span>{tooltip.title}</span>
              <span 
                className="px-2 py-0.5 rounded-full text-[10px] font-bold text-white shrink-0"
                style={{ backgroundColor: tooltip.statusColor }}
              >
                {tooltip.statusText}
              </span>
            </div>
            <div className="text-slate-300 text-[11px]">所屬階段：{tooltip.stage}</div>
            <div className="text-indigo-300 text-[11px] font-mono">法定依據：{tooltip.legal}</div>
            <div className="text-slate-200 text-[11px]">預定期限：{tooltip.targetDate}</div>
            {tooltip.actualDate && (
              <div className="text-emerald-400 font-semibold text-[11px]">實際完成：{tooltip.actualDate}</div>
            )}
            <div className="text-[10px] text-slate-400 pt-1">
              {tooltip.diffDays < 0 ? `⚠️ 已超出法定期限 ${Math.abs(tooltip.diffDays)} 天` : `剩餘 ${tooltip.diffDays} 天到期`}
            </div>
          </div>
        )}
      </div>

    </div>
  );
};

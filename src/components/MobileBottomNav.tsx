/**
 * @file src/components/MobileBottomNav.tsx
 * @description 手機版（iOS / Android PWA 模式）底部快速導覽列與「更多模組」上滑抽屜。
 * 僅於小螢幕 (< md) 顯示，預留 iOS Home Indicator 安全距離（env(safe-area-inset-bottom)），
 * 讓手機端使用者可單手切換全數 8 項採購與預算業務模組，並開啟權限管理與雲端同步中心。
 */
import React, { useState } from 'react';
import {
  BellRing,
  Bot,
  Calculator,
  CalendarRange,
  FolderKanban,
  Globe,
  LayoutGrid,
  Server,
  Sparkles,
  TableProperties,
  Users,
  Wallet,
  X
} from 'lucide-react';
import { NavTab } from './Navbar';

interface MobileBottomNavProps {
  currentTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onOpenServerMigration: () => void;
  onOpenPermissions?: () => void;
  onOpenWorkspaceHub?: () => void;
  onOpenSitesDeploy?: () => void;
  canExportWorkspace?: boolean;
  urgentCount: number;
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  currentTab,
  onSelectTab,
  onOpenServerMigration,
  onOpenPermissions,
  onOpenWorkspaceHub,
  onOpenSitesDeploy,
  canExportWorkspace = true,
  urgentCount
}) => {
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const isMoreTabActive =
    currentTab === 'gantt' ||
    currentTab === 'radar' ||
    currentTab === 'calculator' ||
    (canExportWorkspace && currentTab === 'bot');

  const handlePickTab = (tab: NavTab) => {
    onSelectTab(tab);
    setIsMoreOpen(false);
  };

  return (
    <>
      {isMoreOpen && (
        <div
          className="md:hidden fixed inset-0 z-40 bg-slate-900/40 backdrop-blur-[1px]"
          onClick={() => setIsMoreOpen(false)}
          aria-hidden="true"
        />
      )}

      {isMoreOpen && (
        <div
          role="dialog"
          aria-label="更多系統模組與同步設定"
          className="md:hidden fixed bottom-[calc(4.1rem+env(safe-area-inset-bottom))] inset-x-3 z-50 bg-white rounded-2xl border border-slate-200 shadow-2xl p-3.5 space-y-3"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <span className="text-xs font-extrabold text-slate-900">系統模組與團隊同步</span>
            <button
              type="button"
              onClick={() => setIsMoreOpen(false)}
              aria-label="關閉選單"
              className="p-1 rounded-lg text-slate-500 hover:bg-slate-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <button
              type="button"
              onClick={() => handlePickTab('gantt')}
              className={`flex items-center gap-2 p-2.5 rounded-xl border text-left font-bold transition-colors ${
                currentTab === 'gantt'
                  ? 'bg-indigo-50 border-indigo-300 text-indigo-700'
                  : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              <CalendarRange className="w-4 h-4 text-amber-500 shrink-0" />
              <span>D3 時程甘特圖</span>
            </button>

            <button
              type="button"
              onClick={() => handlePickTab('radar')}
              className={`flex items-center justify-between gap-1.5 p-2.5 rounded-xl border text-left font-bold transition-colors ${
                currentTab === 'radar'
                  ? 'bg-indigo-50 border-indigo-300 text-indigo-700'
                  : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <BellRing className="w-4 h-4 text-rose-500 shrink-0" />
                <span className="truncate">期限預警雷達</span>
              </span>
              {urgentCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-md bg-rose-600 text-white text-[10px] font-mono tabular-nums shrink-0">
                  {urgentCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => handlePickTab('calculator')}
              className={`flex items-center gap-2 p-2.5 rounded-xl border text-left font-bold transition-colors ${
                currentTab === 'calculator'
                  ? 'bg-indigo-50 border-indigo-300 text-indigo-700'
                  : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              <Calculator className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>採購法規試算</span>
            </button>

            {canExportWorkspace && (
              <button
                type="button"
                onClick={() => handlePickTab('bot')}
                className={`flex items-center gap-2 p-2.5 rounded-xl border text-left font-bold transition-colors ${
                  currentTab === 'bot'
                    ? 'bg-indigo-50 border-indigo-300 text-indigo-700'
                    : 'bg-slate-50 border-slate-200 text-slate-700'
                }`}
              >
                <Bot className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>GAS / LINE 通知</span>
              </button>
            )}
          </div>

          <div className="pt-2 border-t border-slate-100 grid grid-cols-2 gap-2 text-xs">
            {onOpenPermissions && (
              <button
                type="button"
                onClick={() => {
                  setIsMoreOpen(false);
                  onOpenPermissions();
                }}
                className="flex items-center gap-2 p-2.5 rounded-xl bg-indigo-50/70 border border-indigo-200 text-indigo-900 font-bold text-left"
              >
                <Users className="w-4 h-4 text-indigo-600 shrink-0" />
                <span>{canExportWorkspace ? '權限與成員管理' : '個人權限檢視'}</span>
              </button>
            )}

            {onOpenWorkspaceHub && (
              <button
                type="button"
                onClick={() => {
                  setIsMoreOpen(false);
                  onOpenWorkspaceHub();
                }}
                className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-800 font-bold text-left"
              >
                <Sparkles className="w-4 h-4 text-amber-500 shrink-0" />
                <span>Workspace 中心</span>
              </button>
            )}

            {canExportWorkspace && onOpenSitesDeploy && (
              <button
                type="button"
                onClick={() => {
                  setIsMoreOpen(false);
                  onOpenSitesDeploy();
                }}
                className="flex items-center gap-2 p-2.5 rounded-xl bg-sky-50 border border-sky-200 text-sky-900 font-bold text-left"
              >
                <Globe className="w-4 h-4 text-sky-600 shrink-0" />
                <span>雲端與 Drive 同步</span>
              </button>
            )}

            {canExportWorkspace && (
              <button
                type="button"
                onClick={() => {
                  setIsMoreOpen(false);
                  onOpenServerMigration();
                }}
                className="flex items-center gap-2 p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 font-bold text-left"
              >
                <Server className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>模組／App 設定</span>
              </button>
            )}
          </div>
        </div>
      )}

      <nav
        aria-label="行動版快捷導覽"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 px-1.5 pt-1.5 pb-[max(0.45rem,env(safe-area-inset-bottom))] shadow-[0_-4px_20px_rgba(15,23,42,0.06)]"
      >
        <div className={`grid ${canExportWorkspace ? 'grid-cols-5' : 'grid-cols-4'} gap-1 text-[10px] font-semibold`}>
          <button
            type="button"
            onClick={() => handlePickTab('kanban')}
            className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition-colors ${
              currentTab === 'kanban' ? 'text-indigo-600 bg-indigo-50/80' : 'text-slate-500'
            }`}
          >
            <FolderKanban className="w-4 h-4 mb-0.5" />
            <span>看板</span>
          </button>

          {canExportWorkspace && (
            <button
              type="button"
              onClick={() => handlePickTab('table')}
              className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition-colors ${
                currentTab === 'table' ? 'text-indigo-600 bg-indigo-50/80' : 'text-slate-500'
              }`}
            >
              <TableProperties className="w-4 h-4 mb-0.5" />
              <span>總庫報表</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => handlePickTab('budget')}
            className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition-colors ${
              currentTab === 'budget' ? 'text-indigo-600 bg-indigo-50/80' : 'text-slate-500'
            }`}
          >
            <Wallet className="w-4 h-4 mb-0.5" />
            <span>預算核銷</span>
          </button>

          <button
            type="button"
            onClick={() => handlePickTab('timeline')}
            className={`flex flex-col items-center justify-center py-1.5 rounded-xl transition-colors ${
              currentTab === 'timeline' ? 'text-indigo-600 bg-indigo-50/80' : 'text-slate-500'
            }`}
          >
            <CalendarRange className="w-4 h-4 mb-0.5" />
            <span>22節點</span>
          </button>

          <button
            type="button"
            onClick={() => setIsMoreOpen((prev) => !prev)}
            className={`relative flex flex-col items-center justify-center py-1.5 rounded-xl transition-colors ${
              isMoreOpen || isMoreTabActive ? 'text-indigo-600 bg-indigo-50/80' : 'text-slate-600'
            }`}
          >
            <LayoutGrid className="w-4 h-4 mb-0.5" />
            <span>更多模組</span>
            {urgentCount > 0 && currentTab !== 'radar' && (
              <span className="absolute top-1 right-3 w-2 h-2 rounded-full bg-rose-500" />
            )}
          </button>
        </div>
      </nav>
    </>
  );
};

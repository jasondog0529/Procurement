/**
 * @file src/components/ServerMigrationModal.tsx
 * @description 系統模組化架構、iOS / Android 跨平台 App 安裝與自架伺服器移植中心。
 * 提供：
 * 1. 檢視已解耦的業務功能模組與四層架構（UI 視圖 ➔ Domain Hooks ➔ IDataRepository ➔ Local / REST API）
 * 2. 即時切換儲存引擎（本機 PWA 離線模式 ⇄ 自架伺服器 REST API 模式）並執行 /api/health 連線測試
 * 3. 一鍵複製自架 Node.js/Express 後端 API 啟動範本、SQL 建表腳本與 Capacitor iOS/Android 原生打包設定
 */
import React, { useState } from 'react';
import {
  Server,
  X,
  Check,
  Copy,
  Layers,
  Smartphone,
  Database,
  Activity,
  CheckCircle2,
  AlertCircle,
  Download,
  Share,
  PlusSquare,
  HardDrive
} from 'lucide-react';
import {
  HealthCheckResult,
  ServerConnectionConfig,
  StorageEngineMode
} from '../services/repository/DataRepository';
import {
  generateCapacitorConfigCode,
  generateSelfHostedExpressServerCode,
  generateSqlSchemaCode
} from '../services/serverMigrationGenerator';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { copyTextSafely } from '../utils/clipboard';

interface ServerMigrationModalProps {
  isOpen: boolean;
  onClose: () => void;
  config: ServerConnectionConfig;
  onApplyServerConfig: (nextConfig: ServerConnectionConfig) => Promise<HealthCheckResult>;
  onTestConnection: (candidateConfig: ServerConnectionConfig) => Promise<HealthCheckResult>;
  casesCount: number;
  budgetsCount: number;
}

type MigrationTab = 'architecture' | 'server_api' | 'mobile_app';

export const ServerMigrationModal: React.FC<ServerMigrationModalProps> = ({
  isOpen,
  onClose,
  config,
  onApplyServerConfig,
  onTestConnection,
  casesCount,
  budgetsCount
}) => {
  const [activeTab, setActiveTab] = useState<MigrationTab>('architecture');
  const [engineMode, setEngineMode] = useState<StorageEngineMode>(config.engineMode);
  const [apiBaseUrl, setApiBaseUrl] = useState<string>(config.apiBaseUrl);
  const [testResult, setTestResult] = useState<HealthCheckResult | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();

  if (!isOpen) return null;

  const expressCode = generateSelfHostedExpressServerCode();
  const sqlCode = generateSqlSchemaCode();
  const capacitorCode = generateCapacitorConfigCode();

  const handleCopy = (key: string, text: string) => {
    void copyTextSafely(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleTest = async () => {
    setIsTesting(true);
    try {
      const res = await onTestConnection({ engineMode, apiBaseUrl });
      setTestResult(res);
    } finally {
      setIsTesting(false);
    }
  };

  const handleSave = async () => {
    setIsTesting(true);
    try {
      const res = await onApplyServerConfig({ engineMode, apiBaseUrl });
      setTestResult(res);
    } finally {
      setIsTesting(false);
    }
  };

  const modulesList = [
    {
      name: '模組 1｜採購生命週期引擎',
      hook: 'useProcurementStore + procurementDefaults',
      desc: '5 大階段、22 節點開關與期限計算、看板推進防呆與 D3 甘特圖。',
      status: `${casesCount} 件案件運行中`
    },
    {
      name: '模組 2｜年度預算與跨年對照引擎',
      hook: 'useBudgetStore + budgetDefaults',
      desc: '經常/資本門額度、去年度基準對照、Excel/CSV 三軌匯入、20% 流用試算。',
      status: `${budgetsCount} 筆科目運行中`
    },
    {
      name: '模組 3｜履約分期計價與核銷連動',
      hook: 'billingEngine + CaseDetailModal',
      desc: '按月/季/半年/里程碑自動拆期、採購法 73-1 15 日撥付預警與實支回寫。',
      status: '已連動預算使用率'
    },
    {
      name: '模組 4｜法規試算與期程雷達',
      hook: 'AlertRadarView + StatutoryCalculator',
      desc: '採購級距、等標期、驗收天數、預算法規 6 大分頁與逾期三級警示。',
      status: '純前端無狀態運算'
    },
    {
      name: '模組 5｜Google Workspace / GAS 整合',
      hook: 'Drive / Sheets / Calendar / Docs / Forms',
      desc: '標準 5 子目錄樹、4 工作表總控庫、GAS 日報推播與 Google Sites 部署。',
      status: '可選擇性啟用'
    },
    {
      name: '模組 6｜跨平台 PWA & Repository 介面',
      hook: 'IDataRepository + VitePWA',
      desc: 'iOS / Android 離線安裝 App 體驗，底層儲存可一鍵抽換為自架 REST API。',
      status: engineMode === 'remote_api' ? '遠端 API 模式' : '本機離線 PWA 模式'
    }
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="bg-white rounded-2xl sm:rounded-3xl max-w-4xl w-full shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="p-4 sm:p-5 bg-linear-to-r from-slate-900 via-indigo-950 to-emerald-950 text-white flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 sm:p-2.5 rounded-xl bg-white/10 text-emerald-300 shrink-0">
              <Server className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-sm sm:text-base truncate">模組化架構總覽 ‧ iOS/Android App 與自架伺服器移植中心</h3>
              <p className="text-xs text-slate-300 truncate">
                業務模組已與儲存層解耦，可同時作為跨平台手機 App 並無痛對接自架伺服器
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 hover:bg-white/10 rounded-xl text-white/80 hover:text-white transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Sub Tabs */}
        <div className="px-4 sm:px-6 pt-3 bg-slate-50 border-b border-slate-200 flex items-center gap-2 overflow-x-auto shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('architecture')}
            className={`px-3 sm:px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              activeTab === 'architecture'
                ? 'border-indigo-600 text-indigo-700 bg-white rounded-t-xl'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>1. 六大功能模組與儲存引擎切換</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('server_api')}
            className={`px-3 sm:px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              activeTab === 'server_api'
                ? 'border-indigo-600 text-indigo-700 bg-white rounded-t-xl'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <Database className="w-3.5 h-3.5" />
            <span>2. 自架後端伺服器 (Express + SQL) 範本</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('mobile_app')}
            className={`px-3 sm:px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              activeTab === 'mobile_app'
                ? 'border-indigo-600 text-indigo-700 bg-white rounded-t-xl'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <Smartphone className="w-3.5 h-3.5" />
            <span>3. iOS / Android 手機 App 安裝與打包</span>
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-5 flex-1 text-slate-800 text-xs">
          {/* Tab 1: Architecture & Engine Switch */}
          {activeTab === 'architecture' && (
            <>
              <div className="p-4 rounded-2xl bg-indigo-50 border border-indigo-200 space-y-1.5">
                <div className="font-bold text-indigo-900">
                  為什麼現在先模組化＋抽離儲存介面，未來自架伺服器最省力？
                </div>
                <p className="text-indigo-800 text-[11px] leading-relaxed">
                  本系統已採用 <strong>「UI 視圖 ➔ 業務 Hook 模組 (useProcurementStore / useBudgetStore) ➔ 資料存取介面 (IDataRepository) ➔ 底層儲存引擎」</strong> 四層分離架構。所有畫面都不再直接操作 <code>localStorage</code>；當您未來架好局內或雲端伺服器時，只需將下方引擎切換為「自架伺服器 REST API」，整套系統與手機 App 即可無痛接軌！
                </p>
              </div>

              {/* 6 Modules Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {modulesList.map((m) => (
                  <div
                    key={m.name}
                    className="p-3.5 bg-white rounded-2xl border border-slate-200 space-y-1.5"
                  >
                    <div className="font-bold text-slate-900">{m.name}</div>
                    <div className="text-[10px] font-mono text-indigo-600">{m.hook}</div>
                    <p className="text-[11px] text-slate-600 leading-relaxed">{m.desc}</p>
                    <div className="pt-1 text-[10px] font-semibold text-emerald-700">
                      ● {m.status}
                    </div>
                  </div>
                ))}
              </div>

              {/* Storage Engine Switcher */}
              <div className="p-5 bg-slate-50 rounded-2xl border border-slate-200 space-y-4">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div>
                    <h4 className="font-bold text-slate-900 text-sm">資料儲存引擎切換器（Repository Pattern）</h4>
                    <p className="text-[11px] text-slate-500">
                      支援無痛從本機離線 PWA 模式切換至自架 RESTful API 伺服器（斷網時仍自動保留本機離線緩衝）。
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setEngineMode('local')}
                    className={`p-3.5 rounded-2xl border text-left transition-all ${
                      engineMode === 'local'
                        ? 'bg-white border-indigo-600 ring-2 ring-indigo-100'
                        : 'bg-white border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold text-slate-900">
                      <HardDrive className="w-4 h-4 text-indigo-600" />
                      <span>本機／PWA 離線儲存模式（目前預設）</span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1">
                      免架伺服器即可在 iOS / Android / 電腦獨立運作，支援 Drive 雲端 JSON 與 Google Sheets 同步。
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setEngineMode('remote_api')}
                    className={`p-3.5 rounded-2xl border text-left transition-all ${
                      engineMode === 'remote_api'
                        ? 'bg-white border-emerald-600 ring-2 ring-emerald-100'
                        : 'bg-white border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold text-slate-900">
                      <Server className="w-4 h-4 text-emerald-600" />
                      <span>自架伺服器 REST API 模式</span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1">
                      對接您自架的 Node.js / Express / PostgreSQL 伺服器，實現多人即時共用資料庫與集中控管。
                    </p>
                  </button>
                </div>

                {engineMode === 'remote_api' && (
                  <div className="pt-1">
                    <label className="block font-bold text-slate-700 mb-1">
                      內網主機網址 (Base URL)：
                    </label>
                    <input
                      type="url"
                      value={apiBaseUrl}
                      onChange={(e) => setApiBaseUrl(e.target.value)}
                      placeholder="例如：https://procurement.yourdomain.tw"
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono text-xs"
                    />
                  </div>
                )}

                {testResult && (
                  <div
                    className={`p-3 rounded-xl border flex items-center gap-2 text-xs font-semibold ${
                      testResult.ok
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-rose-50 border-rose-200 text-rose-800'
                    }`}
                  >
                    {testResult.ok ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                    ) : (
                      <AlertCircle className="w-4 h-4 shrink-0" />
                    )}
                    <span>{testResult.message}</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={isTesting}
                    onClick={handleTest}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 rounded-xl font-bold text-xs disabled:opacity-50"
                  >
                    <Activity className="w-3.5 h-3.5 text-indigo-600" />
                    <span>測試儲存引擎連線</span>
                  </button>
                  <button
                    type="button"
                    disabled={isTesting}
                    onClick={handleSave}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs disabled:opacity-50"
                  >
                    <span>套用並儲存引擎設定</span>
                  </button>
                </div>
              </div>
            </>
          )}

          {/* Tab 2: Self-hosted Express + SQL Starter */}
          {activeTab === 'server_api' && (
            <div className="space-y-4">
              <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-1.5">
                <div className="font-bold text-emerald-900">
                  標準後端介面契約（5 個 REST 端點即可接管全系統資料）
                </div>
                <p className="text-emerald-800 text-[11px] leading-relaxed">
                  只要您的自架伺服器（Node.js、Python FastAPI、Go 或 .NET）實作 <code>/api/health</code>、<code>/api/bootstrap</code>、<code>/api/cases</code>、<code>/api/budgets</code> 與 <code>/api/meta</code>，即可直接取代瀏覽器快取並同步託管編譯後的前端 PWA 檔案。
                </p>
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-800">1. Express 自架伺服器啟動範本 (server.mjs)</span>
                  <button
                    type="button"
                    onClick={() => handleCopy('express', expressCode)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-[11px] font-bold shrink-0"
                  >
                    {copiedKey === 'express' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedKey === 'express' ? '已複製' : '複製 server.mjs'}</span>
                  </button>
                </div>
                <pre className="p-3 bg-slate-950 text-slate-200 rounded-2xl font-mono text-[11px] h-60 overflow-auto leading-relaxed">
                  {expressCode}
                </pre>
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-800">2. PostgreSQL / SQLite 建表結構參考 (schema.sql)</span>
                  <button
                    type="button"
                    onClick={() => handleCopy('sql', sqlCode)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-[11px] font-bold shrink-0"
                  >
                    {copiedKey === 'sql' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedKey === 'sql' ? '已複製' : '複製 schema.sql'}</span>
                  </button>
                </div>
                <pre className="p-3 bg-slate-950 text-slate-200 rounded-2xl font-mono text-[11px] h-52 overflow-auto leading-relaxed">
                  {sqlCode}
                </pre>
              </div>
            </div>
          )}

          {/* Tab 3: iOS & Android App Install + Capacitor Packaging */}
          {activeTab === 'mobile_app' && (
            <div className="space-y-4">
              <div className="p-4 rounded-2xl bg-sky-50 border border-sky-200 space-y-2">
                <div className="font-bold text-sky-900">
                  立即可用：iOS 與 Android 雙平台 PWA 獨立 App 模式（已啟用）
                </div>
                <p className="text-sky-800 text-[11px] leading-relaxed">
                  本系統已內建完整 <strong>Web App Manifest、Service Worker 離線快取、180/192/512/Maskable 原生圖示</strong>與手機底部 App 導覽列。免經 App Store / Google Play 審核，直接於手機瀏覽器安裝至桌面即可全螢幕運作。
                </p>
                <div className="pt-1 flex flex-wrap items-center gap-2">
                  {isInstalled ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 text-white rounded-xl text-xs font-bold">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>目前已於獨立 App 模式（Standalone）中執行</span>
                    </span>
                  ) : isInstallable ? (
                    <button
                      type="button"
                      onClick={() => void install()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>立即安裝至本機桌面 / 手機</span>
                    </button>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full pt-1 text-[11px] text-slate-700">
                      <div className="p-3 bg-white rounded-xl border border-sky-200 space-y-1">
                        <div className="font-bold text-slate-900 flex items-center gap-1.5">
                          <Share className="w-3.5 h-3.5 text-sky-600" />
                          <span>iOS（iPhone / iPad Safari）</span>
                        </div>
                        <p>
                          以 Safari 開啟系統網址 ➔ 點擊「<strong>分享</strong>」➔ 選擇「<PlusSquare className="w-3 h-3 inline" /> <strong>加入主畫面</strong>」，即產生桌面圖示與獨立視窗。
                          {isIOS && '（偵測到您目前正使用 iOS 裝置）'}
                        </p>
                      </div>
                      <div className="p-3 bg-white rounded-xl border border-sky-200 space-y-1">
                        <div className="font-bold text-slate-900 flex items-center gap-1.5">
                          <Download className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Android（Chrome / Edge）</span>
                        </div>
                        <p>
                          以 Chrome 開啟系統網址 ➔ 點擊網址列安裝提示或右上角選單「<strong>安裝應用程式 / 加到主畫面</strong>」，系統將自動套用 Maskable 圓形圖示。
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Capacitor Packaging */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-800">
                    進階打包：Capacitor 原生封裝設定（可產生 Android .apk / iOS .ipa 上架或企業發佈）
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy('capacitor', capacitorCode)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-[11px] font-bold shrink-0"
                  >
                    {copiedKey === 'capacitor' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedKey === 'capacitor' ? '已複製' : '複製 capacitor.config.ts'}</span>
                  </button>
                </div>
                <pre className="p-3 bg-slate-950 text-slate-200 rounded-2xl font-mono text-[11px] h-60 overflow-auto leading-relaxed">
                  {capacitorCode}
                </pre>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-3.5 sm:p-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0 text-[11px] text-slate-500">
          <span>四層解耦設計：UI 元件不綁定特定資料庫或主機環境，支援 PWA 與原生封裝</span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-800 transition-colors ml-auto"
          >
            關閉
          </button>
        </div>
      </div>
    </div>
  );
};

/**
 * @file src/components/GasGeneratorModal.tsx
 * @description Google Apps Script (GAS) 自動推播機器人設定與程式碼預覽視窗。
 * 允許使用者填入 Telegram Bot Token 或 LINE Messaging API Token，即時生成可貼入 Google Sheet 執行的每日定時推播腳本。
 */
import React, { useState } from 'react';
import { BotConfig, generateGasCode } from '../services/gasGenerator';
import { copyTextSafely } from '../utils/clipboard';
import { 
  Bot, 
  Send, 
  Copy, 
  Check, 
  Terminal, 
  Smartphone, 
  X, 
  Sparkles,
  ExternalLink,
  HelpCircle,
  Clock
} from 'lucide-react';

interface GasGeneratorModalProps {
  isOpen: boolean;
  onClose: () => void;
  spreadsheetId?: string;
}

export const GasGeneratorModal: React.FC<GasGeneratorModalProps> = ({
  isOpen,
  onClose,
  spreadsheetId = ''
}) => {
  const [copied, setCopied] = useState(false);
  const [config, setConfig] = useState<BotConfig>({
    platform: 'telegram',
    telegramToken: '7123456789:AAHxxxxx_sample_token',
    telegramChatId: '123456789',
    lineAccessToken: '',
    lineUserId: '',
    alertHour: 9,
    spreadsheetId: spreadsheetId,
    sendOnWeekend: false,
    overdueEmoji: '🚨',
    warningEmoji: '⚠️'
  });

  if (!isOpen) return null;

  const generatedCode = generateGasCode(config);

  const handleCopy = () => {
    void copyTextSafely(generatedCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="bg-white rounded-2xl sm:rounded-3xl max-w-4xl w-full shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col">
        
        {/* Header */}
        <div className="p-4 sm:p-5 bg-linear-to-r from-sky-700 via-indigo-800 to-slate-900 text-white flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 sm:p-2.5 rounded-xl bg-white/10 text-white backdrop-blur-xs shrink-0">
              <Bot className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-sm sm:text-base truncate">Google Apps Script (GAS) 採購期程推播機器人生成器</h3>
              <p className="text-xs text-sky-200 truncate">
                免架伺服器 ‧ 讀取 Google Sheet 總庫 ‧ 每日 09:00 Telegram / LINE 自動警示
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

        {/* Content Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-5 sm:space-y-6 flex-1 text-slate-800 text-xs">
          
          {/* Top Config row */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 p-4 bg-slate-50 rounded-2xl border border-slate-200">
            {/* Platform Select */}
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                推播通訊平台：
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setConfig(prev => ({ ...prev, platform: 'telegram' }))}
                  className={`py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition-all ${
                    config.platform === 'telegram'
                      ? 'bg-sky-600 text-white shadow-xs'
                      : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Telegram Bot</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfig(prev => ({ ...prev, platform: 'line' }))}
                  className={`py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition-all ${
                    config.platform === 'line'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>LINE 官方帳號</span>
                </button>
              </div>
            </div>

            {/* Alert Hour */}
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                每日定時觸發時間：
              </label>
              <select
                value={config.alertHour}
                onChange={(e) => setConfig(prev => ({ ...prev, alertHour: Number(e.target.value) }))}
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-900"
              >
                <option value={8}>上午 08:00 (上班前)</option>
                <option value={9}>上午 09:00 (最推薦)</option>
                <option value={10}>上午 10:00</option>
                <option value={14}>下午 14:00 (午休後)</option>
              </select>
            </div>

            {/* Target Google Sheet ID */}
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                總控 Google Sheet ID：
              </label>
              <input
                type="text"
                placeholder="貼上或帶入試算表 ID"
                value={config.spreadsheetId}
                onChange={(e) => setConfig(prev => ({ ...prev, spreadsheetId: e.target.value }))}
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl font-mono text-xs text-slate-900"
              />
            </div>
          </div>

          {/* Platform Specific Inputs */}
          {config.platform === 'telegram' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 bg-sky-50/60 rounded-2xl border border-sky-200">
              <div>
                <label className="block text-xs font-bold text-sky-900 mb-1">
                  Telegram Bot Token (向 @BotFather 申請)：
                </label>
                <input
                  type="text"
                  placeholder="例如: 123456789:ABCdefGhIJKlmNoPQ..."
                  value={config.telegramToken}
                  onChange={(e) => setConfig(prev => ({ ...prev, telegramToken: e.target.value }))}
                  className="w-full px-3 py-2 bg-white border border-sky-300 rounded-xl font-mono text-xs text-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-sky-900 mb-1">
                  Telegram Chat ID (個人 ID 或 群組 ID)：
                </label>
                <input
                  type="text"
                  placeholder="例如: 987654321 或 -1001234567890"
                  value={config.telegramChatId}
                  onChange={(e) => setConfig(prev => ({ ...prev, telegramChatId: e.target.value }))}
                  className="w-full px-3 py-2 bg-white border border-sky-300 rounded-xl font-mono text-xs text-slate-900"
                />
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 bg-emerald-50/60 rounded-2xl border border-emerald-200">
              <div>
                <label className="block text-xs font-bold text-emerald-900 mb-1">
                  LINE Channel Access Token (Messaging API)：
                </label>
                <input
                  type="text"
                  placeholder="貼上 LINE Developers 長期權杖"
                  value={config.lineAccessToken}
                  onChange={(e) => setConfig(prev => ({ ...prev, lineAccessToken: e.target.value }))}
                  className="w-full px-3 py-2 bg-white border border-emerald-300 rounded-xl font-mono text-xs text-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-emerald-900 mb-1">
                  LINE User ID (您的個人 User ID)：
                </label>
                <input
                  type="text"
                  placeholder="例如: U1234567890abcdef..."
                  value={config.lineUserId}
                  onChange={(e) => setConfig(prev => ({ ...prev, lineUserId: e.target.value }))}
                  className="w-full px-3 py-2 bg-white border border-emerald-300 rounded-xl font-mono text-xs text-slate-900"
                />
              </div>
            </div>
          )}

          {/* 2-Columns: Code Preview and Smartphone Notification Preview */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            
            {/* Generated Apps Script Code */}
            <div className="lg:col-span-7 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-slate-700 flex items-center gap-1.5">
                  <Terminal className="w-4 h-4 text-indigo-600" />
                  <span>Google Apps Script 完整程式碼</span>
                </span>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition-all shadow-2xs"
                >
                  {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copied ? '已複製到剪貼簿！' : '一鍵複製代碼'}</span>
                </button>
              </div>

              <div className="relative rounded-2xl bg-slate-950 p-4 border border-slate-800 text-slate-300 font-mono text-[11px] h-80 overflow-y-auto leading-relaxed">
                <pre>{generatedCode}</pre>
              </div>
            </div>

            {/* Mobile Notification Preview */}
            <div className="lg:col-span-5 space-y-2">
              <span className="font-bold text-slate-700 flex items-center gap-1.5">
                <Smartphone className="w-4 h-4 text-emerald-600" />
                <span>手機推播訊息模擬預覽</span>
              </span>

              <div className="bg-slate-800 rounded-3xl p-4 text-white shadow-xl border border-slate-700 h-80 overflow-y-auto space-y-3">
                <div className="flex items-center justify-between pb-2 border-b border-slate-700/80 text-[10px] text-slate-400">
                  <span>{config.platform === 'telegram' ? 'Telegram Bot' : 'LINE Official'}</span>
                  <span>上午 09:00</span>
                </div>

                {/* Message Bubble */}
                <div className="bg-slate-700/90 rounded-2xl p-3 text-xs space-y-2 leading-relaxed shadow-md border border-slate-600">
                  <div className="font-bold text-sky-400 flex items-center gap-1">
                    <span>🏢【政府採購總控每日晨報】</span>
                  </div>
                  <div className="text-[11px] text-slate-300">今日有 2 個關鍵法定節點需追蹤：</div>
                  
                  <div className="p-2.5 bg-slate-800/80 rounded-xl border border-slate-600 text-[11px] space-y-1">
                    <div className="font-bold text-amber-300">🔔【政府採購期程即時提醒】</div>
                    <div>📁 案號：115-A01</div>
                    <div>📌 案名：核心機房網路設備維護專案</div>
                    <div>⚠️ 當前節點：4-3 履約期限截止</div>
                    <div>📅 預定期限：2026/11/20 (剩餘 9 天)</div>
                    <div>⚖️ 法定依據：採購法第70條、契約約定</div>
                    <div className="text-slate-400">💡 請確認廠商申報竣工文件與初驗簽呈。</div>
                  </div>

                  <div className="p-2.5 bg-rose-950/60 rounded-xl border border-rose-800 text-[11px] space-y-1 text-rose-200">
                    <div className="font-bold text-rose-400">🚨【‼️法定逾期警示】</div>
                    <div>📁 案號：115-A02</div>
                    <div>📌 案名：資安防護與端點偵測採購案</div>
                    <div>⚠️ 延宕節點：5-3 正式驗收</div>
                    <div>📅 法定期限：2026/11/08 (已逾期 3 天)</div>
                    <div>⚖️ 法定依據：採購法施行細則第93條</div>
                  </div>
                </div>
              </div>
            </div>

          </div>

          {/* 3-Step Setup Guide */}
          <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
            <h4 className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-amber-500" />
              <span>3 步驟在 Google Sheet 啟用每日定時推播：</span>
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs text-slate-600 pt-1">
              <div className="p-3 bg-white rounded-xl border border-slate-200 space-y-1">
                <div className="font-bold text-slate-900">步驟 1：開啟 Apps Script</div>
                <p className="text-[11px]">
                  打開採購總控 Google Sheet，點選上方選單<strong>「擴充功能」→「Apps Script」</strong>。
                </p>
              </div>

              <div className="p-3 bg-white rounded-xl border border-slate-200 space-y-1">
                <div className="font-bold text-slate-900">步驟 2：貼上代碼並存檔</div>
                <p className="text-[11px]">
                  點擊上方<strong>「一鍵複製代碼」</strong>，貼入 Apps Script 編輯器中並點選儲存圖示 (Ctrl+S)。
                </p>
              </div>

              <div className="p-3 bg-white rounded-xl border border-slate-200 space-y-1">
                <div className="font-bold text-slate-900">步驟 3：執行觸發器</div>
                <p className="text-[11px]">
                  在上方函數選單選擇<strong>「createDailyTrigger」</strong>點擊「執行」，即可完成每日上午 9:00 排程！
                </p>
              </div>
            </div>
          </div>

        </div>

        {/* Footer */}
        <div className="p-3.5 sm:p-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="text-[11px] text-slate-500">
            完全免費 ‧ 終身免維護伺服器 ‧ 資料完全掌握在您自己的 Google 帳號內
          </div>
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

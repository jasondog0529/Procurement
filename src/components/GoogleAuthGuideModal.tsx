/**
 * @file src/components/GoogleAuthGuideModal.tsx
 * @description 手機分享連結／LINE 內建瀏覽器／彈出視窗遭封鎖時之 Google 登入排解引導視窗。
 * 提供一鍵在新分頁獨立開啟、複製連結改用 Safari / Chrome 開啟，以及無登入繼續使用離線模式之選項。
 */
import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Globe,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  X
} from 'lucide-react';
import { BrowserAuthEnvironment } from '../services/firebaseAuth';
import { copyTextSafely } from '../utils/clipboard';

interface GoogleAuthGuideModalProps {
  isOpen: boolean;
  onClose: () => void;
  env: BrowserAuthEnvironment;
  errorMessage?: string;
  onRetrySignIn: () => void;
}

export const GoogleAuthGuideModal: React.FC<GoogleAuthGuideModalProps> = ({
  isOpen,
  onClose,
  env,
  errorMessage,
  onRetrySignIn
}) => {
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const currentUrl =
    typeof window !== 'undefined' ? window.location.href : '';

  const handleCopyUrl = async () => {
    const ok = await copyTextSafely(currentUrl);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2.5 sm:p-4 bg-slate-900/65 backdrop-blur-xs">
      <div className="bg-white rounded-2xl sm:rounded-3xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="p-4 sm:p-5 bg-linear-to-r from-amber-600 via-orange-600 to-rose-600 text-white flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-xl bg-white/15 shrink-0">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-sm sm:text-base truncate">
                手機 / 瀏覽器 Google 登入排解指引
              </h3>
              <p className="text-[11px] text-amber-100 truncate">
                解決分享連結在 LINE 內建瀏覽器或彈窗被阻擋時卡住的問題
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 hover:bg-white/15 rounded-xl text-white/90 hover:text-white transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-4 text-xs text-slate-700 flex-1">
          {errorMessage && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 flex items-start gap-2 leading-relaxed">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {env.isInAppBrowser ? (
            <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 space-y-2">
              <div className="font-bold text-amber-900 flex items-center gap-1.5 text-xs sm:text-sm">
                <Smartphone className="w-4 h-4 text-amber-600 shrink-0" />
                <span>偵測到「{env.inAppAppName || 'App 內建瀏覽器'}」</span>
              </div>
              <p className="text-amber-800 leading-relaxed">
                Google 安全政策不允許在 LINE / Facebook / App 內建瀏覽器中進行 OAuth 授權（會直接卡住或出現 403 錯誤），請改用手機的{' '}
                <strong>Safari</strong> 或 <strong>Chrome</strong> 開啟即可正常登入。
              </p>
            </div>
          ) : (
            <div className="p-3.5 rounded-2xl bg-indigo-50 border border-indigo-200 space-y-1.5">
              <div className="font-bold text-indigo-900 flex items-center gap-1.5">
                <Globe className="w-4 h-4 text-indigo-600 shrink-0" />
                <span>為什麼分享連結登入容易卡住？</span>
              </div>
              <p className="text-indigo-800 leading-relaxed">
                透過分享連結於嵌入視窗（iframe）或手機瀏覽器開啟時，系統可能會封鎖 Google 登入彈出視窗，請點選下方「<strong>在獨立新分頁開啟</strong>」或允許彈出視窗後再登入。
              </p>
            </div>
          )}

          {/* Step-by-step */}
          <div className="space-y-2">
            <div className="font-bold text-slate-900">快速解決步驟：</div>
            <ol className="space-y-2 bg-slate-50 p-3.5 rounded-2xl border border-slate-200 leading-relaxed">
              <li>
                <strong>1. iPhone / iPad（從 LINE 或分享連結開啟）：</strong>
                點擊畫面右下角「<strong>⋮</strong>」或底部「<strong>分享圖示（方框向上箭頭）</strong>」➔ 選擇「<strong>以預設瀏覽器開啟</strong>」或「<strong>在 Safari 開啟</strong>」。
              </li>
              <li>
                <strong>2. Android 手機：</strong>
                點擊右上角「<strong>⋮</strong>」選單 ➔ 選擇「<strong>在 Chrome 開啟</strong>」。
              </li>
              <li>
                <strong>3. 若 Safari 仍未跳出登入視窗：</strong>
                請至手機「設定 ➔ Safari ➔ 暫時關閉『阻擋彈出式視窗』」，或直接點下方按鈕於獨立新分頁開啟。
              </li>
            </ol>
          </div>

          <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-[11px] leading-relaxed">
            <strong>小提醒：</strong>即使不登入 Google 帳號，您仍可直接在手機上正常使用「5大階段看板」、「22節點檢核」、「預算與核銷總控」與「法規試算」等全部離線功能。
          </div>

          {/* Action buttons */}
          <div className="flex flex-col sm:flex-row gap-2 pt-1">
            {currentUrl && (
              <a
                href={currentUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs shadow-xs transition-colors"
              >
                <ExternalLink className="w-4 h-4 shrink-0" />
                <span>在獨立新分頁開啟</span>
              </a>
            )}
            <button
              type="button"
              onClick={() => void handleCopyUrl()}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold text-xs transition-colors"
            >
              {copied ? (
                <>
                  <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>已複製本頁網址</span>
                </>
              ) : (
                <>
                  <Copy className="w-4 h-4 shrink-0" />
                  <span>複製網址貼到 Safari/Chrome</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Footer */}
        <div className="p-3.5 sm:p-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
          {!env.isInAppBrowser ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                onRetrySignIn();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-xl transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>再試一次彈窗登入</span>
            </button>
          ) : (
            <span className="text-[11px] text-slate-500">建議於 Safari / Chrome 開啟後再登入</span>
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-bold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-xl transition-colors ml-auto"
          >
            先使用免登入模式
          </button>
        </div>
      </div>
    </div>
  );
};

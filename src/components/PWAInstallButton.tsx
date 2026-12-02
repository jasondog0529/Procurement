/**
 * @file src/components/PWAInstallButton.tsx
 * @description 跨平台 App 安裝按鈕元件。
 * 支援 Android / Chrome 桌面版一鍵安裝至桌面（beforeinstallprompt），以及 iOS Safari 引導「分享 ➔ 加入主畫面」圖示步驟彈窗；若已處於 standalone App 模式則自動隱藏。
 */
import React, { useState } from 'react';
import { Download, Smartphone, Share, PlusSquare, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  // 已從主畫面以獨立 App 模式啟動時自動隱藏
  if (isInstalled) {
    return null;
  }

  // Android / Chrome / Edge 支援一鍵原生安裝提示
  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="inline-flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-xs transition-all whitespace-nowrap shrink-0"
        title="安裝至手機或電腦桌面，支援 iOS / Android 離線像 App 一樣執行"
      >
        <Download className="w-3.5 h-3.5" />
        <span className="hidden sm:inline">安裝 App</span>
        <span className="sm:hidden">App</span>
      </button>
    );
  }

  // iOS Safari 專用安裝引導（WebKit 不觸發 beforeinstallprompt）
  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 py-2 text-xs font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-xl transition-all whitespace-nowrap shrink-0"
          title="將本系統加入 iPhone / iPad 主畫面作為 App 使用"
        >
          <Smartphone className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">安裝 iOS App</span>
          <span className="sm:hidden">App</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
            <div className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl border border-slate-200 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-slate-900 font-bold text-sm">
                  <Smartphone className="w-4 h-4 text-indigo-600" />
                  <span>安裝至 iPhone / iPad 主畫面</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="p-1 text-slate-400 hover:text-slate-700 rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                透過 Safari 加入主畫面後，即可全螢幕獨立執行，並具備離線快取瀏覽能力：
              </p>
              <div className="space-y-2.5 text-xs text-slate-700">
                <div className="flex items-center gap-2.5 p-3 bg-slate-50 rounded-xl border border-slate-200">
                  <Share className="w-4 h-4 text-sky-600 shrink-0" />
                  <span>
                    1. 點選 Safari 底部或右上角工具列的「<strong>分享</strong>」圖示
                  </span>
                </div>
                <div className="flex items-center gap-2.5 p-3 bg-slate-50 rounded-xl border border-slate-200">
                  <PlusSquare className="w-4 h-4 text-indigo-600 shrink-0" />
                  <span>
                    2. 往下滑動並點擊「<strong>加入主畫面</strong>」➔「新增」
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full py-2.5 bg-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-800 transition-colors"
              >
                知道了
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

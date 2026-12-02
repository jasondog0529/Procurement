/**
 * @file src/components/AppErrorBoundary.tsx
 * @description 全域 React 錯誤邊界，避免桌面或行動端發生未預期例外時畫面整個空白卡死，並提供一鍵重整復原。
 */
import React from 'react';
import { AlertOctagon, RefreshCw } from 'lucide-react';

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorMessage: error?.message || '系統發生未預期之畫面渲染錯誤'
    };
  }

  componentDidCatch(error: Error) {
    console.error('系統錯誤邊界攔截異常:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-100 flex items-center justify-center p-4 font-sans">
          <div className="max-w-md w-full bg-white rounded-3xl border border-slate-200 shadow-xl p-6 space-y-4 text-center">
            <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto border border-rose-200">
              <AlertOctagon className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h2 className="text-base font-bold text-slate-900">系統畫面暫時發生異常</h2>
              <p className="text-xs text-slate-500">
                您的採購案件與預算資料已安全保存於本機，不會遺失。請點擊下方按鈕重新載入系統。
              </p>
            </div>
            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-[11px] text-slate-600 break-all">
              {this.state.errorMessage}
            </div>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition-colors"
            >
              <RefreshCw className="w-4 h-4" />
              <span>重新載入系統</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

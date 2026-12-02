/**
 * @file src/components/SyncConsentModal.tsx
 * @description 雲端同步確認暨離開防呆彈窗：
 * 1. 登入／連線雲端優先載入最新進度後，若偵測到本機尚有未同步異動，列出本機與雲端時間戳記比對（以最新為主），需承辦人員明確勾選同意後才上傳寫入雲端。
 * 2. 承辦人員點擊登出／離開前若仍有未同步變更，跳出三選項防呆確認（上傳變更並登出／捨棄未同步變更並登出／取消留在本頁）。
 */
import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudUpload,
  Clock,
  LogOut,
  RefreshCw,
  ShieldAlert,
  X
} from 'lucide-react';
import { SyncConsentItem } from '../services/firestoreSync';

export type SyncConsentMode = 'hydration_conflict' | 'leave_guard';

interface SyncConsentModalProps {
  isOpen: boolean;
  mode: SyncConsentMode;
  items: SyncConsentItem[];
  pendingDirtyCount: number;
  lastError?: string;
  isProcessing: boolean;
  onApproveUpload: (approvedCaseIds: string[]) => Promise<void> | void;
  onDiscardUseCloud: () => Promise<void> | void;
  onLeaveUploadAndSignOut?: () => Promise<void> | void;
  onLeaveDiscardAndSignOut?: () => Promise<void> | void;
  onClose: () => void;
}

function formatIsoTime(iso?: string): string {
  if (!iso) return '尚無紀錄';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-TW', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

export const SyncConsentModal: React.FC<SyncConsentModalProps> = ({
  isOpen,
  mode,
  items,
  pendingDirtyCount,
  lastError,
  isProcessing,
  onApproveUpload,
  onDiscardUseCloud,
  onLeaveUploadAndSignOut,
  onLeaveDiscardAndSignOut,
  onClose
}) => {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!isOpen) return;
    // 資料比對以最新為主：預設僅勾選本機時間較新（或雲端尚無）之項目，較舊本機暫存預設不覆寫雲端
    const initial = new Set<string>();
    items.forEach((item) => {
      if (item.localIsNewer) {
        initial.add(item.caseId);
      }
    });
    setSelectedIds(initial);
  }, [isOpen, items]);

  if (!isOpen) return null;

  const toggleItem = (caseId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(caseId)) {
        next.delete(caseId);
      } else {
        next.add(caseId);
      }
      return next;
    });
  };

  const selectAllLatest = () => {
    setSelectedIds(new Set(items.filter((i) => i.localIsNewer).map((i) => i.caseId)));
  };

  const selectAllItems = () => {
    setSelectedIds(new Set(items.map((i) => i.caseId)));
  };

  const approvedCount = selectedIds.size;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-4 bg-slate-900/65 backdrop-blur-xs">
      <div className="bg-white rounded-2xl sm:rounded-3xl max-w-2xl w-full shadow-2xl border border-slate-200 overflow-hidden max-h-[90vh] flex flex-col">
        {/* Header */}
        <div
          className={`p-4 sm:p-5 text-white flex items-start justify-between gap-3 shrink-0 ${
            mode === 'leave_guard'
              ? 'bg-linear-to-r from-amber-700 to-rose-800'
              : 'bg-linear-to-r from-slate-900 to-indigo-900'
          }`}
        >
          <div className="flex items-start gap-3 min-w-0">
            <div className="p-2 rounded-xl bg-white/15 shrink-0 mt-0.5">
              {mode === 'leave_guard' ? (
                <ShieldAlert className="w-5 h-5 text-amber-200" />
              ) : (
                <CloudUpload className="w-5 h-5 text-sky-200" />
              )}
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-sm sm:text-base">
                {mode === 'leave_guard'
                  ? '離開／登出前確認：尚有未上傳的採購變更'
                  : '已從雲端載入最新進度 ‧ 請承辦人員確認是否上傳本機變更'}
              </h3>
              <p className="text-xs text-white/85 mt-1 leading-relaxed">
                {mode === 'leave_guard'
                  ? `偵測到本機尚有 ${Math.max(pendingDirtyCount, items.length)} 件採購案件異動尚未寫入團隊雲端；為避免進度遺失或覆蓋同仁編輯，請先選擇處理方式。`
                  : '系統已先向雲端載入團隊最新資料；偵測到本機留有尚未同步之異動，系統已依更新時間自動比對（以最新為主），請確認同意後再上傳覆寫。'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isProcessing}
            onClick={onClose}
            aria-label="關閉同步確認視窗"
            className="p-1.5 hover:bg-white/15 rounded-xl text-white/80 hover:text-white transition-colors shrink-0 disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1 text-xs text-slate-800">
          {lastError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="min-w-0 break-all">
                <div className="font-bold">前次自動上傳異常訊息：</div>
                <div className="mt-0.5 text-[11px]">{lastError}</div>
              </div>
            </div>
          )}

          {items.length > 0 ? (
            <div className="space-y-3">
              {mode === 'hydration_conflict' && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 bg-slate-50 px-3 py-2 rounded-xl border border-slate-200">
                  <span>
                    比對原則：<strong>以最新時間為主，並需承辦人員同意變更</strong>（共 {items.length} 件待確認）
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={selectAllLatest}
                      className="px-2 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold"
                    >
                      僅勾選較新本機異動
                    </button>
                    <button
                      type="button"
                      onClick={selectAllItems}
                      className="px-2 py-1 rounded-lg bg-slate-200/70 hover:bg-slate-200 text-slate-700 font-bold"
                    >
                      全選
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-2.5">
                {items.map((item) => {
                  const checked = selectedIds.has(item.caseId);
                  return (
                    <label
                      key={item.caseId}
                      className={`block p-3.5 rounded-2xl border transition-colors ${
                        mode === 'hydration_conflict' ? 'cursor-pointer' : ''
                      } ${
                        checked || mode === 'leave_guard'
                          ? 'bg-indigo-50/40 border-indigo-200'
                          : 'bg-slate-50 border-slate-200'
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        {mode === 'hydration_conflict' && (
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleItem(item.caseId)}
                            className="mt-1 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                        )}
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="font-bold text-slate-900 text-xs sm:text-sm">
                              <span className="font-mono text-indigo-700 mr-1.5">{item.caseNumber}</span>
                              <span>{item.caseName}</span>
                            </div>
                            <span
                              className={`px-2 py-0.5 rounded-md text-[10px] font-bold shrink-0 ${
                                item.localIsNewer
                                  ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                                  : 'bg-amber-100 text-amber-800 border border-amber-200'
                              }`}
                            >
                              {item.changeType === 'new_local'
                                ? '本機新建（雲端尚無）'
                                : item.localIsNewer
                                  ? '本機較新（建議上傳）'
                                  : '雲端較新（建議採用雲端）'}
                            </span>
                          </div>

                          <div className="text-[11px] text-slate-700 font-medium">
                            異動內容：{item.summary}
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[11px] text-slate-600">
                            <div className="flex items-center gap-1.5 bg-white px-2.5 py-1.5 rounded-lg border border-slate-200">
                              <Clock className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                              <span className="truncate">
                                本機變更：<strong className="font-mono text-slate-900">{formatIsoTime(item.localUpdatedAt)}</strong>
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 bg-white px-2.5 py-1.5 rounded-lg border border-slate-200">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                              <span className="truncate">
                                雲端最新：<strong className="font-mono text-slate-900">{formatIsoTime(item.cloudUpdatedAt)}</strong>
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 space-y-1.5">
              <div className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>偵測到尚未同步至團隊雲端之本機變更（共 {pendingDirtyCount} 筆）</span>
              </div>
              <p className="text-[11px] leading-relaxed text-amber-800">
                若直接登出或關閉頁面，其他裝置將無法看到您剛修改的案件狀態。建議先點擊「同意上傳變更至雲端並登出」完成寫入後再離開。
              </p>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-end gap-2.5 shrink-0">
          {mode === 'leave_guard' ? (
            <>
              <button
                type="button"
                disabled={isProcessing}
                onClick={onClose}
                className="px-4 py-2 bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 rounded-xl font-bold text-xs transition-colors disabled:opacity-50"
              >
                取消，留在畫面檢查
              </button>
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => void onLeaveDiscardAndSignOut?.()}
                className="px-4 py-2 bg-rose-50 hover:bg-rose-100 border border-rose-300 text-rose-800 rounded-xl font-bold text-xs transition-colors disabled:opacity-50"
              >
                捨棄未同步變更並登出
              </button>
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => void onLeaveUploadAndSignOut?.()}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs transition-colors disabled:opacity-50"
              >
                {isProcessing ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <LogOut className="w-3.5 h-3.5" />
                )}
                <span>{isProcessing ? '正在上傳變更...' : '同意上傳變更至雲端並登出'}</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => void onDiscardUseCloud()}
                className="px-4 py-2 bg-white hover:bg-amber-50 border border-amber-300 text-amber-900 rounded-xl font-bold text-xs transition-colors disabled:opacity-50"
              >
                全部改以雲端最新資料為準（捨棄本機暫存）
              </button>
              <button
                type="button"
                disabled={isProcessing || approvedCount === 0}
                onClick={() => void onApproveUpload(Array.from(selectedIds))}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs transition-colors disabled:opacity-50"
              >
                {isProcessing ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CloudUpload className="w-3.5 h-3.5" />
                )}
                <span>
                  {isProcessing
                    ? '正在上傳核准變更...'
                    : `同意並上傳所選變更至雲端（${approvedCount} 件）`}
                </span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

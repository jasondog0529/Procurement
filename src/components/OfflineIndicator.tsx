/**
 * @file src/components/OfflineIndicator.tsx
 * @description 離線狀態提示元件。當手機或電腦處於無網路環境時，顯示非侵入式離線運作通知。
 */
import React from 'react';
import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div className="fixed bottom-20 md:bottom-5 left-4 z-50 flex items-center gap-2 rounded-2xl bg-amber-600 px-3.5 py-2 text-xs font-bold text-white shadow-lg border border-amber-500">
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>離線模式運行中 — 目前使用本機快取資料，連線後可同步</span>
    </div>
  );
};

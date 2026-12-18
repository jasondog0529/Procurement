/**
 * @file src/main.tsx
 * @description 應用程式前端進入點，負責將 React 根元件掛載至 DOM、包覆全域錯誤邊界、載入全域樣式並於正式環境安全註冊 PWA Service Worker。
 */
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { AppErrorBoundary } from './components/AppErrorBoundary.tsx';
import './index.css';

// 僅於正式建置且非第三方嵌入 iframe 的安全環境註冊 PWA Service Worker，避免 WebView/預覽框發生註冊錯誤
if (typeof window !== 'undefined' && 'serviceWorker' in navigator && import.meta.env.PROD) {
  try {
    const isTopLevel = window.self === window.top;
    if (isTopLevel) {
      let hadControllerAtBoot = Boolean(navigator.serviceWorker.controller);
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadControllerAtBoot) {
          hadControllerAtBoot = true;
          return;
        }
        try {
          const lastReload = Number(sessionStorage.getItem('tfd_sw_reloaded_ts') || '0');
          if (Date.now() - lastReload < 15000) return;
          sessionStorage.setItem('tfd_sw_reloaded_ts', String(Date.now()));
        } catch {
          // ignore sessionStorage error
        }
        window.location.reload();
      });

      registerSW({
        immediate: true,
        onRegisteredSW: (_swUrl, registration) => {
          if (!registration) return;
          void registration.update().catch(() => {});
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
              void registration.update().catch(() => {});
            }
          });
          // B-09 follow-up：Publish 後若分頁一直保持可見，舊版只在
          // 載入／切回分頁時檢查更新，可能長時間跑舊 JS。
          // 每 60 秒主動檢查一次，新版就緒後由 controllerchange 重載。
          window.setInterval(() => {
            void registration.update().catch(() => {});
          }, 60_000);
          window.addEventListener('focus', () => {
            void registration.update().catch(() => {});
          });
        },
        onRegisterError: () => {
          // 忽略受限瀏覽器（如無痕或 App 內建 WebView）之 Service Worker 註冊限制
        }
      });
    }
  } catch {
    // 忽略跨來源存取 window.top 例外
  }
}

createRoot(document.getElementById('root')!).render(
  <AppErrorBoundary>
    <App />
  </AppErrorBoundary>
);

/**
 * @file src/services/firebaseAuth.ts
 * @description Firebase Authentication、Cloud Firestore 初始化與 Google Workspace OAuth 2.0 授權管理模組。
 * - Firestore 供登入後跨桌機／手機自動雙向同步採購案件、預算科目與刪除歷程。
 * - Workspace Access Token 於記憶體＋sessionStorage 暫存（效期內重新整理不重跳登入），涵蓋 Drive、Sheets、Calendar、Docs、Forms 五大權限範圍。
 * - 內建行動端／LINE／社群 App 內建瀏覽器（WebView）與 iframe 彈窗逾時保護。
 */
import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  signOut,
  User
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

// Reuse app instance if already initialized
const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

// 2026-12-10 移除啟動時對 `test/connection` 的連線驗證：該路徑在
// firestore.rules 裡沒有任何 allow 規則（只有全域拒絕），每次開站都會
// 先吃一次 Missing or insufficient permissions，純屬噪音，且會誤導
// 以為同步本身壞了。Firestore 連線狀態改由實際同步流程的錯誤回報。

export const SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/forms.body'
];

const provider = new GoogleAuthProvider();
SCOPES.forEach((scope) => provider.addScope(scope));

export interface BrowserAuthEnvironment {
  isInAppBrowser: boolean;
  inAppAppName: string;
  isIOS: boolean;
  isAndroid: boolean;
  isMobile: boolean;
  isInIframe: boolean;
}

/**
 * 偵測目前執行環境是否位於 LINE / Facebook / Instagram / WeChat 等內建瀏覽器（WebView）或嵌套 iframe。
 * Google OAuth 安全政策會封鎖內建 WebView 登入（403 disallowed_useragent），且行動端 iframe 易攔截彈窗。
 */
export function detectBrowserAuthEnvironment(
  uaOverride?: string,
  isIframeOverride?: boolean
): BrowserAuthEnvironment {
  const ua =
    uaOverride ??
    (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');
  const lower = ua.toLowerCase();

  const isIOS = /iphone|ipad|ipod/i.test(ua);
  const isAndroid = /android/i.test(ua);
  const isMobile = isIOS || isAndroid || /mobile/i.test(ua);

  let isInIframe = false;
  if (typeof isIframeOverride === 'boolean') {
    isInIframe = isIframeOverride;
  } else if (typeof window !== 'undefined') {
    try {
      isInIframe = window.self !== window.top;
    } catch {
      isInIframe = true;
    }
  }

  let isInAppBrowser = false;
  let inAppAppName = '';

  if (/\bline\//i.test(ua)) {
    isInAppBrowser = true;
    inAppAppName = 'LINE 內建瀏覽器';
  } else if (/fban|fbav|fb_iab|messenger/i.test(ua)) {
    isInAppBrowser = true;
    inAppAppName = 'Facebook / Messenger 內建瀏覽器';
  } else if (/instagram/i.test(ua)) {
    isInAppBrowser = true;
    inAppAppName = 'Instagram 內建瀏覽器';
  } else if (/micromessenger/i.test(ua)) {
    isInAppBrowser = true;
    inAppAppName = '微信 WeChat 內建瀏覽器';
  } else if (/threads/i.test(ua)) {
    isInAppBrowser = true;
    inAppAppName = 'Threads 內建瀏覽器';
  } else if (/gsa\//i.test(ua)) {
    isInAppBrowser = true;
    inAppAppName = 'Google App 內建瀏覽器';
  } else if (isAndroid && /; wv\)/i.test(ua)) {
    isInAppBrowser = true;
    inAppAppName = 'Android App 內建瀏覽器';
  } else if (
    isIOS &&
    !/safari/i.test(lower) &&
    !/crios|fxios|edgios|opios/i.test(lower)
  ) {
    const isStandalone =
      typeof window !== 'undefined' &&
      ((window.navigator as unknown as { standalone?: boolean }).standalone === true ||
        window.matchMedia?.('(display-mode: standalone)').matches);
    if (!isStandalone) {
      isInAppBrowser = true;
      inAppAppName = 'iOS App 內建瀏覽器';
    }
  }

  return {
    isInAppBrowser,
    inAppAppName,
    isIOS,
    isAndroid,
    isMobile,
    isInIframe
  };
}

export class GoogleAuthError extends Error {
  code: string;
  shouldShowBrowserGuide: boolean;

  constructor(code: string, message: string, shouldShowBrowserGuide = false) {
    super(message);
    this.name = 'GoogleAuthError';
    this.code = code;
    this.shouldShowBrowserGuide = shouldShowBrowserGuide;
  }
}

export function mapFirebaseAuthError(error: any): GoogleAuthError {
  if (error instanceof GoogleAuthError) return error;

  const code = String(error?.code || 'auth/unknown');
  const env = detectBrowserAuthEnvironment();

  switch (code) {
    case 'auth/popup-blocked':
      return new GoogleAuthError(
        code,
        '瀏覽器攔截了 Google 登入彈出視窗，請允許彈出視窗，或改用獨立新分頁（Safari / Chrome）開啟登入。',
        true
      );
    case 'auth/popup-closed-by-user':
      return new GoogleAuthError(
        code,
        env.isMobile || env.isInIframe
          ? 'Google 登入視窗已關閉或被行動瀏覽器中斷，若無法彈窗請改用 Safari / Chrome 獨立新分頁開啟。'
          : '已關閉 Google 登入視窗，若需存取雲端硬碟與試算表請重新登入。',
        env.isMobile && env.isInIframe
      );
    case 'auth/cancelled-popup-request':
      return new GoogleAuthError(
        code,
        '登入要求已重設，請重新點擊「登入 Google」。',
        false
      );
    case 'auth/unauthorized-domain':
      return new GoogleAuthError(
        code,
        '目前網址網域尚未授權 Google 登入，請點選「在新分頁獨立開啟」或檢查 Firebase 授權網域。',
        true
      );
    case 'auth/operation-not-supported-in-this-environment':
      return new GoogleAuthError(
        code,
        '目前瀏覽器環境不支援彈窗登入（常見於 App 內建瀏覽器或受限無痕模式），請改用 Safari / Chrome 開啟。',
        true
      );
    case 'auth/network-request-failed':
      return new GoogleAuthError(
        code,
        '網路連線異常，無法連接 Google 驗證伺服器，請確認連線後再試。',
        false
      );
    case 'auth/popup-timeout':
      return new GoogleAuthError(
        code,
        'Google 登入視窗回應逾時（常見於手機分享連結的內建瀏覽器或封鎖彈窗環境），請改用 Safari / Chrome 獨立分頁開啟後登入。',
        true
      );
    default:
      return new GoogleAuthError(
        code,
        error?.message || 'Google 授權失敗或已取消',
        env.isInAppBrowser || (env.isMobile && env.isInIframe)
      );
  }
}

// Flag to indicate if we are currently in sign-in flow
let isSigningIn = false;
let activeSignInAbort: ((err: GoogleAuthError) => void) | null = null;

// Access token 快取：記憶體 + sessionStorage（分頁範圍，關閉分頁即清除）。
// 2026-12-14：原本只存記憶體，重新整理頁面就遺失憑證、被迫重新跳 Google
// 登入彈窗，敏感範圍（完整 Drive）又觸發手機兩步驟確認。改存 sessionStorage
// 後，效期內重新整理不再跳彈窗；憑證本身約 1 小時過期，風險範圍有限。
// Google OAuth 2.0 access tokens expire after 3600s; use a conservative 50-min cap to refresh proactively.
const DEFAULT_TOKEN_TTL_MS = 50 * 60 * 1000;
const TOKEN_STORAGE_KEY = 'progov.workspaceAccessToken.v1';
let cachedAccessToken: string | null = null;
let cachedAccessTokenExpiresAt = 0;
let currentUser: User | null = null;

const persistCachedAccessToken = () => {
  try {
    if (cachedAccessToken && cachedAccessTokenExpiresAt > Date.now()) {
      window.sessionStorage.setItem(
        TOKEN_STORAGE_KEY,
        JSON.stringify({ token: cachedAccessToken, expiresAt: cachedAccessTokenExpiresAt })
      );
    } else {
      window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // sessionStorage 不可用時退回純記憶體快取
  }
};

const restoreCachedAccessToken = () => {
  try {
    const raw = window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { token?: unknown; expiresAt?: unknown };
    if (
      typeof parsed.token === 'string' &&
      typeof parsed.expiresAt === 'number' &&
      parsed.expiresAt > Date.now()
    ) {
      cachedAccessToken = parsed.token;
      cachedAccessTokenExpiresAt = parsed.expiresAt;
    } else {
      window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // 解析失敗視同無快取
  }
};

restoreCachedAccessToken();

export const clearCachedAccessToken = () => {
  cachedAccessToken = null;
  cachedAccessTokenExpiresAt = 0;
  persistCachedAccessToken();
};

export const getAccessTokenExpiresAt = (): number => {
  return cachedAccessTokenExpiresAt;
};

export const isGoogleAuthExpiredError = (error: unknown): boolean => {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
      ? error
      : JSON.stringify(error || '');
  const lower = raw.toLowerCase();
  return (
    lower.includes('google_auth_expired') ||
    lower.includes('google_scope_missing') ||
    lower.includes('invalid authentication credentials') ||
    lower.includes('expected oauth 2 access token') ||
    lower.includes('invalid credentials') ||
    lower.includes('unauthenticated') ||
    lower.includes('insufficient authentication scopes') ||
    lower.includes('request had insufficient') ||
    lower.includes('invalid_token') ||
    lower.includes('token has been expired or revoked')
  );
};

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void,
  onFirebaseUserChange?: (user: User | null) => void
) => {
  return onAuthStateChanged(auth, async (user: User | null) => {
    currentUser = user;
    if (onFirebaseUserChange) {
      onFirebaseUserChange(user);
    }
    if (user) {
      const validToken = getCachedAccessToken();
      if (validToken) {
        if (onAuthSuccess) onAuthSuccess(user, validToken);
      } else if (!isSigningIn) {
        if (onAuthFailure) onAuthFailure();
      }
    } else {
      clearCachedAccessToken();
      if (onAuthFailure) onAuthFailure();
    }
  });
};

export const cancelPendingGoogleSignIn = () => {
  if (activeSignInAbort) {
    activeSignInAbort(
      new GoogleAuthError('auth/cancelled-by-user', '已手動取消等待中的 Google 登入。', false)
    );
  }
  isSigningIn = false;
  activeSignInAbort = null;
};

/**
 * 執行 Google OAuth 彈窗登入（single-flight：併發呼叫共用同一個登入流程）。
 * 2026-12-14：重複／併發呼叫 signInWithPopup 會中斷前一次驗證事件，
 * 觸發 INTERNAL ASSERTION FAILED: Pending promise was never set。
 * 重要：須於使用者點擊事件中同步呼叫（前段不可有 await），以免 iOS Safari 封鎖彈窗。
 */
let inFlightSignIn: Promise<{ user: User; accessToken: string } | null> | null = null;

export const googleSignIn = (options?: {
  forceConsent?: boolean;
}): Promise<{ user: User; accessToken: string } | null> => {
  if (inFlightSignIn) return inFlightSignIn;
  inFlightSignIn = doGoogleSignIn(options).finally(() => {
    inFlightSignIn = null;
  });
  return inFlightSignIn;
};

const doGoogleSignIn = async (options?: {
  forceConsent?: boolean;
}): Promise<{ user: User; accessToken: string } | null> => {
  // 必須在任何 await 之前同步發起 signInWithPopup，保留 Safari/Chrome 使用者手勢授權
  isSigningIn = true;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  const activeProvider = options?.forceConsent
    ? (() => {
        const p = new GoogleAuthProvider();
        SCOPES.forEach((scope) => p.addScope(scope));
        p.setCustomParameters({
          prompt: 'consent',
          include_granted_scopes: 'true'
        });
        return p;
      })()
    : provider;

  try {
    const popupPromise = signInWithPopup(auth, activeProvider);
    // 逾時／取消時 guardPromise 先結束，底層 popupPromise 之後的 rejection
    // 仍須接住，避免 unhandled rejection 干擾下一次登入。
    popupPromise.catch(() => undefined);

    const guardPromise = new Promise<never>((_, reject) => {
      activeSignInAbort = (err) => reject(err);
      timeoutId = setTimeout(() => {
        reject(
          new GoogleAuthError(
            'auth/popup-timeout',
            'Google 登入視窗回應逾時（常見於手機內建瀏覽器或彈窗遭攔截），建議改用 Safari / Chrome 獨立新分頁開啟。',
            true
          )
        );
      }, 45000);
    });

    const result = await Promise.race([popupPromise, guardPromise]);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new GoogleAuthError(
        'auth/missing-token',
        '未從 Google 授權憑證取得 Access Token，請重新授權一次。',
        false
      );
    }

    const rawExpireSec = Number((result as unknown as { _tokenResponse?: { oauthExpireIn?: unknown } })?._tokenResponse?.oauthExpireIn);
    const computedTtlMs =
      Number.isFinite(rawExpireSec) && rawExpireSec > 300
        ? Math.min(DEFAULT_TOKEN_TTL_MS, Math.max(60_000, (rawExpireSec - 180) * 1000))
        : DEFAULT_TOKEN_TTL_MS;

    cachedAccessToken = credential.accessToken;
    cachedAccessTokenExpiresAt = Date.now() + computedTtlMs;
    persistCachedAccessToken();
    currentUser = result.user;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (error: any) {
    const mapped = mapFirebaseAuthError(error);
    console.warn('Google 登入中斷或失敗:', mapped.code, mapped.message);
    throw mapped;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    activeSignInAbort = null;
    isSigningIn = false;
  }
};

export const getCachedAccessToken = (): string | null => {
  if (
    cachedAccessToken &&
    cachedAccessTokenExpiresAt > 0 &&
    Date.now() >= cachedAccessTokenExpiresAt
  ) {
    clearCachedAccessToken();
    return null;
  }
  return cachedAccessToken;
};

export const getAccessToken = async (): Promise<string | null> => {
  return getCachedAccessToken();
};

export const getCurrentUser = (): User | null => {
  return currentUser || auth.currentUser;
};

export const logout = async () => {
  await signOut(auth);
  clearCachedAccessToken();
  currentUser = null;
};

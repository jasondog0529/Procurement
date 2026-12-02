/**
 * @file src/services/firebaseAuth.ts
 * @description Firebase Authentication、Cloud Firestore 初始化與 Google Workspace OAuth 2.0 授權管理模組。
 * - Firestore 供登入後跨桌機／手機自動雙向同步採購案件、預算科目與刪除歷程。
 * - Workspace Access Token 僅於瀏覽器記憶體暫存，涵蓋 Drive、Sheets、Calendar、Docs、Forms 五大權限範圍。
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
import {
  getFirestore,
  doc,
  getDocFromServer
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

// Reuse app instance if already initialized
const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

// 啟動時執行 Firestore 連線驗證（依 Firebase Integration 規範）
async function testConnection() {
  if (typeof window === 'undefined') return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration (Firestore client is offline).');
    }
  }
}
void testConnection();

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

// Cache the access token in memory ONLY (never in localStorage/sessionStorage)
// Google OAuth 2.0 access tokens expire after 3600s; use a conservative 50-min cap to refresh proactively.
const DEFAULT_TOKEN_TTL_MS = 50 * 60 * 1000;
let cachedAccessToken: string | null = null;
let cachedAccessTokenExpiresAt = 0;
let currentUser: User | null = null;

export const clearCachedAccessToken = () => {
  cachedAccessToken = null;
  cachedAccessTokenExpiresAt = 0;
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
 * 執行 Google OAuth 彈窗登入。
 * 重要：須於使用者點擊事件中同步呼叫（前段不可有 await），以免 iOS Safari 封鎖彈窗。
 */
export const googleSignIn = async (options?: {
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

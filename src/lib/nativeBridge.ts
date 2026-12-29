import { Capacitor, CapacitorHttp } from '@capacitor/core';

export interface IncomingAndroidShare {
  url?: string;
  title?: string;
  text?: string;
}

export interface AndroidOAuthResult {
  accessToken?: string;
  expiresIn?: string;
  error?: string;
}

export interface AndroidCapturedPage {
  url?: string;
  title?: string;
  html?: string;
  cancelled?: boolean;
  error?: string;
}

declare global {
  interface Window {
    __SANCHAYA_PENDING_SHARE__?: { text?: string; title?: string; url?: string };
    __SANCHAYA_PENDING_OAUTH__?: AndroidOAuthResult;
    __SANCHAYA_CAPTURED_PAGE__?: AndroidCapturedPage;
    SanchayaAndroid?: {
      openExternalUrl: (url: string) => void;
      openCaptureBrowser?: (url: string) => void;
    };
  }
}

export function isNativePlatform(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function isNativeAndroid(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

/**
 * Fetches text (JSON/HTML/Markdown) using CapacitorHttp on native Android (zero CORS restrictions!),
 * falling back seamlessly to standard browser fetch() on PWA.
 */
export async function nativeFetchText(
  url: string,
  headers?: Record<string, string>
): Promise<{ ok: boolean; status: number; text: string }> {
  if (isNativePlatform()) {
    try {
      const res = await CapacitorHttp.get({ url, headers: headers || {} });
      const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? '');
      return { ok: res.status >= 200 && res.status < 300, status: res.status, text };
    } catch {
      // Fall through to standard fetch
    }
  }
  const res = await fetch(url, headers ? { headers } : undefined);
  const text = await res.text();
  return { ok: res.ok, status: res.status, text };
}

/**
 * Fetches a remote image URL and returns a compressed data URI for true offline reading.
 * On Android native APK, CapacitorHttp bypasses CORS so 100% of article diagrams cache offline!
 */
export async function fetchImageAsOfflineDataUrl(srcUrl: string, maxWidth = 900): Promise<string | null> {
  if (!srcUrl || srcUrl.startsWith('data:')) return srcUrl || null;
  try {
    let rawDataUrl = '';
    if (isNativePlatform()) {
      const res = await CapacitorHttp.get({ url: srcUrl, responseType: 'blob' });
      if (res.status >= 200 && res.status < 300 && typeof res.data === 'string' && res.data.length > 40) {
        const mime =
          (res.headers?.['content-type'] || res.headers?.['Content-Type'] || 'image/jpeg').split(';')[0].trim();
        rawDataUrl = res.data.startsWith('data:') ? res.data : `data:${mime};base64,${res.data}`;
      }
    }

    if (!rawDataUrl) {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch(srcUrl, { mode: 'cors', signal: controller.signal });
        if (!res.ok) return null;
        const blob = await res.blob();
        if (!blob.type.startsWith('image/') || blob.size > 4_500_000) return null;
        rawDataUrl = await new Promise<string>((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(String(fr.result || ''));
          fr.onerror = () => reject(fr.error);
          fr.readAsDataURL(blob);
        });
      } finally {
        window.clearTimeout(timer);
      }
    }

    if (!rawDataUrl) return null;

    // Compress gently onto canvas so cached diagrams stay sharp yet compact in IndexedDB & Drive
    return await new Promise<string | null>((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const scale = Math.min(1, maxWidth / Math.max(img.width, 1));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          const ctx = canvas.getContext('2d');
          if (!ctx) { resolve(rawDataUrl); return; }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.8));
        } catch {
          resolve(rawDataUrl);
        }
      };
      img.onerror = () => resolve(null);
      img.src = rawDataUrl;
    });
  } catch {
    return null;
  }
}

export function subscribeAndroidShare(onShare: (payload: IncomingAndroidShare) => void): () => void {
  const parsePayload = (raw: { text?: string; title?: string; url?: string }) => {
    const rawText = (raw.text || '').trim();
    const extractedUrl = raw.url || rawText.match(/https?:\/\/\S+/)?.[0];
    onShare({
      url: extractedUrl,
      title: raw.title,
      text: extractedUrl ? undefined : rawText,
    });
  };

  if (typeof window !== 'undefined' && window.__SANCHAYA_PENDING_SHARE__) {
    const pending = window.__SANCHAYA_PENDING_SHARE__;
    window.__SANCHAYA_PENDING_SHARE__ = undefined;
    parsePayload(pending);
  }

  const handler = (ev: Event) => {
    const detail = (ev as CustomEvent<{ text?: string; title?: string; url?: string }>).detail;
    if (detail) parsePayload(detail);
  };

  window.addEventListener('sanchaya-android-share', handler);
  return () => window.removeEventListener('sanchaya-android-share', handler);
}


export const ANDROID_OAUTH_BRIDGE_BASE = 'https://project-vayga.github.io/Sanchaya/oauth-bridge.html';

export function openExternalBrowserUrl(url: string): boolean {
  if (typeof window !== 'undefined' && window.SanchayaAndroid?.openExternalUrl) {
    window.SanchayaAndroid.openExternalUrl(url);
    return true;
  }
  if (typeof window !== 'undefined') {
    window.open(url, '_blank', 'noopener');
    return true;
  }
  return false;
}

/**
 * Launches Sanchaya's trusted-browser OAuth bridge on GitHub Pages in Chrome, then resolves
 * automatically when Chrome hands the Google Drive token back via `sanchaya://oauth#...`.
 */
export function requestAndroidBrowserGoogleToken(
  clientId: string,
  scope: string,
  prompt = ''
): Promise<{ accessToken: string; expiresInSec: number }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      window.removeEventListener('sanchaya-android-oauth', onOAuth);
      window.clearTimeout(timer);
    };

    const finish = (detail: AndroidOAuthResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (detail.accessToken) {
        resolve({
          accessToken: detail.accessToken,
          expiresInSec: Number(detail.expiresIn || 3500) || 3500,
        });
      } else {
        reject(new Error(detail.error || 'Google sign-in was cancelled.'));
      }
    };

    const onOAuth = (ev: Event) => {
      const detail = (ev as CustomEvent<AndroidOAuthResult>).detail;
      if (detail) finish(detail);
    };

    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error('Google sign-in timed out. Complete sign-in in Chrome and tap "Return to Sanchaya App".'));
      }
    }, 180_000);

    window.addEventListener('sanchaya-android-oauth', onOAuth);

    // Clear any stale token left from an earlier flow before launching Chrome
    window.__SANCHAYA_PENDING_OAUTH__ = undefined;

    const qp = new URLSearchParams();
    qp.set('client_id', clientId);
    qp.set('scope', scope);
    if (prompt) qp.set('prompt', prompt);

    const bridgeUrl = `${ANDROID_OAUTH_BRIDGE_BASE}?${qp.toString()}`;
    const opened = openExternalBrowserUrl(bridgeUrl);
    if (!opened) {
      settled = true;
      cleanup();
      reject(new Error('Could not open system browser for Google Sign-In.'));
    }
  });
}


export function supportsNativeCaptureBrowser(): boolean {
  return typeof window !== 'undefined' && typeof window.SanchayaAndroid?.openCaptureBrowser === 'function';
}

export function capturePageInAndroidWebView(url: string): Promise<{ url: string; title: string; html: string }> {
  return new Promise((resolve, reject) => {
    if (!supportsNativeCaptureBrowser()) {
      reject(new Error('In-app capture browser is available inside the Android APK.'));
      return;
    }

    let settled = false;
    const cleanup = () => {
      window.removeEventListener('sanchaya-android-captured-page', onCaptured);
    };

    const onCaptured = (ev: Event) => {
      if (settled) return;
      settled = true;
      cleanup();
      const detail = (ev as CustomEvent<AndroidCapturedPage>).detail;
      if (detail?.cancelled) {
        reject(new Error('Capture cancelled.'));
        return;
      }
      if (detail?.error || !detail?.html) {
        reject(new Error(detail?.error || 'Could not capture page content.'));
        return;
      }
      resolve({
        url: detail.url || url,
        title: detail.title || '',
        html: detail.html,
      });
    };

    window.__SANCHAYA_CAPTURED_PAGE__ = undefined;
    window.addEventListener('sanchaya-android-captured-page', onCaptured);
    window.SanchayaAndroid!.openCaptureBrowser!(url);
  });
}

export async function fetchBinaryBlobOffline(srcUrl: string, fallbackMime = 'video/mp4'): Promise<Blob> {
  if (isNativePlatform()) {
    const res = await CapacitorHttp.get({ url: srcUrl, responseType: 'blob' });
    if (res.status >= 200 && res.status < 300 && typeof res.data === 'string' && res.data.length > 0) {
      const mime = (res.headers?.['content-type'] || res.headers?.['Content-Type'] || fallbackMime).split(';')[0].trim();
      const b64 = res.data.includes(',') ? res.data.split(',')[1] : res.data;
      const binStr = atob(b64);
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    }
    throw new Error(`Could not download media clip (HTTP ${res.status}).`);
  }
  const res = await fetch(srcUrl);
  if (!res.ok) throw new Error(`Could not download media clip (HTTP ${res.status}).`);
  return await res.blob();
}

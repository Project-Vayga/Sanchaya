import { Capacitor, CapacitorHttp } from '@capacitor/core';

export interface IncomingAndroidShare {
  url?: string;
  title?: string;
  text?: string;
}

declare global {
  interface Window {
    __SANCHAYA_PENDING_SHARE__?: { text?: string; title?: string; url?: string };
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

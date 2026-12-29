import { nativeFetchText } from './nativeBridge';

export interface ShelfPhotoResult {
  id: string;
  title: string;
  thumbUrl: string;
  fullUrl: string;
  credit: string;
  creditName?: string;
  creditUrl?: string;
  downloadLocation?: string;
  source: 'Unsplash' | 'Openverse' | 'Wikimedia';
}

export interface PhotoSearchResponse {
  results: ShelfPhotoResult[];
  engine: 'unsplash' | 'fallback';
  notice?: string;
}

const UNSPLASH_UTM = 'utm_source=sanchaya&utm_medium=referral';

function appendUtm(rawUrl: string): string {
  if (!rawUrl) return `https://unsplash.com/?${UNSPLASH_UTM}`;
  return `${rawUrl}${rawUrl.includes('?') ? '&' : '?'}${UNSPLASH_UTM}`;
}

export async function trackUnsplashDownload(downloadLocation?: string, accessKey?: string): Promise<void> {
  if (!downloadLocation || !accessKey?.trim()) return;
  try {
    await nativeFetchText(downloadLocation, {
      Authorization: `Client-ID ${accessKey.trim()}`,
      'Accept-Version': 'v1',
    });
  } catch {
    // Non-fatal analytics ping per Unsplash API guidelines
  }
}

async function searchUnsplash(query: string, accessKey: string, limit = 18): Promise<{ results: ShelfPhotoResult[]; error?: string }> {
  try {
    const url =
      `https://api.unsplash.com/search/photos?query=${encodeURIComponent(query)}` +
      `&per_page=${limit}&orientation=landscape&content_filter=high`;
    const res = await nativeFetchText(url, {
      Authorization: `Client-ID ${accessKey.trim()}`,
      'Accept-Version': 'v1',
      Accept: 'application/json',
    });
    if (!res.ok) {
      if (res.status === 401) return { results: [], error: 'Unsplash Access Key rejected (401). Make sure you saved the Access Key (not Secret Key) in 🔑 Yantra Kosh.' };
      if (res.status === 403) return { results: [], error: 'Unsplash hourly rate limit reached (50 req/hr Demo tier). Showing Openverse/Wikimedia fallback for now.' };
      return { results: [], error: `Unsplash search returned HTTP ${res.status}.` };
    }
    const data = JSON.parse(res.text) as {
      results?: Array<{
        id?: string;
        alt_description?: string;
        description?: string;
        urls?: { small?: string; regular?: string; thumb?: string };
        links?: { download_location?: string; html?: string };
        user?: { name?: string; links?: { html?: string } };
      }>;
    };
    const out: ShelfPhotoResult[] = [];
    for (const r of data.results || []) {
      const thumb = r.urls?.small || r.urls?.thumb;
      const full = r.urls?.regular || r.urls?.small;
      if (!thumb || !full) continue;
      const authorName = (r.user?.name || 'Unsplash Photographer').trim();
      const authorUrl = appendUtm(r.user?.links?.html || 'https://unsplash.com/');
      out.push({
        id: `un-${r.id || Math.random().toString(36).slice(2, 7)}`,
        title: (r.alt_description || r.description || query).slice(0, 72),
        thumbUrl: thumb,
        fullUrl: full,
        credit: `Photo by ${authorName} on Unsplash`,
        creditName: authorName,
        creditUrl: authorUrl,
        downloadLocation: r.links?.download_location,
        source: 'Unsplash',
      });
    }
    return { results: out };
  } catch {
    return { results: [], error: 'Could not reach Unsplash right now.' };
  }
}

async function searchOpenverse(query: string, limit = 8): Promise<ShelfPhotoResult[]> {
  try {
    const url = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&page_size=${limit}&mature=false`;
    const res = await nativeFetchText(url, { Accept: 'application/json' });
    if (!res.ok || !res.text) return [];
    const data = JSON.parse(res.text) as {
      results?: Array<{
        id?: string;
        title?: string;
        thumbnail?: string;
        url?: string;
        creator?: string;
      }>;
    };
    const out: ShelfPhotoResult[] = [];
    for (const r of data.results || []) {
      const thumb = r.thumbnail || r.url;
      const full = r.url || r.thumbnail;
      if (!thumb || !full || !/^https?:\/\//i.test(thumb)) continue;
      if (/\.svg(?:[?#].*)?$/i.test(full)) continue;
      out.push({
        id: `ov-${r.id || Math.random().toString(36).slice(2, 7)}`,
        title: (r.title || query).slice(0, 64),
        thumbUrl: thumb,
        fullUrl: full,
        credit: r.creator ? `${r.creator} · Openverse` : 'Openverse (CC)',
        source: 'Openverse',
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function searchWikimediaCommons(query: string, limit = 8): Promise<ShelfPhotoResult[]> {
  try {
    const url =
      `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6` +
      `&gsrsearch=${encodeURIComponent(query + ' filetype:bitmap')}&gsrlimit=${limit}` +
      `&prop=imageinfo&iiprop=url|mime|extmetadata&iiurlwidth=640&format=json&origin=*`;
    const res = await nativeFetchText(url, { Accept: 'application/json' });
    if (!res.ok || !res.text) return [];
    const data = JSON.parse(res.text) as {
      query?: {
        pages?: Record<
          string,
          {
            pageid?: number;
            title?: string;
            imageinfo?: Array<{
              thumburl?: string;
              url?: string;
              mime?: string;
              extmetadata?: { Artist?: { value?: string } };
            }>;
          }
        >;
      };
    };
    const pages = Object.values(data.query?.pages || {});
    const out: ShelfPhotoResult[] = [];
    for (const p of pages) {
      const info = p.imageinfo?.[0];
      if (!info) continue;
      const mime = (info.mime || '').toLowerCase();
      if (!mime.startsWith('image/') || mime.includes('svg') || mime.includes('tiff') || mime.includes('gif')) continue;
      const thumb = info.thumburl || info.url;
      if (!thumb || !/^https?:\/\//i.test(thumb)) continue;
      const cleanTitle = (p.title || query).replace(/^File:/i, '').replace(/\.[^.]+$/, '').replace(/_/g, ' ').slice(0, 64);
      const rawArtist = (info.extmetadata?.Artist?.value || '').replace(/<[^>]+>/g, '').trim().slice(0, 36);
      out.push({
        id: `wm-${p.pageid || Math.random().toString(36).slice(2, 7)}`,
        title: cleanTitle,
        thumbUrl: thumb,
        fullUrl: thumb,
        credit: rawArtist ? `${rawArtist} · Wikimedia` : 'Wikimedia Commons',
        source: 'Wikimedia',
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function searchShelfCoverPhotos(
  rawQuery: string,
  unsplashAccessKey?: string
): Promise<PhotoSearchResponse> {
  const q = rawQuery.trim();
  if (!q) return { results: [], engine: 'fallback' };

  let unsplashNotice: string | undefined;
  if (unsplashAccessKey?.trim()) {
    const un = await searchUnsplash(q, unsplashAccessKey, 18);
    if (un.results.length > 0) {
      return { results: un.results, engine: 'unsplash' };
    }
    unsplashNotice = un.error || `No Unsplash photos matched "${q}" — showing Openverse/Wikimedia fallback.`;
  }

  const [ov, wm] = await Promise.all([searchOpenverse(q, 8), searchWikimediaCommons(q, 8)]);
  const merged: ShelfPhotoResult[] = [];
  const seen = new Set<string>();
  const maxLen = Math.max(ov.length, wm.length);
  for (let i = 0; i < maxLen; i++) {
    for (const cand of [ov[i], wm[i]]) {
      if (!cand || seen.has(cand.thumbUrl)) continue;
      seen.add(cand.thumbUrl);
      merged.push(cand);
    }
  }
  return {
    results: merged.slice(0, 16),
    engine: 'fallback',
    notice: unsplashNotice,
  };
}

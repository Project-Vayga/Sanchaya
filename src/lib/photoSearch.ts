import { nativeFetchText } from './nativeBridge';

export interface ShelfPhotoResult {
  id: string;
  title: string;
  thumbUrl: string;
  fullUrl: string;
  credit: string;
  source: 'Openverse' | 'Wikimedia';
}

async function searchOpenverse(query: string, limit = 10): Promise<ShelfPhotoResult[]> {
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
        source?: string;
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

async function searchWikimediaCommons(query: string, limit = 10): Promise<ShelfPhotoResult[]> {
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

/**
 * Zero-key cover photo search combining Openverse & Wikimedia Commons.
 * Interleaves results so both curated CC photos and niche technical images (e.g., ESP32, hardware) surface cleanly.
 */
export async function searchShelfCoverPhotos(rawQuery: string): Promise<ShelfPhotoResult[]> {
  const q = rawQuery.trim();
  if (!q) return [];
  const [ov, wm] = await Promise.all([searchOpenverse(q, 10), searchWikimediaCommons(q, 10)]);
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
  return merged.slice(0, 18);
}

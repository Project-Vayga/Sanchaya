import type { BlogFeedSubscription, ContentBlock, SanchayaItem } from '../types/sanchaya';
import { cacheClippedImagesOffline, extractArticleFromHtml, formatBytes } from './importer';
import { isNativePlatform, nativeFetchText } from './nativeBridge';

export const DEFAULT_UNCLASSIFIED_FOLDER = 'Reading Room';

export interface ParsedFeedEntry {
  guid: string;
  title: string;
  link: string;
  author: string;
  publishedAt: string;
  htmlContent: string;
  summaryText: string;
  coverUrl?: string;
}

export interface DiscoveredBlogFeed {
  name: string;
  siteUrl: string;
  feedUrl: string;
  entries: ParsedFeedEntry[];
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Enter a Substack or blog URL.');
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const u = new URL(withProto);
  return `${u.protocol}//${u.host}`;
}

function buildFeedCandidates(rawUrl: string): { siteUrl: string; candidates: string[] } {
  const trimmed = rawUrl.trim();
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const u = new URL(withProto);
  const origin = `${u.protocol}//${u.host}`;
  const path = u.pathname.replace(/\/+$/, '');

  const cands: string[] = [];
  if (/(?:\/feed|\/rss|\/atom|\.xml)$/i.test(path)) {
    cands.push(withProto);
  }
  // Substack publications (both *.substack.com and custom domains) always expose /feed
  cands.push(`${origin}/feed`);
  if (path && !path.startsWith('/p/')) {
    cands.push(`${origin}${path}/feed`);
  }
  cands.push(`${origin}/rss.xml`, `${origin}/rss`, `${origin}/atom.xml`, `${origin}/index.xml`);
  return { siteUrl: origin, candidates: Array.from(new Set(cands)) };
}

async function fetchFeedTextCrossPlatform(feedUrl: string): Promise<string | null> {
  // 1. Direct fetch on Android APK (CapacitorHttp has zero CORS restrictions!)
  if (isNativePlatform()) {
    try {
      const res = await nativeFetchText(feedUrl, {
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
      });
      if (res.ok && res.text && /<(?:rss|feed|rdf:RDF)\b/i.test(res.text)) {
        return res.text;
      }
    } catch {
      // Fall through to relays
    }
  } else {
    // Try direct fetch first in case the blog sends CORS headers
    try {
      const direct = await fetch(feedUrl, {
        headers: { Accept: 'application/rss+xml, application/xml, text/xml' },
      });
      if (direct.ok) {
        const txt = await direct.text();
        if (/<(?:rss|feed|rdf:RDF)\b/i.test(txt)) return txt;
      }
    } catch {
      // Expected on Safari PWA due to CORS — fall through cleanly to public relays
    }
  }

  // 2. Clean CORS relays for iPad/iPhone/Web PWA
  const proxies = [
    `https://api.allorigins.win/raw?url=${encodeURIComponent(feedUrl)}`,
    `https://corsproxy.io/?${encodeURIComponent(feedUrl)}`,
  ];
  for (const proxyUrl of proxies) {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 11000);
      try {
        const res = await fetch(proxyUrl, { signal: controller.signal });
        if (res.ok) {
          const txt = await res.text();
          if (/<(?:rss|feed|rdf:RDF)\b/i.test(txt)) return txt;
        }
      } finally {
        window.clearTimeout(timer);
      }
    } catch {
      // Next relay
    }
  }

  return null;
}

async function fetchViaRss2Json(feedUrl: string): Promise<DiscoveredBlogFeed | null> {
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 11000);
    try {
      const res = await fetch(
        `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(feedUrl)}`,
        { signal: controller.signal }
      );
      if (!res.ok) return null;
      const data = (await res.json()) as {
        status?: string;
        feed?: { title?: string; link?: string };
        items?: Array<{
          guid?: string;
          title?: string;
          link?: string;
          author?: string;
          pubDate?: string;
          content?: string;
          description?: string;
          thumbnail?: string;
          enclosure?: { link?: string };
        }>;
      };
      if (data.status !== 'ok' || !Array.isArray(data.items)) return null;
      const entries: ParsedFeedEntry[] = data.items
        .filter((it) => it.title && (it.link || it.guid))
        .map((it) => ({
          guid: String(it.guid || it.link || it.title).trim(),
          title: String(it.title || 'Untitled Post').trim(),
          link: String(it.link || feedUrl).trim(),
          author: String(it.author || data.feed?.title || 'Blog Author').trim(),
          publishedAt: it.pubDate ? new Date(it.pubDate).toISOString() : new Date().toISOString(),
          htmlContent: String(it.content || it.description || '').trim(),
          summaryText: String(it.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
          coverUrl: it.thumbnail || it.enclosure?.link || undefined,
        }));
      const siteUrl = data.feed?.link || normalizeBaseUrl(feedUrl);
      const fallbackName = new URL(siteUrl).hostname.replace(/^www\./, '');
      return {
        name: (data.feed?.title || fallbackName).trim(),
        siteUrl,
        feedUrl,
        entries,
      };
    } finally {
      window.clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

function getTagText(parent: Element, localNames: string[]): string {
  for (const name of localNames) {
    const direct = parent.getElementsByTagName(name)[0];
    if (direct?.textContent?.trim()) return direct.textContent.trim();
    const ns = parent.getElementsByTagNameNS('*', name.includes(':') ? name.split(':')[1] : name)[0];
    if (ns?.textContent?.trim()) return ns.textContent.trim();
  }
  return '';
}

function parseRssOrAtomXml(xmlText: string, feedUrl: string, fallbackSiteUrl: string): DiscoveredBlogFeed | null {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) return null;

  const isAtom = Boolean(doc.querySelector('feed > entry'));
  const entries: ParsedFeedEntry[] = [];
  let feedTitle = '';
  let siteLink = fallbackSiteUrl;

  if (isAtom) {
    feedTitle = doc.querySelector('feed > title')?.textContent?.trim() || '';
    const altLink = doc.querySelector('feed > link[rel="alternate"]')?.getAttribute('href') || doc.querySelector('feed > link')?.getAttribute('href');
    if (altLink && /^https?:\/\//i.test(altLink)) siteLink = altLink;

    const nodes = Array.from(doc.querySelectorAll('feed > entry'));
    for (const ent of nodes.slice(0, 25)) {
      const title = getTagText(ent, ['title']) || 'Untitled Post';
      const linkEl = ent.querySelector('link[rel="alternate"]') || ent.querySelector('link');
      const link = linkEl?.getAttribute('href')?.trim() || '';
      const guid = getTagText(ent, ['id']) || link || title;
      const author = ent.querySelector('author > name')?.textContent?.trim() || feedTitle || 'Author';
      const rawDate = getTagText(ent, ['published', 'updated']);
      const htmlContent = getTagText(ent, ['content', 'summary']);
      const summaryText = htmlContent.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      entries.push({
        guid,
        title,
        link: link || fallbackSiteUrl,
        author,
        publishedAt: rawDate && !Number.isNaN(Date.parse(rawDate)) ? new Date(rawDate).toISOString() : new Date().toISOString(),
        htmlContent,
        summaryText,
      });
    }
  } else {
    const channel = doc.querySelector('channel');
    if (channel) {
      feedTitle = channel.querySelector(':scope > title')?.textContent?.trim() || getTagText(channel, ['title']);
      const cLink = channel.querySelector(':scope > link')?.textContent?.trim();
      if (cLink && /^https?:\/\//i.test(cLink)) siteLink = cLink;
    }
    const items = Array.from(doc.querySelectorAll('item'));
    for (const it of items.slice(0, 25)) {
      const title = getTagText(it, ['title']) || 'Untitled Post';
      const link = getTagText(it, ['link']) || fallbackSiteUrl;
      const guid = getTagText(it, ['guid']) || link || title;
      const author = getTagText(it, ['dc:creator', 'creator', 'author']) || feedTitle || 'Author';
      const rawDate = getTagText(it, ['pubDate', 'dc:date', 'date']);
      const encoded = getTagText(it, ['content:encoded', 'encoded']);
      const desc = getTagText(it, ['description']);
      const htmlContent = encoded.length >= desc.length ? encoded : desc;
      const summaryText = desc.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const encUrl =
        it.querySelector('enclosure[type^="image"]')?.getAttribute('url') ||
        it.getElementsByTagNameNS('*', 'content')[0]?.getAttribute('url') ||
        undefined;
      entries.push({
        guid,
        title,
        link,
        author,
        publishedAt: rawDate && !Number.isNaN(Date.parse(rawDate)) ? new Date(rawDate).toISOString() : new Date().toISOString(),
        htmlContent,
        summaryText,
        coverUrl: encUrl || undefined,
      });
    }
  }

  if (entries.length === 0) return null;
  const hostName = (() => {
    try { return new URL(siteLink).hostname.replace(/^www\./, ''); } catch { return 'Blog'; }
  })();
  return {
    name: feedTitle || hostName,
    siteUrl: siteLink,
    feedUrl,
    entries,
  };
}

export async function discoverBlogFeed(rawUrl: string): Promise<DiscoveredBlogFeed> {
  const { siteUrl, candidates } = buildFeedCandidates(rawUrl);

  for (const cand of candidates) {
    const xml = await fetchFeedTextCrossPlatform(cand);
    if (xml) {
      const parsed = parseRssOrAtomXml(xml, cand, siteUrl);
      if (parsed && parsed.entries.length > 0) return parsed;
    }
    const r2j = await fetchViaRss2Json(cand);
    if (r2j && r2j.entries.length > 0) return r2j;
  }

  throw new Error('Could not find an RSS/Substack feed at that URL. Try pasting the publication homepage (e.g., https://name.substack.com) or its /feed link.');
}

async function convertFeedEntryToMaterial(
  entry: ParsedFeedEntry,
  feed: BlogFeedSubscription
): Promise<SanchayaItem> {
  const now = new Date().toISOString();
  const id = `mat-feed-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const folderTag = feed.targetShelf?.trim() || DEFAULT_UNCLASSIFIED_FOLDER;

  let blocks: ContentBlock[] = [];
  let leadImage: string | undefined = entry.coverUrl;
  let paywallSuspected = false;
  let rawLen = entry.htmlContent.length;

  if (entry.htmlContent && /<[a-z][\s\S]*>/i.test(entry.htmlContent)) {
    const wrappedHtml = `<!doctype html><html><head><title>${entry.title}</title></head><body><article>${entry.htmlContent}</article></body></html>`;
    const extracted = extractArticleFromHtml(wrappedHtml, entry.link, entry.title);
    blocks = extracted.blocks;
    if (!leadImage && extracted.leadImage) leadImage = extracted.leadImage;
    paywallSuspected = extracted.paywallSuspected || extracted.wordCount < 95;
    rawLen = Math.max(rawLen, extracted.rawLength);
  } else if (entry.summaryText) {
    blocks = entry.summaryText
      .split(/\n+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .map((text) => ({ type: 'p' as const, text }));
    paywallSuspected = entry.summaryText.split(/\s+/).length < 95;
  }

  if (paywallSuspected && entry.link) {
    blocks.push({ type: 'hr' });
    blocks.push({
      type: 'blockquote',
      text: `Note: This post appears to be a subscriber preview from ${feed.name}. Open the source link or use "Open & Capture" on Android APK to pull the full logged-in article.`,
    });
  }

  if (blocks.length === 0) {
    blocks = [{ type: 'p', text: entry.summaryText || `New post from ${feed.name}: ${entry.link}` }];
  }

  const cached = await cacheClippedImagesOffline(blocks, 10);
  const finalBlocks = cached.blocks;
  const paragraphs = finalBlocks
    .filter((b) => b.type !== 'img' && b.type !== 'hr' && b.type !== 'table' && b.type !== 'video' && b.text)
    .map((b) => b.text!.trim());

  const desc =
    entry.summaryText.length > 24
      ? entry.summaryText.slice(0, 115) + (entry.summaryText.length > 115 ? '…' : '')
      : paragraphs[0]?.slice(0, 115) || `Article from ${feed.name}`;

  return {
    id,
    title: entry.title,
    description: desc,
    author: entry.author && entry.author !== feed.name ? `${entry.author} · ${feed.name}` : feed.name,
    kind: 'document',
    materialType: 'WEB',
    tags: [folderTag],
    shelfId: 'all',
    storage: 'local',
    sizeLabel: formatBytes(Math.max(1024, rawLen)),
    progress: 0,
    lastPage: 1,
    bookmarked: false,
    lastOpenedAt: now,
    contentUpdatedAt: now,
    updatedAt: now,
    language: 'en',
    coverSeed: Math.floor(Math.random() * 900) + 100,
    coverDataUrl: leadImage,
    nativeCoverDataUrl: leadImage,
    activeCoverMode: leadImage ? 'native' : 'procedural',
    coverSource: leadImage ? 'native' : 'procedural',
    sourceUrl: entry.link,
    feedId: feed.id,
    feedGuid: entry.guid,
    paragraphs,
    blocks: finalBlocks,
    highlights: [],
    pageBookmarks: [],
    notes: [],
    sketches: [],
  };
}

export async function subscribeToBlogFeed(params: {
  url: string;
  targetShelf?: string;
  initialImportCount: 0 | 1 | 3;
}): Promise<{ subscription: BlogFeedSubscription; initialItems: SanchayaItem[] }> {
  const discovered = await discoverBlogFeed(params.url);
  const now = new Date().toISOString();
  const cleanShelf = params.targetShelf?.trim() || undefined;
  const sub: BlogFeedSubscription = {
    id: `feed-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: discovered.name,
    siteUrl: discovered.siteUrl,
    feedUrl: discovered.feedUrl,
    targetShelf: cleanShelf,
    seenGuids: discovered.entries.map((e) => e.guid),
    lastCheckedAt: now,
    lastPostTitle: discovered.entries[0]?.title,
    paused: false,
    createdAt: now,
  };

  const toImport = params.initialImportCount > 0 ? discovered.entries.slice(0, params.initialImportCount) : [];
  const initialItems: SanchayaItem[] = [];
  for (const entry of toImport) {
    initialItems.push(await convertFeedEntryToMaterial(entry, sub));
  }

  return { subscription: sub, initialItems };
}

export async function scanSingleFeed(
  feed: BlogFeedSubscription,
  existingUrls: Set<string>
): Promise<{ updatedFeed: BlogFeedSubscription; newItems: SanchayaItem[] }> {
  const now = new Date().toISOString();
  let parsed: DiscoveredBlogFeed | null = null;
  const xml = await fetchFeedTextCrossPlatform(feed.feedUrl);
  if (xml) parsed = parseRssOrAtomXml(xml, feed.feedUrl, feed.siteUrl);
  if (!parsed) parsed = await fetchViaRss2Json(feed.feedUrl);

  if (!parsed || parsed.entries.length === 0) {
    return {
      updatedFeed: { ...feed, lastCheckedAt: now },
      newItems: [],
    };
  }

  const seenSet = new Set(feed.seenGuids || []);
  const unseen = parsed.entries
    .filter((e) => !seenSet.has(e.guid) && !existingUrls.has(e.link))
    .slice(0, 5);

  const newItems: SanchayaItem[] = [];
  for (const entry of unseen) {
    newItems.push(await convertFeedEntryToMaterial(entry, feed));
    seenSet.add(entry.guid);
  }

  for (const e of parsed.entries) seenSet.add(e.guid);

  return {
    updatedFeed: {
      ...feed,
      name: feed.name || parsed.name,
      seenGuids: Array.from(seenSet).slice(-200),
      lastCheckedAt: now,
      lastPostTitle: parsed.entries[0]?.title || feed.lastPostTitle,
    },
    newItems,
  };
}

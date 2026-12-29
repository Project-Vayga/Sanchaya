import fallbackCatalogRaw from '../data/koshCatalogFallback.json';
import type { KoshCatalog, KoshCatalogModel, KoshCatalogProvider } from '../types/sanchaya';

const LIVE_CATALOG_URLS = [
  'https://project-yantra.github.io/yantra-kosh/catalog.json',
  'https://raw.githubusercontent.com/Project-Yantra/yantra-kosh/main/catalog.json',
];
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
const OPENROUTER_IMAGE_MODELS_URL = 'https://openrouter.ai/api/v1/images/models';
const CATALOG_CACHE_KEY = 'yantra_kosh_catalog_cache_v2';

export function canonicalProviderId(id: string): string {
  const lower = String(id || '').toLowerCase().trim();
  if (lower === 'gemini' || lower === 'google-ai' || lower === 'google-gemini') return 'google';
  if (lower === 'sarvam-ai') return 'sarvam';
  if (lower === 'subq-ai') return 'subq';
  if (lower === 'z.ai' || lower === 'zhipu') return 'zai';
  if (lower === 'open-router' || lower === 'openrouter-ai') return 'openrouter';
  if (lower === 'x-ai') return 'xai';
  if (lower === 'unsplash-api' || lower === 'unsplash-photos' || lower === 'unsplash-search') return 'unsplash';
  return lower;
}

export function getBundledCatalog(): KoshCatalog {
  return fallbackCatalogRaw as unknown as KoshCatalog;
}

function ensureBuiltInMediaProviders(catalog: KoshCatalog): KoshCatalog {
  const bundled = getBundledCatalog();
  const hasUnsplash = (catalog.providers || []).some((p) => canonicalProviderId(p.id) === 'unsplash');
  if (hasUnsplash) return catalog;
  const bundledUnsplash = (bundled.providers || []).find((p) => canonicalProviderId(p.id) === 'unsplash');
  if (!bundledUnsplash) return catalog;
  return {
    ...catalog,
    providers: [...(catalog.providers || []), bundledUnsplash],
  };
}

export async function loadKoshCatalog(forceRefresh = false): Promise<{
  catalog: KoshCatalog;
  source: 'live' | 'cache' | 'bundled';
}> {
  if (!forceRefresh) {
    try {
      const cached = window.localStorage.getItem(CATALOG_CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached) as { fetchedAt: number; catalog: KoshCatalog };
        if (parsed?.catalog?.providers?.length && Date.now() - parsed.fetchedAt < 6 * 3600 * 1000) {
          return { catalog: ensureBuiltInMediaProviders(parsed.catalog), source: 'cache' };
        }
      }
    } catch {
      // Fall through
    }
  }

  for (const url of LIVE_CATALOG_URLS) {
    try {
      const res = await fetch(`${url}?t=${Date.now()}`);
      if (res.ok) {
        const catalog = (await res.json()) as KoshCatalog;
        if (catalog && Array.isArray(catalog.providers) && catalog.providers.length > 0) {
          try {
            window.localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), catalog }));
          } catch {
            // Ignore
          }
          return { catalog: ensureBuiltInMediaProviders(catalog), source: 'live' };
        }
      }
    } catch {
      // Next mirror
    }
  }

  return { catalog: getBundledCatalog(), source: 'bundled' };
}

export async function fetchOpenRouterLiveModels(): Promise<KoshCatalogModel[]> {
  try {
    const res = await fetch(OPENROUTER_MODELS_URL);
    if (!res.ok) return [];
    const data = (await res.json()) as {
      data?: Array<{
        id: string;
        name?: string;
        context_length?: number;
      }>;
    };
    const list = Array.isArray(data.data) ? data.data : [];
    return list
      .filter((m) => m.id && !/:batch$/i.test(m.id))
      .map((m) => ({
        id: m.id,
        name: m.name || m.id,
        active: true,
        capabilities: ['chat', 'translation'],
        contextWindow: m.context_length,
      }));
  } catch {
    return [];
  }
}

export async function fetchOpenRouterImageModels(): Promise<KoshCatalogModel[]> {
  try {
    const res = await fetch(OPENROUTER_IMAGE_MODELS_URL);
    if (!res.ok) return [];
    const data = (await res.json()) as {
      data?: Array<{ id: string; name?: string }>;
    };
    const list = Array.isArray(data.data) ? data.data : [];
    const filtered = list
      .filter((m) => m.id && !/:batch$/i.test(m.id))
      .map((m) => ({
        id: m.id,
        name: m.name || m.id,
        active: true,
        capabilities: ['image_gen'],
      }));
    // Prioritize any :free image models first if available
    filtered.sort((a, b) => {
      const af = a.id.endsWith(':free') ? 0 : 1;
      const bf = b.id.endsWith(':free') ? 0 : 1;
      return af - bf;
    });
    return filtered;
  } catch {
    return [];
  }
}

export function getModelsForProvider(
  catalog: KoshCatalog,
  providerId: string,
  liveOpenRouterModels: KoshCatalogModel[] = [],
  capabilityFilter?: 'image_gen' | 'chat' | 'translation',
  liveOpenRouterImageModels: KoshCatalogModel[] = []
): KoshCatalogModel[] {
  const canon = canonicalProviderId(providerId);
  const provider = catalog.providers.find((p) => canonicalProviderId(p.id) === canon);
  const out: KoshCatalogModel[] = [];
  const seen = new Set<string>();

  if (canon === 'openrouter' && capabilityFilter === 'image_gen') {
    const recommendedImageModels: KoshCatalogModel[] = [
      { id: 'recraft/recraft-v4.1-flash-v2', name: 'Recraft V4.1 Flash V2 ($0.007/img · Best Value)', capabilities: ['image_gen'] },
      { id: 'meta/muse-image-2', name: 'Meta Muse Image 2 ($0.01/img · Editorial)', capabilities: ['image_gen'] },
      { id: 'openai/gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare (Fast)', capabilities: ['image_gen'] },
      { id: 'google/gemini-nano-banana-3', name: 'Google Nano Banana 3 (Premium)', capabilities: ['image_gen'] },
      { id: 'bytedance-seed/seedream-5.5', name: 'ByteDance Seedream 5.5 ($0.02/img)', capabilities: ['image_gen'] },
    ];
    for (const m of [...recommendedImageModels, ...liveOpenRouterImageModels]) {
      if (/:batch$/i.test(m.id)) continue;
      if (!seen.has(m.id)) {
        seen.add(m.id);
        out.push(m);
      }
    }
    return out;
  }

  if (canon === 'google' && capabilityFilter === 'image_gen') {
    const googleExtras: KoshCatalogModel[] = [
      { id: 'gemini-nano-banana-3', name: 'Nano Banana 3 (Direct Gemini API · $0.0336)', capabilities: ['image_gen'] },
      { id: 'gemini-nano-banana-2.1', name: 'Nano Banana 2.1 (Direct Gemini API)', capabilities: ['image_gen'] },
      { id: 'imagen-4', name: 'Imagen 4 (Direct Gemini API)', capabilities: ['image_gen'] },
    ];
    for (const gm of googleExtras) {
      if (!seen.has(gm.id)) {
        seen.add(gm.id);
        out.push(gm);
      }
    }
  }

  if (provider) {
    for (const fam of provider.families || []) {
      const famCaps = fam.capabilities || [];
      for (const m of fam.models || []) {
        if (m.active === false || /:batch$/i.test(m.id)) continue;
        const caps = m.capabilities && m.capabilities.length > 0 ? m.capabilities : famCaps;
        if (capabilityFilter && !caps.includes(capabilityFilter) && !(capabilityFilter === 'chat' && caps.includes('reasoning'))) {
          continue;
        }
        if (!seen.has(m.id)) {
          seen.add(m.id);
          out.push({ ...m, capabilities: caps });
        }
      }
    }
  }

  if (canon === 'openrouter') {
    const curated: KoshCatalogModel[] = [
      { id: 'openrouter/free', name: 'OpenRouter Free Auto-Router (Recommended · $0)', capabilities: ['chat', 'translation'] },
      { id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash', capabilities: ['chat', 'translation'] },
      { id: 'anthropic/claude-sonnet-4', name: 'Claude Sonnet 4', capabilities: ['chat', 'translation'] },
      { id: 'openai/gpt-4.1-mini', name: 'GPT-4.1 Mini', capabilities: ['chat', 'translation'] },
    ];
    for (const m of [...curated, ...liveOpenRouterModels]) {
      if (/:batch$/i.test(m.id)) continue;
      const caps = m.capabilities || ['chat'];
      if (capabilityFilter && !caps.includes(capabilityFilter)) continue;
      if (!seen.has(m.id)) {
        seen.add(m.id);
        out.push(m);
      }
    }
  }

  return out;
}

export function findProviderInCatalog(catalog: KoshCatalog, providerId: string): KoshCatalogProvider | undefined {
  const canon = canonicalProviderId(providerId);
  return catalog.providers.find((p) => canonicalProviderId(p.id) === canon);
}

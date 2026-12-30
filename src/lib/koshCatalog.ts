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
  const providers = (catalog.providers || []).map((p) => {
    const canon = canonicalProviderId(p.id);
    const bundledMatch = (bundled.providers || []).find((bp) => canonicalProviderId(bp.id) === canon);
    if (!bundledMatch) return p;
    const families = [...(p.families || [])];
    // Merge critical audio/TTS/STT families if remote catalog predates them
    for (const bf of bundledMatch.families || []) {
      const bfCaps = bf.capabilities || [];
      if (bfCaps.includes('tts') || bfCaps.includes('transcription')) {
        const existingIdx = families.findIndex((f) => f.id === bf.id);
        if (existingIdx === -1) {
          families.push(bf);
        } else {
          const ex = families[existingIdx];
          const exIds = new Set((ex.models || []).map((m) => m.id));
          const mergedModels = [...(ex.models || [])];
          for (const bm of bf.models || []) {
            if (!exIds.has(bm.id)) mergedModels.push(bm);
          }
          families[existingIdx] = { ...ex, models: mergedModels };
        }
      }
    }
    return { ...p, families };
  });

  // Ensure Unsplash & Local providers exist even if omitted from remote catalog
  for (const requiredId of ['unsplash', 'local']) {
    if (!providers.some((p) => canonicalProviderId(p.id) === requiredId)) {
      const bp = (bundled.providers || []).find((p) => canonicalProviderId(p.id) === requiredId);
      if (bp) providers.push(bp);
    }
  }

  return { ...catalog, providers };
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
  capabilityFilter?: 'image_gen' | 'chat' | 'translation' | 'tts' | 'transcription' | 'ocr' | 'embedding',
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



  if (capabilityFilter === 'embedding') {
    if (canon === 'google') {
      const gEmb: KoshCatalogModel[] = [
        { id: 'gemini-embedding-2', name: 'Gemini Embedding 2 (Recommended · 100+ Languages, 768-dim)', capabilities: ['embedding'] },
        { id: 'gemini-embedding-001', name: 'Gemini Embedding 001 (Text Semantic Search, 768-dim)', capabilities: ['embedding'] },
      ];
      for (const m of gEmb) { seen.add(m.id); out.push(m); }
    } else if (canon === 'openrouter') {
      const orEmb: KoshCatalogModel[] = [
        { id: 'google/gemini-embedding-001', name: 'Gemini Embedding 001 via OpenRouter', capabilities: ['embedding'] },
        { id: 'openai/text-embedding-3-small', name: 'OpenAI Text Embedding 3 Small via OpenRouter', capabilities: ['embedding'] },
        { id: 'qwen/qwen3-embedding-8b', name: 'Qwen3 Embedding 8B via OpenRouter', capabilities: ['embedding'] },
      ];
      for (const m of orEmb) { seen.add(m.id); out.push(m); }
    } else if (canon === 'openai') {
      const oaEmb: KoshCatalogModel[] = [
        { id: 'text-embedding-3-small', name: 'Text Embedding 3 Small (Fast, 768-dim)', capabilities: ['embedding'] },
        { id: 'text-embedding-3-large', name: 'Text Embedding 3 Large', capabilities: ['embedding'] },
      ];
      for (const m of oaEmb) { seen.add(m.id); out.push(m); }
    }
  }

  if (capabilityFilter === 'ocr') {
    if (canon === 'google') {
      const gOcr: KoshCatalogModel[] = [
        { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash (Fast Multi-Column ePaper Vision)', capabilities: ['ocr', 'vision'] },
        { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash (Vision OCR)', capabilities: ['ocr', 'vision'] },
        { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen (Vision OCR)', capabilities: ['ocr', 'vision'] },
      ];
      for (const m of gOcr) { seen.add(m.id); out.push(m); }
    } else if (canon === 'mistral') {
      const mOcr: KoshCatalogModel[] = [
        { id: 'mistral-ocr-4.1', name: 'Mistral OCR 4.1 (Document & ePaper OCR)', capabilities: ['ocr'] },
        { id: 'mistral-small-4', name: 'Mistral Small 4 (Vision)', capabilities: ['ocr', 'vision'] },
      ];
      for (const m of mOcr) { seen.add(m.id); out.push(m); }
    } else if (canon === 'sarvam') {
      const sOcr: KoshCatalogModel[] = [
        { id: 'sarvam-vision-2.1', name: 'Sarvam Vision 2.1 (Indic & English Print OCR)', capabilities: ['ocr', 'vision'] },
      ];
      for (const m of sOcr) { seen.add(m.id); out.push(m); }
    } else if (canon === 'openrouter') {
      const orOcr: KoshCatalogModel[] = [
        { id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash via OpenRouter (Vision OCR)', capabilities: ['ocr', 'vision'] },
        { id: 'openai/gpt-4.1-mini', name: 'GPT-4.1 Mini via OpenRouter (Vision OCR)', capabilities: ['ocr', 'vision'] },
        { id: 'anthropic/claude-sonnet-4', name: 'Claude Sonnet 4 via OpenRouter (Vision OCR)', capabilities: ['ocr', 'vision'] },
        { id: 'openrouter/free', name: 'OpenRouter Free Auto-Router', capabilities: ['ocr', 'vision'] },
      ];
      for (const m of orOcr) { seen.add(m.id); out.push(m); }
    } else if (canon === 'openai') {
      const oaOcr: KoshCatalogModel[] = [
        { id: 'gpt-4o-mini', name: 'GPT-4o Mini (Vision OCR)', capabilities: ['ocr', 'vision'] },
        { id: 'gpt-4.1-mini', name: 'GPT-4.1 Mini (Vision OCR)', capabilities: ['ocr', 'vision'] },
      ];
      for (const m of oaOcr) { seen.add(m.id); out.push(m); }
    } else if (canon === 'anthropic') {
      const anOcr: KoshCatalogModel[] = [
        { id: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4 (Vision OCR)', capabilities: ['ocr', 'vision'] },
        { id: 'claude-3-5-haiku-latest', name: 'Claude 3.5 Haiku (Vision OCR)', capabilities: ['ocr', 'vision'] },
      ];
      for (const m of anOcr) { seen.add(m.id); out.push(m); }
    }
  }

  if (capabilityFilter === 'tts') {
    if (canon === 'google') {
      const gTts: KoshCatalogModel[] = [
        { id: 'gemini-3.8-flash-lite-tts', name: 'Gemini 3.8 Flash-Lite TTS (Fast Read-Aloud · 103 langs)', capabilities: ['tts'] },
        { id: 'gemini-3.8-flash-tts', name: 'Gemini 3.8 Flash TTS (Studio Narration · 132 langs)', capabilities: ['tts'] },
        { id: 'gemini-3.1-flash-tts-preview', name: 'Gemini 3.1 Flash TTS (Preview)', capabilities: ['tts'] },
      ];
      for (const m of gTts) { seen.add(m.id); out.push(m); }
    } else if (canon === 'sarvam') {
      const sTts: KoshCatalogModel[] = [
        { id: 'bulbul:v4-flash', name: 'Bulbul v4 Flash (200+ Personas · Indic & Hinglish)', capabilities: ['tts'] },
        { id: 'bulbul:v3', name: 'Bulbul v3 (37 Classic Speakers · Indic & English)', capabilities: ['tts'] },
      ];
      for (const m of sTts) { seen.add(m.id); out.push(m); }
    } else if (canon === 'local') {
      const lTts: KoshCatalogModel[] = [
        { id: 'device-voice', name: 'Device Voice ($0 Local OS/Browser Speech)', capabilities: ['tts'] },
      ];
      for (const m of lTts) { seen.add(m.id); out.push(m); }
    }
  }

  if (capabilityFilter === 'transcription') {
    if (canon === 'sarvam') {
      const sStt: KoshCatalogModel[] = [
        { id: 'saaras:v4', name: 'Saaras v4 (Codemix EN+HI · Recommended)', capabilities: ['transcription'] },
        { id: 'saaras:v3', name: 'Saaras v3 (Indic STT)', capabilities: ['transcription'] },
        { id: 'dictate-v1', name: 'Sarvam Dictate v1 (Clean Dictation)', capabilities: ['transcription'] },
      ];
      for (const m of sStt) { seen.add(m.id); out.push(m); }
    } else if (canon === 'google') {
      const gStt: KoshCatalogModel[] = [
        { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash (Multilingual Audio STT)', capabilities: ['transcription'] },
        { id: 'gemini-3.5-transcribe', name: 'Gemini 3.5 Transcribe', capabilities: ['transcription'] },
        { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite (Fast Audio STT)', capabilities: ['transcription'] },
      ];
      for (const m of gStt) { seen.add(m.id); out.push(m); }
    } else if (canon === 'groq') {
      const qStt: KoshCatalogModel[] = [
        { id: 'whisper-large-v3-turbo', name: 'Whisper Large v3 Turbo (Groq)', capabilities: ['transcription'] },
      ];
      for (const m of qStt) { seen.add(m.id); out.push(m); }
    } else if (canon === 'openai') {
      const oStt: KoshCatalogModel[] = [
        { id: 'whisper-1', name: 'Whisper-1 (OpenAI)', capabilities: ['transcription'] },
      ];
      for (const m of oStt) { seen.add(m.id); out.push(m); }
    } else if (canon === 'local') {
      const lStt: KoshCatalogModel[] = [
        { id: 'device-mic', name: 'Device Mic ($0 Local SpeechRecognition)', capabilities: ['transcription'] },
      ];
      for (const m of lStt) { seen.add(m.id); out.push(m); }
    }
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
        if (capabilityFilter && !caps.includes(capabilityFilter) && !(capabilityFilter === 'chat' && caps.includes('reasoning')) && !(capabilityFilter === 'ocr' && caps.includes('vision'))) {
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

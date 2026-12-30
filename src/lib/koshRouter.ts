import type {
  ContentBlock,
  FormatPreset,
  KoshCatalog,
  KoshPrefs,
  KoshProcessId,
  KoshRuntimeSession,
  MandalaNode,
  ManthanCard,
  MaterialSummary,
  SanchayaItem,
} from '../types/sanchaya';
import { canonicalProviderId, findProviderInCatalog } from './koshCatalog';
import { compressImageDataUrl, sanitizeAiSvgToDataUri } from './coverGenerator';

const BANNED_GENERIC_TAGS = new Set([
  'reading room',
  'technical specification',
  'technical specifications',
  'document',
  'documents',
  'pdf',
  'epub',
  'docx',
  'article',
  'articles',
  'web clip',
  'web clips',
  'general',
  'misc',
  'miscellaneous',
  'note',
  'notes',
  'video',
  'videos',
  'youtube',
  'unsorted',
  'saved links',
  'link',
]);

function filterDomainTags(rawTags: unknown): string[] {
  if (!Array.isArray(rawTags)) return [];
  const clean: string[] = [];
  for (const x of rawTags) {
    const t = String(x || '').replace(/[#*`"]/g, '').trim();
    if (!t || t.length > 28) continue;
    if (BANNED_GENERIC_TAGS.has(t.toLowerCase())) continue;
    if (!clean.some((c) => c.toLowerCase() === t.toLowerCase())) clean.push(t);
  }
  return clean.slice(0, 3);
}

const NON_TEXT_PROVIDERS = new Set(['sarvam', 'voyage', 'local']);

function isTextCapableModelId(modelId: string): boolean {
  const m = modelId.toLowerCase();
  return !/(?:saaras|bulbul|dictate|whisper|audio|tts|stt|live|embed|rerank|guard|moderation|imagen|recraft|flux|dall-e|image|jepa|aurora|batch)/i.test(m);
}

function pickFirstTextModelForProvider(catalog: KoshCatalog, providerId: string): string | null {
  const prov = findProviderInCatalog(catalog, providerId);
  if (prov) {
    for (const fam of prov.families || []) {
      for (const m of fam.models || []) {
        if (m.id && isTextCapableModelId(m.id)) return m.id;
      }
    }
  }
  if (providerId === 'openrouter') return 'openrouter/free';
  if (providerId === 'google') return 'gemini-2.5-flash';
  if (providerId === 'openai') return 'gpt-4o-mini';
  if (providerId === 'anthropic') return 'claude-3-5-haiku-latest';
  if (providerId === 'deepseek') return 'deepseek-chat';
  if (providerId === 'mistral') return 'mistral-small-latest';
  if (providerId === 'groq') return 'llama-3.3-70b-versatile';
  return null;
}

function buildProviderRoute(
  providerId: string,
  modelId: string,
  apiKey: string,
  catalog: KoshCatalog
): { providerId: string; modelId: string; apiKey: string; protocol: string; baseUrl: string } {
  const provider = findProviderInCatalog(catalog, providerId);
  const protocol = provider?.protocol || (
    providerId === 'google'
      ? 'google-gemini'
      : providerId === 'anthropic'
      ? 'anthropic'
      : providerId === 'sarvam'
      ? 'sarvam'
      : 'openai-compatible'
  );
  const baseUrl =
    provider?.baseUrl ||
    (providerId === 'openrouter'
      ? 'https://openrouter.ai/api/v1'
      : providerId === 'google'
      ? 'https://generativelanguage.googleapis.com/v1beta'
      : providerId === 'anthropic'
      ? 'https://api.anthropic.com/v1'
      : providerId === 'sarvam'
      ? 'https://api.sarvam.ai'
      : 'https://openrouter.ai/api/v1');

  return { providerId, modelId, apiKey, protocol, baseUrl };
}

function resolveBinding(
  processId: KoshProcessId,
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession
): { providerId: string; modelId: string; apiKey: string; protocol: string; baseUrl: string } {
  const configured = prefs.bindings[processId];
  let providerId = canonicalProviderId(configured?.providerId || 'openrouter');
  let modelId = configured?.modelId || 'openrouter/free';
  let apiKey = session.keys[providerId] || '';

  if (!apiKey) {
    const unlockedIds = Object.keys(session.keys).filter((k) => Boolean(session.keys[k]));
    if (unlockedIds.length === 0) {
      throw new Error('AI Keys are locked. Open Account & AI Keys to unlock your key vault or redeem a shared invite.');
    }
    const textPreferred = unlockedIds.filter((id) => !NON_TEXT_PROVIDERS.has(id));
    providerId = textPreferred[0] || unlockedIds[0];
    apiKey = session.keys[providerId];
    const picked = pickFirstTextModelForProvider(catalog, providerId);
    if (picked) modelId = picked;
  }

  return buildProviderRoute(providerId, modelId, apiKey, catalog);
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 22000,
  externalSignal?: AbortSignal
): Promise<Response> {
  if (externalSignal?.aborted) {
    throw new Error('Formatting cancelled.');
  }
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (externalSignal?.aborted) {
      throw new Error('Formatting cancelled.');
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(`Request timed out (${Math.round(timeoutMs / 1000)}s). Try ✦ Quick Format ($0) or switch to a faster Flash/Mini model in Account & AI Keys → AI Routing.`);
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function executeSingleTextCall(
  route: { providerId: string; modelId: string; apiKey: string; protocol: string; baseUrl: string },
  systemPrompt: string,
  userPrompt: string,
  maxTokens: number,
  timeoutMs: number,
  allowReasoningHint: boolean,
  signal?: AbortSignal
): Promise<string> {
  const { providerId, modelId, apiKey, protocol, baseUrl } = route;

  if (protocol === 'google-gemini') {
    const cleanModel = modelId.replace(/^google\//, '');
    const res = await fetchWithTimeout(
      `${baseUrl.replace(/\/$/, '')}/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: { temperature: 0.25, maxOutputTokens: maxTokens },
        }),
      },
      timeoutMs,
      signal
    );
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      throw new Error(`Gemini (${cleanModel}) error ${res.status}: ${errTxt.slice(0, 140)}`);
    }
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('')?.trim() || '';
  }

  if (protocol === 'anthropic') {
    const cleanModel = modelId.replace(/^anthropic\//, '');
    const res = await fetchWithTimeout(
      `${baseUrl.replace(/\/$/, '')}/messages`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify({
          model: cleanModel,
          max_tokens: maxTokens,
          system: systemPrompt,
          messages: [{ role: 'user', content: userPrompt }],
        }),
      },
      timeoutMs,
      signal
    );
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      throw new Error(`Anthropic (${cleanModel}) error ${res.status}: ${errTxt.slice(0, 140)}`);
    }
    const data = (await res.json()) as { content?: Array<{ text?: string }> };
    return data.content?.map((c) => c.text || '').join('')?.trim() || '';
  }

  if (protocol === 'sarvam') {
    const res = await fetchWithTimeout(
      `${baseUrl.replace(/\/$/, '')}/v1/chat/completions`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'api-subscription-key': apiKey },
        body: JSON.stringify({
          model: modelId,
          temperature: 0.25,
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
      },
      timeoutMs,
      signal
    );
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      throw new Error(`Sarvam (${modelId}) error ${res.status}: ${errTxt.slice(0, 140)}`);
    }
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return data.choices?.[0]?.message?.content?.trim() || '';
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  };
  const bodyObj: Record<string, unknown> = {
    model: modelId,
    temperature: 0.25,
    max_tokens: maxTokens,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  };
  if (providerId === 'openrouter') {
    const rawOrigin = typeof window !== 'undefined' ? window.location.origin : '';
    headers['HTTP-Referer'] =
      rawOrigin && !rawOrigin.includes('localhost')
        ? rawOrigin
        : 'https://project-vayga.github.io/Sanchaya/';
    headers['X-Title'] = 'Sanchaya';
    if (allowReasoningHint) {
      bodyObj.reasoning = { effort: 'none', exclude: true };
    }
  }

  const res = await fetchWithTimeout(
    `${baseUrl.replace(/\/$/, '')}/chat/completions`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyObj),
    },
    timeoutMs,
    signal
  );
  const rawBodyText = await res.text().catch(() => '');
  if (!res.ok) {
    throw new Error(`${providerId} (${modelId}) returned ${res.status}: ${rawBodyText.slice(0, 160)}`);
  }

  let data: {
    error?: { message?: string; code?: number | string };
    choices?: Array<{
      message?: {
        content?: string | Array<{ type?: string; text?: string }>;
        reasoning?: string;
      };
    }>;
  } = {};
  try {
    data = JSON.parse(rawBodyText);
  } catch {
    throw new Error(`${providerId} returned non-JSON response.`);
  }

  if (data.error?.message) {
    throw new Error(`${providerId} error: ${data.error.message}`);
  }

  const msg = data.choices?.[0]?.message;
  let contentStr = '';
  if (typeof msg?.content === 'string') {
    contentStr = msg.content.trim();
  } else if (Array.isArray(msg?.content)) {
    contentStr = msg.content.map((p) => p?.text || '').join('').trim();
  }
  if (!contentStr && typeof msg?.reasoning === 'string') {
    contentStr = msg.reasoning.trim();
  }
  return contentStr;
}

async function runTextProcess(
  processId: KoshProcessId,
  systemPrompt: string,
  userPrompt: string,
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession,
  maxTokens = 900,
  opts?: { signal?: AbortSignal; onProgress?: (msg: string) => void }
): Promise<string> {
  const primaryRoute = resolveBinding(processId, catalog, prefs, session);
  const timeoutMs = processId === 'formatting' ? 22000 : 22000;
  const useReasoningHint = primaryRoute.providerId === 'openrouter' && processId !== 'formatting';

  opts?.onProgress?.(`Calling ${primaryRoute.providerId} / ${primaryRoute.modelId}…`);

  let primaryError: Error | null = null;
  try {
    const out = await executeSingleTextCall(
      primaryRoute,
      systemPrompt,
      userPrompt,
      maxTokens,
      timeoutMs,
      useReasoningHint,
      opts?.signal
    );
    if (out) return out;
    primaryError = new Error(`${primaryRoute.providerId} (${primaryRoute.modelId}) returned an empty response.`);
  } catch (err) {
    primaryError = err instanceof Error ? err : new Error(String(err));
  }

  if (opts?.signal?.aborted) {
    throw new Error('Formatting cancelled.');
  }

  // Only retry OpenRouter once on parameter rejection (400/422), NEVER double-wait after a timeout!
  if (
    primaryRoute.providerId === 'openrouter' &&
    primaryError &&
    /(?:400|422|reasoning|max_tokens)/i.test(primaryError.message)
  ) {
    opts?.onProgress?.(`Retrying ${primaryRoute.modelId} with compact settings…`);
    try {
      const safeCap = Math.min(maxTokens, 3200);
      const retryOut = await executeSingleTextCall(
        primaryRoute,
        systemPrompt,
        userPrompt,
        safeCap,
        18000,
        false,
        opts?.signal
      );
      if (retryOut) return retryOut;
    } catch (retryErr) {
      primaryError = retryErr instanceof Error ? retryErr : primaryError;
    }
  }

  if (opts?.signal?.aborted) {
    throw new Error('Formatting cancelled.');
  }

  // Bounded fast fallback: try at most ONE alternate unlocked text provider so the UI never hangs!
  const fallbackOrder = ['openrouter', 'google', 'openai', 'anthropic', 'deepseek', 'mistral', 'groq'];
  for (const altId of fallbackOrder) {
    if (altId === primaryRoute.providerId) continue;
    const altKey = session.keys[altId];
    if (!altKey) continue;
    const altModel = pickFirstTextModelForProvider(catalog, altId);
    if (!altModel) continue;
    opts?.onProgress?.(`Primary route busy — trying fallback ${altId} / ${altModel}…`);
    try {
      const altRoute = buildProviderRoute(altId, altModel, altKey, catalog);
      const altOut = await executeSingleTextCall(
        altRoute,
        systemPrompt,
        userPrompt,
        Math.min(maxTokens, 3600),
        18000,
        false,
        opts?.signal
      );
      if (altOut) return altOut;
    } catch {
      // Stop after 1 fallback attempt — do not chain indefinitely!
    }
    break;
  }

  throw primaryError || new Error(`AI ${processId} failed.`);
}

const SVG_ART_INSTRUCTIONS = [
  'Create a unique, subject-specific minimalist geometric editorial illustration as a self-contained <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200">.',
  'Use ONLY the Sutra Continuum mineral palette: background #FAF8F3 or #F4EDE1, terracotta #D8522B, mineral gold #D89B32, charcoal ink #1C1E21, muted sage #6E8268.',
  'Use 8 to 22 clean SVG vector shapes (<rect>, <circle>, <ellipse>, <path>, <line>, <polygon>) symbolizing the material’s actual topic (e.g. concentric architectural rings, neural network nodes, silicon wafers, wave patterns, abstract personas, geometric arches).',
  'STRICT RULES: NO <text> tags, NO letters, NO numbers, NO scripts, NO external URLs.',
].join(' ');

export async function koshAutoTagAndDescribe(
  title: string,
  excerpt: string,
  existingShelves: string[],
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession
): Promise<{ tags: string[]; description: string }> {
  const sys = [
    'You categorize study materials in Sanchaya into domain/subject Shelves.',
    'Return ONLY a strict JSON object: {"tags": ["Subject1", "Subject2"], "description": "One crisp editorial sentence (max 110 chars) explaining what this material covers — NEVER repeat the title verbatim."}.',
    'TAG RULES: Use 1 to 3 concise Title-Case SUBJECT/TOPIC tags (e.g., "AI Strategy", "Product Systems", "Creator Economy", "Semiconductors", "Cyber Defense").',
    'FORBIDDEN TAGS: Never output format or generic words like "Reading Room", "Technical Specification", "PDF", "Document", "Article", "Video", "General", "Note", or "Unsorted".',
  ].join(' ');

  const user = [
    existingShelves.length > 0
      ? `Existing Library Shelves (reuse matching ones when accurate): ${existingShelves.join(', ')}`
      : 'No existing Shelves yet.',
    `Title: ${title}`,
    `Content / Metadata:\n${excerpt.slice(0, 2200)}`,
  ].join('\n\n');

  const raw = await runTextProcess('tagging', sys, user, catalog, prefs, session, 900);
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as { tags?: unknown; description?: unknown };
      const tags = filterDomainTags(parsed.tags);
      const description = typeof parsed.description === 'string' ? parsed.description.trim().slice(0, 140) : '';
      return { tags, description };
    } catch {
      // Fallback
    }
  }
  return { tags: [], description: '' };
}

/**
 * Free Bespoke AI SVG Editorial Cover Generator ($0 using your Kosh text model!)
 */
export async function koshGenerateBespokeSvgCover(
  title: string,
  description: string,
  tags: string[],
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession
): Promise<string> {
  const sys = `You are a minimalist editorial printmaking illustrator for Sanchaya. ${SVG_ART_INSTRUCTIONS} Output ONLY the raw <svg>...</svg> markup with no markdown fences or commentary.`;
  const user = `Material Title: ${title}\nTopic / Tags: ${tags.join(', ') || 'General Study'}\nSummary: ${description || title}`;

  const raw = await runTextProcess('tagging', sys, user, catalog, prefs, session, 900);
  const uri = sanitizeAiSvgToDataUri(raw);
  if (!uri) {
    throw new Error('Model did not return valid vector SVG shapes. Try again or pick another text model in AI Keys → AI Routing.');
  }
  return uri;
}

/**
 * Single-call Import Enrichment (1 API request instead of 3 — free-tier quota friendly!):
 * Bundles domain tags + 1-line blurb + optional bespoke SVG motif when missing native cover.
 */
export async function koshBundleImportEnrich(params: {
  title: string;
  excerpt: string;
  existingShelves: string[];
  needsTags: boolean;
  needsSvgCover: boolean;
  catalog: KoshCatalog;
  prefs: KoshPrefs;
  session: KoshRuntimeSession;
}): Promise<{ tags: string[]; description: string; svgDataUri?: string }> {
  if (!params.needsTags && !params.needsSvgCover) {
    return { tags: [], description: '' };
  }

  const fields = ['"description": "One crisp editorial sentence (max 110 chars) stating what this material covers — never repeat the title."'];
  if (params.needsTags) {
    fields.unshift('"tags": ["Topic1", "Topic2"]');
  }
  if (params.needsSvgCover) {
    fields.push('"svg": "<svg xmlns=\\"http://www.w3.org/2000/svg\\" viewBox=\\"0 0 320 200\\">...</svg>"');
  }

  const sys = [
    `Return ONLY a valid JSON object with keys: { ${fields.join(', ')} }. No markdown fences.`,
    params.needsTags
      ? 'For tags: 1 to 3 concise Title-Case SUBJECT/DOMAIN tags (reuse existing Shelves where suitable). FORBIDDEN: "Reading Room", "Technical Specification", "PDF", "Document", "Article", "Video", "General", "Unsorted".'
      : '',
    params.needsSvgCover ? `For svg: ${SVG_ART_INSTRUCTIONS}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  const user = [
    params.existingShelves.length > 0 ? `Existing Shelves: ${params.existingShelves.join(', ')}` : '',
    `Title: ${params.title}`,
    `Excerpt:\n${params.excerpt.slice(0, 2000)}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const raw = await runTextProcess('tagging', sys, user, params.catalog, params.prefs, params.session);
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return { tags: [], description: '' };

  try {
    const parsed = JSON.parse(match[0]) as { tags?: unknown; description?: unknown; svg?: unknown };
    const tags = params.needsTags ? filterDomainTags(parsed.tags) : [];
    const description = typeof parsed.description === 'string' ? parsed.description.trim().slice(0, 140) : '';
    const svgDataUri =
      params.needsSvgCover && typeof parsed.svg === 'string' ? sanitizeAiSvgToDataUri(parsed.svg) || undefined : undefined;
    return { tags, description, svgDataUri };
  } catch {
    return { tags: [], description: '' };
  }
}

function countProseWords(text: string): number {
  const cleaned = text.replace(/\[(?:IMG|TABLE|CODE|VIDEO)_\d+\]|\[(?:h1|h2|h3|p|blockquote|li|hr)\]/gi, ' ');
  const m = cleaned.match(/[A-Za-z0-9\u0900-\u097F]+/g);
  return m ? m.length : 0;
}

function parseFormattedBlocksJson(raw: string): { blocks: ContentBlock[]; description?: string; cleanJson: boolean } {
  const stripped = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const fullMatch = stripped.match(/\{[\s\S]*\}/);
  if (fullMatch) {
    try {
      const parsed = JSON.parse(fullMatch[0]) as { blocks?: ContentBlock[]; description?: string };
      if (parsed && Array.isArray(parsed.blocks) && parsed.blocks.length > 0) {
        return { blocks: parsed.blocks, description: parsed.description?.trim(), cleanJson: true };
      }
    } catch {
      // Fall through to salvage inspection
    }
  }

  const salvaged: ContentBlock[] = [];
  const blkRe = /\{\s*"type"\s*:\s*"(h1|h2|h3|p|blockquote|li|hr)"(?:\s*,\s*"text"\s*:\s*"((?:\\.|[^"\\])*)")?\s*\}/g;
  let m: RegExpExecArray | null;
  while ((m = blkRe.exec(stripped)) !== null) {
    const bType = m[1] as ContentBlock['type'];
    const bText = m[2] ? m[2].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\') : undefined;
    salvaged.push(bType === 'hr' ? { type: 'hr' } : { type: bType, text: bText });
  }
  const descM = stripped.match(/"description"\s*:\s*"((?:\\.|[^"\\])*)"/);
  return {
    blocks: salvaged,
    description: descM ? descM[1].replace(/\\"/g, '"').trim() : undefined,
    cleanJson: false,
  };
}

export async function koshCleanFormatBlocks(
  title: string,
  blocks: ContentBlock[],
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession,
  preset?: FormatPreset,
  opts?: { signal?: AbortSignal; onProgress?: (msg: string) => void }
): Promise<{ blocks: ContentBlock[]; description?: string }> {
  const imgMap = new Map<string, ContentBlock>();
  const tableMap = new Map<string, ContentBlock>();
  const codeMap = new Map<string, ContentBlock>();
  const videoMap = new Map<string, ContentBlock>();
  let imgSeq = 0;
  let tableSeq = 0;
  let codeSeq = 0;
  let videoSeq = 0;

  const serializedLines: string[] = [];
  for (const b of blocks) {
    if (b.type === 'img' && (b.cachedSrc || b.src)) {
      const token = `IMG_${imgSeq++}`;
      imgMap.set(token, b);
      serializedLines.push(`[${token}] ${b.caption || b.alt || 'Diagram'}`);
    } else if (b.type === 'table' && b.headers) {
      const token = `TABLE_${tableSeq++}`;
      tableMap.set(token, b);
      serializedLines.push(`[${token}] ${b.headers.join(' | ')}`);
    } else if (b.type === 'code' && b.text) {
      const token = `CODE_${codeSeq++}`;
      codeMap.set(token, b);
      serializedLines.push(`[${token}] ${b.language || 'code'} snippet (${b.text.split('\n').length} lines)`);
    } else if (b.type === 'video' && (b.videoUrl || b.embedUrl)) {
      const token = `VIDEO_${videoSeq++}`;
      videoMap.set(token, b);
      serializedLines.push(`[${token}] ${b.caption || 'Embedded Video'}`);
    } else if (b.type === 'hr') {
      serializedLines.push('[hr]');
    } else if (b.text && b.text.trim()) {
      serializedLines.push(`[${b.type}] ${b.text.trim()}`);
    }
  }

  // Split long articles into ~5,800-char chunks along paragraph/section boundaries so NO article is ever cut off!
  const CHUNK_CHAR_LIMIT = 5800;
  const chunks: string[][] = [];
  let curChunk: string[] = [];
  let curLen = 0;
  for (const line of serializedLines) {
    const addLen = line.length + 1;
    if (curChunk.length > 0 && curLen + addLen > CHUNK_CHAR_LIMIT) {
      chunks.push(curChunk);
      curChunk = [];
      curLen = 0;
    }
    curChunk.push(line);
    curLen += addLen;
  }
  if (curChunk.length > 0) chunks.push(curChunk);

  const presetClause = preset
    ? ` STANDARD FORMAT PRESET ("${preset.name}"): ${preset.rules.instructions}`
    : '';

  const sys =
    `You are Sanchaya’s calm editorial formatter. Remove ONLY leftover web clutter (subscribe prompts, cookie banners, navigation links, share bars) and repair broken headings/paragraphs/lists. CRITICAL INTEGRITY RULE: Preserve 100% of the author’s sentences, facts, arguments, and details verbatim—NEVER summarize, condense, abridge, or drop paragraphs.${presetClause} NEVER modify or rewrite code or media — keep every [IMG_n], [TABLE_n], [CODE_n], and [VIDEO_n] placeholder token verbatim in its exact position as {"type":"p","text":"[TOKEN]"}. Return ONLY valid JSON (no markdown fences): {"description": "1-sentence blurb max 110 chars", "blocks": [{"type": "h1|h2|h3|p|blockquote|li|hr", "text": "..."}]}.`;

  const combinedRawBlocks: ContentBlock[] = [];
  let firstDescription: string | undefined;

  for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
    if (opts?.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const chunkLines = chunks[cIdx];
    const chunkPayload = chunkLines.join('\n');
    const chunkWords = countProseWords(chunkPayload);
    if (chunks.length > 1) {
      opts?.onProgress?.(`Formatting section ${cIdx + 1} of ${chunks.length}…`);
    }
    const partHeader = chunks.length > 1 ? ` (Section ${cIdx + 1} of ${chunks.length} — return ALL blocks from this section completely)` : '';
    const user = `Title: ${title}${partHeader}\n\nRaw Clipped Blocks:\n${chunkPayload}`;

    const raw = await runTextProcess('formatting', sys, user, catalog, prefs, session, 8192, opts);
    const parsed = parseFormattedBlocksJson(raw);

    if (parsed.blocks.length === 0) {
      throw new Error('AI model did not return valid formatted blocks. Try ✦ Quick Format ($0) or switch your Formatting model in AI Keys.');
    }

    const outWords = countProseWords(parsed.blocks.map((b) => b.text || '').join(' '));
    // Strict anti-truncation integrity guard: reject silently shortened or mid-stream truncated output!
    if (chunkWords >= 60 && outWords < Math.round(chunkWords * 0.78)) {
      throw new Error(
        `Blocked truncated AI output on section ${cIdx + 1}/${chunks.length} (${outWords} of ${chunkWords} words returned). Your original text is untouched — try another model in AI Keys → AI Routing or use ✦ Quick Format ($0).`
      );
    }
    if (!parsed.cleanJson && chunkWords >= 60 && outWords < Math.round(chunkWords * 0.9)) {
      throw new Error(
        `AI response cut off mid-stream on section ${cIdx + 1}/${chunks.length}. Your original text is untouched — try another model or ✦ Quick Format ($0).`
      );
    }

    if (cIdx === 0 && parsed.description) {
      firstDescription = parsed.description;
    }
    combinedRawBlocks.push(...parsed.blocks);
  }

  const usedImgs = new Set<string>();
  const usedTables = new Set<string>();
  const usedCodes = new Set<string>();
  const usedVideos = new Set<string>();
  const validTypes = new Set<ContentBlock['type']>(['h1', 'h2', 'h3', 'p', 'blockquote', 'li', 'hr']);

  const restored: ContentBlock[] = [];
  for (const b of combinedRawBlocks) {
    if (!b) continue;
    const rawTxt = (b.text || '').trim();
    const imgTok = rawTxt.match(/^\[(IMG_\d+)\]$/);
    if (imgTok && imgMap.has(imgTok[1])) {
      usedImgs.add(imgTok[1]);
      restored.push(imgMap.get(imgTok[1])!);
      continue;
    }
    const tblTok = rawTxt.match(/^\[(TABLE_\d+)\]$/);
    if (tblTok && tableMap.has(tblTok[1])) {
      usedTables.add(tblTok[1]);
      restored.push(tableMap.get(tblTok[1])!);
      continue;
    }
    const codeTok = rawTxt.match(/^\[(CODE_\d+)\]$/);
    if (codeTok && codeMap.has(codeTok[1])) {
      usedCodes.add(codeTok[1]);
      restored.push(codeMap.get(codeTok[1])!);
      continue;
    }
    const vidTok = rawTxt.match(/^\[(VIDEO_\d+)\]$/);
    if (vidTok && videoMap.has(vidTok[1])) {
      usedVideos.add(vidTok[1]);
      restored.push(videoMap.get(vidTok[1])!);
      continue;
    }
    if (b.type === 'hr' || rawTxt === '[hr]') {
      if (preset && preset.rules.keepDividers === false) continue;
      restored.push({ type: 'hr' });
      continue;
    }
    if (!rawTxt) continue;
    const safeType: ContentBlock['type'] = validTypes.has(b.type) ? b.type : 'p';
    restored.push({ type: safeType, text: rawTxt });
  }

  const missingImgs = Array.from(imgMap.entries()).filter(([k]) => !usedImgs.has(k)).map(([, v]) => v);
  if (missingImgs.length > 0) restored.splice(Math.min(1, restored.length), 0, ...missingImgs);

  const missingVids = Array.from(videoMap.entries()).filter(([k]) => !usedVideos.has(k)).map(([, v]) => v);
  if (missingVids.length > 0) restored.splice(Math.min(2, restored.length), 0, ...missingVids);

  const missingCodes = Array.from(codeMap.entries()).filter(([k]) => !usedCodes.has(k)).map(([, v]) => v);
  if (missingCodes.length > 0) restored.push(...missingCodes);

  const missingTables = Array.from(tableMap.entries()).filter(([k]) => !usedTables.has(k)).map(([, v]) => v);
  if (missingTables.length > 0) restored.push(...missingTables);

  return { blocks: restored, description: firstDescription };
}

/**
 * Paid Raster Cover Art Generator (Manual Only — OpenRouter POST /api/v1/images or Direct Gemini Imagen)
 */
export async function koshGenerateRasterCoverArt(
  title: string,
  description: string,
  tag: string,
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession
): Promise<string> {
  const { providerId, modelId, apiKey, protocol, baseUrl } = resolveBinding('cover_gen', catalog, prefs, session);
  if (/:batch$/i.test(modelId)) {
    throw new Error('Batch image models cannot run live. Pick a standard synchronous model in Account & AI Keys → AI Routing, or use Free AI SVG Cover.');
  }

  const artPrompt = [
    `Minimalist editorial book cover artwork inspired by "${title}" (${tag}).`,
    description ? `Theme: ${description}.` : '',
    'Sutra Continuum calm printmaking aesthetic: warm Shweta ivory paper background (#FAF8F3), subtle terracotta (#D8522B), muted mineral gold (#D89B32), and charcoal ink accents.',
    'Symbolic abstract editorial plate, portrait 3:4 framing, absolutely NO text, NO words, NO letters, NO borders.',
  ]
    .filter(Boolean)
    .join(' ');

  if (protocol === 'google-gemini') {
    const cleanModel = modelId.replace(/^google\//, '');
    if (/imagen/i.test(cleanModel)) {
      const res = await fetchWithTimeout(
        `${baseUrl.replace(/\/$/, '')}/models/${encodeURIComponent(cleanModel)}:predict?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ instances: [{ prompt: artPrompt }], parameters: { sampleCount: 1, aspectRatio: '3:4' } }),
        },
        30000
      );
      if (!res.ok) {
        const et = await res.text().catch(() => '');
        throw new Error(`Google Imagen (${res.status}): ${et.slice(0, 140)}`);
      }
      const data = (await res.json()) as { predictions?: Array<{ bytesBase64Encoded?: string }> };
      const b64 = data.predictions?.[0]?.bytesBase64Encoded;
      if (b64) return compressImageDataUrl(`data:image/png;base64,${b64}`, 420);
    } else {
      const res = await fetchWithTimeout(
        `${baseUrl.replace(/\/$/, '')}/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: artPrompt }] }],
            generationConfig: { responseModalities: ['IMAGE', 'TEXT'] },
          }),
        },
        30000
      );
      if (!res.ok) {
        const et = await res.text().catch(() => '');
        throw new Error(`Google Gemini Image (${res.status}): ${et.slice(0, 140)}`);
      }
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }> } }>;
      };
      const part = data.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
      if (part?.inlineData?.data) {
        const mt = part.inlineData.mimeType || 'image/png';
        return compressImageDataUrl(`data:${mt};base64,${part.inlineData.data}`, 420);
      }
    }
    throw new Error('Google Gemini model did not return image bytes. Try imagen-4 or gemini-2.5-flash-image-preview.');
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  };
  if (providerId === 'openrouter') {
    headers['HTTP-Referer'] = typeof window !== 'undefined' ? window.location.origin : 'https://project-vayga.github.io/Sanchaya/';
    headers['X-Title'] = 'Sanchaya';
  }

  const preferChatImages = /gemini|nano-banana|gpt-5-image|gpt-4o/i.test(modelId);

  if (!preferChatImages) {
    const imgRes = await fetchWithTimeout(
      `${baseUrl.replace(/\/$/, '')}/images`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: modelId,
          prompt: artPrompt,
          aspect_ratio: '3:4',
          resolution: '1K',
          n: 1,
        }),
      },
      30000
    );

    if (imgRes.ok) {
      const payload = (await imgRes.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
      const first = payload.data?.[0];
      if (first?.b64_json) return compressImageDataUrl(`data:image/png;base64,${first.b64_json}`, 420);
      if (first?.url) return compressImageDataUrl(first.url, 420);
    } else {
      const errTxt = await imgRes.text().catch(() => '');
      let detail = errTxt.slice(0, 150);
      try {
        const parsed = JSON.parse(errTxt) as { error?: { message?: string } };
        if (parsed.error?.message) detail = parsed.error.message;
      } catch {
        // raw detail
      }
      if (imgRes.status === 402) {
        throw new Error(`OpenRouter 402 (${detail}). Note: OpenRouter /images requires >$1.00 available credit balance (or switch to a Gemini image model / Free AI SVG Cover).`);
      }
      if (imgRes.status !== 404 && imgRes.status !== 405) {
        throw new Error(`Raster cover failed (${imgRes.status}): ${detail}`);
      }
    }
  }

  const chatRes = await fetchWithTimeout(
    `${baseUrl.replace(/\/$/, '')}/chat/completions`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: modelId,
        modalities: ['image', 'text'],
        messages: [{ role: 'user', content: artPrompt }],
      }),
    },
    30000
  );
  if (!chatRes.ok) {
    const errTxt = await chatRes.text().catch(() => '');
    let detail = errTxt.slice(0, 150);
    try {
      const parsed = JSON.parse(errTxt) as { error?: { message?: string } };
      if (parsed.error?.message) detail = parsed.error.message;
    } catch {
      // raw
    }
    throw new Error(`Raster cover failed (${chatRes.status}): ${detail}`);
  }
  const chatData = (await chatRes.json()) as {
    choices?: Array<{
      message?: {
        images?: Array<{ image_url?: { url?: string }; url?: string }>;
        content?: string | Array<{ image_url?: { url?: string } }>;
      };
    }>;
  };
  const msg = chatData.choices?.[0]?.message;
  const imgUrl = msg?.images?.[0]?.image_url?.url || msg?.images?.[0]?.url;
  if (imgUrl) return compressImageDataUrl(imgUrl, 420);
  if (Array.isArray(msg?.content)) {
    const part = msg.content.find((p) => p.image_url?.url);
    if (part?.image_url?.url) return compressImageDataUrl(part.image_url.url, 420);
  }
  if (typeof msg?.content === 'string') {
    const dm = msg.content.match(/data:image\/[a-zA-Z]+;base64,[A-Za-z0-9+/=]+/);
    if (dm) return compressImageDataUrl(dm[0], 420);
  }
  throw new Error('Selected Raster model did not return an image. Try "✦ Free AI SVG Cover" instead.');
}

export async function koshLookupTerm(
  term: string,
  contextParagraph: string,
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession
): Promise<string> {
  return runTextProcess(
    'lookup_translate',
    'Give a crisp 2-sentence explanation of the selected term in the exact context of the passage.',
    `Term: "${term}"\n\nPassage:\n${contextParagraph.slice(0, 1000)}`,
    catalog,
    prefs,
    session
  );
}

export async function koshTranslatePassage(
  text: string,
  targetLang: 'en' | 'hi',
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession
): Promise<string> {
  const langLabel = targetLang === 'hi' ? 'natural Hindi' : 'clear English';
  return runTextProcess(
    'lookup_translate',
    `Translate the passage accurately into ${langLabel}. Return only the translation.`,
    text.slice(0, 1600),
    catalog,
    prefs,
    session
  );
}


export async function koshGenerateMaterialSummary(
  item: SanchayaItem,
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession
): Promise<{ summary: MaterialSummary; blurb?: string }> {
  const blocks = item.blocks && item.blocks.length > 0 ? item.blocks : item.paragraphs.map((text) => ({ type: 'p' as const, text }));
  const headings = blocks
    .filter((b) => (b.type === 'h1' || b.type === 'h2' || b.type === 'h3') && b.text)
    .map((b) => b.text!.trim())
    .slice(0, 24);

  const prose = item.paragraphs.filter((p) => p && p.trim().length > 18);
  const sampled: string[] = [];
  if (prose.length <= 28) {
    sampled.push(...prose);
  } else {
    sampled.push(...prose.slice(0, 10));
    const step = Math.max(1, Math.floor((prose.length - 14) / 10));
    for (let i = 10; i < prose.length - 4 && sampled.length < 22; i += step) {
      sampled.push(prose[i]);
    }
    sampled.push(...prose.slice(-4));
  }

  const userNotes = (item.notes || []).map((n) => n.text).join('\n');
  const isVideo = item.kind === 'video';
  const hasRichTranscript = sampled.join(' ').length > 350;

  const sys = [
    'You produce a crisp, high-signal reading brief for Sanchaya.',
    'Return ONLY a strict JSON object with no markdown fences:',
    '{"blurb": "1-sentence cover description (max 110 chars, never repeat title)", "overview": "2 to 3 concise sentences capturing the core thesis and scope.", "takeaways": ["Key takeaway 1", "Key takeaway 2", "Key takeaway 3", "Key takeaway 4"]}.',
    'Keep takeaways concrete, specific, and scannable (3 to 5 bullets max).',
  ].join(' ');

  const user = [
    `Title: ${item.title}`,
    `Type: ${item.materialType} | Author/Source: ${item.author}`,
    item.tags.length > 0 ? `Shelves/Tags: ${item.tags.join(', ')}` : '',
    headings.length > 0 ? `Section Headings:\n- ${headings.join('\n- ')}` : '',
    userNotes ? `User Notes:\n${userNotes.slice(0, 1200)}` : '',
    `Sampled Content:\n${sampled.join('\n\n').slice(0, 9500)}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const raw = await runTextProcess('tagging', sys, user, catalog, prefs, session, 950);
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) {
    throw new Error('Summary model did not return structured JSON. Try again or pick a Flash/Mini model in AI Keys → AI Routing.');
  }
  const parsed = JSON.parse(match[0]) as { overview?: string; takeaways?: unknown; blurb?: string };
  const overview = String(parsed.overview || '').trim();
  const takeaways = Array.isArray(parsed.takeaways)
    ? parsed.takeaways.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 5)
    : [];

  if (!overview && takeaways.length === 0) {
    throw new Error('Model returned an empty summary.');
  }

  return {
    blurb: typeof parsed.blurb === 'string' && parsed.blurb.trim().length > 6 ? parsed.blurb.trim().slice(0, 140) : undefined,
    summary: {
      overview: overview || item.description,
      takeaways,
      generatedAt: new Date().toISOString(),
      sourceNote:
        isVideo && !hasRichTranscript
          ? 'Generated from video title, channel & notes (paste transcript or notes for a deeper brief)'
          : item.totalPages && item.totalPages > 12
          ? `Synthesized from headings & sampled passages across ${item.totalPages} pages`
          : undefined,
    },
  };
}


export interface TtsVoiceOption {
  id: string;
  label: string;
}

export const GEMINI_TTS_VOICES: TtsVoiceOption[] = [
  { id: 'Kore', label: 'Kore · Clear & Firm' },
  { id: 'Aoede', label: 'Aoede · Warm & Natural' },
  { id: 'Charon', label: 'Charon · Calm & Informative' },
  { id: 'Fenrir', label: 'Fenrir · Deep & Resonant' },
  { id: 'Puck', label: 'Puck · Upbeat & Lively' },
  { id: 'Zephyr', label: 'Zephyr · Bright & Crisp' },
  { id: 'Orus', label: 'Orus · Steady Narrative' },
  { id: 'Leda', label: 'Leda · Soft & Gentle' },
];

export const SARVAM_V3_VOICES: TtsVoiceOption[] = [
  { id: 'anand', label: 'Anand · Warm & Reassuring' },
  { id: 'kavya', label: 'Kavya · Polished & Articulate' },
  { id: 'kabir', label: 'Kabir · Rich & Cinematic' },
  { id: 'priya', label: 'Priya · Engaging' },
  { id: 'shubh', label: 'Shubh · Confident & Bold' },
  { id: 'ishita', label: 'Ishita · Clear & Crisp' },
  { id: 'mani', label: 'Mani · Calm & Composed' },
];

export const SARVAM_V4_VOICES: TtsVoiceOption[] = [
  { id: '', label: 'Auto (Bulbul v4 Default)' },
  { id: 'simran_en_customer', label: 'Simran · English' },
  { id: 'shubh_enhi_ads', label: 'Shubh · Hinglish' },
  { id: 'ishita_hi_devotional', label: 'Ishita · Hindi' },
];

export function getVoiceOptionsForTtsBinding(providerId: string, modelId: string): TtsVoiceOption[] {
  const canon = canonicalProviderId(providerId);
  if (canon === 'google') return GEMINI_TTS_VOICES;
  if (canon === 'sarvam') {
    return /v4/i.test(modelId) ? SARVAM_V4_VOICES : SARVAM_V3_VOICES;
  }
  return [];
}

function pcmBase64ToWavDataUrl(base64Data: string, mimeType: string): string {
  const cleanB64 = base64Data.replace(/\s+/g, '');
  const bin = atob(cleanB64);
  const len = bin.length;
  // Already a complete WAV (starts with 'RIFF') or MP3/OGG/AAC container
  if (
    (len >= 4 && bin.charCodeAt(0) === 0x52 && bin.charCodeAt(1) === 0x49 && bin.charCodeAt(2) === 0x46 && bin.charCodeAt(3) === 0x46) ||
    /^audio\/(wav|x-wav|mpeg|mp3|ogg|webm|mp4|aac)/i.test(mimeType)
  ) {
    const safeMime = /^audio\//i.test(mimeType) ? mimeType.split(';')[0] : 'audio/wav';
    return `data:${safeMime};base64,${cleanB64}`;
  }

  // Wrap raw 16-bit mono PCM (e.g. audio/L16;codec=pcm;rate=24000) in a 44-byte RIFF WAV header
  const rateMatch = mimeType.match(/rate=(\d+)/i);
  const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  const wavBuf = new ArrayBuffer(44 + len);
  const view = new DataView(wavBuf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + len, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, len, true);

  const outBytes = new Uint8Array(wavBuf);
  for (let i = 0; i < len; i++) outBytes[44 + i] = bin.charCodeAt(i);

  let outBin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < outBytes.length; i += CHUNK) {
    outBin += String.fromCharCode(...outBytes.subarray(i, i + CHUNK));
  }
  return `data:audio/wav;base64,${btoa(outBin)}`;
}

async function blobToBase64Raw(blob: Blob): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => {
      const s = String(fr.result || '');
      const comma = s.indexOf(',');
      resolve(comma >= 0 ? s.slice(comma + 1) : s);
    };
    fr.onerror = () => reject(fr.error || new Error('Failed to read audio blob'));
    fr.readAsDataURL(blob);
  });
}

/**
 * Yantra Kosh Process-Mapped Text-to-Speech:
 * Driven strictly by `koshPrefs.bindings.tts` (Google Gemini TTS, Sarvam Bulbul v4/v3, or Local Device Voice).
 * Synthesizes at natural 1.0x cadence so client-side pitch-preserving `audio.playbackRate` gives instant speed control!
 */
export async function koshSynthesizeSpeech(
  text: string,
  lang: 'source' | 'en' | 'hi',
  koshPrefs: KoshPrefs,
  session: KoshRuntimeSession,
  voiceSpeaker?: string
): Promise<{ audioUri: string; engineLabel: string } | null> {
  const binding = koshPrefs.bindings.tts || { providerId: 'google', modelId: 'gemini-3.8-flash-lite-tts' };
  const providerId = canonicalProviderId(binding.providerId || 'google');
  const modelId = (binding.modelId || '').trim();

  if (providerId === 'local' || modelId === 'device-voice') {
    return null;
  }

  const cleanText = text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 2200);

  if (!cleanText) throw new Error('Nothing to narrate in this passage.');

  // 1. Google Gemini TTS (gemini-3.8-flash-lite-tts / gemini-3.8-flash-tts / gemini-3.1-flash-tts-preview)
  if (providerId === 'google') {
    const apiKey = session.keys.google;
    if (!apiKey) {
      throw new Error('Unlock a Google Gemini key in AI Keys (or switch Read-Aloud Voice to Sarvam / Device Voice in AI Routing).');
    }
    const chosenModel = modelId || 'gemini-3.8-flash-lite-tts';
    const validVoice = GEMINI_TTS_VOICES.some((v) => v.id === voiceSpeaker) ? voiceSpeaker! : 'Kore';
    const speechConfig: Record<string, unknown> = {
      voiceConfig: {
        prebuiltVoiceConfig: { voiceName: validVoice },
      },
    };
    if (lang === 'hi') speechConfig.languageCode = 'hi-IN';
    else if (lang === 'en') speechConfig.languageCode = 'en-IN';

    const callGeminiTts = async (targetModel: string) => {
      const res = await fetchWithTimeout(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: cleanText }] }],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig,
            },
          }),
        },
        30000
      );
      if (!res.ok) {
        const et = await res.text().catch(() => '');
        throw new Error(`Gemini TTS (${targetModel} · ${res.status}): ${et.slice(0, 140)}`);
      }
      const data = (await res.json()) as {
        candidates?: Array<{
          content?: {
            parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }>;
          };
        }>;
      };
      const audioPart = data.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
      const b64 = audioPart?.inlineData?.data;
      if (!b64) throw new Error(`Gemini TTS (${targetModel}) returned no audio payload.`);
      const mime = audioPart?.inlineData?.mimeType || 'audio/wav';
      return {
        audioUri: pcmBase64ToWavDataUrl(b64, mime),
        engineLabel: `${targetModel} · ${validVoice}`,
      };
    };

    try {
      return await callGeminiTts(chosenModel);
    } catch (err) {
      const fallbackModel =
        chosenModel === 'gemini-3.8-flash-lite-tts'
          ? 'gemini-3.8-flash-tts'
          : chosenModel === 'gemini-3.8-flash-tts'
          ? 'gemini-3.1-flash-tts-preview'
          : null;
      if (fallbackModel) {
        try {
          return await callGeminiTts(fallbackModel);
        } catch {
          throw err;
        }
      }
      throw err;
    }
  }

  // 2. Sarvam Bulbul TTS (bulbul:v4-flash / bulbul:v3)
  if (providerId === 'sarvam') {
    const sarvamKey = session.keys.sarvam;
    if (!sarvamKey) {
      throw new Error('Unlock a Sarvam AI key in AI Keys (or switch Read-Aloud Voice in AI Routing).');
    }
    const langCode = lang === 'hi' ? 'hi-IN' : 'en-IN';
    const requestedModel = modelId === 'bulbul:v3' ? 'bulbul:v3' : 'bulbul:v4-flash';

    const callBulbul = async (model: 'bulbul:v4-flash' | 'bulbul:v3', speaker?: string) => {
      const body: Record<string, unknown> = {
        inputs: [cleanText],
        target_language_code: langCode,
        model,
        pace: 1.0,
        enable_preprocessing: true,
      };
      if (speaker) body.speaker = speaker;
      const res = await fetchWithTimeout(
        'https://api.sarvam.ai/text-to-speech',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'api-subscription-key': sarvamKey,
          },
          body: JSON.stringify(body),
        },
        24000
      );
      if (!res.ok) {
        const et = await res.text().catch(() => '');
        throw new Error(`Sarvam TTS (${model} · ${res.status}): ${et.slice(0, 120)}`);
      }
      const data = (await res.json()) as { audios?: string[] };
      const b64 = data.audios?.[0];
      if (!b64) throw new Error('Sarvam TTS returned no audio payload.');
      return {
        audioUri: b64.startsWith('data:') ? b64 : `data:audio/wav;base64,${b64}`,
        engineLabel: `${model}${speaker ? ` · ${speaker}` : ''}`,
      };
    };

    if (requestedModel === 'bulbul:v3') {
      const v3Speaker = SARVAM_V3_VOICES.some((v) => v.id === voiceSpeaker) ? voiceSpeaker! : 'anand';
      return await callBulbul('bulbul:v3', v3Speaker);
    }

    const v4Speaker = SARVAM_V4_VOICES.some((v) => v.id === voiceSpeaker && v.id) ? voiceSpeaker : undefined;
    try {
      return await callBulbul('bulbul:v4-flash', v4Speaker);
    } catch {
      return await callBulbul('bulbul:v3', 'anand');
    }
  }

  throw new Error(`TTS provider "${providerId}" is not supported yet — switch Read-Aloud Narration (TTS) in AI Keys → AI Routing.`);
}

/**
 * Yantra Kosh Process-Mapped Shruti Spoken Reflection Transcription:
 * Driven strictly by `koshPrefs.bindings.stt` (Sarvam Saaras/Dictate, Google Gemini Audio, Groq Whisper, OpenAI Whisper, or Device Mic).
 */
export async function koshTranscribeShrutiAudio(
  audioBlob: Blob,
  koshPrefs: KoshPrefs,
  session: KoshRuntimeSession
): Promise<{ transcript: string; engine: string }> {
  const binding = koshPrefs.bindings.stt || { providerId: 'sarvam', modelId: 'saaras:v4' };
  const providerId = canonicalProviderId(binding.providerId || 'sarvam');
  const modelId = (binding.modelId || '').trim();
  const ext = audioBlob.type.includes('mp4') ? 'm4a' : audioBlob.type.includes('wav') ? 'wav' : 'webm';

  if (providerId === 'local' || modelId === 'device-mic') {
    throw new Error('Shruti STT is mapped to Device Mic ($0 Local).');
  }

  // 1. Sarvam AI (Saaras v4 / Saaras v3 / Dictate v1)
  if (providerId === 'sarvam') {
    if (!session.keys.sarvam) {
      throw new Error('Sarvam key not unlocked — add it in AI Keys or switch Voice Notes in AI Routing.');
    }
    const chosenModel = modelId || 'saaras:v4';
    const fd = new FormData();
    fd.append('file', audioBlob, `shruti.${ext}`);
    fd.append('model', chosenModel);
    if (chosenModel.startsWith('saaras')) {
      fd.append('mode', 'codemix');
    }
    fd.append('language_code', 'unknown');

    const res = await fetchWithTimeout(
      'https://api.sarvam.ai/speech-to-text',
      {
        method: 'POST',
        headers: { 'api-subscription-key': session.keys.sarvam },
        body: fd,
      },
      25000
    );
    if (!res.ok) {
      const et = await res.text().catch(() => '');
      throw new Error(`Sarvam STT (${chosenModel} · ${res.status}): ${et.slice(0, 120)}`);
    }
    const data = (await res.json()) as { transcript?: string };
    if (data.transcript?.trim()) {
      return { transcript: data.transcript.trim(), engine: `Sarvam ${chosenModel}` };
    }
    throw new Error('Sarvam STT returned an empty transcript.');
  }

  // 2. Google Gemini Audio Transcription (gemini-3.8-flash / gemini-3.5-transcribe / gemini-3.5-flash-lite)
  if (providerId === 'google') {
    if (!session.keys.google) {
      throw new Error('Google Gemini key not unlocked — add it in AI Keys or switch Voice Notes in AI Routing.');
    }
    const chosenModel = modelId || 'gemini-3.8-flash';
    const b64Audio = await blobToBase64Raw(audioBlob);
    const mimeType = (audioBlob.type || 'audio/webm').split(';')[0];

    const callGeminiStt = async (targetModel: string) => {
      const res = await fetchWithTimeout(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(session.keys.google)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: 'Transcribe this spoken reflection accurately and verbatim. If the speaker switches between English and Hindi (Hinglish), write Hindi words in natural Latin script (codemix) unless spoken purely in Hindi. Return ONLY the clean transcript text with punctuation and no commentary.',
                  },
                  {
                    inlineData: { mimeType, data: b64Audio },
                  },
                ],
              },
            ],
            generationConfig: { temperature: 0.1 },
          }),
        },
        28000
      );
      if (!res.ok) {
        const et = await res.text().catch(() => '');
        throw new Error(`Gemini STT (${targetModel} · ${res.status}): ${et.slice(0, 120)}`);
      }
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join(' ').trim();
      if (!text) throw new Error(`Gemini STT (${targetModel}) returned empty text.`);
      return { transcript: text, engine: `Google ${targetModel}` };
    };

    try {
      return await callGeminiStt(chosenModel);
    } catch (err) {
      if (chosenModel !== 'gemini-3.8-flash') {
        try {
          return await callGeminiStt('gemini-3.8-flash');
        } catch {
          throw err;
        }
      }
      throw err;
    }
  }

  // 3. Groq Whisper
  if (providerId === 'groq') {
    if (!session.keys.groq) {
      throw new Error('Groq key not unlocked — add it in AI Keys or switch Voice Notes in AI Routing.');
    }
    const chosenModel = modelId || 'whisper-large-v3-turbo';
    const fd = new FormData();
    fd.append('file', audioBlob, `shruti.${ext}`);
    fd.append('model', chosenModel);
    const res = await fetchWithTimeout(
      'https://api.groq.com/openai/v1/audio/transcriptions',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.keys.groq}` },
        body: fd,
      },
      25000
    );
    if (!res.ok) {
      const et = await res.text().catch(() => '');
      throw new Error(`Groq STT (${res.status}): ${et.slice(0, 120)}`);
    }
    const data = (await res.json()) as { text?: string };
    if (data.text?.trim()) {
      return { transcript: data.text.trim(), engine: `Groq ${chosenModel}` };
    }
    throw new Error('Groq Whisper returned an empty transcript.');
  }

  // 4. OpenAI Whisper
  if (providerId === 'openai') {
    if (!session.keys.openai) {
      throw new Error('OpenAI key not unlocked — add it in AI Keys or switch Voice Notes in AI Routing.');
    }
    const chosenModel = modelId || 'whisper-1';
    const fd = new FormData();
    fd.append('file', audioBlob, `shruti.${ext}`);
    fd.append('model', chosenModel);
    const res = await fetchWithTimeout(
      'https://api.openai.com/v1/audio/transcriptions',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.keys.openai}` },
        body: fd,
      },
      25000
    );
    if (!res.ok) {
      const et = await res.text().catch(() => '');
      throw new Error(`OpenAI STT (${res.status}): ${et.slice(0, 120)}`);
    }
    const data = (await res.json()) as { text?: string };
    if (data.text?.trim()) {
      return { transcript: data.text.trim(), engine: `OpenAI ${chosenModel}` };
    }
    throw new Error('OpenAI Whisper returned an empty transcript.');
  }

  throw new Error(`STT provider "${providerId}" is not supported yet — switch Voice Notes (STT) in AI Keys → AI Routing.`);
}

/**
 * Live Manthan AI Synthesis: distills selected materials, highlights, notes, Shruti reflections & Mandala nodes
 * into structured Accept / Hold / Reject synthesis cards using the Kosh `synthesis` binding.
 */
export async function koshGenerateManthanSynthesis(
  items: SanchayaItem[],
  nodes: MandalaNode[],
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession
): Promise<ManthanCard[]> {
  const sourceSnippets: string[] = [];

  for (const it of items.slice(0, 8)) {
    const parts: string[] = [`Material: "${it.title}" [${it.tags.join(', ') || it.materialType}]`];
    if (it.summary?.overview) parts.push(`Summary: ${it.summary.overview}`);
    else if (it.description) parts.push(`Blurb: ${it.description}`);
    if (it.highlights.length > 0) {
      parts.push(`Highlights:\n- ${it.highlights.slice(0, 6).map((h) => `${h.quote}${h.note ? ` (Note: ${h.note})` : ''}`).join('\n- ')}`);
    }
    if ((it.notes || []).length > 0) {
      parts.push(`Typed Notes:\n- ${(it.notes || []).slice(0, 4).map((n) => n.text).join('\n- ')}`);
    }
    if ((it.shrutiNotes || []).length > 0) {
      parts.push(`Spoken Reflections:\n- ${(it.shrutiNotes || []).slice(0, 4).map((s) => s.transcript).join('\n- ')}`);
    }
    sourceSnippets.push(parts.join('\n'));
  }

  if (nodes.length > 0) {
    sourceSnippets.push(`Mandala Nodes:\n- ${nodes.slice(0, 15).map((n) => n.label).join('\n- ')}`);
  }

  if (sourceSnippets.length === 0) {
    throw new Error('Add at least one material, highlight, or Mandala node before running Manthan synthesis.');
  }

  const sys = [
    'You are Sanchaya Manthan, a calm cross-document synthesis studio.',
    'Distill the user’s materials, highlights, notes, and spoken reflections into 3 to 5 crisp, non-obvious synthesis cards.',
    'Return ONLY a strict JSON object with no markdown fences:',
    '{"cards": [{"title": "Sharp insight headline (max 70 chars)", "summary": "2 to 3 concrete sentences connecting ideas across sources.", "sourceTags": ["Topic1", "Topic2"]}]}',
  ].join(' ');

  const user = sourceSnippets.join('\n\n---\n\n').slice(0, 10500);
  const raw = await runTextProcess('synthesis', sys, user, catalog, prefs, session, 1400);
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) {
    throw new Error('Manthan synthesis model did not return structured JSON. Try again or pick another synthesis model in AI Keys → AI Routing.');
  }
  const parsed = JSON.parse(match[0]) as { cards?: Array<{ title?: string; summary?: string; sourceTags?: unknown }> };
  const list = Array.isArray(parsed.cards) ? parsed.cards : [];
  if (list.length === 0) throw new Error('Model returned no synthesis cards.');

  const now = Date.now();
  return list
    .filter((c) => c?.title && c?.summary)
    .slice(0, 5)
    .map((c, idx) => ({
      id: `mth-${now}-${idx}`,
      title: String(c.title).trim().slice(0, 90),
      summary: String(c.summary).trim(),
      status: 'pending' as const,
      sourceTags: Array.isArray(c.sourceTags)
        ? c.sourceTags.map((t) => String(t).trim()).filter(Boolean).slice(0, 3)
        : ['Synthesis'],
    }));
}


function parseDataUrlParts(dataUrl: string): { mimeType: string; base64: string } {
  const m = dataUrl.match(/^data:([^;]+);base64,([\s\S]+)$/);
  if (m) return { mimeType: m[1].trim(), base64: m[2].replace(/\s+/g, '') };
  return { mimeType: 'image/jpeg', base64: dataUrl.replace(/\s+/g, '') };
}

/**
 * Vision / OCR ePaper & Article Image Extractor:
 * Reads 1 or more newspaper/ePaper/article screenshots in exact multi-column reading order,
 * ignores surrounding ads/headers/page numbers, and returns clean structured Sanchaya blocks!
 */
export async function koshOcrImagesToArticle(
  imageDataUrls: string[],
  hints: { fallbackTitle?: string; preset?: FormatPreset },
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession,
  opts?: { signal?: AbortSignal; onProgress?: (msg: string) => void }
): Promise<{ title: string; author: string; description: string; blocks: ContentBlock[] }> {
  if (imageDataUrls.length === 0) {
    throw new Error('Select at least one image to convert via OCR.');
  }

  const configured = prefs.bindings.ocr || { providerId: 'google', modelId: 'gemini-3.8-flash' };
  let providerId = canonicalProviderId(configured.providerId || 'google');
  let modelId = configured.modelId || 'gemini-3.8-flash';
  let apiKey = session.keys[providerId] || '';

  if (!apiKey) {
    const preferredOrder = ['google', 'openrouter', 'openai', 'anthropic', 'mistral', 'sarvam'];
    const found = preferredOrder.find((id) => Boolean(session.keys[id]));
    if (!found) {
      throw new Error('Unlock AI Keys (Account & AI Keys) to convert ePaper or article images to readable text.');
    }
    providerId = found;
    apiKey = session.keys[found];
    modelId =
      found === 'google'
        ? 'gemini-3.8-flash'
        : found === 'openrouter'
        ? 'google/gemini-2.5-flash'
        : found === 'openai'
        ? 'gpt-4o-mini'
        : found === 'anthropic'
        ? 'claude-sonnet-4-20250514'
        : found === 'mistral'
        ? 'mistral-ocr-4.1'
        : 'sarvam-vision-2.1';
  }

  const route = buildProviderRoute(providerId, modelId, apiKey, catalog);
  const presetClause = hints.preset
    ? ` Apply layout style "${hints.preset.name}": ${hints.preset.rules.instructions}`
    : '';

  const sysPrompt = [
    'You are Sanchaya’s high-accuracy ePaper and article OCR engine.',
    'Extract ALL article text from the provided image(s) in exact natural reading order (properly following multi-column newspaper/magazine layouts column by column, top to bottom).',
    'Remove newspaper masthead chrome, ads, page numbers, navigation clutter, and unrelated sidebars, while preserving 100% of the article’s wording, headlines, subheadings, pull-quotes, bullet points, and tables verbatim without summarizing or omitting any paragraph.',
    'If the article contains Hindi or Indic text alongside English, preserve it accurately.',
    presetClause,
    'Return ONLY a strict JSON object with no markdown fences:',
    '{"title": "Article Headline", "author": "Author or Publication if visible", "description": "1-sentence blurb max 110 chars", "blocks": [{"type": "h1|h2|h3|p|blockquote|li|hr", "text": "..."}]}.',
  ].join(' ');

  const allBlocks: ContentBlock[] = [];
  let detectedTitle = '';
  let detectedAuthor = '';
  let detectedDesc = '';

  // Batch up to 2 images per vision request so long multi-page clippings stay sharp and under output token limits
  const BATCH_SIZE = 2;
  const totalBatches = Math.ceil(imageDataUrls.length / BATCH_SIZE);

  for (let bIdx = 0; bIdx < totalBatches; bIdx++) {
    if (opts?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const slice = imageDataUrls.slice(bIdx * BATCH_SIZE, (bIdx + 1) * BATCH_SIZE);
    opts?.onProgress?.(
      totalBatches > 1
        ? `Running OCR on part ${bIdx + 1} of ${totalBatches} via ${route.providerId}…`
        : `Reading & formatting article via ${route.providerId} (${route.modelId})…`
    );

    const userText =
      totalBatches > 1
        ? `Extract part ${bIdx + 1} of ${totalBatches} (${slice.length} image${slice.length === 1 ? '' : 's'}). Return complete JSON.`
        : `Extract the full article from ${slice.length === 1 ? 'this image' : `these ${slice.length} sequential images`} into clean structured JSON.`;

    let raw = '';

    if (route.protocol === 'google-gemini') {
      const cleanModel = route.modelId.replace(/^google\//, '');
      const parts: Array<Record<string, unknown>> = [{ text: userText }];
      for (const imgUrl of slice) {
        const { mimeType, base64 } = parseDataUrlParts(imgUrl);
        parts.push({ inlineData: { mimeType, data: base64 } });
      }
      const res = await fetchWithTimeout(
        `${route.baseUrl.replace(/\/$/, '')}/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(route.apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: sysPrompt }] },
            contents: [{ role: 'user', parts }],
            generationConfig: { temperature: 0.15, maxOutputTokens: 8192 },
          }),
        },
        45000,
        opts?.signal
      );
      if (!res.ok) {
        const et = await res.text().catch(() => '');
        throw new Error(`Gemini OCR (${cleanModel} · ${res.status}): ${et.slice(0, 140)}`);
      }
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      raw = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('')?.trim() || '';
    } else if (route.providerId === 'mistral' && /ocr/i.test(route.modelId)) {
      // Dedicated Mistral OCR endpoint (returns crisp markdown per image!)
      const mdPages: string[] = [];
      for (const imgUrl of slice) {
        const res = await fetchWithTimeout(
          `${route.baseUrl.replace(/\/$/, '')}/ocr`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${route.apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              model: route.modelId,
              document: { type: 'image_url', image_url: imgUrl },
            }),
          },
          45000,
          opts?.signal
        );
        if (!res.ok) {
          const et = await res.text().catch(() => '');
          throw new Error(`Mistral OCR (${res.status}): ${et.slice(0, 140)}`);
        }
        const data = (await res.json()) as { pages?: Array<{ markdown?: string }> };
        for (const pg of data.pages || []) {
          if (pg.markdown?.trim()) mdPages.push(pg.markdown.trim());
        }
      }
      const combinedMd = mdPages.join('\n\n');
      const lines = combinedMd.split(/\n+/).map((l) => l.trim()).filter(Boolean);
      const blocksFromMd: ContentBlock[] = lines.map((line) => {
        if (/^#\s+/.test(line)) return { type: 'h1' as const, text: line.replace(/^#\s+/, '') };
        if (/^##\s+/.test(line)) return { type: 'h2' as const, text: line.replace(/^##\s+/, '') };
        if (/^###+\s+/.test(line)) return { type: 'h3' as const, text: line.replace(/^###+\s+/, '') };
        if (/^>\s+/.test(line)) return { type: 'blockquote' as const, text: line.replace(/^>\s+/, '') };
        if (/^[-*•]\s+/.test(line)) return { type: 'li' as const, text: line.replace(/^[-*•]\s+/, '') };
        return { type: 'p' as const, text: line };
      });
      if (!detectedTitle) {
        const firstH = blocksFromMd.find((b) => b.type === 'h1' || b.type === 'h2')?.text;
        if (firstH) detectedTitle = firstH;
      }
      allBlocks.push(...blocksFromMd);
      continue;
    } else if (route.protocol === 'anthropic') {
      const cleanModel = route.modelId.replace(/^anthropic\//, '');
      const content: Array<Record<string, unknown>> = [{ type: 'text', text: userText }];
      for (const imgUrl of slice) {
        const { mimeType, base64 } = parseDataUrlParts(imgUrl);
        content.push({
          type: 'image',
          source: { type: 'base64', media_type: mimeType, data: base64 },
        });
      }
      const res = await fetchWithTimeout(
        `${route.baseUrl.replace(/\/$/, '')}/messages`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': route.apiKey,
            'anthropic-version': '2023-06-01',
            'anthropic-dangerous-direct-browser-access': 'true',
          },
          body: JSON.stringify({
            model: cleanModel,
            max_tokens: 8192,
            system: sysPrompt,
            messages: [{ role: 'user', content }],
          }),
        },
        45000,
        opts?.signal
      );
      if (!res.ok) {
        const et = await res.text().catch(() => '');
        throw new Error(`Anthropic OCR (${res.status}): ${et.slice(0, 140)}`);
      }
      const data = (await res.json()) as { content?: Array<{ text?: string }> };
      raw = data.content?.map((c) => c.text || '').join('')?.trim() || '';
    } else {
      // OpenAI / OpenRouter / Sarvam Vision / Mistral Vision (OpenAI-compatible multimodal content array)
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (route.protocol === 'sarvam') {
        headers['api-subscription-key'] = route.apiKey;
      } else {
        headers.Authorization = `Bearer ${route.apiKey}`;
      }
      if (route.providerId === 'openrouter') {
        headers['HTTP-Referer'] = 'https://project-vayga.github.io/Sanchaya/';
        headers['X-Title'] = 'Sanchaya';
      }
      const contentArr: Array<Record<string, unknown>> = [{ type: 'text', text: userText }];
      for (const imgUrl of slice) {
        contentArr.push({ type: 'image_url', image_url: { url: imgUrl } });
      }
      const endpoint =
        route.protocol === 'sarvam'
          ? `${route.baseUrl.replace(/\/$/, '')}/v1/chat/completions`
          : `${route.baseUrl.replace(/\/$/, '')}/chat/completions`;
      const res = await fetchWithTimeout(
        endpoint,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: route.modelId,
            temperature: 0.15,
            max_tokens: 8192,
            messages: [
              { role: 'system', content: sysPrompt },
              { role: 'user', content: contentArr },
            ],
          }),
        },
        45000,
        opts?.signal
      );
      if (!res.ok) {
        const et = await res.text().catch(() => '');
        throw new Error(`OCR (${route.providerId} · ${res.status}): ${et.slice(0, 140)}`);
      }
      const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      raw = data.choices?.[0]?.message?.content?.trim() || '';
    }

    const parsed = parseFormattedBlocksJson(raw);
    const fullMatch = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').match(/\{[\s\S]*\}/);
    if (fullMatch) {
      try {
        const meta = JSON.parse(fullMatch[0]) as { title?: string; author?: string; description?: string };
        if (!detectedTitle && meta.title?.trim()) detectedTitle = meta.title.trim();
        if (!detectedAuthor && meta.author?.trim()) detectedAuthor = meta.author.trim();
        if (!detectedDesc && meta.description?.trim()) detectedDesc = meta.description.trim();
      } catch {
        // Ignore meta parse error
      }
    }

    if (parsed.blocks.length > 0) {
      allBlocks.push(...parsed.blocks);
    } else if (raw.trim().length > 20) {
      // Fallback: plain paragraphs if model returned plain text instead of JSON
      raw
        .split(/\n{2,}/)
        .map((p) => p.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .forEach((text) => allBlocks.push({ type: 'p', text }));
    }
  }

  if (allBlocks.length === 0) {
    throw new Error('OCR did not extract readable text. Try another Vision model in Account & AI Keys → AI Routing.');
  }

  const finalTitle =
    detectedTitle ||
    allBlocks.find((b) => (b.type === 'h1' || b.type === 'h2') && b.text)?.text ||
    hints.fallbackTitle ||
    'Scanned Article';
  const finalAuthor = detectedAuthor || 'OCR Scanned Article';
  const firstProse = allBlocks.find((b) => b.type === 'p' && b.text && b.text.length > 24)?.text || finalTitle;
  const finalDesc =
    detectedDesc ||
    (firstProse.length > 115 ? `${firstProse.slice(0, 112).trim()}…` : firstProse);

  return {
    title: finalTitle.slice(0, 120),
    author: finalAuthor.slice(0, 80),
    description: finalDesc.slice(0, 140),
    blocks: allBlocks,
  };
}


export const SEMANTIC_EMBED_DIMS = 768;

export async function koshGenerateEmbeddings(
  texts: string[],
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession,
  opts?: { taskType?: 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY'; signal?: AbortSignal }
): Promise<{ vectors: number[][]; modelSignature: string }> {
  if (texts.length === 0) return { vectors: [], modelSignature: '' };

  const configured = prefs.bindings.embeddings || { providerId: 'google', modelId: 'gemini-embedding-2' };
  let providerId = canonicalProviderId(configured.providerId || 'google');
  let modelId = configured.modelId || 'gemini-embedding-2';
  let apiKey = session.keys[providerId] || '';

  if (!apiKey) {
    const order = ['google', 'openrouter', 'openai'];
    const fallback = order.find((id) => Boolean(session.keys[id]));
    if (!fallback) {
      throw new Error('Unlock AI Keys (Google, OpenRouter, or OpenAI) to use Semantic Search embeddings.');
    }
    providerId = fallback;
    apiKey = session.keys[fallback];
    modelId =
      fallback === 'google'
        ? 'gemini-embedding-2'
        : fallback === 'openrouter'
        ? 'openai/text-embedding-3-small'
        : 'text-embedding-3-small';
  }

  const route = buildProviderRoute(providerId, modelId, apiKey, catalog);
  const sig = `${route.providerId}:${route.modelId}:${SEMANTIC_EMBED_DIMS}`;
  const cleaned = texts.map((t) => t.replace(/\s+/g, ' ').trim().slice(0, 6000) || ' ');

  if (route.protocol === 'google-gemini') {
    const cleanModel = route.modelId.replace(/^google\//, '');
    const vectors: number[][] = [];
    for (const txt of cleaned) {
      if (opts?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const body: Record<string, unknown> = {
        content: { parts: [{ text: txt }] },
        outputDimensionality: SEMANTIC_EMBED_DIMS,
      };
      if (cleanModel.includes('001') && opts?.taskType) {
        body.taskType = opts.taskType;
      }
      const res = await fetchWithTimeout(
        `${route.baseUrl.replace(/\/$/, '')}/models/${encodeURIComponent(cleanModel)}:embedContent?key=${encodeURIComponent(route.apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        25000,
        opts?.signal
      );
      if (!res.ok) {
        const et = await res.text().catch(() => '');
        throw new Error(`Gemini Embeddings (${cleanModel} · ${res.status}): ${et.slice(0, 140)}`);
      }
      const data = (await res.json()) as { embedding?: { values?: number[] } };
      const vals = data.embedding?.values;
      if (!Array.isArray(vals) || vals.length === 0) {
        throw new Error('Embedding response was empty.');
      }
      vectors.push(vals.slice(0, SEMANTIC_EMBED_DIMS));
    }
    return { vectors, modelSignature: sig };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${route.apiKey}`,
  };
  if (route.providerId === 'openrouter') {
    headers['HTTP-Referer'] = 'https://project-vayga.github.io/Sanchaya/';
    headers['X-Title'] = 'Sanchaya';
  }
  const payload: Record<string, unknown> = {
    model: route.modelId,
    input: cleaned,
  };
  if (route.modelId.includes('text-embedding-3') || route.modelId.includes('gemini-embedding')) {
    payload.dimensions = SEMANTIC_EMBED_DIMS;
  }
  const res = await fetchWithTimeout(
    `${route.baseUrl.replace(/\/$/, '')}/embeddings`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    },
    30000,
    opts?.signal
  );
  if (!res.ok) {
    const et = await res.text().catch(() => '');
    throw new Error(`Embeddings (${route.providerId} · ${res.status}): ${et.slice(0, 140)}`);
  }
  const data = (await res.json()) as {
    data?: Array<{ index?: number; embedding?: number[] }>;
  };
  const sorted = [...(data.data || [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const vectors = sorted
    .map((d) => (Array.isArray(d.embedding) ? d.embedding.slice(0, SEMANTIC_EMBED_DIMS) : []))
    .filter((v) => v.length > 0);
  if (vectors.length !== cleaned.length) {
    throw new Error('Incomplete embeddings returned by provider.');
  }
  return { vectors, modelSignature: sig };
}

export async function koshAskLibrary(
  question: string,
  passages: Array<{
    refNum: number;
    itemTitle: string;
    sourceKind: string;
    pageNumber?: number;
    text: string;
  }>,
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession
): Promise<{ answer: string; usedModel: string }> {
  if (passages.length === 0) {
    return {
      answer: 'No relevant passages were found in the selected scope to answer that question.',
      usedModel: 'local',
    };
  }

  const contextBlock = passages
    .map(
      (p) =>
        `[${p.refNum}] "${p.itemTitle}" (${p.sourceKind}${p.pageNumber ? `, p.${p.pageNumber}` : ''}):\n${p.text.slice(0, 950)}`
    )
    .join('\n\n');

  const sysPrompt =
    'You are Sanchaya’s Cognitive Library Assistant. Answer the user’s question using ONLY the numbered excerpts from their personal library below. Cite supporting excerpts inline as [1], [2], etc. Be crisp, insightful, and direct. If the library excerpts do not fully answer the question, state clearly what is covered and what is missing.';
  const userPrompt = `Question: ${question}\n\nLibrary Excerpts:\n${contextBlock}`;
  const binding = resolveBinding('synthesis', catalog, prefs, session);
  const text = await runTextProcess(
    'synthesis',
    sysPrompt,
    userPrompt,
    catalog,
    prefs,
    session,
    900
  );

  return {
    answer: text.trim(),
    usedModel: `${binding.providerId}/${binding.modelId}`,
  };
}

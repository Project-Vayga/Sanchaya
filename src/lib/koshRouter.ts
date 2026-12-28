import type {
  ContentBlock,
  KoshCatalog,
  KoshPrefs,
  KoshProcessId,
  KoshRuntimeSession,
} from '../types/sanchaya';
import { canonicalProviderId, findProviderInCatalog } from './koshCatalog';
import { compressImageDataUrl } from './coverGenerator';

function resolveBinding(
  processId: KoshProcessId,
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession
): { providerId: string; modelId: string; apiKey: string; protocol: string; baseUrl: string } {
  const configured = prefs.bindings[processId];
  let providerId = canonicalProviderId(configured?.providerId || 'openrouter');
  let modelId = configured?.modelId || 'google/gemini-2.5-flash';
  let apiKey = session.keys[providerId] || '';

  if (!apiKey) {
    const unlockedIds = Object.keys(session.keys).filter((k) => Boolean(session.keys[k]));
    if (unlockedIds.length === 0) {
      throw new Error('Yantra Kosh is locked. Tap 🔑 Yantra Kosh to unlock your .yantra-vault or redeem a shared invite.');
    }
    providerId = unlockedIds[0];
    apiKey = session.keys[providerId];
    const prov = findProviderInCatalog(catalog, providerId);
    const firstModel = prov?.families?.[0]?.models?.[0]?.id;
    if (firstModel) modelId = firstModel;
  }

  const provider = findProviderInCatalog(catalog, providerId);
  const protocol = provider?.protocol || 'openai-compatible';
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

async function runTextProcess(
  processId: KoshProcessId,
  systemPrompt: string,
  userPrompt: string,
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession
): Promise<string> {
  const { providerId, modelId, apiKey, protocol, baseUrl } = resolveBinding(processId, catalog, prefs, session);

  if (protocol === 'google-gemini') {
    const cleanModel = modelId.replace(/^google\//, '');
    const res = await fetch(
      `${baseUrl.replace(/\/$/, '')}/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: { temperature: 0.2 },
        }),
      }
    );
    if (!res.ok) throw new Error(`Gemini error (${res.status})`);
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('')?.trim() || '';
  }

  if (protocol === 'anthropic') {
    const cleanModel = modelId.replace(/^anthropic\//, '');
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: cleanModel,
        max_tokens: 1800,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
      }),
    });
    if (!res.ok) throw new Error(`Anthropic error (${res.status})`);
    const data = (await res.json()) as { content?: Array<{ text?: string }> };
    return data.content?.map((c) => c.text || '').join('')?.trim() || '';
  }

  if (protocol === 'sarvam') {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'api-subscription-key': apiKey },
      body: JSON.stringify({
        model: modelId,
        temperature: 0.2,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });
    if (!res.ok) throw new Error(`Sarvam error (${res.status})`);
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return data.choices?.[0]?.message?.content?.trim() || '';
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  };
  if (providerId === 'openrouter') {
    headers['HTTP-Referer'] = typeof window !== 'undefined' ? window.location.origin : 'https://project-vayga.github.io/Sanchaya/';
    headers['X-Title'] = 'Sanchaya · Yantra Kosh';
  }

  const res = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: modelId,
      temperature: 0.2,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`${providerId} returned ${res.status}: ${errTxt.slice(0, 140)}`);
  }
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return data.choices?.[0]?.message?.content?.trim() || '';
}

export async function koshAutoTagAndDescribe(
  title: string,
  excerpt: string,
  existingTags: string[],
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession
): Promise<{ tags: string[]; description: string }> {
  const sys =
    'Return ONLY a strict JSON object {"tags": ["Tag1", "Tag2"], "description": "Concise 1-sentence editorial blurb (max 110 chars) explaining what this material is about."}. No markdown fences.';
  const user = [
    existingTags.length > 0
      ? `Existing folder tags (reuse matching ones where suitable): ${existingTags.join(', ')}`
      : 'No existing folder tags yet.',
    `Title: ${title}`,
    `Excerpt:\n${excerpt.slice(0, 2200)}`,
  ].join('\n\n');

  const raw = await runTextProcess('tagging', sys, user, catalog, prefs, session);
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as { tags?: unknown; description?: unknown };
      const tags = Array.isArray(parsed.tags)
        ? parsed.tags.map((x) => String(x || '').trim()).filter((x) => x.length > 0 && x.length <= 28).slice(0, 3)
        : [];
      const description = typeof parsed.description === 'string' ? parsed.description.trim().slice(0, 140) : '';
      return { tags: tags.length > 0 ? tags : ['Reading Room'], description };
    } catch {
      // Fallback
    }
  }
  return { tags: ['Reading Room'], description: '' };
}

export async function koshCleanFormatBlocks(
  title: string,
  blocks: ContentBlock[],
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession
): Promise<{ blocks: ContentBlock[]; description?: string }> {
  const textPayload = blocks
    .filter((b) => b.type !== 'img' && b.text)
    .map((b) => `[${b.type}] ${b.text}`)
    .join('\n')
    .slice(0, 12000);

  const sys =
    'You are Sanchaya’s calm editorial formatter. Remove leftover web clutter (subscribe prompts, cookie banners, navigation links, share bars) and repair broken headings/paragraphs WITHOUT summarizing or deleting the author’s actual substance. Return ONLY JSON: {"description": "1-sentence blurb max 110 chars", "blocks": [{"type": "h1|h2|h3|p|blockquote|li", "text": "..."}]}.';
  const user = `Title: ${title}\n\nRaw Clipped Blocks:\n${textPayload}`;

  const raw = await runTextProcess('formatting', sys, user, catalog, prefs, session);
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('Formatter did not return structured JSON blocks.');
  const parsed = JSON.parse(match[0]) as { blocks?: ContentBlock[]; description?: string };
  if (!Array.isArray(parsed.blocks) || parsed.blocks.length === 0) {
    throw new Error('Formatter returned empty block list.');
  }

  const origImages = blocks.filter((b) => b.type === 'img' && b.src);
  const cleaned = parsed.blocks.filter((b) => b && b.type && (b.text || b.src));
  if (origImages.length > 0 && !cleaned.some((b) => b.type === 'img')) {
    cleaned.splice(Math.min(1, cleaned.length), 0, origImages[0]);
  }
  return { blocks: cleaned, description: parsed.description?.trim() };
}

export async function koshGenerateCoverArt(
  title: string,
  description: string,
  tag: string,
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession
): Promise<string> {
  const { providerId, modelId, apiKey, protocol, baseUrl } = resolveBinding('cover_gen', catalog, prefs, session);

  const artPrompt = [
    `Minimalist editorial book cover artwork inspired by "${title}" (${tag}).`,
    description ? `Theme: ${description}.` : '',
    'Sutra Continuum calm printmaking aesthetic: warm Shweta ivory paper background (#FAF8F3), subtle terracotta (#D8522B), muted mineral gold (#D89B32), and charcoal ink accents.',
    'Symbolic abstract editorial plate, portrait 2:3 framing, absolutely NO text, NO words, NO letters, NO borders.',
  ]
    .filter(Boolean)
    .join(' ');

  if (protocol === 'google-gemini' && /imagen/i.test(modelId)) {
    const cleanModel = modelId.replace(/^google\//, '');
    const res = await fetch(
      `${baseUrl.replace(/\/$/, '')}/models/${encodeURIComponent(cleanModel)}:predict?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instances: [{ prompt: artPrompt }], parameters: { sampleCount: 1, aspectRatio: '3:4' } }),
      }
    );
    if (!res.ok) throw new Error(`Imagen error (${res.status})`);
    const data = (await res.json()) as { predictions?: Array<{ bytesBase64Encoded?: string }> };
    const b64 = data.predictions?.[0]?.bytesBase64Encoded;
    if (b64) return compressImageDataUrl(`data:image/png;base64,${b64}`, 420);
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  };
  if (providerId === 'openrouter') {
    headers['HTTP-Referer'] = typeof window !== 'undefined' ? window.location.origin : 'https://project-vayga.github.io/Sanchaya/';
    headers['X-Title'] = 'Sanchaya · Yantra Kosh';
  }

  const isChatImageModel = /gemini|gpt-4o|gpt-5|image-preview/i.test(modelId);
  if (!isChatImageModel) {
    const imgRes = await fetch(`${baseUrl.replace(/\/$/, '')}/images`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: modelId, prompt: artPrompt, size: '512x768', response_format: 'b64_json' }),
    });
    if (imgRes.ok) {
      const payload = (await imgRes.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
      const first = payload.data?.[0];
      if (first?.b64_json) return compressImageDataUrl(`data:image/png;base64,${first.b64_json}`, 420);
      if (first?.url) return compressImageDataUrl(first.url, 420);
    }
  }

  const chatRes = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: modelId,
      modalities: ['image', 'text'],
      messages: [{ role: 'user', content: artPrompt }],
    }),
  });
  if (!chatRes.ok) {
    const errTxt = await chatRes.text().catch(() => '');
    throw new Error(`Cover generation failed (${chatRes.status}): ${errTxt.slice(0, 120)}`);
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
  throw new Error('Selected Cover Art model in Yantra Kosh did not return an image.');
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

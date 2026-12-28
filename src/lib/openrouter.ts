import type { KeyVaultConfig } from '../types/sanchaya';
import { compressImageDataUrl } from './coverGenerator';

const OR_BASE = 'https://openrouter.ai/api/v1';

function buildHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey.trim()}`,
    'Content-Type': 'application/json',
    'HTTP-Referer': typeof window !== 'undefined' ? window.location.origin : 'https://project-vayga.github.io/Sanchaya/',
    'X-Title': 'Sanchaya Studio',
  };
}

export async function testOpenRouterKey(keys: KeyVaultConfig): Promise<{ ok: boolean; message: string }> {
  if (!keys.openRouterApiKey.trim()) {
    return { ok: false, message: 'Enter an OpenRouter API key first.' };
  }
  try {
    const res = await fetch(`${OR_BASE}/auth/key`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${keys.openRouterApiKey.trim()}` },
    });
    if (!res.ok) {
      return { ok: false, message: `OpenRouter returned ${res.status}. Check your API key.` };
    }
    return { ok: true, message: 'Connected to OpenRouter cleanly.' };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Network error reaching OpenRouter.' };
  }
}

export async function suggestTagsWithAI(
  title: string,
  excerpt: string,
  existingTags: string[],
  keys: KeyVaultConfig
): Promise<string[]> {
  if (!keys.openRouterApiKey.trim()) {
    throw new Error('Add your OpenRouter API key in Key Vault (🔑) to enable AI auto-tagging.');
  }

  const prompt = [
    'You categorize research materials in Sanchaya, a calm study studio.',
    existingTags.length > 0
      ? `Existing folder tags: ${existingTags.join(', ')}. Reuse matching existing tags when appropriate.`
      : 'No existing folder tags yet.',
    'Return ONLY a JSON array of 1 to 3 concise Title-Case category tags (max 24 chars each). No markdown fences, no commentary.',
    `Title: ${title}`,
    `Excerpt:\n${excerpt.slice(0, 2200)}`,
  ].join('\n\n');

  const res = await fetch(`${OR_BASE}/chat/completions`, {
    method: 'POST',
    headers: buildHeaders(keys.openRouterApiKey),
    body: JSON.stringify({
      model: keys.textModel.trim() || 'google/gemini-2.5-flash',
      temperature: 0.2,
      messages: [
        { role: 'system', content: 'Return a strict JSON array of 1 to 3 short category tag strings.' },
        { role: 'user', content: prompt },
      ],
    }),
  });

  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`OpenRouter tagging failed (${res.status}): ${errTxt.slice(0, 140)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content?.trim() || '';
  const match = content.match(/\[[\s\S]*\]/);
  if (match) {
    const parsed = JSON.parse(match[0]) as unknown;
    if (Array.isArray(parsed)) {
      const clean = parsed
        .map((x) => String(x || '').trim())
        .filter((x) => x.length > 0 && x.length <= 28)
        .slice(0, 3);
      if (clean.length > 0) return clean;
    }
  }

  // Fallback comma split
  const fallback = content
    .replace(/[\[\]"`]/g, '')
    .split(/[,\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length <= 28)
    .slice(0, 3);

  return fallback.length > 0 ? fallback : ['Reading Room'];
}

export async function generateAICoverWithOpenRouter(
  title: string,
  excerpt: string,
  tag: string,
  keys: KeyVaultConfig
): Promise<string> {
  if (!keys.openRouterApiKey.trim()) {
    throw new Error('Add your OpenRouter API key in Key Vault (🔑) to generate AI covers.');
  }

  const model = keys.imageModel.trim() || 'google/gemini-2.5-flash-image-preview';
  const artPrompt = [
    `Minimalist editorial book cover illustration inspired by "${title}" (topic: ${tag}).`,
    excerpt ? `Core theme: ${excerpt.slice(0, 260)}.` : '',
    'Sutra Continuum calm aesthetic: warm Shweta ivory paper background (#FAF8F3), subtle mineral terracotta (#D8522B), muted ochre gold (#D89B32), and deep charcoal ink linework.',
    'Abstract symbolic composition, clean matte printmaking feel, portrait 2:3 framing, absolutely NO text, NO letters, NO words, NO borders.',
  ]
    .filter(Boolean)
    .join(' ');

  // 1. Try OpenRouter dedicated Image API (/api/v1/images) first for dedicated image models (FLUX, etc.)
  const isChatImageModel = /gemini|gpt-4o|gpt-5|image-preview/i.test(model);

  if (!isChatImageModel) {
    const imgRes = await fetch(`${OR_BASE}/images`, {
      method: 'POST',
      headers: buildHeaders(keys.openRouterApiKey),
      body: JSON.stringify({
        model,
        prompt: artPrompt,
        size: '512x768',
        response_format: 'b64_json',
      }),
    });

    if (imgRes.ok) {
      const payload = (await imgRes.json()) as {
        data?: Array<{ b64_json?: string; url?: string }>;
      };
      const first = payload.data?.[0];
      if (first?.b64_json) {
        return compressImageDataUrl(`data:image/png;base64,${first.b64_json}`);
      }
      if (first?.url) {
        return compressImageDataUrl(first.url);
      }
    }
  }

  // 2. Multimodal /chat/completions with modalities: ['image', 'text'] (works for Gemini image models on OpenRouter)
  const chatRes = await fetch(`${OR_BASE}/chat/completions`, {
    method: 'POST',
    headers: buildHeaders(keys.openRouterApiKey),
    body: JSON.stringify({
      model,
      modalities: ['image', 'text'],
      messages: [{ role: 'user', content: artPrompt }],
    }),
  });

  if (!chatRes.ok) {
    const errTxt = await chatRes.text().catch(() => '');
    throw new Error(`OpenRouter cover generation failed (${chatRes.status}): ${errTxt.slice(0, 140)}`);
  }

  const chatData = (await chatRes.json()) as {
    choices?: Array<{
      message?: {
        images?: Array<{ image_url?: { url?: string }; url?: string }>;
        content?: string | Array<{ type?: string; image_url?: { url?: string } }>;
      };
    }>;
  };

  const msg = chatData.choices?.[0]?.message;
  const imgFromArray = msg?.images?.[0]?.image_url?.url || msg?.images?.[0]?.url;
  if (imgFromArray) {
    return compressImageDataUrl(imgFromArray);
  }

  if (Array.isArray(msg?.content)) {
    const part = msg.content.find((p) => p.image_url?.url);
    if (part?.image_url?.url) {
      return compressImageDataUrl(part.image_url.url);
    }
  }

  if (typeof msg?.content === 'string') {
    const dataMatch = msg.content.match(/data:image\/[a-zA-Z]+;base64,[A-Za-z0-9+/=]+/);
    if (dataMatch) return compressImageDataUrl(dataMatch[0]);
  }

  throw new Error('Selected OpenRouter model did not return an image. Try google/gemini-2.5-flash-image-preview or black-forest-labs/flux.1-schnell.');
}

export async function lookupTermWithAI(
  term: string,
  contextParagraph: string,
  keys: KeyVaultConfig
): Promise<string> {
  if (!keys.openRouterApiKey.trim()) {
    return 'Connect an OpenRouter key in Key Vault (🔑) for instant in-context explanations, or use your device dictionary.';
  }
  const res = await fetch(`${OR_BASE}/chat/completions`, {
    method: 'POST',
    headers: buildHeaders(keys.openRouterApiKey),
    body: JSON.stringify({
      model: keys.textModel.trim() || 'google/gemini-2.5-flash',
      temperature: 0.2,
      messages: [
        {
          role: 'system',
          content: 'Give a crisp 2-sentence explanation of the selected term in the exact context of the provided passage.',
        },
        {
          role: 'user',
          content: `Term: "${term}"\n\nPassage:\n${contextParagraph.slice(0, 1000)}`,
        },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Lookup error (${res.status})`);
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return data.choices?.[0]?.message?.content?.trim() || 'No explanation returned.';
}

export async function translateTextWithAI(
  text: string,
  targetLang: 'en' | 'hi',
  keys: KeyVaultConfig
): Promise<string> {
  if (!keys.openRouterApiKey.trim()) {
    return 'Connect an OpenRouter key in Key Vault (🔑) to enable inline translation.';
  }
  const langName = targetLang === 'hi' ? 'natural Hindi (Hinglish-friendly, Devanagari or clean Hindi)' : 'clear English';
  const res = await fetch(`${OR_BASE}/chat/completions`, {
    method: 'POST',
    headers: buildHeaders(keys.openRouterApiKey),
    body: JSON.stringify({
      model: keys.textModel.trim() || 'google/gemini-2.5-flash',
      temperature: 0.2,
      messages: [
        { role: 'system', content: `Translate the user's passage into ${langName}. Return only the translation.` },
        { role: 'user', content: text.slice(0, 1500) },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Translation error (${res.status})`);
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return data.choices?.[0]?.message?.content?.trim() || 'No translation returned.';
}

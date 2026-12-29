import * as pdfjsLib from 'pdfjs-dist';
import type { SanchayaItem } from '../types/sanchaya';

const PALETTES = [
  { bg: '#F4EDE1', ink: '#2C221E', accent: '#D8522B', gold: '#D89B32' },
  { bg: '#ECE7DC', ink: '#1E2A2B', accent: '#C46838', gold: '#B68A3A' },
  { bg: '#F3EAE3', ink: '#2B1F23', accent: '#B84A2F', gold: '#D1932C' },
  { bg: '#EAECE6', ink: '#212A24', accent: '#D8522B', gold: '#8B9A6D' },
];

function escapeSvg(input: string): string {
  return input.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function generateShelfArtDataUri(seed: number, shelfName: string): string {
  const pal = PALETTES[Math.abs(seed) % PALETTES.length];
  const cx = 160 + ((seed * 17) % 46) - 23;
  const cy = 96 + ((seed * 11) % 20) - 10;
  const cleanName = escapeSvg((shelfName || 'SHELF').toUpperCase().slice(0, 22));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200">
    <rect width="320" height="200" fill="${pal.bg}"/>
    <rect x="14" y="14" width="292" height="172" rx="6" fill="none" stroke="${pal.ink}" stroke-opacity="0.11" stroke-width="1"/>
    <circle cx="${cx}" cy="${cy}" r="54" fill="none" stroke="${pal.gold}" stroke-opacity="0.48" stroke-width="1.4"/>
    <circle cx="${cx}" cy="${cy}" r="34" fill="${pal.gold}" fill-opacity="0.14"/>
    <path d="M 32 148 Q 160 ${114 + (seed % 22)} 288 148" fill="none" stroke="${pal.ink}" stroke-opacity="0.35" stroke-width="1.6"/>
    <circle cx="${cx}" cy="${cy}" r="6" fill="${pal.accent}"/>
    <text x="24" y="34" font-family="monospace" font-size="9" letter-spacing="1.8" fill="${pal.ink}" fill-opacity="0.55">SHELF · ${cleanName}</text>
  </svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function generateEditorialArtDataUri(seed: number, materialType: string, tag: string): string {
  const pal = PALETTES[Math.abs(seed) % PALETTES.length];
  const r1 = 22 + (Math.abs(seed * 13) % 20);
  const r2 = 40 + (Math.abs(seed * 7) % 18);
  const cx = 110 + (Math.abs(seed * 19) % 100);
  const cy = 94 + (Math.abs(seed * 11) % 24);
  const cleanTag = escapeSvg((tag || 'LIBRARY').toUpperCase().slice(0, 18));
  const cleanType = escapeSvg(materialType.toUpperCase());

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200">
    <rect width="320" height="200" fill="${pal.bg}"/>
    <rect x="12" y="12" width="296" height="176" fill="none" stroke="${pal.ink}" stroke-opacity="0.12" stroke-width="1"/>
    <circle cx="${cx}" cy="${cy}" r="${r2}" fill="none" stroke="${pal.gold}" stroke-opacity="0.55" stroke-width="1.5"/>
    <circle cx="${cx}" cy="${cy}" r="${r1}" fill="${pal.gold}" fill-opacity="0.18"/>
    <path d="M 32 150 Q 160 ${118 + (seed % 22)} 288 150" fill="none" stroke="${pal.ink}" stroke-opacity="0.42" stroke-width="1.6"/>
    <circle cx="${cx}" cy="${cy}" r="6.5" fill="${pal.accent}"/>
    <text x="22" y="32" font-family="monospace" font-size="9" letter-spacing="1.4" fill="${pal.ink}" fill-opacity="0.58">${cleanType} · ${cleanTag}</text>
  </svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Strictly sanitizes an LLM-authored SVG into a safe, crisp Sutra editorial illustration data URI.
 * Strips scripts, event handlers, external references, foreignObject, and embedded text nodes.
 */
export function repairBrokenSvgDataUri(uri?: string): string | undefined {
  if (!uri || !uri.startsWith('data:image/svg+xml')) return uri;
  try {
    const commaIdx = uri.indexOf(',');
    if (commaIdx === -1) return uri;
    const decoded = decodeURIComponent(uri.slice(commaIdx + 1));
    if (/xmlns\s*=\s*["']\s*["']/i.test(decoded) || !/xmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg["']/i.test(decoded)) {
      const fixed = decoded
        .replace(/xmlns\s*=\s*["'][^"']*["']/gi, 'xmlns="http://www.w3.org/2000/svg"')
        .replace(/<svg(?![^>]*xmlns=)/i, '<svg xmlns="http://www.w3.org/2000/svg"');
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(fixed)}`;
    }
    return uri;
  } catch {
    return undefined;
  }
}

export function sanitizeAiSvgToDataUri(rawSvg: string): string | null {
  if (!rawSvg) return null;
  const match = rawSvg.match(/<svg[\s\S]*?<\/svg>/i);
  if (!match) return null;

  let svg = match[0]
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<text[\s\S]*?<\/text>/gi, '')
    .replace(/<tspan[\s\S]*?<\/tspan>/gi, '')
    .replace(/<image[\s\S]*?(?:\/>|<\/image>)/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(?:xlink:)?href\s*=\s*("[^"]*"|'[^']*')/gi, '')
    .replace(/url\(\s*["']?https?:[^)]+\)/gi, 'none')
    .replace(/javascript:/gi, '')
    .replace(/xmlns\s*=\s*["'][^"']*["']/gi, 'xmlns="http://www.w3.org/2000/svg"');

  if (!/xmlns\s*=/i.test(svg)) {
    svg = svg.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  if (!/viewBox\s*=/i.test(svg)) {
    svg = svg.replace(/<svg/i, '<svg viewBox="0 0 320 200"');
  }
  if (!/<(path|circle|ellipse|rect|polygon|polyline|line)\b/i.test(svg)) {
    return null;
  }

  // Strictly verify well-formed XML so an invalid SVG never renders as a broken <img> icon
  if (typeof DOMParser !== 'undefined') {
    const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
    if (parsed.querySelector('parsererror')) {
      return null;
    }
  }

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Non-destructive 3-tier cover resolver:
 * 1. Honors user's chosen activeCoverMode ('native' | 'ai-svg' | 'ai-raster' | 'procedural')
 * 2. Falls back cleanly without ever losing nativeCoverDataUrl
 */
export function resolveActiveCover(item: SanchayaItem, fallbackShelfName?: string): {
  src: string;
  isNativeBook: boolean;
  effectiveMode: 'native' | 'custom' | 'ai-svg' | 'ai-raster' | 'procedural';
} {
  const mode = item.activeCoverMode;
  const native = item.nativeCoverDataUrl || (item.coverSource === 'native' ? item.coverDataUrl : undefined);
  const custom = item.customCoverDataUrl;
  const aiSvg = item.aiSvgCoverDataUrl;
  const aiRaster = item.aiRasterCoverDataUrl || (item.coverSource === 'ai' ? item.coverDataUrl : undefined);

  if (mode === 'custom' && custom) {
    return { src: custom, isNativeBook: false, effectiveMode: 'custom' };
  }
  if (mode === 'native' && native) {
    return { src: native, isNativeBook: item.materialType === 'PDF' || item.materialType === 'EPUB', effectiveMode: 'native' };
  }
  if (mode === 'ai-svg' && aiSvg) {
    return { src: aiSvg, isNativeBook: false, effectiveMode: 'ai-svg' };
  }
  if (mode === 'ai-raster' && aiRaster) {
    return { src: aiRaster, isNativeBook: false, effectiveMode: 'ai-raster' };
  }
  if (mode === 'procedural') {
    return {
      src: generateEditorialArtDataUri(item.coverSeed, item.materialType, item.tags[0] || fallbackShelfName || 'Library'),
      isNativeBook: false,
      effectiveMode: 'procedural',
    };
  }

  // Default priority when mode unset: Native -> AI SVG -> AI Raster -> Procedural
  if (native) {
    return { src: native, isNativeBook: item.materialType === 'PDF' || item.materialType === 'EPUB', effectiveMode: 'native' };
  }
  if (aiSvg) return { src: aiSvg, isNativeBook: false, effectiveMode: 'ai-svg' };
  if (aiRaster) return { src: aiRaster, isNativeBook: false, effectiveMode: 'ai-raster' };

  return {
    src: generateEditorialArtDataUri(item.coverSeed, item.materialType, item.tags[0] || fallbackShelfName || 'Library'),
    isNativeBook: false,
    effectiveMode: 'procedural',
  };
}

export async function reExtractPdfCoverFromBlob(blob: Blob): Promise<string | undefined> {
  try {
    const data = new Uint8Array(await blob.arrayBuffer());
    const pdf = await pdfjsLib.getDocument({ data }).promise;
    const page = await pdf.getPage(1);
    const vp0 = page.getViewport({ scale: 1 });
    const scale = Math.min(1.3, 420 / Math.max(vp0.width, 1));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    await page.render({ canvasContext: ctx, viewport }).promise;
    const out = canvas.toDataURL('image/jpeg', 0.84);
    pdf.destroy();
    return out;
  } catch {
    return undefined;
  }
}

export async function compressImageDataUrl(srcUrl: string, maxWidth = 420): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const scale = Math.min(1, maxWidth / Math.max(img.width, 1));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) { resolve(srcUrl); return; }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      } catch {
        resolve(srcUrl);
      }
    };
    img.onerror = () => resolve(srcUrl);
    img.src = srcUrl;
  });
}


const SHELF_PALETTES = [
  { bg: '#2B2420', band: '#3A302A', accent: '#D8522B', gold: '#E8B84B', ink: '#FAF8F3' },
  { bg: '#1F2C2A', band: '#2A3C39', accent: '#D89B32', gold: '#88A47C', ink: '#FAF8F3' },
  { bg: '#262835', band: '#333648', accent: '#E07A5F', gold: '#D89B32', ink: '#FAF8F3' },
  { bg: '#352624', band: '#46322F', accent: '#D89B32', gold: '#E8A87C', ink: '#FAF8F3' },
  { bg: '#242F28', band: '#304036', accent: '#D8522B', gold: '#C5B06B', ink: '#FAF8F3' },
  { bg: '#2E2A25', band: '#3E3831', accent: '#C46838', gold: '#D89B32', ink: '#FAF8F3' },
];

export function generateIndependentShelfCoverUri(
  shelfName: string,
  kind: 'custom' | 'smart-videos' | 'smart-unsorted'
): string {
  const hash = shelfName.split('').reduce((acc, ch, i) => acc + ch.charCodeAt(0) * (i + 7), 31);
  const pal =
    kind === 'smart-videos'
      ? { bg: '#232026', band: '#312D36', accent: '#D8522B', gold: '#E8B84B', ink: '#FAF8F3' }
      : kind === 'smart-unsorted'
      ? { bg: '#3B342D', band: '#4B433B', accent: '#D89B32', gold: '#E6D5B8', ink: '#FAF8F3' }
      : SHELF_PALETTES[Math.abs(hash) % SHELF_PALETTES.length];

  const motifIdx = Math.abs(hash) % 4;
  let motif = '';
  if (kind === 'smart-videos') {
    motif = `<circle cx="246" cy="96" r="38" fill="none" stroke="${pal.gold}" stroke-opacity="0.55" stroke-width="1.5"/>
      <polygon points="236,78 266,96 236,114" fill="${pal.accent}" fill-opacity="0.9"/>
      <line x1="26" y1="154" x2="184" y2="154" stroke="${pal.gold}" stroke-opacity="0.45" stroke-width="1.4"/>`;
  } else if (motifIdx === 0) {
    motif = `<circle cx="248" cy="96" r="44" fill="none" stroke="${pal.gold}" stroke-opacity="0.45" stroke-width="1.4"/>
      <circle cx="248" cy="96" r="26" fill="none" stroke="${pal.accent}" stroke-opacity="0.7" stroke-width="1.4"/>
      <circle cx="248" cy="96" r="7" fill="${pal.accent}"/>`;
  } else if (motifIdx === 1) {
    motif = `<rect x="206" y="54" width="76" height="76" rx="8" fill="none" stroke="${pal.gold}" stroke-opacity="0.45" stroke-width="1.4" transform="rotate(12 244 92)"/>
      <rect x="218" y="66" width="52" height="52" rx="4" fill="${pal.accent}" fill-opacity="0.22" stroke="${pal.accent}" stroke-width="1.3"/>`;
  } else if (motifIdx === 2) {
    motif = `<path d="M 192 128 Q 222 52 252 128 T 308 128" fill="none" stroke="${pal.gold}" stroke-opacity="0.65" stroke-width="1.6"/>
      <path d="M 192 104 Q 222 38 252 104 T 308 104" fill="none" stroke="${pal.accent}" stroke-opacity="0.75" stroke-width="1.4"/>`;
  } else {
    motif = `<polygon points="246,48 286,124 206,124" fill="none" stroke="${pal.gold}" stroke-opacity="0.55" stroke-width="1.5"/>
      <polygon points="246,72 272,118 220,118" fill="${pal.accent}" fill-opacity="0.24" stroke="${pal.accent}" stroke-width="1.2"/>`;
  }

  const monogram = escapeSvg(
    shelfName
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0] || '')
      .join('')
      .toUpperCase() || 'SH'
  );
  const subtitle = escapeSvg(
    kind === 'smart-videos' ? 'VIDEO COLLECTION' : kind === 'smart-unsorted' ? 'INBOX QUEUE' : 'CURATED SHELF'
  );

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180">
    <rect width="320" height="180" fill="${pal.bg}"/>
    <rect x="0" y="0" width="12" height="180" fill="${pal.accent}"/>
    <rect x="12" y="0" width="156" height="180" fill="${pal.band}" fill-opacity="0.55"/>
    <rect x="24" y="20" width="276" height="140" rx="6" fill="none" stroke="${pal.ink}" stroke-opacity="0.12" stroke-width="1"/>
    ${motif}
    <text x="36" y="106" font-family="Georgia, serif" font-size="42" font-weight="700" fill="${pal.ink}" fill-opacity="0.92">${monogram}</text>
    <text x="36" y="136" font-family="monospace" font-size="9" letter-spacing="1.8" fill="${pal.gold}">${subtitle}</text>
  </svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

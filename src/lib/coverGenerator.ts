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


export interface ShelfEmblemSpec {
  id: string;
  label: string;
  keywords: string[];
  palette: { bg: string; band: string; accent: string; gold: string; ink: string };
  draw: (accent: string, gold: string, ink: string) => string;
}

export const SHELF_EMBLEMS: ShelfEmblemSpec[] = [
  {
    id: 'cybersecurity',
    label: 'Cybersecurity',
    keywords: ['cyber', 'security', 'infosec', 'privacy', 'defense', 'defence', 'hack', 'crypto', 'zero trust', 'firewall'],
    palette: { bg: '#222831', band: '#2D3542', accent: '#D8522B', gold: '#E8B84B', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <path d="M 160 34 L 204 50 V 92 C 204 124 185 144 160 154 C 135 144 116 124 116 92 V 50 Z" fill="${a}" fill-opacity="0.16" stroke="${g}" stroke-width="2.4" stroke-linejoin="round"/>
      <rect x="147" y="84" width="26" height="24" rx="4" fill="none" stroke="${i}" stroke-width="2.2"/>
      <path d="M 152 84 V 75 A 8 8 0 0 1 168 75 V 84" fill="none" stroke="${i}" stroke-width="2.2"/>
      <circle cx="160" cy="96" r="2.8" fill="${a}"/>`,
  },
  {
    id: 'intelligence',
    label: 'Intelligence',
    keywords: ['intel', 'osint', 'radar', 'surveil', 'threat', 'signal', 'recon', 'espionage', 'analysis', 'forensic'],
    palette: { bg: '#1F2A2B', band: '#29383A', accent: '#D89B32', gold: '#8AB093', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <circle cx="160" cy="90" r="50" fill="none" stroke="${g}" stroke-opacity="0.45" stroke-width="1.6"/>
      <circle cx="160" cy="90" r="33" fill="none" stroke="${g}" stroke-opacity="0.65" stroke-width="1.8"/>
      <circle cx="160" cy="90" r="15" fill="${a}" fill-opacity="0.22" stroke="${i}" stroke-width="2"/>
      <line x1="160" y1="34" x2="160" y2="146" stroke="${i}" stroke-opacity="0.28" stroke-width="1.2"/>
      <line x1="104" y1="90" x2="216" y2="90" stroke="${i}" stroke-opacity="0.28" stroke-width="1.2"/>
      <line x1="160" y1="90" x2="196" y2="56" stroke="${a}" stroke-width="2.6" stroke-linecap="round"/>
      <circle cx="184" cy="68" r="4" fill="${a}"/>`,
  },
  {
    id: 'geopolitics',
    label: 'Geopolitics',
    keywords: ['geopolit', 'world', 'global', 'foreign', 'diplomac', 'policy', 'sovereign', 'nation', 'india', 'china', 'macro'],
    palette: { bg: '#2B2421', band: '#3A302B', accent: '#D8522B', gold: '#E2AC4C', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <circle cx="160" cy="90" r="48" fill="${a}" fill-opacity="0.13" stroke="${g}" stroke-width="2.2"/>
      <ellipse cx="160" cy="90" rx="22" ry="48" fill="none" stroke="${i}" stroke-opacity="0.72" stroke-width="1.7"/>
      <line x1="112" y1="90" x2="208" y2="90" stroke="${i}" stroke-opacity="0.72" stroke-width="1.7"/>
      <path d="M 122 65 Q 160 76 198 65" fill="none" stroke="${i}" stroke-opacity="0.55" stroke-width="1.5"/>
      <path d="M 122 115 Q 160 104 198 115" fill="none" stroke="${i}" stroke-opacity="0.55" stroke-width="1.5"/>
      <circle cx="182" cy="70" r="4.5" fill="${a}"/>`,
  },
  {
    id: 'hardware',
    label: 'Hardware & Chips',
    keywords: ['hardware', 'esp32', 'esp', 'arduino', 'silicon', 'semiconductor', 'chip', 'gpu', 'hpc', 'cpu', 'circuit', 'iot', 'sensor', 'robot', 'embed'],
    palette: { bg: '#1E2A26', band: '#283832', accent: '#D89B32', gold: '#7DA070', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <rect x="128" y="58" width="64" height="64" rx="8" fill="${a}" fill-opacity="0.16" stroke="${g}" stroke-width="2.4"/>
      <rect x="142" y="72" width="36" height="36" rx="4" fill="none" stroke="${i}" stroke-width="2"/>
      <circle cx="160" cy="90" r="5" fill="${a}"/>
      <path d="M 142 58 V 44 M 160 58 V 44 M 178 58 V 44 M 142 122 V 136 M 160 122 V 136 M 178 122 V 136 M 128 72 H 114 M 128 90 H 114 M 128 108 H 114 M 192 72 H 206 M 192 90 H 206 M 192 108 H 206" stroke="${i}" stroke-opacity="0.82" stroke-width="2.2" stroke-linecap="round"/>`,
  },
  {
    id: 'diy',
    label: 'DIY & Maker',
    keywords: ['diy', 'maker', 'build', 'craft', 'solder', 'tool', 'workshop', 'repair', 'home', 'wood', '3d'],
    palette: { bg: '#322620', band: '#43332B', accent: '#E07A5F', gold: '#E8B84B', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <path d="M 126 124 L 172 78 A 18 18 0 1 1 190 96 L 144 142 A 10 10 0 0 1 126 124 Z" fill="${a}" fill-opacity="0.2" stroke="${g}" stroke-width="2.2" stroke-linejoin="round"/>
      <path d="M 134 52 L 154 72 M 176 94 L 198 116" stroke="${i}" stroke-width="3" stroke-linecap="round"/>
      <polygon points="124,48 138,44 142,58 128,62" fill="${a}"/>
      <circle cx="135" cy="133" r="3" fill="${i}"/>`,
  },
  {
    id: 'ai',
    label: 'AI & Agents',
    keywords: ['ai', 'llm', 'ml', 'agent', 'model', 'neural', 'machine', 'gpt', 'claude', 'gemini', 'sutra', 'yantra', 'kosh', 'prompt'],
    palette: { bg: '#252334', band: '#322F47', accent: '#D8522B', gold: '#E8B84B', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <line x1="122" y1="64" x2="160" y2="90" stroke="${g}" stroke-width="1.8"/>
      <line x1="122" y1="116" x2="160" y2="90" stroke="${g}" stroke-width="1.8"/>
      <line x1="198" y1="64" x2="160" y2="90" stroke="${g}" stroke-width="1.8"/>
      <line x1="198" y1="116" x2="160" y2="90" stroke="${g}" stroke-width="1.8"/>
      <line x1="160" y1="44" x2="160" y2="136" stroke="${i}" stroke-opacity="0.45" stroke-width="1.6"/>
      <circle cx="160" cy="90" r="14" fill="${a}" stroke="${i}" stroke-width="2"/>
      <circle cx="122" cy="64" r="7" fill="${i}"/>
      <circle cx="122" cy="116" r="7" fill="${g}"/>
      <circle cx="198" cy="64" r="7" fill="${g}"/>
      <circle cx="198" cy="116" r="7" fill="${i}"/>
      <circle cx="160" cy="44" r="6" fill="${i}"/>
      <circle cx="160" cy="136" r="6" fill="${g}"/>`,
  },
  {
    id: 'code',
    label: 'Software & Code',
    keywords: ['code', 'dev', 'software', 'program', 'python', 'rust', 'linux', 'cloud', 'web', 'api', 'system', 'tech', 'architect'],
    palette: { bg: '#1F242D', band: '#2B3240', accent: '#E8B84B', gold: '#7EA8BE', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <rect x="106" y="48" width="108" height="84" rx="10" fill="${g}" fill-opacity="0.12" stroke="${g}" stroke-width="2.2"/>
      <line x1="106" y1="68" x2="214" y2="68" stroke="${g}" stroke-opacity="0.55" stroke-width="1.6"/>
      <polyline points="140,86 126,98 140,110" fill="none" stroke="${i}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
      <polyline points="180,86 194,98 180,110" fill="none" stroke="${i}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
      <line x1="166" y1="82" x2="154" y2="114" stroke="${a}" stroke-width="2.6" stroke-linecap="round"/>`,
  },
  {
    id: 'finance',
    label: 'Finance & Markets',
    keywords: ['finance', 'market', 'stock', 'invest', 'econ', 'trade', 'money', 'wealth', 'bfsi', 'bank', 'capital', 'portfolio'],
    palette: { bg: '#1E2C27', band: '#293D36', accent: '#D89B32', gold: '#8AB093', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <rect x="116" y="104" width="18" height="32" rx="3" fill="${g}" fill-opacity="0.45" stroke="${g}" stroke-width="1.6"/>
      <rect x="148" y="84" width="18" height="52" rx="3" fill="${g}" fill-opacity="0.65" stroke="${g}" stroke-width="1.6"/>
      <rect x="180" y="60" width="18" height="76" rx="3" fill="${a}" fill-opacity="0.8" stroke="${i}" stroke-width="1.6"/>
      <polyline points="116,90 150,70 172,76 202,46" fill="none" stroke="${i}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
      <polyline points="190,46 202,46 202,58" fill="none" stroke="${i}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  },
  {
    id: 'science',
    label: 'Science & Research',
    keywords: ['science', 'physics', 'quantum', 'bio', 'chem', 'research', 'lab', 'math', 'space', 'astro', 'paper'],
    palette: { bg: '#212734', band: '#2C3445', accent: '#D8522B', gold: '#E8B84B', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <ellipse cx="160" cy="90" rx="52" ry="20" fill="none" stroke="${g}" stroke-width="2" transform="rotate(30 160 90)"/>
      <ellipse cx="160" cy="90" rx="52" ry="20" fill="none" stroke="${i}" stroke-opacity="0.8" stroke-width="2" transform="rotate(-30 160 90)"/>
      <ellipse cx="160" cy="90" rx="52" ry="20" fill="none" stroke="${g}" stroke-opacity="0.55" stroke-width="1.6" transform="rotate(90 160 90)"/>
      <circle cx="160" cy="90" r="8" fill="${a}"/>`,
  },
  {
    id: 'health',
    label: 'Health & Wellness',
    keywords: ['health', 'med', 'fitness', 'wellness', 'mind', 'nutrition', 'sleep', 'yoga', 'saamya', 'shvaas', 'longevity', 'mental'],
    palette: { bg: '#253129', band: '#314237', accent: '#E07A5F', gold: '#A4C3A2', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <circle cx="160" cy="90" r="46" fill="${g}" fill-opacity="0.14" stroke="${g}" stroke-width="2"/>
      <polyline points="116,92 138,92 148,66 162,116 174,80 182,92 204,92" fill="none" stroke="${i}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="174" cy="80" r="4" fill="${a}"/>`,
  },
  {
    id: 'energy',
    label: 'Energy & Infra',
    keywords: ['energy', 'power', 'solar', 'nuclear', 'datacenter', 'data center', 'cooling', 'grid', 'climate', 'battery', 'infra', 'mdc'],
    palette: { bg: '#2E261E', band: '#3D3228', accent: '#E8B84B', gold: '#D8522B', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <circle cx="160" cy="90" r="46" fill="none" stroke="${g}" stroke-opacity="0.45" stroke-width="1.8" stroke-dasharray="6 5"/>
      <polygon points="166,42 132,96 158,96 150,138 190,82 162,82" fill="${a}" fill-opacity="0.88" stroke="${i}" stroke-width="1.8" stroke-linejoin="round"/>`,
  },
  {
    id: 'books',
    label: 'Books & Reading',
    keywords: ['book', 'read', 'literature', 'essay', 'novel', 'library', 'study', 'note', 'learn', 'weekend'],
    palette: { bg: '#2F2522', band: '#3E312D', accent: '#D8522B', gold: '#E8B84B', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <path d="M 110 56 C 134 50 150 56 160 66 C 170 56 186 50 210 56 V 126 C 186 120 170 126 160 136 C 150 126 134 120 110 126 Z" fill="${g}" fill-opacity="0.14" stroke="${i}" stroke-width="2.2" stroke-linejoin="round"/>
      <line x1="160" y1="66" x2="160" y2="136" stroke="${g}" stroke-width="2"/>
      <line x1="124" y1="78" x2="148" y2="78" stroke="${a}" stroke-width="2" stroke-linecap="round"/>
      <line x1="124" y1="94" x2="148" y2="94" stroke="${i}" stroke-opacity="0.6" stroke-width="1.8" stroke-linecap="round"/>
      <line x1="172" y1="78" x2="196" y2="78" stroke="${i}" stroke-opacity="0.6" stroke-width="1.8" stroke-linecap="round"/>
      <line x1="172" y1="94" x2="196" y2="94" stroke="${i}" stroke-opacity="0.6" stroke-width="1.8" stroke-linecap="round"/>`,
  },
  {
    id: 'design',
    label: 'Design & Creative',
    keywords: ['design', 'art', 'ui', 'ux', 'typo', 'brand', 'creative', 'photo', 'music', 'film', 'aesthetic'],
    palette: { bg: '#302329', band: '#402F37', accent: '#E07A5F', gold: '#E8B84B', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <path d="M 160 40 L 186 94 L 160 138 L 134 94 Z" fill="${a}" fill-opacity="0.2" stroke="${g}" stroke-width="2.2" stroke-linejoin="round"/>
      <line x1="160" y1="40" x2="160" y2="88" stroke="${i}" stroke-width="2"/>
      <circle cx="160" cy="94" r="6" fill="${a}" stroke="${i}" stroke-width="1.8"/>`,
  },
  {
    id: 'strategy',
    label: 'Strategy & Business',
    keywords: ['strategy', 'business', 'gtm', 'sales', 'product', 'startup', 'enterprise', 'deal', 'growth', 'founder', 'management', 'leadership'],
    palette: { bg: '#22272F', band: '#2E3540', accent: '#D8522B', gold: '#D89B32', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <circle cx="160" cy="90" r="46" fill="none" stroke="${g}" stroke-width="2"/>
      <polygon points="160,50 172,90 160,130 148,90" fill="${a}" fill-opacity="0.25" stroke="${i}" stroke-width="2" stroke-linejoin="round"/>
      <polygon points="160,50 172,90 148,90" fill="${a}"/>
      <circle cx="160" cy="90" r="4.5" fill="${i}"/>`,
  },
  {
    id: 'data',
    label: 'Data & Telecom',
    keywords: ['data', 'telecom', 'network', 'analytics', 'refinery', 'sql', 'graph', 'geoai', 'geospatial', 'satellite', 'eo'],
    palette: { bg: '#1F2933', band: '#2A3744', accent: '#D89B32', gold: '#7EA8BE', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <ellipse cx="160" cy="58" rx="40" ry="13" fill="${a}" fill-opacity="0.22" stroke="${g}" stroke-width="2.2"/>
      <path d="M 120 58 V 122 C 120 129 138 135 160 135 C 182 135 200 129 200 122 V 58" fill="none" stroke="${i}" stroke-width="2.2"/>
      <path d="M 120 80 C 120 87 138 93 160 93 C 182 93 200 87 200 80" fill="none" stroke="${g}" stroke-width="1.8"/>
      <path d="M 120 102 C 120 109 138 115 160 115 C 182 115 200 109 200 102" fill="none" stroke="${g}" stroke-width="1.8"/>`,
  },
  {
    id: 'law',
    label: 'Law & Governance',
    keywords: ['law', 'legal', 'regulat', 'compliance', 'contract', 'rfp', 'tender', 'gov', 'dgca', 'aviation', 'safety'],
    palette: { bg: '#2A2622', band: '#3A342E', accent: '#D89B32', gold: '#C9B382', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <line x1="160" y1="46" x2="160" y2="132" stroke="${i}" stroke-width="2.4"/>
      <line x1="120" y1="64" x2="200" y2="64" stroke="${g}" stroke-width="2.4" stroke-linecap="round"/>
      <line x1="138" y1="132" x2="182" y2="132" stroke="${i}" stroke-width="2.6" stroke-linecap="round"/>
      <path d="M 120 64 L 108 98 H 132 Z" fill="${a}" fill-opacity="0.28" stroke="${g}" stroke-width="1.8"/>
      <path d="M 200 64 L 188 98 H 212 Z" fill="${a}" fill-opacity="0.28" stroke="${g}" stroke-width="1.8"/>`,
  },
  {
    id: 'history',
    label: 'History & Philosophy',
    keywords: ['history', 'philosophy', 'culture', 'myth', 'heritage', 'ancient', 'ved', 'dharma', 'society', 'civiliz'],
    palette: { bg: '#322821', band: '#44362D', accent: '#D8522B', gold: '#E8B84B', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <polygon points="116,62 160,40 204,62" fill="${a}" fill-opacity="0.22" stroke="${g}" stroke-width="2.2" stroke-linejoin="round"/>
      <line x1="126" y1="68" x2="126" y2="124" stroke="${i}" stroke-width="2.4"/>
      <line x1="148" y1="68" x2="148" y2="124" stroke="${i}" stroke-width="2.4"/>
      <line x1="172" y1="68" x2="172" y2="124" stroke="${i}" stroke-width="2.4"/>
      <line x1="194" y1="68" x2="194" y2="124" stroke="${i}" stroke-width="2.4"/>
      <line x1="112" y1="128" x2="208" y2="128" stroke="${g}" stroke-width="3" stroke-linecap="round"/>`,
  },
  {
    id: 'news',
    label: 'News & Digests',
    keywords: ['news', 'digest', 'weekly', 'brief', 'press', 'media', 'thread', 'newsletter', 'blog', 'journal'],
    palette: { bg: '#262523', band: '#353330', accent: '#D8522B', gold: '#D89B32', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <rect x="114" y="46" width="92" height="88" rx="7" fill="${g}" fill-opacity="0.12" stroke="${i}" stroke-width="2.2"/>
      <rect x="126" y="60" width="32" height="26" rx="3" fill="${a}" fill-opacity="0.75"/>
      <line x1="166" y1="64" x2="194" y2="64" stroke="${g}" stroke-width="2.2" stroke-linecap="round"/>
      <line x1="166" y1="76" x2="194" y2="76" stroke="${i}" stroke-opacity="0.65" stroke-width="2" stroke-linecap="round"/>
      <line x1="126" y1="100" x2="194" y2="100" stroke="${i}" stroke-opacity="0.65" stroke-width="2" stroke-linecap="round"/>
      <line x1="126" y1="114" x2="176" y2="114" stroke="${i}" stroke-opacity="0.65" stroke-width="2" stroke-linecap="round"/>`,
  },
  {
    id: 'travel',
    label: 'Travel & Places',
    keywords: ['travel', 'trip', 'flight', 'city', 'place', 'map', 'explore', 'hotel', 'rail', 'europe'],
    palette: { bg: '#1F2C30', band: '#2B3D42', accent: '#E07A5F', gold: '#E8B84B', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <path d="M 160 40 C 136 40 120 57 120 80 C 120 110 160 144 160 144 C 160 144 200 110 200 80 C 200 57 184 40 160 40 Z" fill="${a}" fill-opacity="0.2" stroke="${g}" stroke-width="2.4"/>
      <circle cx="160" cy="79" r="14" fill="none" stroke="${i}" stroke-width="2.2"/>
      <circle cx="160" cy="79" r="4.5" fill="${a}"/>`,
  },
  {
    id: 'nature',
    label: 'Nature & Food',
    keywords: ['nature', 'earth', 'food', 'coffee', 'tea', 'cook', 'agri', 'mountain', 'forest', 'garden'],
    palette: { bg: '#213026', band: '#2D4134', accent: '#D89B32', gold: '#8AB093', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <path d="M 122 128 C 124 72 156 46 202 46 C 200 94 176 128 122 128 Z" fill="${g}" fill-opacity="0.24" stroke="${g}" stroke-width="2.4" stroke-linejoin="round"/>
      <path d="M 118 134 Q 154 94 190 58" fill="none" stroke="${i}" stroke-width="2.2" stroke-linecap="round"/>
      <circle cx="166" cy="82" r="4" fill="${a}"/>`,
  },
  {
    id: 'people',
    label: 'People & Ideas',
    keywords: ['people', 'career', 'team', 'family', 'psych', 'life', 'habit', 'creator', 'personal'],
    palette: { bg: '#2C242B', band: '#3B303A', accent: '#E07A5F', gold: '#E8B84B', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <circle cx="146" cy="72" r="15" fill="${a}" fill-opacity="0.24" stroke="${i}" stroke-width="2.2"/>
      <path d="M 118 124 C 118 104 130 94 146 94 C 162 94 174 104 174 124" fill="none" stroke="${i}" stroke-width="2.2" stroke-linecap="round"/>
      <circle cx="182" cy="76" r="11" fill="none" stroke="${g}" stroke-width="2"/>
      <path d="M 174 96 C 186 96 198 104 200 120" fill="none" stroke="${g}" stroke-width="2" stroke-linecap="round"/>`,
  },
  {
    id: 'video',
    label: 'Video & Audio',
    keywords: ['video', 'watch', 'youtube', 'talk', 'podcast', 'audio', 'lecture', 'cinema', 'movie'],
    palette: { bg: '#232026', band: '#312D36', accent: '#D8522B', gold: '#E8B84B', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <circle cx="160" cy="90" r="44" fill="${a}" fill-opacity="0.16" stroke="${g}" stroke-width="2.2"/>
      <polygon points="148,70 184,90 148,110" fill="${a}" stroke="${i}" stroke-width="1.6" stroke-linejoin="round"/>`,
  },
  {
    id: 'archive',
    label: 'Archive & Saved',
    keywords: ['archive', 'saved', 'unsorted', 'inbox', 'reference', 'misc', 'general', 'bookmark'],
    palette: { bg: '#322C26', band: '#423A32', accent: '#D89B32', gold: '#E2D0B1', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <path d="M 130 46 H 190 V 138 L 160 118 L 130 138 Z" fill="${a}" fill-opacity="0.22" stroke="${g}" stroke-width="2.4" stroke-linejoin="round"/>
      <line x1="144" y1="74" x2="176" y2="74" stroke="${i}" stroke-width="2.2" stroke-linecap="round"/>
      <line x1="144" y1="90" x2="168" y2="90" stroke="${i}" stroke-opacity="0.7" stroke-width="2" stroke-linecap="round"/>`,
  },
  {
    id: 'sparkles',
    label: 'Creations & Sparks',
    keywords: ['creation', 'idea', 'spark', 'manthan', 'mandala', 'project', 'future', 'vision'],
    palette: { bg: '#28232E', band: '#362F3F', accent: '#D8522B', gold: '#E8B84B', ink: '#FAF8F3' },
    draw: (a, g, i) => `
      <path d="M 160 40 L 172 78 L 210 90 L 172 102 L 160 140 L 148 102 L 110 90 L 148 78 Z" fill="${a}" fill-opacity="0.25" stroke="${g}" stroke-width="2.2" stroke-linejoin="round"/>
      <circle cx="160" cy="90" r="6" fill="${i}"/>`,
  },
];

export function matchShelfEmblemId(
  shelfName: string,
  kind: 'custom' | 'smart-videos' | 'smart-unsorted' = 'custom'
): string {
  if (kind === 'smart-videos') return 'video';
  if (kind === 'smart-unsorted') return 'archive';
  const low = (shelfName || '').toLowerCase();
  for (const emb of SHELF_EMBLEMS) {
    if (emb.keywords.some((kw) => low.includes(kw))) return emb.id;
  }
  const hash = low.split('').reduce((acc, ch, i) => acc + ch.charCodeAt(0) * (i + 7), 19);
  const fallbackPool = ['books', 'sparkles', 'strategy', 'news', 'archive', 'people'];
  return fallbackPool[Math.abs(hash) % fallbackPool.length];
}

const DISTINCT_SHELF_THEMES = [
  { bg: '#213547', band: '#2B445B', accent: '#E07A5F', gold: '#F0C97D', ink: '#FAF8F3' }, // Deep Cobalt
  { bg: '#263B32', band: '#324D41', accent: '#E2A84B', gold: '#C4DEC9', ink: '#FAF8F3' }, // Forest Sage
  { bg: '#5C3128', band: '#723D32', accent: '#F0B65E', gold: '#F7DFC4', ink: '#FAF8F3' }, // Terracotta Clay
  { bg: '#3B2C42', band: '#4D3956', accent: '#E88B68', gold: '#E8C574', ink: '#FAF8F3' }, // Mineral Plum
  { bg: '#4E3B26', band: '#634C32', accent: '#E69F45', gold: '#F5DFB0', ink: '#FAF8F3' }, // Warm Ochre
  { bg: '#1F3F46', band: '#29525B', accent: '#E6835A', gold: '#AED9D6', ink: '#FAF8F3' }, // Peacock Teal
  { bg: '#3E2A33', band: '#513742', accent: '#E8B84B', gold: '#F0C9CE', ink: '#FAF8F3' }, // Burgundy Ink
  { bg: '#353C2A', band: '#454E37', accent: '#E68A4C', gold: '#D8DFBA', ink: '#FAF8F3' }, // Olive Leaf
  { bg: '#282F47', band: '#353E5D', accent: '#E67350', gold: '#C4D4F0', ink: '#FAF8F3' }, // Indigo Night
  { bg: '#4A332A', band: '#5E4237', accent: '#E6A94A', gold: '#EED6C4', ink: '#FAF8F3' }, // Roasted Umber
  { bg: '#2E3A40', band: '#3C4B52', accent: '#E38654', gold: '#C7DCE3', ink: '#FAF8F3' }, // Slate Mist
  { bg: '#4A2C2C', band: '#5E3939', accent: '#E8B44C', gold: '#F4CFC5', ink: '#FAF8F3' }, // Crimson Ochre
];

export function generateIndependentShelfCoverUri(
  shelfName: string,
  kind: 'custom' | 'smart-videos' | 'smart-unsorted',
  emblemId?: string
): string {
  const chosenId = emblemId || matchShelfEmblemId(shelfName, kind);
  const spec = SHELF_EMBLEMS.find((e) => e.id === chosenId) || SHELF_EMBLEMS[0];

  // If user explicitly picked a Subject Emblem, use its signature palette & centered emblem.
  if (emblemId) {
    const pal = spec.palette;
    const labelText = escapeSvg(spec.label.toUpperCase().slice(0, 22));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180">
      <rect width="320" height="180" fill="${pal.bg}"/>
      <rect x="0" y="0" width="10" height="180" fill="${pal.accent}"/>
      <rect x="18" y="14" width="288" height="152" rx="8" fill="${pal.band}" fill-opacity="0.42" stroke="${pal.ink}" stroke-opacity="0.1" stroke-width="1"/>
      ${spec.draw(pal.accent, pal.gold, pal.ink)}
      <text x="160" y="160" text-anchor="middle" font-family="monospace" font-size="9" letter-spacing="1.8" fill="${pal.gold}" fill-opacity="0.82">${labelText}</text>
    </svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  // Distinct per-shelf color-coded editorial typographic banner so adjacent shelves never blend together!
  const hash = (shelfName || 'Shelf').split('').reduce((acc, ch, idx) => acc * 31 + ch.charCodeAt(0) + idx * 13, 7);
  const pal =
    kind === 'smart-videos'
      ? { bg: '#232026', band: '#312D36', accent: '#D8522B', gold: '#E8B84B', ink: '#FAF8F3' }
      : kind === 'smart-unsorted'
      ? { bg: '#3B342D', band: '#4B433B', accent: '#D89B32', gold: '#E6D5B8', ink: '#FAF8F3' }
      : DISTINCT_SHELF_THEMES[Math.abs(hash) % DISTINCT_SHELF_THEMES.length];

  const cleanName = (shelfName || 'Shelf').trim();
  const words = cleanName.split(/\s+/).filter(Boolean);
  const line1 = escapeSvg((words.length > 2 ? words.slice(0, 2).join(' ') : cleanName).slice(0, 18));
  const line2 = words.length > 2 ? escapeSvg(words.slice(2).join(' ').slice(0, 18)) : '';
  const monogram = escapeSvg(
    (words.length >= 2 ? `${words[0][0] || ''}${words[1][0] || ''}` : cleanName.slice(0, 2)).toUpperCase() || 'SH'
  );
  const kicker = escapeSvg(
    kind === 'smart-videos' ? 'VIDEO COLLECTION' : kind === 'smart-unsorted' ? 'INBOX QUEUE' : spec.label.toUpperCase()
  );

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180">
    <rect width="320" height="180" fill="${pal.bg}"/>
    <rect x="0" y="0" width="12" height="180" fill="${pal.accent}"/>
    <path d="M 190 0 L 320 0 L 320 180 L 148 180 Z" fill="${pal.band}" fill-opacity="0.58"/>
    <g transform="translate(88, 2) scale(0.86)" opacity="0.32">
      ${spec.draw(pal.accent, pal.gold, pal.ink)}
    </g>
    <rect x="22" y="18" width="280" height="144" rx="7" fill="none" stroke="${pal.ink}" stroke-opacity="0.14" stroke-width="1"/>
    <text x="34" y="50" font-family="monospace" font-size="9" letter-spacing="1.8" fill="${pal.gold}" fill-opacity="0.9">${kicker}</text>
    <text x="34" y="${line2 ? '98' : '110'}" font-family="Georgia, serif" font-size="${line1.length > 13 ? '23' : '27'}" font-weight="700" fill="${pal.ink}">${line1}</text>
    ${line2 ? `<text x="34" y="128" font-family="Georgia, serif" font-size="22" font-weight="600" fill="${pal.ink}" fill-opacity="0.9">${line2}</text>` : ''}
    <text x="34" y="148" font-family="monospace" font-size="10" letter-spacing="2" fill="${pal.accent}" font-weight="700">${monogram}</text>
  </svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

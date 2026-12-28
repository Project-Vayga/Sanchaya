const PALETTES = [
  { bg: '#F4EDE1', ink: '#2C221E', accent: '#D8522B', gold: '#D89B32' },
  { bg: '#ECE7DC', ink: '#1E2A2B', accent: '#C46838', gold: '#B68A3A' },
  { bg: '#F3EAE3', ink: '#2B1F23', accent: '#B84A2F', gold: '#D1932C' },
  { bg: '#EAECE6', ink: '#212A24', accent: '#D8522B', gold: '#8B9A6D' },
];

function escapeSvg(input: string): string {
  return input.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function generateFolderArtDataUri(seed: number, tag: string): string {
  const pal = PALETTES[Math.abs(seed) % PALETTES.length];
  const r1 = 26 + (Math.abs(seed * 13) % 24);
  const r2 = 46 + (Math.abs(seed * 7) % 22);
  const cx = 118 + (Math.abs(seed * 19) % 88);
  const cy = 88 + (Math.abs(seed * 11) % 26);
  const cleanTag = escapeSvg((tag || 'SANCHAYA').toUpperCase().slice(0, 20));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200">
    <rect width="320" height="200" fill="${pal.bg}"/>
    <rect x="12" y="12" width="296" height="176" fill="none" stroke="${pal.ink}" stroke-opacity="0.11" stroke-width="1"/>
    <circle cx="${cx}" cy="${cy}" r="${r2}" fill="none" stroke="${pal.gold}" stroke-opacity="0.55" stroke-width="1.6"/>
    <circle cx="${cx}" cy="${cy}" r="${r1}" fill="${pal.gold}" fill-opacity="0.16"/>
    <path d="M 38 150 Q 160 ${116 + (seed % 24)} 282 150" fill="none" stroke="${pal.ink}" stroke-opacity="0.45" stroke-width="1.8"/>
    <circle cx="${cx}" cy="${cy}" r="7" fill="${pal.accent}"/>
    <text x="24" y="34" font-family="monospace" font-size="9.5" letter-spacing="1.6" fill="${pal.ink}" fill-opacity="0.58">${cleanTag}</text>
  </svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function generateEditorialArtDataUri(seed: number, materialType: string, tag: string): string {
  const pal = PALETTES[Math.abs(seed) % PALETTES.length];
  const r1 = 24 + (Math.abs(seed * 13) % 22);
  const r2 = 42 + (Math.abs(seed * 7) % 18);
  const cx = 74 + (Math.abs(seed * 19) % 52);
  const cy = 78 + (Math.abs(seed * 11) % 26);
  const cleanTag = escapeSvg((tag || 'SANCHAYA').toUpperCase().slice(0, 18));
  const cleanType = escapeSvg(materialType.toUpperCase());

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 160">
    <rect width="240" height="160" fill="${pal.bg}"/>
    <rect x="10" y="10" width="220" height="140" fill="none" stroke="${pal.ink}" stroke-opacity="0.12" stroke-width="1"/>
    <circle cx="${cx}" cy="${cy}" r="${r2}" fill="none" stroke="${pal.gold}" stroke-opacity="0.55" stroke-width="1.5"/>
    <circle cx="${cx}" cy="${cy}" r="${r1}" fill="${pal.gold}" fill-opacity="0.18"/>
    <path d="M 28 122 Q 120 ${96 + (seed % 18)} 212 122" fill="none" stroke="${pal.ink}" stroke-opacity="0.42" stroke-width="1.6"/>
    <circle cx="${cx}" cy="${cy}" r="6" fill="${pal.accent}"/>
    <text x="20" y="29" font-family="monospace" font-size="8.5" letter-spacing="1.4" fill="${pal.ink}" fill-opacity="0.62">${cleanType} · ${cleanTag}</text>
  </svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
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

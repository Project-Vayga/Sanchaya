const PALETTES = [
  { bg: '#F4EDE1', ink: '#2C221E', accent: '#D8522B', gold: '#D89B32' },
  { bg: '#ECE7DC', ink: '#1E2A2B', accent: '#C46838', gold: '#B68A3A' },
  { bg: '#F3EAE3', ink: '#2B1F23', accent: '#B84A2F', gold: '#D1932C' },
  { bg: '#EAECE6', ink: '#212A24', accent: '#D8522B', gold: '#8B9A6D' },
];

export function generateProceduralCoverDataUri(title: string, seed: number, tag: string): string {
  const pal = PALETTES[Math.abs(seed) % PALETTES.length];
  const r1 = 28 + (Math.abs(seed * 13) % 26);
  const r2 = 46 + (Math.abs(seed * 7) % 22);
  const cx = 70 + (Math.abs(seed * 19) % 60);
  const cy = 82 + (Math.abs(seed * 11) % 36);
  const cleanTag = (tag || 'SANCHAYA').toUpperCase().slice(0, 18).replace(/[<>&"]/g, '');
  const shortTitle = title.slice(0, 44).replace(/[<>&"]/g, '');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 280">
    <rect width="200" height="280" fill="${pal.bg}"/>
    <rect x="12" y="12" width="176" height="256" fill="none" stroke="${pal.ink}" stroke-opacity="0.12" stroke-width="1"/>
    <circle cx="${cx}" cy="${cy}" r="${r2}" fill="none" stroke="${pal.gold}" stroke-opacity="0.55" stroke-width="1.5"/>
    <circle cx="${cx}" cy="${cy}" r="${r1}" fill="${pal.gold}" fill-opacity="0.16"/>
    <path d="M 30 164 Q 100 ${136 + (seed % 20)} 170 164" fill="none" stroke="${pal.ink}" stroke-opacity="0.45" stroke-width="1.6"/>
    <circle cx="${cx}" cy="${cy}" r="6" fill="${pal.accent}"/>
    <text x="22" y="34" font-family="monospace" font-size="8.5" letter-spacing="1.4" fill="${pal.ink}" fill-opacity="0.65">${cleanTag}</text>
    <text x="22" y="218" font-family="Georgia, serif" font-size="13" fill="${pal.ink}">${shortTitle.slice(0, 22)}</text>
    <text x="22" y="236" font-family="Georgia, serif" font-size="13" fill="${pal.ink}">${shortTitle.slice(22, 44)}</text>
    <text x="22" y="258" font-family="monospace" font-size="7.5" fill="${pal.accent}">✦ AI EDITORIAL PLATE</text>
  </svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

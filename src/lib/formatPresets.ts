import type { ContentBlock, FormatPreset } from '../types/sanchaya';

export const DEFAULT_FORMAT_PRESETS: FormatPreset[] = [
  {
    id: 'editorial-essay',
    name: 'Editorial Essay',
    description: 'Calm book-like sections (H2 headings, callout blockquotes, quiet dividers).',
    builtIn: true,
    rules: {
      headingStyle: 'editorial',
      preferBullets: false,
      keepDividers: true,
      leadQuote: true,
      instructions:
        'Format like a long-form magazine essay: clean H2 section breaks, well-paced paragraphs, preserve blockquotes for pull-quotes, and use quiet [hr] dividers only between major sections.',
    },
  },
  {
    id: 'technical-brief',
    name: 'Technical Brief',
    description: 'Crisp H2/H3 hierarchy, scannable bullet lists, strict code & table preservation.',
    builtIn: true,
    rules: {
      headingStyle: 'technical',
      preferBullets: true,
      keepDividers: false,
      leadQuote: false,
      instructions:
        'Restructure layout ONLY like a clean technical document: add clear H2 and H3 subheadings, convert existing enumerated points into clean li bullet lists, split overly long walls of text into readable paragraphs WITHOUT summarizing, condensing, shortening, or dropping any sentence or detail, and keep all [CODE_n], [TABLE_n], [IMG_n], and [VIDEO_n] untouched.',
    },
  },
  {
    id: 'thread-digest',
    name: 'Thread Digest',
    description: 'Turns multi-part X threads into a cohesive essay with gentle section flow.',
    builtIn: true,
    rules: {
      headingStyle: 'digest',
      preferBullets: true,
      keepDividers: true,
      leadQuote: true,
      instructions:
        'Unify connected thread posts into cohesive reading sections: remove tweet numbering artifacts like "1/12" or "🧵", promote topic shifts to H2 headings, keep quoted posts as blockquotes, and preserve all inline diagrams and videos.',
    },
  },
];

export function resolveFormatPresets(saved?: FormatPreset[]): FormatPreset[] {
  const map = new Map<string, FormatPreset>();
  for (const p of DEFAULT_FORMAT_PRESETS) map.set(p.id, p);
  for (const s of saved || []) {
    if (s?.id && s?.name) map.set(s.id, s);
  }
  return Array.from(map.values());
}

export function derivePresetFromBlocks(name: string, blocks: ContentBlock[]): FormatPreset {
  const cleanName = name.trim() || 'My Custom Style';
  const h2Count = blocks.filter((b) => b.type === 'h2').length;
  const h3Count = blocks.filter((b) => b.type === 'h3').length;
  const liCount = blocks.filter((b) => b.type === 'li').length;
  const hrCount = blocks.filter((b) => b.type === 'hr').length;
  const quoteCount = blocks.filter((b) => b.type === 'blockquote').length;
  const codeCount = blocks.filter((b) => b.type === 'code').length;

  const preferBullets = liCount >= 4;
  const keepDividers = hrCount >= 1;
  const leadQuote = quoteCount >= 1;
  const headingStyle: FormatPreset['rules']['headingStyle'] =
    h3Count >= 2 || codeCount >= 1 ? 'technical' : keepDividers && h2Count <= 2 ? 'digest' : 'editorial';

  const parts: string[] = [
    `Match the saved "${cleanName}" layout pattern consistently:`,
    headingStyle === 'technical'
      ? 'Use crisp H2 and H3 subheadings.'
      : headingStyle === 'digest'
      ? 'Group flowing points under clean H2 topic markers.'
      : 'Use calm editorial H2 section headings.',
    preferBullets ? 'Prefer concise li bullet lists for multi-item enumerations.' : 'Prefer flowing paragraphs over bullets unless source is explicitly a list.',
    keepDividers ? 'Keep [hr] section dividers between distinct segments.' : 'Avoid unnecessary [hr] dividers; rely on headings for separation.',
    leadQuote ? 'Preserve callouts and attributed remarks as blockquotes.' : 'Use blockquotes sparingly.',
    'Always preserve [CODE_n], [IMG_n], [TABLE_n], and [VIDEO_n] tokens verbatim in place.',
  ];

  return {
    id: `preset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    description: `${headingStyle === 'technical' ? 'H2/H3 technical' : headingStyle === 'digest' ? 'Digest flow' : 'Editorial'} · ${preferBullets ? 'Bullets' : 'Prose'}${keepDividers ? ' · Dividers' : ''}`,
    builtIn: false,
    rules: {
      headingStyle,
      preferBullets,
      keepDividers,
      leadQuote,
      instructions: parts.join(' '),
    },
    createdAt: new Date().toISOString(),
  };
}

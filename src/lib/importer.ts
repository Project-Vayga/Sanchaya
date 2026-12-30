import JSZip from 'jszip';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type {
  BookmarkItem,
  ContentBlock,
  FormatPreset,
  MaterialType,
  MediaKind,
  PackageEntry,
  SanchayaItem,
} from '../types/sanchaya';
import { compressImageDataUrl } from './coverGenerator';
import { Readability } from '@mozilla/readability';
import { fetchImageAsOfflineDataUrl, isNativePlatform, nativeFetchText } from './nativeBridge';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface ParsedImportResult {
  item: SanchayaItem;
  rawBlob?: Blob;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function cleanTitleFromFilename(name: string): string {
  return name
    .replace(/\.[^/.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveRelativePath(baseDir: string, rel: string): string {
  const combined = baseDir ? `${baseDir}/${rel}` : rel;
  const parts: string[] = [];
  for (const part of combined.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function stripInlineMd(s: string): string {
  return s
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

function blocksToParagraphs(blocks: ContentBlock[]): string[] {
  const out: string[] = [];
  for (const b of blocks) {
    if (b.type === 'table' && b.headers && b.rows) {
      const head = b.headers.join(' | ');
      const body = b.rows.slice(0, 8).map((r) => r.join(' | ')).join(' ; ');
      out.push(`Table: ${head}${body ? ' — ' + body : ''}`);
    } else if (b.type !== 'img' && b.type !== 'hr' && b.text && b.text.trim().length > 0) {
      out.push(stripInlineMd(b.text));
    }
  }
  return out;
}

function makeShortDescription(blocks: ContentBlock[], fallback: string, title = ''): string {
  const cleanTitle = title.trim().toLowerCase().slice(0, 28);
  const candidate = blocks.find((b) => {
    if ((b.type !== 'p' && b.type !== 'blockquote') || !b.text) return false;
    const t = b.text.replace(/\s+/g, ' ').trim();
    if (t.length < 28) return false;
    if (cleanTitle.length > 10 && t.toLowerCase().startsWith(cleanTitle)) return false;
    return true;
  })?.text;
  const raw = (candidate || fallback || '').replace(/\s+/g, ' ').trim();
  return raw.length > 118 ? `${raw.slice(0, 115).trim()}…` : raw;
}

function detectLoginWall(text: string): boolean {
  const sample = text.slice(0, 1600).toLowerCase();
  const patterns = [
    'log in or sign up for x',
    'see what’s happening and join the conversation',
    "see what's happening and join the conversation",
    'enable javascript to view',
    'verify you are human',
    'sign in to continue reading',
    'create an account or log in',
  ];
  return patterns.some((p) => sample.includes(p)) && text.trim().length < 1800;
}

function parsePipeRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((c) => c.trim().replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'));
}

function isTableDividerLine(line: string): boolean {
  const t = line.trim();
  if (!t.includes('|')) return false;
  const cells = parsePipeRow(t);
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c.replace(/\s+/g, '')));
}

function preserveInlineLinks(text: string): string {
  // Replace [label](url) with label while KEEPING **bold**, *italic*, and `code` intact!
  return text.replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, '$1').trim();
}

export interface NormalizedEmbedVideo {
  videoUrl?: string;
  embedUrl?: string;
  posterUrl?: string;
  caption?: string;
}

export function normalizeEmbedVideoUrl(rawUrl: string): NormalizedEmbedVideo | null {
  const clean = (rawUrl || '').trim();
  if (!clean || !/^https?:\/\//i.test(clean)) return null;

  if (/\.(?:mp4|webm|m4v|mov)(?:[?#].*)?$/i.test(clean) || /video\.twimg\.com\//i.test(clean)) {
    return { videoUrl: clean, caption: 'Embedded Video' };
  }

  const ytM = clean.match(
    /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/|youtube-nocookie\.com\/embed\/)([A-Za-z0-9_-]{11})/i
  );
  if (ytM) {
    const id = ytM[1];
    return {
      videoUrl: `https://www.youtube.com/watch?v=${id}`,
      embedUrl: `https://www.youtube-nocookie.com/embed/${id}`,
      posterUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      caption: 'YouTube Video',
    };
  }

  const vimM = clean.match(/(?:vimeo\.com\/(?:video\/)?|player\.vimeo\.com\/video\/)(\d{6,12})/i);
  if (vimM) {
    return {
      videoUrl: `https://vimeo.com/${vimM[1]}`,
      embedUrl: `https://player.vimeo.com/video/${vimM[1]}`,
      caption: 'Vimeo Video',
    };
  }

  const loomM = clean.match(/loom\.com\/(?:share|embed)\/([a-zA-Z0-9]+)/i);
  if (loomM) {
    return {
      videoUrl: `https://www.loom.com/share/${loomM[1]}`,
      embedUrl: `https://www.loom.com/embed/${loomM[1]}`,
      caption: 'Loom Video',
    };
  }

  return null;
}

export function markdownToBlocks(markdown: string): { blocks: ContentBlock[]; leadImage?: string } {
  const lines = markdown.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const blocks: ContentBlock[] = [];
  let leadImage: string | undefined;
  let paragraphBuf: string[] = [];

  const flushParagraph = () => {
    if (paragraphBuf.length > 0) {
      const joined = paragraphBuf.join(' ').replace(/\s+/g, ' ').trim();
      if (joined) {
        // Standalone **Bold Line** with no trailing period -> promote to H2 subheading
        const boldOnly = joined.match(/^\*\*([^*]{4,84})\*\*$/);
        if (boldOnly && !/[.!?,;]$/.test(boldOnly[1].trim())) {
          blocks.push({ type: 'h2', text: boldOnly[1].trim() });
        } else {
          blocks.push({ type: 'p', text: joined });
        }
      }
      paragraphBuf = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.trim();
    if (!line) {
      flushParagraph();
      continue;
    }

    // 0. Verbatim Fenced Code Block (```lang ... ```) — preserved untouched!
    const fenceOpen = line.match(/^```([a-zA-Z0-9_+#.-]*)\s*$/);
    if (fenceOpen) {
      flushParagraph();
      const lang = fenceOpen[1]?.trim() || undefined;
      const codeLines: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        if (/^```\s*$/.test(lines[j].trim())) {
          break;
        }
        codeLines.push(lines[j]);
        j++;
      }
      const codeText = codeLines.join('\n').replace(/\n+$/, '');
      if (codeText.trim()) {
        blocks.push({ type: 'code', text: codeText, language: lang });
      }
      i = j;
      continue;
    }

    // 0b. Standalone embedded video link (YouTube / Vimeo / Loom / direct .mp4)
    const bareVideoLink =
      line.match(/^\[([^\]]{0,120})\]\((https?:\/\/[^)\s]+)\)$/) ||
      line.match(/^(https?:\/\/[^\s<>]+)$/);
    if (bareVideoLink) {
      const candUrl = bareVideoLink[2] || bareVideoLink[1];
      const candTitle = bareVideoLink[2] ? bareVideoLink[1].trim() : '';
      const normVid = normalizeEmbedVideoUrl(candUrl);
      if (normVid) {
        flushParagraph();
        blocks.push({
          type: 'video',
          videoUrl: normVid.videoUrl,
          embedUrl: normVid.embedUrl,
          posterUrl: normVid.posterUrl,
          caption: candTitle && !/^https?:\/\//i.test(candTitle) ? candTitle : normVid.caption,
        });
        continue;
      }
    }

    // 1. Markdown Pipe Table detection (Header row + |---|---| divider + body rows)
    if (line.includes('|') && i + 1 < lines.length && isTableDividerLine(lines[i + 1])) {
      flushParagraph();
      const headers = parsePipeRow(line);
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length) {
        const rLine = lines[j].trim();
        if (!rLine || !rLine.includes('|')) break;
        const cells = parsePipeRow(rLine);
        if (cells.some(Boolean)) rows.push(cells);
        j++;
      }
      if (headers.length >= 2) {
        blocks.push({ type: 'table', headers, rows });
        i = j - 1;
        continue;
      }
    }

    // 2. Linked image [![alt](imgUrl)](href) OR standalone image ![alt](imgUrl "optional title")
    const linkedImg = line.match(/^\[\s*!\[([^\]]*)\]\((https?:\/\/[^)\s]+)(?:\s+"[^"]*")?\)\s*\]\([^)]+\)/);
    const plainImg = !linkedImg ? line.match(/^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)(?:\s+"([^"]*)")?\)/) : null;
    const imgSrc = linkedImg?.[2] || plainImg?.[2];
    const imgAlt = (linkedImg?.[1] || plainImg?.[1] || '').trim();
    const imgCap = (plainImg?.[3] || '').trim();

    if (imgSrc) {
      flushParagraph();
      // Filter out tiny tracking pixels / avatar icons
      if (!/(?:1x1|pixel|spacer|favicon|emoji)/i.test(imgSrc)) {
        if (!leadImage) leadImage = imgSrc;
        let caption = imgCap || (imgAlt.length > 8 && !/^image$/i.test(imgAlt) ? imgAlt : '');
        // Pair an immediately following italic caption line (*Figure 1: ...*)
        if (!caption && i + 1 < lines.length) {
          const nextL = lines[i + 1].trim();
          const capM = nextL.match(/^[*_]([^*_]{6,140})[*_]$/);
          if (capM) {
            caption = capM[1].trim();
            i++;
          }
        }
        blocks.push({ type: 'img', src: imgSrc, alt: imgAlt || 'Diagram', caption: caption || undefined });
      }
      continue;
    }

    if (/^---+$/.test(line) || /^\*\*\*+$/.test(line)) {
      flushParagraph();
      blocks.push({ type: 'hr' });
      continue;
    }

    const h1 = line.match(/^#\s+(.+)/);
    if (h1) {
      flushParagraph();
      blocks.push({ type: 'h1', text: stripInlineMd(preserveInlineLinks(h1[1])) });
      continue;
    }
    const h2 = line.match(/^##\s+(.+)/);
    if (h2) {
      flushParagraph();
      blocks.push({ type: 'h2', text: stripInlineMd(preserveInlineLinks(h2[1])) });
      continue;
    }
    const h3 = line.match(/^#{3,6}\s+(.+)/);
    if (h3) {
      flushParagraph();
      blocks.push({ type: 'h3', text: stripInlineMd(preserveInlineLinks(h3[1])) });
      continue;
    }

    const quote = line.match(/^>\s*(.+)/);
    if (quote) {
      flushParagraph();
      blocks.push({ type: 'blockquote', text: preserveInlineLinks(quote[1]) });
      continue;
    }

    const li = line.match(/^(?:[-*+]|\d+\.)\s+(.+)/);
    if (li) {
      flushParagraph();
      blocks.push({ type: 'li', text: preserveInlineLinks(li[1]) });
      continue;
    }

    // Check if an inline image is embedded inside a paragraph line
    const embeddedImg = line.match(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/);
    if (embeddedImg) {
      const before = preserveInlineLinks(line.slice(0, embeddedImg.index)).trim();
      const after = preserveInlineLinks(line.slice((embeddedImg.index || 0) + embeddedImg[0].length)).trim();
      if (before) paragraphBuf.push(before);
      flushParagraph();
      if (!leadImage) leadImage = embeddedImg[2];
      blocks.push({ type: 'img', src: embeddedImg[2], alt: embeddedImg[1] || 'Diagram' });
      if (after) paragraphBuf.push(after);
      continue;
    }

    const cleanText = preserveInlineLinks(line);
    if (cleanText) paragraphBuf.push(cleanText);
  }
  flushParagraph();

  return { blocks, leadImage };
}

interface PositionedGlyph {
  str: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
}

function reconstructCleanPdfPageBlocks(items: PositionedGlyph[]): ContentBlock[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => {
    if (Math.abs(a.y - b.y) > 2.8) return b.y - a.y;
    return a.x - b.x;
  });

  interface VisualLine {
    y: number;
    fontSize: number;
    text: string;
  }

  const lines: VisualLine[] = [];
  let curLine: PositionedGlyph[] = [];

  const finalizeLine = (glyphs: PositionedGlyph[]) => {
    if (glyphs.length === 0) return;
    glyphs.sort((a, b) => a.x - b.x);
    const avgFont = glyphs.reduce((s, g) => s + g.fontSize, 0) / glyphs.length;
    let text = '';
    for (let i = 0; i < glyphs.length; i++) {
      const g = glyphs[i];
      if (i > 0) {
        const prev = glyphs[i - 1];
        const gap = g.x - (prev.x + prev.width);
        const needsSpace = gap > avgFont * 0.22 && !text.endsWith(' ') && !g.str.startsWith(' ');
        if (needsSpace) text += ' ';
      }
      text += g.str;
    }
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean) lines.push({ y: glyphs[0].y, fontSize: avgFont, text: clean });
  };

  for (const g of sorted) {
    if (!g.str) continue;
    if (curLine.length === 0) {
      curLine.push(g);
    } else if (Math.abs(g.y - curLine[0].y) <= Math.max(3, curLine[0].fontSize * 0.45)) {
      curLine.push(g);
    } else {
      finalizeLine(curLine);
      curLine = [g];
    }
  }
  finalizeLine(curLine);

  if (lines.length === 0) return [];
  const sizes = lines.map((l) => l.fontSize).sort((a, b) => a - b);
  const bodySize = sizes[Math.floor(sizes.length / 2)] || 11;

  const blocks: ContentBlock[] = [];
  let paraBuf = '';
  let lastY = lines[0].y;

  const flushPara = () => {
    if (paraBuf.trim()) {
      blocks.push({ type: 'p', text: paraBuf.trim() });
      paraBuf = '';
    }
  };

  for (const l of lines) {
    const verticalGap = Math.abs(lastY - l.y);
    lastY = l.y;

    if (l.fontSize >= bodySize * 1.45 && l.text.length < 140) {
      flushPara();
      blocks.push({ type: 'h1', text: l.text });
      continue;
    }
    if (l.fontSize >= bodySize * 1.18 && l.text.length < 140) {
      flushPara();
      blocks.push({ type: 'h2', text: l.text });
      continue;
    }
    if (/^[•\-–▪]\s+/.test(l.text)) {
      flushPara();
      blocks.push({ type: 'li', text: l.text.replace(/^[•\-–▪]\s+/, '').trim() });
      continue;
    }
    if (paraBuf && verticalGap > bodySize * 1.75) {
      flushPara();
    }
    paraBuf = paraBuf ? `${paraBuf} ${l.text}` : l.text;
  }
  flushPara();

  return blocks;
}

async function parsePdfFile(file: File): Promise<{
  title: string;
  author: string;
  description: string;
  totalPages: number;
  blocks: ContentBlock[];
  coverDataUrl?: string;
}> {
  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjsLib.getDocument({ data });
  const pdf = await loadingTask.promise;

  let title = cleanTitleFromFilename(file.name);
  let author = `PDF · ${pdf.numPages} page${pdf.numPages === 1 ? '' : 's'}`;
  let subjectDesc = '';

  try {
    const meta = await pdf.getMetadata();
    const info = meta.info as unknown as Record<string, unknown> | undefined;
    if (info && typeof info.Title === 'string' && info.Title.trim().length > 1) title = info.Title.trim();
    if (info && typeof info.Author === 'string' && info.Author.trim().length > 1) {
      author = `${info.Author.trim()} · ${pdf.numPages} pages`;
    }
    if (info && typeof info.Subject === 'string' && info.Subject.trim().length > 4) {
      subjectDesc = info.Subject.trim();
    }
  } catch {
    // Keep filename defaults
  }

  let coverDataUrl: string | undefined;
  const blocks: ContentBlock[] = [];
  const maxPages = Math.min(pdf.numPages, 250);

  for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    if (pageNum === 1 && typeof document !== 'undefined') {
      try {
        const vp0 = page.getViewport({ scale: 1 });
        const scale = Math.min(1.3, 380 / Math.max(vp0.width, 1));
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        const ctx = canvas.getContext('2d');
        if (ctx) {
          await page.render({ canvasContext: ctx, viewport }).promise;
          coverDataUrl = canvas.toDataURL('image/jpeg', 0.8);
        }
      } catch {
        // Fallback
      }
    }

    const content = await page.getTextContent();
    const glyphs: PositionedGlyph[] = [];
    for (const rawItem of content.items) {
      if ('str' in rawItem && rawItem.str) {
        const t = rawItem.transform;
        const fontSize = Math.max(6, Math.hypot(t[0], t[1]) || Math.abs(t[3]) || 11);
        glyphs.push({
          str: rawItem.str,
          x: t[4],
          y: t[5],
          width: rawItem.width || rawItem.str.length * fontSize * 0.45,
          fontSize,
        });
      }
    }
    blocks.push(...reconstructCleanPdfPageBlocks(glyphs));
  }

  if (blocks.length === 0) {
    blocks.push({ type: 'p', text: 'This PDF renders directly in Original Visual Fidelity mode.' });
  }

  const description = subjectDesc || makeShortDescription(blocks, `${pdf.numPages}-page PDF document`);
  return { title, author, description, totalPages: pdf.numPages, blocks, coverDataUrl };
}

async function parseEpubFile(file: File): Promise<{
  title: string;
  author: string;
  description: string;
  blocks: ContentBlock[];
  coverDataUrl?: string;
}> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const parser = new DOMParser();

  let title = cleanTitleFromFilename(file.name);
  let author = 'EPUB Book';
  let opfDesc = '';
  let coverDataUrl: string | undefined;
  const blocks: ContentBlock[] = [];

  const containerXml = await zip.file('META-INF/container.xml')?.async('string');
  let opfPath = '';
  if (containerXml) {
    const doc = parser.parseFromString(containerXml, 'application/xml');
    opfPath = doc.querySelector('rootfile')?.getAttribute('full-path') || '';
  }
  if (!opfPath) opfPath = Object.keys(zip.files).find((k) => k.toLowerCase().endsWith('.opf')) || '';

  const baseDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';
  const manifestMap = new Map<string, { href: string; mediaType: string; properties: string }>();
  const spineIds: string[] = [];
  let metaCoverId = '';

  if (opfPath && zip.file(opfPath)) {
    const opfXml = await zip.file(opfPath)!.async('string');
    const opfDoc = parser.parseFromString(opfXml, 'application/xml');
    const titleNode = opfDoc.getElementsByTagNameNS('*', 'title')[0] || opfDoc.querySelector('title');
    if (titleNode?.textContent?.trim()) title = titleNode.textContent.trim();
    const creatorNode = opfDoc.getElementsByTagNameNS('*', 'creator')[0] || opfDoc.querySelector('creator');
    if (creatorNode?.textContent?.trim()) author = creatorNode.textContent.trim();
    const descNode = opfDoc.getElementsByTagNameNS('*', 'description')[0] || opfDoc.querySelector('description');
    if (descNode?.textContent?.trim()) opfDesc = descNode.textContent.replace(/<[^>]+>/g, '').trim();

    opfDoc.querySelectorAll('meta').forEach((m) => {
      if (m.getAttribute('name') === 'cover' && m.getAttribute('content')) metaCoverId = m.getAttribute('content') || '';
    });
    opfDoc.querySelectorAll('manifest item').forEach((item) => {
      const id = item.getAttribute('id') || '';
      const href = item.getAttribute('href') || '';
      const mediaType = item.getAttribute('media-type') || '';
      const properties = item.getAttribute('properties') || '';
      if (id && href) manifestMap.set(id, { href, mediaType, properties });
    });
    opfDoc.querySelectorAll('spine itemref').forEach((ref) => {
      const idref = ref.getAttribute('idref');
      if (idref) spineIds.push(idref);
    });
  }

  let coverHref = '';
  if (metaCoverId && manifestMap.has(metaCoverId)) {
    coverHref = manifestMap.get(metaCoverId)!.href;
  } else {
    for (const [id, entry] of manifestMap.entries()) {
      if (
        entry.properties.includes('cover-image') ||
        (entry.mediaType.startsWith('image/') && (id.toLowerCase().includes('cover') || entry.href.toLowerCase().includes('cover')))
      ) {
        coverHref = entry.href;
        break;
      }
    }
  }

  if (coverHref) {
    const coverFile = zip.file(resolveRelativePath(baseDir, decodeURIComponent(coverHref)));
    if (coverFile) {
      try {
        coverDataUrl = await compressImageDataUrl(await blobToDataUrl(await coverFile.async('blob')), 420);
      } catch {
        // Fallback
      }
    }
  }

  const chapterPaths: string[] = [];
  for (const id of spineIds) {
    const entry = manifestMap.get(id);
    if (entry) chapterPaths.push(resolveRelativePath(baseDir, decodeURIComponent(entry.href)));
  }
  if (chapterPaths.length === 0) {
    Object.keys(zip.files)
      .filter((k) => /\.(xhtml|html|htm)$/i.test(k))
      .sort()
      .forEach((k) => chapterPaths.push(k));
  }

  for (const chPath of chapterPaths.slice(0, 120)) {
    const chFile = zip.file(chPath);
    if (!chFile) continue;
    const chDir = chPath.includes('/') ? chPath.slice(0, chPath.lastIndexOf('/')) : '';
    const doc = parser.parseFromString(await chFile.async('string'), 'text/html');
    doc.querySelectorAll('script, style, nav').forEach((el) => el.remove());

    const nodes = doc.querySelectorAll('h1, h2, h3, h4, p, blockquote, li, img');
    for (let idx = 0; idx < nodes.length; idx++) {
      const node = nodes[idx];
      const tag = node.tagName.toLowerCase();
      if (tag === 'img') {
        const srcAttr = node.getAttribute('src');
        if (srcAttr) {
          const imgEntry = zip.file(resolveRelativePath(chDir, decodeURIComponent(srcAttr)));
          if (imgEntry) {
            try {
              const rawUrl = await blobToDataUrl(await imgEntry.async('blob'));
              blocks.push({ type: 'img', src: await compressImageDataUrl(rawUrl, 640), alt: node.getAttribute('alt') || '' });
            } catch {
              // Skip
            }
          }
        }
        continue;
      }
      const txt = (node.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt.length < 2) continue;
      if (tag === 'h1') blocks.push({ type: 'h1', text: txt });
      else if (tag === 'h2') blocks.push({ type: 'h2', text: txt });
      else if (tag === 'h3' || tag === 'h4') blocks.push({ type: 'h3', text: txt });
      else if (tag === 'blockquote') blocks.push({ type: 'blockquote', text: txt });
      else if (tag === 'li') blocks.push({ type: 'li', text: txt });
      else blocks.push({ type: 'p', text: txt });
    }
  }

  if (blocks.length === 0) blocks.push({ type: 'p', text: 'EPUB imported into Sanchaya.' });
  const description = opfDesc
    ? opfDesc.length > 118
      ? `${opfDesc.slice(0, 115).trim()}…`
      : opfDesc
    : makeShortDescription(blocks, `EPUB book by ${author}`);
  return { title, author, description, blocks, coverDataUrl };
}

async function parseDocxFile(file: File): Promise<{ title: string; author: string; description: string; blocks: ContentBlock[] }> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const xml = await zip.file('word/document.xml')?.async('string');
  const title = cleanTitleFromFilename(file.name);
  const blocks: ContentBlock[] = [];

  if (xml) {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const body = doc.getElementsByTagNameNS('*', 'body')[0];
    const children = body ? Array.from(body.childNodes) : [];
    for (const node of children) {
      if (node.nodeType !== 1) continue;
      const el = node as Element;
      const local = el.localName || el.tagName.replace(/^.*:/, '');
      if (local === 'tbl') {
        const trNodes = Array.from(el.getElementsByTagNameNS('*', 'tr'));
        const matrix: string[][] = [];
        for (const tr of trNodes) {
          const tcs = Array.from(tr.getElementsByTagNameNS('*', 'tc'));
          const rowCells = tcs.map((tc) => {
            const ts = tc.getElementsByTagNameNS('*', 't');
            let cellTxt = '';
            for (let k = 0; k < ts.length; k++) cellTxt += ts[k].textContent || '';
            return cellTxt.replace(/\s+/g, ' ').trim();
          });
          if (rowCells.some(Boolean)) matrix.push(rowCells);
        }
        if (matrix.length >= 1) {
          blocks.push({ type: 'table', headers: matrix[0], rows: matrix.slice(1) });
        }
      } else if (local === 'p') {
        const pStyle = el.getElementsByTagNameNS('*', 'pStyle')[0]?.getAttribute('w:val') || '';
        const hasNumPr = el.getElementsByTagNameNS('*', 'numPr').length > 0;
        const textRuns = el.getElementsByTagNameNS('*', 't');
        let line = '';
        for (let j = 0; j < textRuns.length; j++) line += textRuns[j].textContent || '';
        const clean = line.replace(/\s+/g, ' ').trim();
        if (!clean) continue;
        if (/^Heading1|Title/i.test(pStyle)) blocks.push({ type: 'h1', text: clean });
        else if (/^Heading2|Subtitle/i.test(pStyle)) blocks.push({ type: 'h2', text: clean });
        else if (/^Heading3|Heading4/i.test(pStyle)) blocks.push({ type: 'h3', text: clean });
        else if (hasNumPr || /List/i.test(pStyle)) blocks.push({ type: 'li', text: clean });
        else if (/Quote/i.test(pStyle)) blocks.push({ type: 'blockquote', text: clean });
        else blocks.push({ type: 'p', text: clean });
      }
    }
  }

  const safeBlocks = blocks.length > 0 ? blocks : [{ type: 'p' as const, text: 'Word document imported cleanly into Sanchaya.' }];
  return {
    title,
    author: 'Word Document (.docx)',
    description: makeShortDescription(safeBlocks, 'Imported Microsoft Word document'),
    blocks: safeBlocks,
  };
}

async function parseHtmlFile(file: File): Promise<{ title: string; author: string; description: string; blocks: ContentBlock[] }> {
  const raw = await file.text();
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  const title = doc.querySelector('title')?.textContent?.trim() || cleanTitleFromFilename(file.name);
  const metaDesc = doc.querySelector('meta[name="description"]')?.getAttribute('content')?.trim() || '';
  doc.querySelectorAll('script, style, nav, footer, header, aside').forEach((el) => el.remove());

  const blocks: ContentBlock[] = [];
  doc.querySelectorAll('h1, h2, h3, h4, p, blockquote, li, table, img').forEach((el) => {
    const tag = el.tagName.toLowerCase();
    if (tag !== 'table' && el.closest('table')) return;
    if (tag === 'table') {
      const trs = Array.from(el.querySelectorAll('tr'));
      const matrix = trs
        .map((tr) => Array.from(tr.querySelectorAll('th, td')).map((c) => (c.textContent || '').replace(/\s+/g, ' ').trim()))
        .filter((r) => r.some(Boolean));
      if (matrix.length >= 1) blocks.push({ type: 'table', headers: matrix[0], rows: matrix.slice(1) });
      return;
    }
    if (tag === 'img') {
      const src = el.getAttribute('src') || '';
      if (/^(?:https?:|data:image)/i.test(src)) {
        blocks.push({ type: 'img', src, alt: el.getAttribute('alt') || 'Diagram' });
      }
      return;
    }
    const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (txt.length < 2) return;
    if (tag === 'h1') blocks.push({ type: 'h1', text: txt });
    else if (tag === 'h2') blocks.push({ type: 'h2', text: txt });
    else if (tag === 'h3' || tag === 'h4') blocks.push({ type: 'h3', text: txt });
    else if (tag === 'blockquote') blocks.push({ type: 'blockquote', text: txt });
    else if (tag === 'li') blocks.push({ type: 'li', text: txt });
    else blocks.push({ type: 'p', text: txt });
  });

  const safeBlocks = blocks.length > 0 ? blocks : [{ type: 'p' as const, text: (doc.body?.textContent || '').trim() }];
  return {
    title,
    author: 'Web Document (.html)',
    description: metaDesc || makeShortDescription(safeBlocks, 'Saved web article'),
    blocks: safeBlocks,
  };
}

function classifyZipEntry(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (['glb', 'gltf', 'stl', 'obj', 'step', 'stp'].includes(ext)) return '3D Model';
  if (['xls', 'xlsx', 'csv'].includes(ext)) return 'Spreadsheet';
  if (ext === 'pdf') return 'PDF';
  if (['png', 'jpg', 'jpeg', 'webp', 'svg'].includes(ext)) return 'Image';
  if (['mp4', 'webm', 'mov'].includes(ext)) return 'Video';
  if (['doc', 'docx', 'md', 'txt'].includes(ext)) return 'Document';
  return ext.toUpperCase() || 'File';
}

async function parseZipPackage(file: File): Promise<{
  title: string;
  author: string;
  description: string;
  blocks: ContentBlock[];
  packageFiles: PackageEntry[];
}> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const packageFiles: PackageEntry[] = [];
  const blocks: ContentBlock[] = [];

  for (const [entryName, entry] of Object.entries(zip.files)) {
    if (entry.dir || entryName.startsWith('__MACOSX/') || entryName.endsWith('.DS_Store')) continue;
    const u8 = await entry.async('uint8array');
    packageFiles.push({
      name: entryName,
      kind: classifyZipEntry(entryName),
      size: formatBytes(u8.byteLength),
      noteCount: 0,
    });
    if (blocks.length === 0 && /(readme|notes).*\.(txt|md)$/i.test(entryName)) {
      blocks.push(...markdownToBlocks(new TextDecoder().decode(u8)).blocks);
    }
  }

  if (blocks.length === 0) {
    blocks.push({
      type: 'p',
      text: `Review package containing ${packageFiles.length} file(s): ${packageFiles.slice(0, 4).map((f) => f.name).join(', ')}.`,
    });
  }

  return {
    title: file.name,
    author: `Review Package · ${packageFiles.length} file${packageFiles.length === 1 ? '' : 's'}`,
    description: `Archive bundle with ${packageFiles.length} files (${formatBytes(file.size)})`,
    blocks,
    packageFiles,
  };
}

export function extractYouTubeVideoId(url: string): string | null {
  const match = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})/);
  return match ? match[1] : null;
}

export function parseXStatusUrl(url: string): { handle: string; statusId: string } | null {
  const match = url.match(/(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com)\/([A-Za-z0-9_]+)\/status\/(\d+)/i);
  if (!match) return null;
  return { handle: match[1], statusId: match[2] };
}

interface ExtractedXPost {
  id?: string;
  authorName: string;
  handle: string;
  text: string;
  articleTitle?: string;
  articleCover?: string;
  articleBlocks?: ContentBlock[];
  articleBody?: string;
  externalUrl?: string;
  images: string[];
  videos?: Array<{ url: string; poster?: string; caption?: string }>;
  quoteText?: string;
  quoteAuthor?: string;
  replyingToStatus?: string;
  replyingToHandle?: string;
}

function normalizeTitleCompare(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function enhanceStructuredBlocks(rawBlocks: ContentBlock[], articleTitle = ''): ContentBlock[] {
  const normTitle = normalizeTitleCompare(articleTitle);
  const out: ContentBlock[] = [];
  const hasExplicitHeadings = rawBlocks.some((b) => b.type === 'h1' || b.type === 'h2' || b.type === 'h3');

  for (let i = 0; i < rawBlocks.length; i++) {
    const blk = rawBlocks[i];
    if (blk.type === 'img' || blk.type === 'hr' || blk.type === 'table' || blk.type === 'code' || blk.type === 'video') {
      out.push(blk);
      continue;
    }
    const text = (blk.text || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;

    // Strip redundant first block if it just duplicates the article title
    if (out.length === 0 && normTitle.length > 8 && normalizeTitleCompare(text) === normTitle) {
      continue;
    }

    // If source had no explicit heading markup (plain X post / prose), promote crisp standalone section headers
    if (!hasExplicitHeadings && blk.type === 'p' && out.length > 0) {
      const next = rawBlocks[i + 1];
      const nextIsBody = next && next.type === 'p' && (next.text || '').trim().length > 55;
      const isNumberedHeading = /^(?:\d+[.)]|Step\s+\d+|Part\s+\d+|Phase\s+\d+|Chapter\s+\d+)\s+[A-Z]/i.test(text) && text.length <= 84;
      const isShortSectionTitle =
        text.length >= 6 &&
        text.length <= 68 &&
        !/[.!?,;]$/.test(text) &&
        text.split(' ').length <= 10 &&
        /^[A-Z0-9"“]/.test(text) &&
        nextIsBody;

      if (isNumberedHeading || isShortSectionTitle) {
        out.push({ type: 'h2', text });
        continue;
      }
    }

    out.push({ ...blk, text });
  }

  return out;
}

/**
 * Deterministic instant local editorial cleaner ($0, zero network).
 * Strips common web/newsletter boilerplate, collapses blank fragments, promotes standalone headings & bullets,
 * and preserves 100% of inline diagrams, tables, and section dividers.
 */
export function quickCleanBlocks(blocks: ContentBlock[], articleTitle = '', preset?: FormatPreset): ContentBlock[] {
  const CLUTTER_PATTERNS = [
    /^(?:subscribe|sign up|sign in|log in|join now|get the app|download app|follow us|share this|share on|copy link|leave a comment|comments?\s*\(\d*\)|read more|related posts?|recommended for you|advertisement|sponsored|cookie policy|accept cookies|manage preferences|terms of service|privacy policy|all rights reserved)[\s.!?:]*$/i,
    /^(?:like|repost|reply|bookmark|share|views?|quote|quotes?)\s*\d*$/i,
    /^(?:\d+[KMB]?\s*(?:likes?|reposts?|replies|views?|bookmarks?))$/i,
    /^©\s*\d{4}\b/i,
  ];

  const preFiltered: ContentBlock[] = [];
  for (const b of blocks) {
    if (b.type === 'img' || b.type === 'table' || b.type === 'code' || b.type === 'video') {
      preFiltered.push(b);
      continue;
    }
    if (b.type === 'hr') {
      if (preset && preset.rules.keepDividers === false) continue;
      preFiltered.push(b);
      continue;
    }
    let raw = (b.text || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    if (preset?.rules.headingStyle === 'digest') {
      raw = raw.replace(/^(?:\d+\/\d+\s*|🧵\s*)/, '').trim();
    }
    if (!raw) continue;
    if (CLUTTER_PATTERNS.some((re) => re.test(raw))) continue;

    // Convert markdown-prefixed lines into proper block types cleanly
    if (b.type === 'p') {
      if (/^#{1}\s+(.+)/.test(raw)) {
        preFiltered.push({ type: 'h1', text: raw.replace(/^#\s+/, '').trim() });
        continue;
      }
      if (/^#{2}\s+(.+)/.test(raw)) {
        preFiltered.push({ type: 'h2', text: raw.replace(/^##\s+/, '').trim() });
        continue;
      }
      if (/^#{3,4}\s+(.+)/.test(raw)) {
        preFiltered.push({ type: 'h3', text: raw.replace(/^#{3,4}\s+/, '').trim() });
        continue;
      }
      if (/^(?:[-*•–—]\s+)(.+)/.test(raw) && raw.length < 360) {
        preFiltered.push({ type: 'li', text: raw.replace(/^[-*•–—]\s+/, '').trim() });
        continue;
      }
      if (/^>\s+(.+)/.test(raw)) {
        preFiltered.push({ type: 'blockquote', text: raw.replace(/^>\s+/, '').trim() });
        continue;
      }
    }
    preFiltered.push({ ...b, text: raw });
  }

  // Collapse adjacent duplicate HRs and trim leading/trailing HRs
  const enhanced = enhanceStructuredBlocks(preFiltered, articleTitle);
  const finalBlocks: ContentBlock[] = [];
  for (const b of enhanced) {
    if (b.type === 'hr') {
      if (finalBlocks.length === 0 || finalBlocks[finalBlocks.length - 1].type === 'hr') continue;
    }
    finalBlocks.push(b);
  }
  while (finalBlocks.length > 0 && finalBlocks[finalBlocks.length - 1].type === 'hr') {
    finalBlocks.pop();
  }
  return finalBlocks.length > 0 ? finalBlocks : blocks;
}

interface RawFxTweetPayload {
  id?: string;
  text?: string;
  replying_to?: string | null;
  replying_to_status?: string | null;
  author?: { name?: string; screen_name?: string };
  media?: {
    photos?: Array<{ url?: string }>;
    videos?: Array<{ url?: string; thumbnail_url?: string; type?: string }>;
    all?: Array<{ type?: string; url?: string; thumbnail_url?: string }>;
  };
  quote?: { text?: string; author?: { name?: string; screen_name?: string } };
  article?: {
    title?: string;
    preview_text?: string;
    cover_media?: { media_info?: { original_img_url?: string } };
    media_entities?: Array<{
      media_id?: string;
      media_info?: { original_img_url?: string; url?: string };
    }>;
    content?: {
      blocks?: Array<{
        type?: string;
        text?: string;
        inlineStyleRanges?: Array<{ offset: number; length: number; style: string }>;
        entityRanges?: Array<{ key: number | string; offset: number; length: number }>;
      }>;
      entityMap?: Record<
        string,
        {
          type?: string;
          data?: {
            mediaItems?: Array<{ mediaId?: string; url?: string }>;
            url?: string;
            caption?: string;
            markdown?: string;
          };
        }
      >;
    };
  };
  raw_text?: { facets?: Array<{ replacement?: string; original?: string }> };
}

function parseRawFxTweet(tw: RawFxTweetPayload, fallbackHandle: string): ExtractedXPost {
  const imageSet = new Set<string>();
  const videoMap = new Map<string, { url: string; poster?: string; caption?: string }>();
  for (const p of tw.media?.photos || []) {
    if (p.url) imageSet.add(p.url);
  }
  for (const v of tw.media?.videos || []) {
    if (v.url && !videoMap.has(v.url)) {
      videoMap.set(v.url, {
        url: v.url,
        poster: v.thumbnail_url,
        caption: v.type === 'gif' ? 'Embedded GIF' : 'X Video',
      });
    }
  }
  for (const m of tw.media?.all || []) {
    if (m.type === 'photo' && m.url) imageSet.add(m.url);
    if ((m.type === 'video' || m.type === 'gif') && m.url && !videoMap.has(m.url)) {
      videoMap.set(m.url, {
        url: m.url,
        poster: m.thumbnail_url,
        caption: m.type === 'gif' ? 'Embedded GIF' : 'X Video',
      });
    }
  }
  const images = Array.from(imageSet);
  const videos = Array.from(videoMap.values());

  let externalUrl: string | undefined;
  for (const f of tw.raw_text?.facets || []) {
    const cand = f.replacement || f.original || '';
    if (/^https?:\/\//i.test(cand) && !/(?:x\.com|twitter\.com|t\.co|pic\.twitter)/i.test(cand)) {
      externalUrl = cand;
      break;
    }
  }
  if (!externalUrl && tw.text) {
    const urlMatches = tw.text.match(/https?:\/\/[^\s)]+/g) || [];
    externalUrl = urlMatches.find((u) => !/(?:x\.com|twitter\.com|t\.co)/i.test(u));
  }

  // Preserve native Draft.js headings, bold/italic styles, AND in-place atomic diagrams/tables!
  let articleBlocks: ContentBlock[] | undefined;
  let articleBody = '';
  if (tw.article?.content?.blocks && Array.isArray(tw.article.content.blocks)) {
    const mediaById = new Map<string, string>();
    for (const me of tw.article.media_entities || []) {
      const u = me.media_info?.original_img_url || me.media_info?.url;
      if (me.media_id && u) mediaById.set(String(me.media_id), u);
    }
    const rawEntityMap = tw.article.content.entityMap || {};
    const getEntity = (k: number | string) => {
      if (Array.isArray(rawEntityMap)) {
        const found = (rawEntityMap as Array<{ key?: string; value?: unknown }>).find(
          (e) => String(e?.key) === String(k)
        );
        return (found?.value || found) as
          | {
              type?: string;
              data?: {
                mediaItems?: Array<{ mediaId?: string; url?: string }>;
                url?: string;
                caption?: string;
                markdown?: string;
              };
            }
          | undefined;
      }
      return rawEntityMap[String(k)];
    };

    const mapped: ContentBlock[] = [];
    for (const b of tw.article.content.blocks) {
      const t = (b.type || 'unstyled').toLowerCase();

      if (t === 'atomic') {
        for (const er of b.entityRanges || []) {
          const ent = getEntity(er.key);
          if (!ent?.data) continue;
          if (ent.data.markdown) {
            mapped.push(...markdownToBlocks(ent.data.markdown).blocks);
            continue;
          }
          const items = ent.data.mediaItems || [];
          let pushed = false;
          for (const mi of items) {
            const imgU = mi.url || (mi.mediaId ? mediaById.get(String(mi.mediaId)) : undefined);
            if (imgU) {
              mapped.push({ type: 'img', src: imgU, alt: ent.data.caption || 'Diagram', caption: ent.data.caption });
              pushed = true;
            }
          }
          if (!pushed && ent.data.url && /\.(png|jpe?g|webp|gif)/i.test(ent.data.url)) {
            mapped.push({ type: 'img', src: ent.data.url, alt: ent.data.caption || 'Diagram', caption: ent.data.caption });
          }
        }
        continue;
      }

      const rawText = b.text || '';
      const trimmed = rawText.replace(/\s+/g, ' ').trim();
      if (!trimmed) continue;

      const ranges = b.inlineStyleRanges || [];
      const isFullBold =
        t === 'unstyled' &&
        trimmed.length >= 4 &&
        trimmed.length <= 84 &&
        !/[.!?,;]$/.test(trimmed) &&
        ranges.some((r) => r.style === 'BOLD' && r.offset <= 1 && r.length >= rawText.trim().length - 2);

      if (t === 'header-one') {
        mapped.push({ type: 'h1', text: trimmed });
      } else if (t === 'header-two' || isFullBold) {
        mapped.push({ type: 'h2', text: trimmed });
      } else if (t === 'header-three' || t === 'header-four') {
        mapped.push({ type: 'h3', text: trimmed });
      } else if (t === 'blockquote') {
        mapped.push({ type: 'blockquote', text: trimmed });
      } else if (t === 'unordered-list-item' || t === 'ordered-list-item') {
        mapped.push({ type: 'li', text: trimmed });
      } else {
        let styled = rawText;
        const sortedRanges = [...ranges]
          .filter((r) => r.length > 0 && (r.style === 'BOLD' || r.style === 'ITALIC' || r.style === 'CODE'))
          .sort((a, b2) => b2.offset - a.offset);
        const appliedIntervals: Array<[number, number]> = [];
        for (const r of sortedRanges) {
          const start = Math.max(0, r.offset);
          const end = Math.min(styled.length, r.offset + r.length);
          if (end <= start) continue;
          if (appliedIntervals.some(([s, e]) => start < e && end > s)) continue;
          const seg = styled.slice(start, end);
          if (!seg.trim()) continue;
          const wrap = r.style === 'BOLD' ? '**' : r.style === 'ITALIC' ? '*' : '`';
          styled = styled.slice(0, start) + wrap + seg.trim() + wrap + styled.slice(end);
          appliedIntervals.push([start, end]);
        }
        mapped.push({ type: 'p', text: styled.replace(/\s+/g, ' ').trim() });
      }
    }
    if (mapped.length > 0) {
      articleBlocks = enhanceStructuredBlocks(mapped, tw.article.title || '');
      articleBody = mapped.map((b) => b.text || '').filter(Boolean).join('\n\n');
    }
  } else if (tw.article?.preview_text) {
    articleBody = tw.article.preview_text;
  }

  const articleCover = tw.article?.cover_media?.media_info?.original_img_url || undefined;

  return {
    id: tw.id ? String(tw.id) : undefined,
    authorName: tw.author?.name || `@${fallbackHandle}`,
    handle: tw.author?.screen_name || fallbackHandle,
    text: (tw.text || '').trim(),
    articleTitle: tw.article?.title?.trim(),
    articleCover,
    articleBlocks,
    articleBody: articleBody.trim() || undefined,
    externalUrl,
    images,
    videos,
    quoteText: tw.quote?.text?.trim(),
    quoteAuthor: tw.quote?.author ? `${tw.quote.author.name || ''} (@${tw.quote.author.screen_name || ''})` : undefined,
    replyingToStatus: tw.replying_to_status ? String(tw.replying_to_status) : undefined,
    replyingToHandle: tw.replying_to ? String(tw.replying_to) : undefined,
  };
}

async function fetchSingleFxTweetV1(handle: string, statusId: string): Promise<ExtractedXPost | null> {
  try {
    const res = await fetch(`https://api.fxtwitter.com/${encodeURIComponent(handle)}/status/${encodeURIComponent(statusId)}`);
    if (!res.ok) return null;
    const data = (await res.json()) as { tweet?: RawFxTweetPayload };
    if (!data.tweet) return null;
    return parseRawFxTweet(data.tweet, handle);
  } catch {
    return null;
  }
}

async function fetchFxThreadV2(statusId: string, fallbackHandle: string): Promise<ExtractedXPost[] | null> {
  const endpoints = [
    `https://api.fxtwitter.com/2/thread/${encodeURIComponent(statusId)}`,
    `https://api.fxtwitter.com/2/conversation/${encodeURIComponent(statusId)}`,
  ];

  for (const endpoint of endpoints) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(endpoint);
        if (!res.ok) {
          if (res.status >= 500 && attempt === 0) continue;
          break;
        }
        const data = (await res.json()) as {
          code?: number;
          status?: RawFxTweetPayload;
          thread?: RawFxTweetPayload[];
        };
        const rawList: RawFxTweetPayload[] = [];
        if (Array.isArray(data.thread) && data.thread.length > 0) {
          rawList.push(...data.thread);
        }
        if (data.status && !rawList.some((x) => x.id && x.id === data.status?.id)) {
          rawList.push(data.status);
        }
        if (rawList.length === 0) break;

        // Identify target author and keep strictly same-author thread posts in chronological order
        const targetRaw = rawList.find((x) => String(x.id || '') === String(statusId)) || rawList[0];
        const targetHandle = (targetRaw.author?.screen_name || fallbackHandle || '').toLowerCase();

        const seenIds = new Set<string>();
        const filtered: ExtractedXPost[] = [];
        for (const item of rawList) {
          const itemId = item.id ? String(item.id) : '';
          if (itemId && seenIds.has(itemId)) continue;
          const itemHandle = (item.author?.screen_name || '').toLowerCase();
          if (targetHandle && itemHandle && itemHandle !== targetHandle) continue;
          if (itemId) seenIds.add(itemId);
          filtered.push(parseRawFxTweet(item, fallbackHandle));
        }
        if (filtered.length > 0) return filtered;
      } catch {
        break;
      }
    }
  }
  return null;
}

async function fetchXThreadOrPost(handle: string, statusId: string): Promise<ExtractedXPost[]> {
  // Fetch v2 thread unroll and v1 rich status (which carries full Draft.js X Article content) in parallel!
  const [v2Thread, v1Post] = await Promise.all([
    fetchFxThreadV2(statusId, handle),
    fetchSingleFxTweetV1(handle, statusId),
  ]);

  let posts: ExtractedXPost[] = [];

  if (v2Thread && v2Thread.length > 0) {
    posts = v2Thread.map((p) => {
      if (v1Post && p.id && v1Post.id === p.id) {
        return {
          ...p,
          articleTitle: v1Post.articleTitle || p.articleTitle,
          articleCover: v1Post.articleCover || p.articleCover,
          articleBlocks: v1Post.articleBlocks || p.articleBlocks,
          articleBody: v1Post.articleBody || p.articleBody,
          images: Array.from(new Set([...p.images, ...v1Post.images])),
          videos: (p.videos && p.videos.length > 0 ? p.videos : v1Post.videos),
        };
      }
      return p;
    });
  } else if (v1Post) {
    posts = [v1Post];
  }

  // Fallback upward chain walker: if v2 returned only 1 post (or was down) and it self-replies, walk up to 15 parent posts!
  if (posts.length === 1 && posts[0].replyingToStatus) {
    const chain: ExtractedXPost[] = [posts[0]];
    const authorLc = (posts[0].handle || handle).toLowerCase();
    const visited = new Set<string>([posts[0].id || statusId]);
    let cur = posts[0];

    for (let hop = 0; hop < 15; hop++) {
      if (!cur.replyingToStatus || visited.has(cur.replyingToStatus)) break;
      if (cur.replyingToHandle && cur.replyingToHandle.toLowerCase() !== authorLc) break;
      visited.add(cur.replyingToStatus);
      const parent = await fetchSingleFxTweetV1(cur.handle || handle, cur.replyingToStatus);
      if (!parent || parent.handle.toLowerCase() !== authorLc) break;
      chain.unshift(parent);
      cur = parent;
    }
    posts = chain;
  }

  // Hydrate any other thread post that has an X Article preview without full Draft.js blocks
  for (let i = 0; i < posts.length; i++) {
    const p = posts[i];
    if (p.id && p.articleTitle && !p.articleBlocks) {
      const fullV1 = await fetchSingleFxTweetV1(p.handle || handle, p.id);
      if (fullV1?.articleBlocks && fullV1.articleBlocks.length > 0) {
        posts[i] = {
          ...p,
          articleBlocks: fullV1.articleBlocks,
          articleBody: fullV1.articleBody || p.articleBody,
          articleCover: fullV1.articleCover || p.articleCover,
        };
      }
    }
  }

  if (posts.length > 0) return posts;

  // Final fallback: vxtwitter single post
  const vxRes = await fetch(`https://api.vxtwitter.com/${encodeURIComponent(handle)}/status/${encodeURIComponent(statusId)}`);
  if (!vxRes.ok) {
    throw new Error('Could not fetch X post (it may be protected or deleted). Use Paste Text if needed.');
  }
  const vx = (await vxRes.json()) as {
    text?: string;
    user_name?: string;
    user_screen_name?: string;
    mediaURLs?: string[];
    qrt?: { text?: string; user_name?: string; user_screen_name?: string };
  };
  const urls = (vx.text || '').match(/https?:\/\/[^\s)]+/g) || [];
  const externalUrl = urls.find((u) => !/(?:x\.com|twitter\.com|t\.co)/i.test(u));
  return [
    {
      id: statusId,
      authorName: vx.user_name || `@${handle}`,
      handle: vx.user_screen_name || handle,
      text: (vx.text || '').trim(),
      externalUrl,
      images: (vx.mediaURLs || []).filter((u) => /\.(jpg|jpeg|png|webp)/i.test(u)),
      quoteText: vx.qrt?.text?.trim(),
      quoteAuthor: vx.qrt ? `${vx.qrt.user_name || ''} (@${vx.qrt.user_screen_name || ''})` : undefined,
    },
  ];
}

function cleanTweetBodyText(raw: string): string {
  return raw
    .replace(/\s*https?:\/\/t\.co\/[A-Za-z0-9]+\s*$/g, '')
    .replace(/https?:\/\/t\.co\/[A-Za-z0-9]+/g, '')
    .trim();
}


export interface ExtractedHtmlArticle {
  title: string;
  byline?: string;
  blocks: ContentBlock[];
  leadImage?: string;
  rawLength: number;
  wordCount: number;
  paywallSuspected: boolean;
}

function resolveMaybeRelativeUrl(raw: string | null | undefined, baseUrl: string): string | undefined {
  const s = (raw || '').trim();
  if (!s || s.startsWith('data:') || s.startsWith('javascript:')) return undefined;
  try {
    return new URL(s, baseUrl).href;
  } catch {
    return /^https?:\/\//i.test(s) ? s : undefined;
  }
}

function extractTextWithInlineFormatting(el: Element): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent || '');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const child = node as Element;
    const tag = child.tagName.toLowerCase();
    if (tag === 'br') {
      parts.push(' ');
      return;
    }
    if (tag === 'strong' || tag === 'b') {
      const inner = (child.textContent || '').trim();
      if (inner) parts.push(`**${inner}**`);
      return;
    }
    if (tag === 'em' || tag === 'i') {
      const inner = (child.textContent || '').trim();
      if (inner) parts.push(`*${inner}*`);
      return;
    }
    if (tag === 'code') {
      const inner = (child.textContent || '').trim();
      if (inner) parts.push(`\`${inner}\``);
      return;
    }
    child.childNodes.forEach(walk);
  };
  el.childNodes.forEach(walk);
  return parts.join('').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

export function extractArticleFromHtml(
  html: string,
  sourceUrl: string,
  fallbackTitle = ''
): ExtractedHtmlArticle {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  try {
    const baseEl = doc.createElement('base');
    baseEl.setAttribute('href', sourceUrl);
    doc.head?.prepend(baseEl);
  } catch {
    // Ignore
  }

  const ogImg =
    resolveMaybeRelativeUrl(
      doc.querySelector('meta[property="og:image"]')?.getAttribute('content') ||
        doc.querySelector('meta[name="twitter:image"]')?.getAttribute('content'),
      sourceUrl
    ) || undefined;

  doc.querySelectorAll('img').forEach((img) => {
    const ds =
      img.getAttribute('data-src') ||
      img.getAttribute('data-original') ||
      img.getAttribute('data-lazy-src') ||
      img.getAttribute('data-url');
    const curSrc = img.getAttribute('src') || '';
    if (ds && (!curSrc || curSrc.startsWith('data:') || curSrc.includes('blank') || curSrc.includes('spacer'))) {
      const resolved = resolveMaybeRelativeUrl(ds, sourceUrl);
      if (resolved) img.setAttribute('src', resolved);
    } else if (curSrc && !curSrc.startsWith('data:')) {
      const resolved = resolveMaybeRelativeUrl(curSrc, sourceUrl);
      if (resolved) img.setAttribute('src', resolved);
    } else {
      const srcset = img.getAttribute('srcset') || img.getAttribute('data-srcset') || '';
      const firstCand = srcset.split(',')[0]?.trim().split(/\s+/)[0];
      const resolved = resolveMaybeRelativeUrl(firstCand, sourceUrl);
      if (resolved) img.setAttribute('src', resolved);
    }
  });

  const rescuedVideos = new Map<string, ContentBlock>();
  let vSeq = 0;

  doc.querySelectorAll('iframe').forEach((ifr) => {
    const rawSrc = ifr.getAttribute('src') || ifr.getAttribute('data-src') || '';
    const absSrc = resolveMaybeRelativeUrl(rawSrc, sourceUrl);
    if (!absSrc) return;
    const norm = normalizeEmbedVideoUrl(absSrc);
    if (!norm) return;
    const token = `__SANCHAYA_VIDEO_${vSeq++}__`;
    rescuedVideos.set(token, {
      type: 'video',
      videoUrl: norm.videoUrl,
      embedUrl: norm.embedUrl,
      posterUrl: norm.posterUrl,
      caption: ifr.getAttribute('title')?.trim() || norm.caption,
    });
    const marker = doc.createElement('p');
    marker.textContent = token;
    ifr.replaceWith(marker);
  });

  doc.querySelectorAll('video').forEach((vid) => {
    const directSrc =
      vid.getAttribute('src') ||
      vid.querySelector('source[type*="mp4"]')?.getAttribute('src') ||
      vid.querySelector('source')?.getAttribute('src') ||
      '';
    const absSrc = resolveMaybeRelativeUrl(directSrc, sourceUrl);
    if (!absSrc) return;
    const posterAbs = resolveMaybeRelativeUrl(vid.getAttribute('poster'), sourceUrl);
    const token = `__SANCHAYA_VIDEO_${vSeq++}__`;
    rescuedVideos.set(token, {
      type: 'video',
      videoUrl: absSrc,
      posterUrl: posterAbs,
      caption: vid.getAttribute('title')?.trim() || 'Embedded Video',
    });
    const marker = doc.createElement('p');
    marker.textContent = token;
    vid.replaceWith(marker);
  });

  const rescuedCodes = new Map<string, ContentBlock>();
  let cSeq = 0;
  doc.querySelectorAll('pre').forEach((pre) => {
    const codeEl = pre.querySelector('code');
    const rawCode = (codeEl ? codeEl.textContent : pre.textContent) || '';
    const trimmed = rawCode.replace(/^\n+/, '').replace(/\n+$/, '');
    if (!trimmed.trim()) return;
    const cls = `${pre.className || ''} ${codeEl?.className || ''}`;
    const langM = cls.match(/(?:language-|lang-)([a-zA-Z0-9_+#.-]+)/i);
    const token = `__SANCHAYA_CODE_${cSeq++}__`;
    rescuedCodes.set(token, {
      type: 'code',
      text: trimmed,
      language: langM?.[1],
    });
    const marker = doc.createElement('p');
    marker.textContent = token;
    pre.replaceWith(marker);
  });

  let parsedArticle: ReturnType<Readability['parse']> = null;
  try {
    const reader = new Readability(doc, { keepClasses: false });
    parsedArticle = reader.parse();
  } catch {
    parsedArticle = null;
  }

  const hostFallback = (() => {
    try {
      return new URL(sourceUrl).hostname.replace(/^www\./, '');
    } catch {
      return 'Web Article';
    }
  })();

  const title = (parsedArticle?.title || doc.title || fallbackTitle || hostFallback).trim();
  const contentHtml = parsedArticle?.content || doc.body?.innerHTML || '';
  const contentDoc = parser.parseFromString(`<div>${contentHtml}</div>`, 'text/html');
  const root = contentDoc.body.firstElementChild || contentDoc.body;

  const blocks: ContentBlock[] = [];
  let leadImage: string | undefined;
  const usedVideos = new Set<string>();

  const walkNode = (el: Element) => {
    const tag = el.tagName.toLowerCase();

    if (tag === 'hr') {
      blocks.push({ type: 'hr' });
      return;
    }

    if (tag === 'img') {
      const src = resolveMaybeRelativeUrl(el.getAttribute('src'), sourceUrl);
      if (src && !/(?:1x1|pixel|spacer|favicon|emoji|avatar)/i.test(src)) {
        if (!leadImage) leadImage = src;
        const alt = (el.getAttribute('alt') || 'Diagram').trim();
        blocks.push({ type: 'img', src, alt, caption: alt.length > 10 && !/^image$/i.test(alt) ? alt : undefined });
      }
      return;
    }

    if (tag === 'figure') {
      const img = el.querySelector('img');
      const cap = (el.querySelector('figcaption')?.textContent || '').replace(/\s+/g, ' ').trim();
      if (img) {
        const src = resolveMaybeRelativeUrl(img.getAttribute('src'), sourceUrl);
        if (src && !/(?:1x1|pixel|spacer|favicon|emoji|avatar)/i.test(src)) {
          if (!leadImage) leadImage = src;
          blocks.push({ type: 'img', src, alt: img.getAttribute('alt') || cap || 'Diagram', caption: cap || undefined });
        }
        return;
      }
    }

    if (tag === 'table') {
      const rowsEls = Array.from(el.querySelectorAll('tr'));
      const parsedRows = rowsEls
        .map((tr) =>
          Array.from(tr.querySelectorAll('th, td')).map((c) => (c.textContent || '').replace(/\s+/g, ' ').trim())
        )
        .filter((r) => r.length > 0 && r.some(Boolean));
      if (parsedRows.length >= 2) {
        const headers = parsedRows[0];
        const bodyRows = parsedRows.slice(1);
        blocks.push({ type: 'table', headers, rows: bodyRows });
      }
      return;
    }

    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t) {
        blocks.push({ type: tag === 'h1' ? 'h1' : tag === 'h2' ? 'h2' : 'h3', text: t });
      }
      return;
    }

    if (tag === 'blockquote') {
      const t = extractTextWithInlineFormatting(el);
      if (t) blocks.push({ type: 'blockquote', text: t });
      return;
    }

    if (tag === 'li') {
      const t = extractTextWithInlineFormatting(el);
      if (t) blocks.push({ type: 'li', text: t });
      return;
    }

    if (tag === 'p') {
      const nestedImgs = Array.from(el.querySelectorAll('img'));
      const rawTxt = (el.textContent || '').trim();
      if (rescuedVideos.has(rawTxt)) {
        usedVideos.add(rawTxt);
        blocks.push(rescuedVideos.get(rawTxt)!);
        return;
      }
      if (rescuedCodes.has(rawTxt)) {
        blocks.push(rescuedCodes.get(rawTxt)!);
        return;
      }

      const formatted = extractTextWithInlineFormatting(el);
      if (formatted) {
        const normVid = normalizeEmbedVideoUrl(formatted);
        if (normVid) {
          blocks.push({
            type: 'video',
            videoUrl: normVid.videoUrl,
            embedUrl: normVid.embedUrl,
            posterUrl: normVid.posterUrl,
            caption: normVid.caption,
          });
        } else {
          blocks.push({ type: 'p', text: formatted });
        }
      }
      for (const img of nestedImgs) {
        const src = resolveMaybeRelativeUrl(img.getAttribute('src'), sourceUrl);
        if (src && !/(?:1x1|pixel|spacer|favicon|emoji|avatar)/i.test(src)) {
          if (!leadImage) leadImage = src;
          blocks.push({ type: 'img', src, alt: img.getAttribute('alt') || 'Diagram' });
        }
      }
      return;
    }

    Array.from(el.children).forEach(walkNode);
  };

  if (root) {
    Array.from(root.children).forEach(walkNode);
  }

  const missedVideos = Array.from(rescuedVideos.entries())
    .filter(([k]) => !usedVideos.has(k))
    .map(([, v]) => v)
    .slice(0, 3);
  if (missedVideos.length > 0 && blocks.length > 0) {
    blocks.splice(Math.min(2, blocks.length), 0, ...missedVideos);
  }

  const enhanced = enhanceStructuredBlocks(blocks, title);
  const textCombined = enhanced
    .filter((b) => b.type !== 'img' && b.type !== 'video' && b.type !== 'hr' && b.text)
    .map((b) => b.text!)
    .join(' ');
  const wordCount = textCombined.split(/\s+/).filter(Boolean).length;
  const rawLength = new TextEncoder().encode(textCombined).byteLength;

  const paywallPhrase =
    /(?:subscribe to continue|already a subscriber|create a free account to continue|sign in to read the full|members-only story|unlock this article|continue reading with a subscription|register to continue reading)/i.test(
      textCombined
    );
  const paywallSuspected = detectLoginWall(textCombined) || paywallPhrase || wordCount < 110;

  return {
    title,
    byline: parsedArticle?.byline?.trim() || undefined,
    blocks: enhanced,
    leadImage: leadImage || ogImg,
    rawLength,
    wordCount,
    paywallSuspected,
  };
}

async function fetchDirectReadabilityArticle(
  cleanUrl: string
): Promise<ExtractedHtmlArticle | null> {
  try {
    const res = await nativeFetchText(cleanUrl, {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'User-Agent':
        'Mozilla/5.0 (Linux; Android 15; Pixel Fold) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    });
    if (!res.ok || !res.text || res.text.length < 400) return null;
    if (!/<(?:html|body|article|main|p)\b/i.test(res.text)) return null;
    const extracted = extractArticleFromHtml(res.text, cleanUrl);
    if (extracted.blocks.length === 0) return null;
    return extracted;
  } catch {
    return null;
  }
}

async function fetchJinaArticle(
  cleanUrl: string,
  jinaApiKey?: string
): Promise<{ title: string; blocks: ContentBlock[]; leadImage?: string; rawLength: number }> {
  const headers: Record<string, string> = { Accept: 'text/plain' };
  if (jinaApiKey?.trim()) headers.Authorization = `Bearer ${jinaApiKey.trim()}`;

  const res = await fetch(`https://r.jina.ai/${cleanUrl}`, { headers });
  if (!res.ok) {
    throw new Error(`Could not clip article (HTTP ${res.status}). For paywalled sites, use Safari Reader Shortcut or Paste Text.`);
  }
  const rawMd = await res.text();
  if (detectLoginWall(rawMd)) {
    throw new Error('This site returned a login or anti-bot wall instead of the article. Use Paste Text or Safari Reader Shortcut.');
  }

  let title = new URL(cleanUrl).hostname.replace(/^www\./, '');
  let bodyMd = rawMd;
  const titleMatch = rawMd.match(/^Title:\s*(.+)$/m);
  if (titleMatch) title = titleMatch[1].trim();
  const mdIdx = rawMd.indexOf('Markdown Content:');
  if (mdIdx !== -1) bodyMd = rawMd.slice(mdIdx + 'Markdown Content:'.length).trim();

  const { blocks, leadImage } = markdownToBlocks(bodyMd);
  const enhanced = enhanceStructuredBlocks(blocks, title);
  const rawSafe = enhanced.length > 0 ? enhanced : [{ type: 'p' as const, text: bodyMd.slice(0, 4000) }];
  const { blocks: safeBlocks } = await cacheClippedImagesOffline(rawSafe, 8);
  return { title, blocks: safeBlocks, leadImage, rawLength: new TextEncoder().encode(bodyMd).byteLength };
}

export async function clipWebOrYouTubeUrl(
  rawUrl: string,
  options: { tags: string[]; shelfId: string; jinaApiKey?: string }
): Promise<ParsedImportResult> {
  const url = rawUrl.trim();
  const cleanUrl = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  const id = `mat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  const normalizedTags = options.tags.map((t) => t.trim()).filter(Boolean);
  const finalTags = normalizedTags;

  // 1. Dedicated X (Twitter) Thread & Article Straight Clipper (Zero Login Wall)
  const xInfo = parseXStatusUrl(cleanUrl);
  if (xInfo) {
    const threadPosts = await fetchXThreadOrPost(xInfo.handle, xInfo.statusId);
    const leadPost = threadPosts[0];
    const isMultiThread = threadPosts.length > 1;

    // Single-tweet external YouTube or web article share -> keep auto-follow behavior
    if (!isMultiThread) {
      if (leadPost.externalUrl && extractYouTubeVideoId(leadPost.externalUrl)) {
        const ytRes = await clipWebOrYouTubeUrl(leadPost.externalUrl, options);
        const intro: ContentBlock = {
          type: 'blockquote',
          text: `Shared by ${leadPost.authorName} (@${leadPost.handle}) on X: ${cleanTweetBodyText(leadPost.text)}`,
        };
        ytRes.item.blocks = [intro, ...(ytRes.item.blocks || [])];
        ytRes.item.paragraphs = blocksToParagraphs(ytRes.item.blocks);
        return ytRes;
      }

      if (leadPost.externalUrl && !leadPost.articleBody) {
        try {
          const linked = await fetchJinaArticle(leadPost.externalUrl, options.jinaApiKey);
          const host = new URL(leadPost.externalUrl).hostname.replace(/^www\./, '');
          const combinedBlocks: ContentBlock[] = [
            {
              type: 'blockquote',
              text: `Shared by ${leadPost.authorName} (@${leadPost.handle}) on X: ${leadPost.text.replace(/https?:\/\/\S+/g, '').trim() || leadPost.externalUrl}`,
            },
            { type: 'hr' },
            ...linked.blocks,
          ];
          const coverUrl = linked.leadImage || leadPost.images[0];
          const item: SanchayaItem = {
            id,
            title: linked.title,
            description: makeShortDescription(linked.blocks, `Article from ${host}, shared by @${leadPost.handle}`),
            author: `${host} · via @${leadPost.handle}`,
            kind: 'document',
            materialType: 'WEB',
            tags: finalTags,
            shelfId: options.shelfId === 'all' ? 'study' : options.shelfId,
            storage: 'local',
            sizeLabel: formatBytes(linked.rawLength),
            progress: 0,
            lastPage: 1,
            bookmarked: false,
            lastOpenedAt: now,
      contentUpdatedAt: now,
      updatedAt: now,
            language: 'en',
            coverSeed: Math.floor(Math.random() * 900) + 100,
            coverDataUrl: coverUrl,
            nativeCoverDataUrl: coverUrl,
            activeCoverMode: coverUrl ? 'native' : 'procedural',
            coverSource: coverUrl ? 'native' : 'procedural',
            notes: [],
            sourceUrl: leadPost.externalUrl,
            paragraphs: blocksToParagraphs(combinedBlocks),
            blocks: combinedBlocks,
            highlights: [],
            sketches: [],
          };
          return { item };
        } catch {
          // If external site is paywalled, keep the X post itself cleanly
        }
      }
    }

    const articlePost = threadPosts.find((p) => p.articleTitle);
    const firstNonEmptyLine =
      articlePost?.articleTitle ||
      cleanTweetBodyText(leadPost.text).split(/\n/).map((l) => l.trim()).find(Boolean) ||
      `Thread by @${leadPost.handle}`;
    const cleanLead = firstNonEmptyLine.replace(/https?:\/\/\S+/g, '').replace(/^(?:\d+[./)]\s*|🧵\s*)/, '').trim() || firstNonEmptyLine;
    const title = cleanLead.length > 86 ? `${cleanLead.slice(0, 83).trim()}…` : cleanLead;

    // Combine ALL posts in the thread sequentially with every image, table, quote & attached X Article
    const rawBlocks: ContentBlock[] = [];
    const seenImgSrcs = new Set<string>();
    const externalRefs: string[] = [];

    threadPosts.forEach((post, pIdx) => {
      if (pIdx > 0 && rawBlocks.length > 0) {
        rawBlocks.push({ type: 'hr' });
      }

      if (post.articleBlocks && post.articleBlocks.length > 0) {
        if (post.articleTitle && pIdx > 0) {
          rawBlocks.push({ type: 'h2', text: post.articleTitle });
        }
        rawBlocks.push(...post.articleBlocks);
      } else if (post.articleBody) {
        if (post.articleTitle && pIdx > 0) {
          rawBlocks.push({ type: 'h2', text: post.articleTitle });
        }
        rawBlocks.push(...markdownToBlocks(post.articleBody).blocks);
      } else {
        const cleaned = cleanTweetBodyText(post.text);
        if (cleaned) {
          rawBlocks.push(...markdownToBlocks(cleaned).blocks);
        }
      }

      for (const imgUrl of post.images) {
        if (!seenImgSrcs.has(imgUrl)) {
          seenImgSrcs.add(imgUrl);
          rawBlocks.push({
            type: 'img',
            src: imgUrl,
            alt: isMultiThread ? `Thread diagram (${pIdx + 1}/${threadPosts.length})` : `Image by @${post.handle}`,
          });
        }
      }

      for (const vid of post.videos || []) {
        if (vid.url && !seenImgSrcs.has(vid.url)) {
          seenImgSrcs.add(vid.url);
          rawBlocks.push({
            type: 'video',
            videoUrl: vid.url,
            posterUrl: vid.poster,
            caption: isMultiThread
              ? `${vid.caption || 'X Video'} (${pIdx + 1}/${threadPosts.length})`
              : `${vid.caption || 'X Video'} · @${post.handle}`,
          });
        }
      }

      if (post.quoteText) {
        rawBlocks.push({
          type: 'blockquote',
          text: `${post.quoteAuthor ? `${post.quoteAuthor}: ` : ''}${cleanTweetBodyText(post.quoteText)}`,
        });
      }

      if (isMultiThread && post.externalUrl && !externalRefs.includes(post.externalUrl)) {
        externalRefs.push(post.externalUrl);
      }
    });

    if (isMultiThread && externalRefs.length > 0) {
      rawBlocks.push({ type: 'hr' });
      rawBlocks.push({ type: 'h3', text: 'Referenced Links in Thread' });
      externalRefs.forEach((u) => rawBlocks.push({ type: 'li', text: u }));
    }

    const structured = enhanceStructuredBlocks(rawBlocks, title);
    const rawSafe =
      structured.length > 0 ? structured : [{ type: 'p' as const, text: cleanTweetBodyText(leadPost.text) || 'X post saved to Sanchaya.' }];
    const { blocks: safeBlocks } = await cacheClippedImagesOffline(rawSafe, isMultiThread ? 20 : 10);

    const coverCandidate =
      articlePost?.articleCover ||
      threadPosts.map((p) => p.articleCover || p.images[0] || p.videos?.[0]?.poster).find(Boolean);

    const item: SanchayaItem = {
      id,
      title,
      description: makeShortDescription(
        safeBlocks,
        isMultiThread
          ? `${threadPosts.length}-part X thread by ${leadPost.authorName} (@${leadPost.handle})`
          : `X post by ${leadPost.authorName} (@${leadPost.handle})`
      ),
      author: isMultiThread
        ? `${leadPost.authorName} (@${leadPost.handle}) · ${threadPosts.length}-part X Thread`
        : `${leadPost.authorName} (@${leadPost.handle}) · X`,
      kind: 'document',
      materialType: 'X',
      tags: finalTags,
      shelfId: options.shelfId === 'all' ? 'study' : options.shelfId,
      storage: 'local',
      sizeLabel: formatBytes(new TextEncoder().encode(blocksToParagraphs(safeBlocks).join('\n')).byteLength),
      progress: 0,
      lastPage: 1,
      bookmarked: false,
      lastOpenedAt: now,
      contentUpdatedAt: now,
      updatedAt: now,
      language: 'en',
      coverSeed: Math.floor(Math.random() * 900) + 100,
      coverDataUrl: coverCandidate,
      nativeCoverDataUrl: coverCandidate,
      activeCoverMode: coverCandidate ? 'native' : 'procedural',
      coverSource: coverCandidate ? 'native' : 'procedural',
      notes: [],
      sourceUrl: cleanUrl,
      paragraphs: blocksToParagraphs(safeBlocks),
      blocks: safeBlocks,
      highlights: [],
      sketches: [],
    };
    return { item };
  }

  // 2. YouTube Video Material
  const ytId = extractYouTubeVideoId(cleanUrl);
  if (ytId) {
    let title = `YouTube Study (${ytId})`;
    let author = 'YouTube Video';
    const thumbUrl = `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
    try {
      const oRes = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(cleanUrl)}&format=json`);
      if (oRes.ok) {
        const meta = (await oRes.json()) as { title?: string; author_name?: string };
        if (meta.title) title = meta.title;
        if (meta.author_name) author = `${meta.author_name} · YouTube`;
      }
    } catch {
      // Keep defaults
    }

    const blocks: ContentBlock[] = [
      {
        type: 'p',
        text: 'YouTube video study material. Stream online above, write notes or paste transcript below, or attach a local .MP4 for offline flight playback.',
      },
    ];

    const item: SanchayaItem = {
      id,
      title,
      description: `YouTube video by ${author.replace(' · YouTube', '')}`,
      author,
      kind: 'video',
      materialType: 'YT',
      tags: finalTags,
      shelfId: options.shelfId === 'all' ? 'study' : options.shelfId,
      storage: 'local',
      sizeLabel: 'Linked',
      progress: 0,
      bookmarked: false,
      lastOpenedAt: now,
      contentUpdatedAt: now,
      updatedAt: now,
      language: 'en',
      coverSeed: Math.floor(Math.random() * 900) + 100,
      coverDataUrl: thumbUrl,
      nativeCoverDataUrl: thumbUrl,
      activeCoverMode: 'native',
      coverSource: 'native',
      notes: [],
      sourceUrl: cleanUrl,
      videoUrl: cleanUrl,
      paragraphs: blocksToParagraphs(blocks),
      blocks,
      highlights: [],
      sketches: [],
    };
    return { item };
  }

  // 3. Two-Pass Ad-Free Web Article Clipper (Direct Media-Rescuing Readability on APK + Jina fallback)
  const host = new URL(cleanUrl).hostname.replace(/^www\./, '');
  let directRes: ExtractedHtmlArticle | null = null;
  if (isNativePlatform()) {
    directRes = await fetchDirectReadabilityArticle(cleanUrl);
  }

  let finalTitle = host;
  let finalAuthor = `Web Clip · ${host}`;
  let finalBlocks: ContentBlock[] = [];
  let finalLeadImage: string | undefined;
  let finalRawLen = 0;

  if (directRes && directRes.wordCount >= 110 && !directRes.paywallSuspected) {
    finalTitle = directRes.title;
    finalAuthor = directRes.byline ? `${directRes.byline} · ${host}` : `Web Clip · ${host}`;
    finalLeadImage = directRes.leadImage;
    finalRawLen = directRes.rawLength;
    const cached = await cacheClippedImagesOffline(directRes.blocks, 14);
    finalBlocks = cached.blocks;
  } else {
    try {
      const jina = await fetchJinaArticle(cleanUrl, options.jinaApiKey);
      finalTitle = jina.title;
      finalBlocks = jina.blocks;
      finalLeadImage = jina.leadImage || directRes?.leadImage;
      finalRawLen = jina.rawLength;

      if (directRes) {
        const directVids = directRes.blocks.filter((b) => b.type === 'video');
        const existingVidUrls = new Set(finalBlocks.filter((b) => b.type === 'video').map((b) => b.videoUrl || b.embedUrl || ''));
        const toAdd = directVids.filter((v) => !existingVidUrls.has(v.videoUrl || v.embedUrl || ''));
        if (toAdd.length > 0) {
          finalBlocks.splice(Math.min(2, finalBlocks.length), 0, ...toAdd);
        }
      }
      const cached = await cacheClippedImagesOffline(finalBlocks, 14);
      finalBlocks = cached.blocks;
    } catch (jinaErr) {
      if (directRes && directRes.blocks.length > 0) {
        finalTitle = directRes.title;
        finalAuthor = directRes.byline ? `${directRes.byline} · ${host}` : `Web Clip · ${host}`;
        finalLeadImage = directRes.leadImage;
        finalRawLen = directRes.rawLength;
        const cached = await cacheClippedImagesOffline(directRes.blocks, 14);
        finalBlocks = cached.blocks;
      } else {
        throw jinaErr;
      }
    }
  }

  const item: SanchayaItem = {
    id,
    title: finalTitle,
    description: makeShortDescription(finalBlocks, `Ad-free web article clipped from ${host}`),
    author: finalAuthor,
    kind: 'document',
    materialType: 'WEB',
    tags: finalTags,
    shelfId: options.shelfId === 'all' ? 'study' : options.shelfId,
    storage: 'local',
    sizeLabel: formatBytes(finalRawLen),
    progress: 0,
    lastPage: 1,
    bookmarked: false,
    lastOpenedAt: now,
      contentUpdatedAt: now,
      updatedAt: now,
    language: 'en',
    coverSeed: Math.floor(Math.random() * 900) + 100,
    coverDataUrl: finalLeadImage,
    nativeCoverDataUrl: finalLeadImage,
    activeCoverMode: finalLeadImage ? 'native' : 'procedural',
    coverSource: finalLeadImage ? 'native' : 'procedural',
    notes: [],
    sourceUrl: cleanUrl,
    paragraphs: blocksToParagraphs(finalBlocks),
    blocks: finalBlocks,
    highlights: [],
    sketches: [],
  };
  return { item };
}

export async function createBookmarkFromUrl(
  rawUrl: string,
  options: { tags: string[]; note?: string; jinaApiKey?: string }
): Promise<BookmarkItem> {
  const url = rawUrl.trim();
  const cleanUrl = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  const id = `bm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const now = new Date().toISOString();
  const tags = options.tags.map((t) => t.trim()).filter(Boolean);
  const finalTags = tags.length > 0 ? tags : ['Saved Links'];

  const xInfo = parseXStatusUrl(cleanUrl);
  if (xInfo) {
    try {
      const posts = await fetchXThreadOrPost(xInfo.handle, xInfo.statusId);
      const post = posts[0];
      const isThread = posts.length > 1;
      const articlePost = posts.find((p) => p.articleTitle);
      const lead = (articlePost?.articleTitle || post.articleTitle || cleanTweetBodyText(post.text) || `Post by @${post.handle}`)
        .replace(/https?:\/\/\S+/g, '')
        .trim();
      const coverUrl = articlePost?.articleCover || post.articleCover || posts.map((p) => p.images[0]).find(Boolean);
      return {
        id,
        url: cleanUrl,
        title: lead.length > 84 ? `${lead.slice(0, 81).trim()}…` : lead,
        description: isThread
          ? `${posts.length}-part X thread by ${post.authorName} (@${post.handle})`
          : post.externalUrl
          ? `X post by @${post.handle} linking to ${new URL(post.externalUrl).hostname.replace(/^www\./, '')}`
          : `X post by ${post.authorName} (@${post.handle})`,
        sourceLabel: isThread ? `@${post.handle} · ${posts.length}-part X Thread` : `@${post.handle} · X`,
        materialType: 'X',
        tags: finalTags,
        coverDataUrl: coverUrl,
        coverSeed: Math.floor(Math.random() * 900) + 100,
        note: options.note?.trim() || undefined,
        createdAt: now,
      };
    } catch {
      return {
        id,
        url: cleanUrl,
        title: `Post by @${xInfo.handle}`,
        description: 'Saved X link — tap Download to clip into Reading Room',
        sourceLabel: `@${xInfo.handle} · X`,
        materialType: 'X',
        tags: finalTags,
        coverSeed: Math.floor(Math.random() * 900) + 100,
        note: options.note?.trim() || undefined,
        createdAt: now,
      };
    }
  }

  const ytId = extractYouTubeVideoId(cleanUrl);
  if (ytId) {
    let title = `YouTube Video (${ytId})`;
    let sourceLabel = 'YouTube';
    try {
      const oRes = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(cleanUrl)}&format=json`);
      if (oRes.ok) {
        const meta = (await oRes.json()) as { title?: string; author_name?: string };
        if (meta.title) title = meta.title;
        if (meta.author_name) sourceLabel = `${meta.author_name} · YouTube`;
      }
    } catch {
      // Keep default
    }
    return {
      id,
      url: cleanUrl,
      title,
      description: `Bookmarked video from ${sourceLabel}`,
      sourceLabel,
      materialType: 'YT',
      tags: finalTags,
      coverDataUrl: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
      coverSeed: Math.floor(Math.random() * 900) + 100,
      note: options.note?.trim() || undefined,
      createdAt: now,
    };
  }

  const host = new URL(cleanUrl).hostname.replace(/^www\./, '');
  let title = host;
  let description = `Bookmarked web article from ${host}`;
  let coverDataUrl: string | undefined;

  try {
    const res = await fetch(`https://r.jina.ai/${cleanUrl}`, {
      headers: options.jinaApiKey?.trim() ? { Authorization: `Bearer ${options.jinaApiKey.trim()}` } : undefined,
    });
    if (res.ok) {
      const raw = await res.text();
      if (!detectLoginWall(raw)) {
        const tm = raw.match(/^Title:\s*(.+)$/m);
        if (tm) title = tm[1].trim();
        const mdIdx = raw.indexOf('Markdown Content:');
        const bodySnippet = (mdIdx !== -1 ? raw.slice(mdIdx + 17) : raw).slice(0, 1200);
        const { blocks, leadImage } = markdownToBlocks(bodySnippet);
        description = makeShortDescription(blocks, description);
        coverDataUrl = leadImage;
      }
    }
  } catch {
    // Keep fast URL-only bookmark
  }

  return {
    id,
    url: cleanUrl,
    title,
    description,
    sourceLabel: host,
    materialType: 'WEB',
    tags: finalTags,
    coverDataUrl,
    coverSeed: Math.floor(Math.random() * 900) + 100,
    note: options.note?.trim() || undefined,
    createdAt: now,
  };
}

export async function importLocalFile(
  file: File,
  options: { tags: string[]; shelfId: string }
): Promise<ParsedImportResult> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  const id = `mat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  const normalizedTags = options.tags.map((t) => t.trim()).filter(Boolean);
  const finalTags = normalizedTags;

  let title = cleanTitleFromFilename(file.name);
  let author = 'Local Import';
  let description = 'Imported document saved locally in Sanchaya';
  let kind: MediaKind = 'document';
  let materialType: MaterialType = 'TXT';
  let blocks: ContentBlock[] = [];
  let coverDataUrl: string | undefined;
  let totalPages: number | undefined;
  let packageFiles: PackageEntry[] | undefined;
  let storeBlob = false;

  if (ext === 'pdf') {
    const res = await parsePdfFile(file);
    title = res.title;
    author = res.author;
    description = res.description;
    totalPages = res.totalPages;
    blocks = res.blocks;
    coverDataUrl = res.coverDataUrl;
    materialType = 'PDF';
    storeBlob = true;
  } else if (ext === 'epub') {
    const res = await parseEpubFile(file);
    title = res.title;
    author = res.author;
    description = res.description;
    blocks = res.blocks;
    coverDataUrl = res.coverDataUrl;
    materialType = 'EPUB';
    storeBlob = true;
  } else if (ext === 'docx') {
    const res = await parseDocxFile(file);
    title = res.title;
    author = res.author;
    description = res.description;
    blocks = res.blocks;
    materialType = 'DOCX';
    storeBlob = true;
  } else if (ext === 'html' || ext === 'htm') {
    const res = await parseHtmlFile(file);
    title = res.title;
    author = res.author;
    description = res.description;
    blocks = res.blocks;
    materialType = 'WEB';
  } else if (ext === 'zip') {
    const res = await parseZipPackage(file);
    title = res.title;
    author = res.author;
    description = res.description;
    blocks = res.blocks;
    packageFiles = res.packageFiles;
    kind = 'package';
    materialType = 'ZIP';
    storeBlob = true;
  } else if (['mp4', 'webm', 'mov', 'm4v'].includes(ext) || file.type.startsWith('video/')) {
    kind = 'video';
    materialType = 'VIDEO';
    author = `Local Video · ${formatBytes(file.size)}`;
    description = `Offline video stored on device (${formatBytes(file.size)})`;
    blocks = [{ type: 'p', text: 'Offline local video stored inside your Sanchaya vault.' }];
    storeBlob = true;
  } else if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext) || file.type.startsWith('image/')) {
    kind = 'image';
    materialType = 'IMAGE';
    author = `Image Plate · ${formatBytes(file.size)}`;
    description = `Imported visual plate (${formatBytes(file.size)}) ready for sketch annotations`;
    coverDataUrl = await compressImageDataUrl(await blobToDataUrl(file), 900);
    blocks = [{ type: 'p', text: `Imported image: ${file.name} (${formatBytes(file.size)}).` }];
    storeBlob = true;
  } else if (ext === 'md' || ext === 'markdown') {
    const raw = await file.text();
    const parsed = markdownToBlocks(raw);
    blocks = parsed.blocks;
    coverDataUrl = parsed.leadImage;
    materialType = 'MD';
    author = 'Markdown Document';
    description = makeShortDescription(blocks, 'Markdown reading material');
  } else {
    const raw = await file.text();
    const parsed = markdownToBlocks(raw);
    blocks = parsed.blocks.length > 0 ? parsed.blocks : [{ type: 'p', text: 'Empty text file imported into Sanchaya.' }];
    materialType = 'TXT';
    author = ext ? `${ext.toUpperCase()} Document` : 'Text Document';
    description = makeShortDescription(blocks, 'Plain text reading material');
  }

  const item: SanchayaItem = {
    id,
    title,
    description,
    author,
    kind,
    materialType,
    tags: finalTags,
    shelfId: options.shelfId === 'all' ? 'study' : options.shelfId,
    storage: 'local',
    sizeLabel: formatBytes(file.size),
    progress: 0,
    lastPage: 1,
    totalPages,
    bookmarked: false,
    lastOpenedAt: now,
      contentUpdatedAt: now,
      updatedAt: now,
    language: 'en',
    coverSeed: Math.floor(Math.random() * 900) + 100,
    coverDataUrl,
    nativeCoverDataUrl: coverDataUrl,
    activeCoverMode: coverDataUrl ? 'native' : 'procedural',
    coverSource: coverDataUrl ? 'native' : 'procedural',
    notes: [],
    sourceFileName: file.name,
    mimeType: file.type || undefined,
    hasLocalBlob: storeBlob,
    paragraphs: blocksToParagraphs(blocks),
    blocks,
    highlights: [],
    sketches: [],
    packageFiles,
  };

  return { item, rawBlob: storeBlob ? file : undefined };
}



/**
 * Caches remote article diagrams/images into compact offline data URLs (blk.cachedSrc).
 * On Android APK (CapacitorHttp), CORS is bypassed so 100% of article images cache offline!
 */
export async function cacheClippedImagesOffline(
  blocks: ContentBlock[],
  maxImages = 10
): Promise<{ blocks: ContentBlock[]; cachedCount: number }> {
  let cachedCount = 0;
  let attempts = 0;
  const out: ContentBlock[] = [];

  for (const blk of blocks) {
    if (blk.type === 'img' && blk.src && !blk.cachedSrc && /^https?:\/\//i.test(blk.src) && attempts < maxImages) {
      attempts++;
      const dataUrl = await fetchImageAsOfflineDataUrl(blk.src, 900);
      if (dataUrl) {
        cachedCount++;
        out.push({ ...blk, cachedSrc: dataUrl });
        continue;
      }
    }
    if (blk.type === 'video' && blk.posterUrl && !blk.cachedPosterUrl && /^https?:\/\//i.test(blk.posterUrl) && attempts < maxImages + 4) {
      attempts++;
      const posterData = await fetchImageAsOfflineDataUrl(blk.posterUrl, 720);
      if (posterData) {
        cachedCount++;
        out.push({ ...blk, cachedPosterUrl: posterData });
        continue;
      }
    }
    out.push(blk);
  }
  return { blocks: out, cachedCount };
}

export interface ReaderPreviewResult {
  parsed: ParsedImportResult;
  sourceEngine: 'direct-readability' | 'jina' | 'x-thread' | 'youtube' | 'captured-webview';
  paywallSuspected: boolean;
  warning?: string;
  wordCount: number;
  imageCount: number;
  videoCount: number;
  codeCount: number;
}

export async function parseCapturedHtmlToImportResult(
  captured: { url: string; title?: string; html: string },
  options: { tags: string[]; shelfId: string }
): Promise<ReaderPreviewResult> {
  const cleanUrl = captured.url.trim();
  const host = (() => {
    try { return new URL(cleanUrl).hostname.replace(/^www\./, ''); } catch { return 'Web Page'; }
  })();
  const extracted = extractArticleFromHtml(captured.html, cleanUrl, captured.title || host);
  const { blocks: cachedBlocks } = await cacheClippedImagesOffline(extracted.blocks, 16);
  const id = `mat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  const finalTags = options.tags.map((t) => t.trim()).filter(Boolean);

  const item: SanchayaItem = {
    id,
    title: extracted.title || captured.title || host,
    description: makeShortDescription(cachedBlocks, `Captured in Sanchaya Reader Mode from ${host}`),
    author: extracted.byline ? `${extracted.byline} · ${host}` : `Web Clip · ${host}`,
    kind: 'document',
    materialType: 'WEB',
    tags: finalTags,
    shelfId: options.shelfId === 'all' ? 'study' : options.shelfId,
    storage: 'local',
    sizeLabel: formatBytes(extracted.rawLength),
    progress: 0,
    lastPage: 1,
    bookmarked: false,
    lastOpenedAt: now,
      contentUpdatedAt: now,
      updatedAt: now,
    language: 'en',
    coverSeed: Math.floor(Math.random() * 900) + 100,
    coverDataUrl: extracted.leadImage,
    nativeCoverDataUrl: extracted.leadImage,
    activeCoverMode: extracted.leadImage ? 'native' : 'procedural',
    coverSource: extracted.leadImage ? 'native' : 'procedural',
    notes: [],
    sourceUrl: cleanUrl,
    paragraphs: blocksToParagraphs(cachedBlocks),
    blocks: cachedBlocks,
    highlights: [],
    sketches: [],
  };

  return {
    parsed: { item },
    sourceEngine: 'captured-webview',
    paywallSuspected: extracted.paywallSuspected,
    warning: extracted.paywallSuspected
      ? 'This captured page still looks short or paywalled — make sure you are signed in before tapping Capture.'
      : undefined,
    wordCount: extracted.wordCount,
    imageCount: cachedBlocks.filter((b) => b.type === 'img').length,
    videoCount: cachedBlocks.filter((b) => b.type === 'video').length,
    codeCount: cachedBlocks.filter((b) => b.type === 'code').length,
  };
}

export async function previewUrlForReaderMode(
  rawUrl: string,
  options: { tags: string[]; shelfId: string; jinaApiKey?: string }
): Promise<ReaderPreviewResult> {
  const cleanUrl = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `https://${rawUrl.trim()}`;
  const isX = Boolean(parseXStatusUrl(cleanUrl));
  const isYt = Boolean(extractYouTubeVideoId(cleanUrl));

  const parsed = await clipWebOrYouTubeUrl(cleanUrl, options);
  const blks = parsed.item.blocks || [];
  const textBody = blks
    .filter((b) => b.type !== 'img' && b.type !== 'video' && b.type !== 'hr' && b.text)
    .map((b) => b.text!)
    .join(' ');
  const wordCount = textBody.split(/\s+/).filter(Boolean).length;
  const paywallPhrase =
    /(?:subscribe to continue|already a subscriber|create a free account to continue|sign in to read the full|members-only story|unlock this article|continue reading with a subscription|register to continue reading)/i.test(
      textBody
    );
  const paywallSuspected = !isX && !isYt && (detectLoginWall(textBody) || paywallPhrase || wordCount < 110);

  return {
    parsed,
    sourceEngine: isX ? 'x-thread' : isYt ? 'youtube' : isNativePlatform() ? 'direct-readability' : 'jina',
    paywallSuspected,
    warning: paywallSuspected
      ? 'Soft paywall or truncated text detected. Inspect the preview below, or tap "Open & Capture Page" to sign in and capture the full rendered article.'
      : undefined,
    wordCount,
    imageCount: blks.filter((b) => b.type === 'img').length,
    videoCount: blks.filter((b) => b.type === 'video').length,
    codeCount: blks.filter((b) => b.type === 'code').length,
  };
}

export async function reclipArticleBlocks(
  sourceUrl: string,
  jinaApiKey?: string
): Promise<{ title?: string; description?: string; blocks: ContentBlock[] }> {
  const res = await clipWebOrYouTubeUrl(sourceUrl, { tags: [], shelfId: 'all', jinaApiKey });
  return {
    title: res.item.title,
    description: res.item.description,
    blocks: res.item.blocks || res.item.paragraphs.map((text) => ({ type: 'p', text })),
  };
}


/**
 * Converts a local image File to a crisp OCR-ready JPEG data URL (max 1600px) in memory.
 * Never persisted to IndexedDB when user chooses OCR-to-text (raw image discarded after extraction).
 */
export async function fileToOcrDataUrl(file: File, maxDim = 1600): Promise<string> {
  const raw = await blobToDataUrl(file);
  return await compressImageDataUrl(raw, maxDim);
}

/**
 * Renders pages of a scanned / ePaper PDF to temporary in-memory JPEG data URLs for OCR.
 * Frees each canvas immediately after capture so iPad 5th Gen stays well under its 2GB RAM ceiling.
 */
export async function renderPdfPagesToOcrDataUrls(
  pdfBlob: Blob,
  opts?: { maxPages?: number; onProgress?: (msg: string) => void; signal?: AbortSignal }
): Promise<{ dataUrls: string[]; totalPages: number; processedPages: number }> {
  const data = new Uint8Array(await pdfBlob.arrayBuffer());
  const doc = await pdfjsLib.getDocument({ data }).promise;
  const totalPages = doc.numPages;
  const limit = Math.min(totalPages, opts?.maxPages ?? 12);
  const dataUrls: string[] = [];

  try {
    for (let p = 1; p <= limit; p++) {
      if (opts?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      opts?.onProgress?.(`Rendering scanned PDF page ${p} of ${limit} for OCR…`);
      const page = await doc.getPage(p);
      const vp0 = page.getViewport({ scale: 1 });
      const scale = Math.min(2.0, 1400 / Math.max(vp0.width, 1));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport }).promise;
        dataUrls.push(canvas.toDataURL('image/jpeg', 0.86));
      }
      canvas.width = 0;
      canvas.height = 0;
    }
  } finally {
    doc.destroy();
  }

  return { dataUrls, totalPages, processedPages: dataUrls.length };
}

import JSZip from 'jszip';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type {
  BookmarkItem,
  ContentBlock,
  MaterialType,
  MediaKind,
  PackageEntry,
  SanchayaItem,
} from '../types/sanchaya';
import { compressImageDataUrl } from './coverGenerator';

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

function blocksToParagraphs(blocks: ContentBlock[]): string[] {
  return blocks
    .filter((b) => b.type !== 'img' && b.type !== 'hr' && b.text && b.text.trim().length > 0)
    .map((b) => b.text!.trim());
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

export function markdownToBlocks(markdown: string): { blocks: ContentBlock[]; leadImage?: string } {
  const lines = markdown.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const blocks: ContentBlock[] = [];
  let leadImage: string | undefined;
  let paragraphBuf: string[] = [];

  const flushParagraph = () => {
    if (paragraphBuf.length > 0) {
      const joined = paragraphBuf.join(' ').replace(/\s+/g, ' ').trim();
      if (joined) blocks.push({ type: 'p', text: joined });
      paragraphBuf = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushParagraph();
      continue;
    }

    const imgMatch = line.match(/^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/);
    if (imgMatch) {
      flushParagraph();
      if (!leadImage) leadImage = imgMatch[2];
      blocks.push({ type: 'img', alt: imgMatch[1] || 'Illustration', src: imgMatch[2] });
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
      blocks.push({ type: 'h1', text: h1[1].replace(/[*_`]/g, '').trim() });
      continue;
    }
    const h2 = line.match(/^##\s+(.+)/);
    if (h2) {
      flushParagraph();
      blocks.push({ type: 'h2', text: h2[1].replace(/[*_`]/g, '').trim() });
      continue;
    }
    const h3 = line.match(/^#{3,6}\s+(.+)/);
    if (h3) {
      flushParagraph();
      blocks.push({ type: 'h3', text: h3[1].replace(/[*_`]/g, '').trim() });
      continue;
    }

    const quote = line.match(/^>\s*(.+)/);
    if (quote) {
      flushParagraph();
      blocks.push({ type: 'blockquote', text: quote[1].replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim() });
      continue;
    }

    const li = line.match(/^(?:[-*+]|\d+\.)\s+(.+)/);
    if (li) {
      flushParagraph();
      blocks.push({ type: 'li', text: li[1].replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim() });
      continue;
    }

    const cleanText = line
      .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[*_`~]/g, '')
      .trim();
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
    const pNodes = doc.getElementsByTagNameNS('*', 'p');
    for (let i = 0; i < pNodes.length; i++) {
      const pNode = pNodes[i];
      const pStyle = pNode.getElementsByTagNameNS('*', 'pStyle')[0]?.getAttribute('w:val') || '';
      const hasNumPr = pNode.getElementsByTagNameNS('*', 'numPr').length > 0;
      const textRuns = pNode.getElementsByTagNameNS('*', 't');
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
  doc.querySelectorAll('h1, h2, h3, h4, p, blockquote, li').forEach((el) => {
    const tag = el.tagName.toLowerCase();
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
  authorName: string;
  handle: string;
  text: string;
  articleTitle?: string;
  articleCover?: string;
  articleBlocks?: ContentBlock[];
  articleBody?: string;
  externalUrl?: string;
  images: string[];
  quoteText?: string;
  quoteAuthor?: string;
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
    if (blk.type === 'img' || blk.type === 'hr') {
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

async function fetchXPostMetadata(handle: string, statusId: string): Promise<ExtractedXPost> {
  try {
    const res = await fetch(`https://api.fxtwitter.com/${encodeURIComponent(handle)}/status/${encodeURIComponent(statusId)}`);
    if (res.ok) {
      const data = (await res.json()) as {
        tweet?: {
          text?: string;
          author?: { name?: string; screen_name?: string };
          media?: { photos?: Array<{ url?: string }> };
          quote?: { text?: string; author?: { name?: string; screen_name?: string } };
          article?: {
            title?: string;
            preview_text?: string;
            cover_media?: { media_info?: { original_img_url?: string } };
            content?: {
              blocks?: Array<{
                type?: string;
                text?: string;
              }>;
            };
          };
          raw_text?: { facets?: Array<{ replacement?: string; original?: string }> };
        };
      };
      const tw = data.tweet;
      if (tw) {
        const images = (tw.media?.photos || []).map((p) => p.url || '').filter(Boolean);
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

        // Preserve native Draft.js block types (header-one, header-two, header-three, blockquote, lists)
        let articleBlocks: ContentBlock[] | undefined;
        let articleBody = '';
        if (tw.article?.content?.blocks && Array.isArray(tw.article.content.blocks)) {
          const mapped: ContentBlock[] = [];
          for (const b of tw.article.content.blocks) {
            const txt = (b.text || '').replace(/\s+/g, ' ').trim();
            if (!txt) continue;
            const t = (b.type || 'unstyled').toLowerCase();
            if (t === 'header-one') mapped.push({ type: 'h1', text: txt });
            else if (t === 'header-two') mapped.push({ type: 'h2', text: txt });
            else if (t === 'header-three' || t === 'header-four') mapped.push({ type: 'h3', text: txt });
            else if (t === 'blockquote') mapped.push({ type: 'blockquote', text: txt });
            else if (t === 'unordered-list-item' || t === 'ordered-list-item') mapped.push({ type: 'li', text: txt });
            else if (t !== 'atomic') mapped.push({ type: 'p', text: txt });
          }
          if (mapped.length > 0) {
            articleBlocks = enhanceStructuredBlocks(mapped, tw.article.title || '');
            articleBody = mapped.map((b) => b.text || '').join('\n\n');
          }
        } else if (tw.article?.preview_text) {
          articleBody = tw.article.preview_text;
        }

        const articleCover = tw.article?.cover_media?.media_info?.original_img_url || undefined;

        return {
          authorName: tw.author?.name || `@${handle}`,
          handle: tw.author?.screen_name || handle,
          text: (tw.text || '').trim(),
          articleTitle: tw.article?.title?.trim(),
          articleCover,
          articleBlocks,
          articleBody: articleBody.trim() || undefined,
          externalUrl,
          images,
          quoteText: tw.quote?.text?.trim(),
          quoteAuthor: tw.quote?.author ? `${tw.quote.author.name || ''} (@${tw.quote.author.screen_name || ''})` : undefined,
        };
      }
    }
  } catch {
    // Fallback to vxtwitter
  }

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
  return {
    authorName: vx.user_name || `@${handle}`,
    handle: vx.user_screen_name || handle,
    text: (vx.text || '').trim(),
    externalUrl,
    images: (vx.mediaURLs || []).filter((u) => /\.(jpg|jpeg|png|webp)/i.test(u)),
    quoteText: vx.qrt?.text?.trim(),
    quoteAuthor: vx.qrt ? `${vx.qrt.user_name || ''} (@${vx.qrt.user_screen_name || ''})` : undefined,
  };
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
  const safeBlocks = enhanced.length > 0 ? enhanced : [{ type: 'p' as const, text: bodyMd.slice(0, 4000) }];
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

  // 1. Dedicated X (Twitter) Straight Clipper (Zero Login Wall)
  const xInfo = parseXStatusUrl(cleanUrl);
  if (xInfo) {
    const post = await fetchXPostMetadata(xInfo.handle, xInfo.statusId);

    if (post.externalUrl && extractYouTubeVideoId(post.externalUrl)) {
      const ytRes = await clipWebOrYouTubeUrl(post.externalUrl, options);
      const intro: ContentBlock = {
        type: 'blockquote',
        text: `Shared by ${post.authorName} (@${post.handle}) on X: ${post.text}`,
      };
      ytRes.item.blocks = [intro, ...(ytRes.item.blocks || [])];
      ytRes.item.paragraphs = blocksToParagraphs(ytRes.item.blocks);
      return ytRes;
    }

    if (post.externalUrl && !post.articleBody) {
      try {
        const linked = await fetchJinaArticle(post.externalUrl, options.jinaApiKey);
        const host = new URL(post.externalUrl).hostname.replace(/^www\./, '');
        const combinedBlocks: ContentBlock[] = [
          {
            type: 'blockquote',
            text: `Shared by ${post.authorName} (@${post.handle}) on X: ${post.text.replace(/https?:\/\/\S+/g, '').trim() || post.externalUrl}`,
          },
          { type: 'hr' },
          ...linked.blocks,
        ];
        const coverUrl = linked.leadImage || post.images[0];
        const item: SanchayaItem = {
          id,
          title: linked.title,
          description: makeShortDescription(linked.blocks, `Article from ${host}, shared by @${post.handle}`),
          author: `${host} · via @${post.handle}`,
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
          language: 'en',
          coverSeed: Math.floor(Math.random() * 900) + 100,
          coverDataUrl: coverUrl,
          nativeCoverDataUrl: coverUrl,
          activeCoverMode: coverUrl ? 'native' : 'procedural',
          coverSource: coverUrl ? 'native' : 'procedural',
          notes: [],
          sourceUrl: post.externalUrl,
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

    const cleanLead = (post.articleTitle || post.text.split(/\n/)[0] || `Post by @${post.handle}`).replace(/https?:\/\/\S+/g, '').trim();
    const title = cleanLead.length > 86 ? `${cleanLead.slice(0, 83).trim()}…` : cleanLead;

    const rawBlocks: ContentBlock[] = [];
    if (post.articleBlocks && post.articleBlocks.length > 0) {
      rawBlocks.push(...post.articleBlocks);
    } else if (post.articleBody) {
      rawBlocks.push(...markdownToBlocks(post.articleBody).blocks);
    } else if (post.text) {
      rawBlocks.push(...markdownToBlocks(post.text).blocks);
    }
    post.images.forEach((imgUrl) => rawBlocks.push({ type: 'img', src: imgUrl, alt: `Image by @${post.handle}` }));
    if (post.quoteText) {
      rawBlocks.push({
        type: 'blockquote',
        text: `${post.quoteAuthor ? `${post.quoteAuthor}: ` : ''}${post.quoteText}`,
      });
    }
    const structured = enhanceStructuredBlocks(rawBlocks, title);
    const safeBlocks = structured.length > 0 ? structured : [{ type: 'p' as const, text: post.text || 'X post saved to Sanchaya.' }];

    const item: SanchayaItem = {
      id,
      title,
      description: makeShortDescription(safeBlocks, `X post by ${post.authorName} (@${post.handle})`),
      author: `${post.authorName} (@${post.handle}) · X`,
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
      language: 'en',
      coverSeed: Math.floor(Math.random() * 900) + 100,
      coverDataUrl: post.articleCover || post.images[0],
      nativeCoverDataUrl: post.articleCover || post.images[0],
      activeCoverMode: (post.articleCover || post.images[0]) ? 'native' : 'procedural',
      coverSource: (post.articleCover || post.images[0]) ? 'native' : 'procedural',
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

  // 3. Ad-Free Web Article Clipper
  const clipped = await fetchJinaArticle(cleanUrl, options.jinaApiKey);
  const host = new URL(cleanUrl).hostname.replace(/^www\./, '');
  const item: SanchayaItem = {
    id,
    title: clipped.title,
    description: makeShortDescription(clipped.blocks, `Ad-free web article clipped from ${host}`),
    author: `Web Clip · ${host}`,
    kind: 'document',
    materialType: 'WEB',
    tags: finalTags,
    shelfId: options.shelfId === 'all' ? 'study' : options.shelfId,
    storage: 'local',
    sizeLabel: formatBytes(clipped.rawLength),
    progress: 0,
    lastPage: 1,
    bookmarked: false,
    lastOpenedAt: now,
    language: 'en',
    coverSeed: Math.floor(Math.random() * 900) + 100,
    coverDataUrl: clipped.leadImage,
    nativeCoverDataUrl: clipped.leadImage,
    activeCoverMode: clipped.leadImage ? 'native' : 'procedural',
    coverSource: clipped.leadImage ? 'native' : 'procedural',
    notes: [],
    sourceUrl: cleanUrl,
    paragraphs: blocksToParagraphs(clipped.blocks),
    blocks: clipped.blocks,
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
      const post = await fetchXPostMetadata(xInfo.handle, xInfo.statusId);
      const lead = (post.articleTitle || post.text || `Post by @${post.handle}`).replace(/https?:\/\/\S+/g, '').trim();
      return {
        id,
        url: cleanUrl,
        title: lead.length > 84 ? `${lead.slice(0, 81).trim()}…` : lead,
        description: post.externalUrl
          ? `X post by @${post.handle} linking to ${new URL(post.externalUrl).hostname.replace(/^www\./, '')}`
          : `X post by ${post.authorName} (@${post.handle})`,
        sourceLabel: `@${post.handle} · X`,
        materialType: 'X',
        tags: finalTags,
        coverDataUrl: post.images[0],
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

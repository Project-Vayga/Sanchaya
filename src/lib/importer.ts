import JSZip from 'jszip';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { ContentBlock, MaterialType, MediaKind, PackageEntry, SanchayaItem } from '../types/sanchaya';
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

    // Strip inline markdown links cleanly for calm prose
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

  // Group glyphs into visual horizontal lines by Y coordinate
  const sorted = [...items].sort((a, b) => {
    if (Math.abs(a.y - b.y) > 2.8) return b.y - a.y; // top to bottom in PDF coords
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
        // Smart gap heuristic: insert a space if horizontal distance exceeds 0.22 * fontSize
        // while keeping tracked-out single letters readable instead of jammed
        const needsSpace =
          gap > avgFont * 0.22 &&
          !text.endsWith(' ') &&
          !g.str.startsWith(' ');
        if (needsSpace) text += ' ';
      }
      text += g.str;
    }
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean) {
      lines.push({ y: glyphs[0].y, fontSize: avgFont, text: clean });
    }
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

  // Estimate body font size (median)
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
  totalPages: number;
  blocks: ContentBlock[];
  coverDataUrl?: string;
}> {
  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjsLib.getDocument({ data });
  const pdf = await loadingTask.promise;

  let title = cleanTitleFromFilename(file.name);
  let author = `PDF · ${pdf.numPages} page${pdf.numPages === 1 ? '' : 's'}`;

  try {
    const meta = await pdf.getMetadata();
    const info = meta.info as unknown as Record<string, unknown> | undefined;
    if (info && typeof info.Title === 'string' && info.Title.trim().length > 1) {
      title = info.Title.trim();
    }
    if (info && typeof info.Author === 'string' && info.Author.trim().length > 1) {
      author = `${info.Author.trim()} · ${pdf.numPages} pages`;
    }
  } catch {
    // Keep filename title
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
        // Fallback to editorial cover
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

    const pageBlocks = reconstructCleanPdfPageBlocks(glyphs);
    blocks.push(...pageBlocks);
  }

  if (blocks.length === 0) {
    blocks.push({
      type: 'p',
      text: 'This PDF renders directly in Original Visual Fidelity mode. Selectable text was not detected for reflow.',
    });
  }

  return { title, author, totalPages: pdf.numPages, blocks, coverDataUrl };
}

async function parseEpubFile(file: File): Promise<{
  title: string;
  author: string;
  blocks: ContentBlock[];
  coverDataUrl?: string;
}> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const parser = new DOMParser();

  let title = cleanTitleFromFilename(file.name);
  let author = 'EPUB Book';
  let coverDataUrl: string | undefined;
  const blocks: ContentBlock[] = [];

  const containerXml = await zip.file('META-INF/container.xml')?.async('string');
  let opfPath = '';
  if (containerXml) {
    const doc = parser.parseFromString(containerXml, 'application/xml');
    opfPath = doc.querySelector('rootfile')?.getAttribute('full-path') || '';
  }
  if (!opfPath) {
    opfPath = Object.keys(zip.files).find((k) => k.toLowerCase().endsWith('.opf')) || '';
  }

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

    opfDoc.querySelectorAll('meta').forEach((m) => {
      if (m.getAttribute('name') === 'cover' && m.getAttribute('content')) {
        metaCoverId = m.getAttribute('content') || '';
      }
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
    const fullCoverPath = resolveRelativePath(baseDir, decodeURIComponent(coverHref));
    const coverFile = zip.file(fullCoverPath);
    if (coverFile) {
      try {
        const blob = await coverFile.async('blob');
        coverDataUrl = await compressImageDataUrl(await blobToDataUrl(blob), 420);
      } catch {
        // Fallback to procedural cover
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
    const html = await chFile.async('string');
    const doc = parser.parseFromString(html, 'text/html');
    doc.querySelectorAll('script, style, nav').forEach((el) => el.remove());

    const nodes = doc.querySelectorAll('h1, h2, h3, h4, p, blockquote, li, img');
    for (let idx = 0; idx < nodes.length; idx++) {
      const node = nodes[idx];
      const tag = node.tagName.toLowerCase();
      if (tag === 'img') {
        const srcAttr = node.getAttribute('src');
        if (srcAttr) {
          const imgPath = resolveRelativePath(chDir, decodeURIComponent(srcAttr));
          const imgEntry = zip.file(imgPath);
          if (imgEntry) {
            try {
              const rawUrl = await blobToDataUrl(await imgEntry.async('blob'));
              const compressed = await compressImageDataUrl(rawUrl, 640);
              blocks.push({ type: 'img', src: compressed, alt: node.getAttribute('alt') || '' });
            } catch {
              // Skip broken image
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

  if (blocks.length === 0) {
    blocks.push({ type: 'p', text: 'EPUB imported into your local Sanchaya vault.' });
  }

  return { title, author, blocks, coverDataUrl };
}

async function parseDocxFile(file: File): Promise<{ title: string; author: string; blocks: ContentBlock[] }> {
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
      for (let j = 0; j < textRuns.length; j++) {
        line += textRuns[j].textContent || '';
      }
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

  return {
    title,
    author: 'Word Document (.docx)',
    blocks: blocks.length > 0 ? blocks : [{ type: 'p', text: 'Word document imported cleanly into Sanchaya.' }],
  };
}

async function parseHtmlFile(file: File): Promise<{ title: string; author: string; blocks: ContentBlock[] }> {
  const raw = await file.text();
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  const title = doc.querySelector('title')?.textContent?.trim() || cleanTitleFromFilename(file.name);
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

  return {
    title,
    author: 'Web Document (.html)',
    blocks: blocks.length > 0 ? blocks : [{ type: 'p', text: (doc.body?.textContent || '').trim() }],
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
      const txt = new TextDecoder().decode(u8);
      blocks.push(...markdownToBlocks(txt).blocks);
    }
  }

  if (blocks.length === 0) {
    blocks.push({
      type: 'p',
      text: `Imported ${file.name} (${formatBytes(file.size)}) with ${packageFiles.length} file(s). Open individual items inside this package to add review comments.`,
    });
  }

  return {
    title: file.name,
    author: `Review Package · ${packageFiles.length} file${packageFiles.length === 1 ? '' : 's'}`,
    blocks,
    packageFiles,
  };
}

export function extractYouTubeVideoId(url: string): string | null {
  const match = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})/);
  return match ? match[1] : null;
}

export async function clipWebOrYouTubeUrl(
  rawUrl: string,
  options: { tags: string[]; shelfId: string; jinaApiKey?: string }
): Promise<ParsedImportResult> {
  const url = rawUrl.trim();
  const id = `mat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  const normalizedTags = options.tags.map((t) => t.trim()).filter(Boolean);
  const finalTags = normalizedTags.length > 0 ? normalizedTags : ['Web Clips'];

  // 1. Detect YouTube URL cleanly
  const ytId = extractYouTubeVideoId(url);
  if (ytId) {
    let title = `YouTube Study (${ytId})`;
    let author = 'YouTube Video';
    const thumbUrl = `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
    try {
      const oRes = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`);
      if (oRes.ok) {
        const meta = (await oRes.json()) as { title?: string; author_name?: string };
        if (meta.title) title = meta.title;
        if (meta.author_name) author = `${meta.author_name} · YouTube`;
      }
    } catch {
      // Keep clean default title
    }

    const blocks: ContentBlock[] = [
      {
        type: 'p',
        text: 'Linked YouTube Material saved to your Sanchaya vault. Stream above when online, add timestamped study notes or paste a transcript below, or attach a local .MP4 file for 100% offline flight playback.',
      },
    ];

    const item: SanchayaItem = {
      id,
      title,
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
      coverSource: 'native',
      sourceUrl: url,
      videoUrl: url,
      paragraphs: blocksToParagraphs(blocks),
      blocks,
      highlights: [],
      sketches: [],
    };
    return { item };
  }

  // 2. Ad-free Web Article clipping via Jina Reader (zero Cloudflare / backend setup required)
  const cleanUrl = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  const headers: Record<string, string> = { Accept: 'text/plain' };
  if (options.jinaApiKey?.trim()) {
    headers.Authorization = `Bearer ${options.jinaApiKey.trim()}`;
  }

  const res = await fetch(`https://r.jina.ai/${cleanUrl}`, { headers });
  if (!res.ok) {
    throw new Error(`Could not clip article (${res.status}). For paywalled sites, use Safari Reader Shortcut or Paste Text.`);
  }

  const rawMd = await res.text();
  let title = new URL(cleanUrl).hostname.replace(/^www\./, '');
  let bodyMd = rawMd;

  const titleMatch = rawMd.match(/^Title:\s*(.+)$/m);
  if (titleMatch) title = titleMatch[1].trim();

  const mdContentIdx = rawMd.indexOf('Markdown Content:');
  if (mdContentIdx !== -1) {
    bodyMd = rawMd.slice(mdContentIdx + 'Markdown Content:'.length).trim();
  }

  const { blocks, leadImage } = markdownToBlocks(bodyMd);
  const safeBlocks = blocks.length > 0 ? blocks : [{ type: 'p' as const, text: bodyMd.slice(0, 4000) }];
  const host = new URL(cleanUrl).hostname.replace(/^www\./, '');

  const item: SanchayaItem = {
    id,
    title,
    author: `Web Clip · ${host}`,
    kind: 'document',
    materialType: 'WEB',
    tags: finalTags,
    shelfId: options.shelfId === 'all' ? 'study' : options.shelfId,
    storage: 'local',
    sizeLabel: formatBytes(new TextEncoder().encode(bodyMd).byteLength),
    progress: 0,
    bookmarked: false,
    lastOpenedAt: now,
    language: 'en',
    coverSeed: Math.floor(Math.random() * 900) + 100,
    coverDataUrl: leadImage,
    coverSource: leadImage ? 'native' : 'procedural',
    sourceUrl: cleanUrl,
    paragraphs: blocksToParagraphs(safeBlocks),
    blocks: safeBlocks,
    highlights: [],
    sketches: [],
  };

  return { item };
}

export async function importLocalFile(
  file: File,
  options: { tags: string[]; shelfId: string }
): Promise<ParsedImportResult> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  const id = `mat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  const normalizedTags = options.tags.map((t) => t.trim()).filter(Boolean);
  const finalTags = normalizedTags.length > 0 ? normalizedTags : ['Reading Room'];

  let title = cleanTitleFromFilename(file.name);
  let author = 'Local Import';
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
    totalPages = res.totalPages;
    blocks = res.blocks;
    coverDataUrl = res.coverDataUrl;
    materialType = 'PDF';
    storeBlob = true;
  } else if (ext === 'epub') {
    const res = await parseEpubFile(file);
    title = res.title;
    author = res.author;
    blocks = res.blocks;
    coverDataUrl = res.coverDataUrl;
    materialType = 'EPUB';
    storeBlob = true;
  } else if (ext === 'docx') {
    const res = await parseDocxFile(file);
    title = res.title;
    author = res.author;
    blocks = res.blocks;
    materialType = 'DOCX';
    storeBlob = true;
  } else if (ext === 'html' || ext === 'htm') {
    const res = await parseHtmlFile(file);
    title = res.title;
    author = res.author;
    blocks = res.blocks;
    materialType = 'WEB';
  } else if (ext === 'zip') {
    const res = await parseZipPackage(file);
    title = res.title;
    author = res.author;
    blocks = res.blocks;
    packageFiles = res.packageFiles;
    kind = 'package';
    materialType = 'ZIP';
    storeBlob = true;
  } else if (['mp4', 'webm', 'mov', 'm4v'].includes(ext) || file.type.startsWith('video/')) {
    kind = 'video';
    materialType = 'VIDEO';
    author = `Local Video · ${formatBytes(file.size)}`;
    blocks = [
      {
        type: 'p',
        text: 'Offline local video stored directly inside your device Sanchaya vault. Watch above offline and capture reflections via the hidden right-edge sidebar.',
      },
    ];
    storeBlob = true;
  } else if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext) || file.type.startsWith('image/')) {
    kind = 'image';
    materialType = 'IMAGE';
    author = `Image Plate · ${formatBytes(file.size)}`;
    coverDataUrl = await compressImageDataUrl(await blobToDataUrl(file), 900);
    blocks = [
      {
        type: 'p',
        text: `Imported image: ${file.name} (${formatBytes(file.size)}). Tap ✎ Sketch in the right-edge sidebar to annotate directly.`,
      },
    ];
    storeBlob = true;
  } else if (ext === 'md' || ext === 'markdown') {
    const raw = await file.text();
    const parsed = markdownToBlocks(raw);
    blocks = parsed.blocks;
    coverDataUrl = parsed.leadImage;
    materialType = 'MD';
    author = 'Markdown Document';
  } else {
    const raw = await file.text();
    const parsed = markdownToBlocks(raw);
    blocks = parsed.blocks.length > 0 ? parsed.blocks : [{ type: 'p', text: 'Empty text file imported into Sanchaya.' }];
    materialType = 'TXT';
    author = ext ? `${ext.toUpperCase()} Document` : 'Text Document';
  }

  const item: SanchayaItem = {
    id,
    title,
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
    coverSource: coverDataUrl ? 'native' : 'procedural',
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

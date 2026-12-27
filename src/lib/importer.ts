import JSZip from 'jszip';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { MediaKind, PackageEntry, SanchayaItem } from '../types/sanchaya';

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

function normalizeParagraphs(rawText: string): string[] {
  const cleaned = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!cleaned) return [];
  const blocks = cleaned
    .split(/\n{2,}/)
    .map((b) => b.replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((b) => b.length > 0);
  if (blocks.length > 0) return blocks;
  return cleaned
    .split(/\n/)
    .map((l) => l.trim())
    .filter(Boolean);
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

async function parsePdfFile(file: File): Promise<{
  title: string;
  author: string;
  paragraphs: string[];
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
  const paragraphs: string[] = [];
  const maxPages = Math.min(pdf.numPages, 250);

  for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
    const page = await pdf.getPage(pageNum);

    if (pageNum === 1 && typeof document !== 'undefined') {
      try {
        const vp0 = page.getViewport({ scale: 1 });
        const scale = Math.min(1.2, 340 / Math.max(vp0.width, 1));
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        const ctx = canvas.getContext('2d');
        if (ctx) {
          await page.render({ canvasContext: ctx, viewport }).promise;
          coverDataUrl = canvas.toDataURL('image/jpeg', 0.78);
        }
      } catch {
        // Fallback to editorial cover
      }
    }

    const content = await page.getTextContent();
    let currentLine = '';
    const pageLines: string[] = [];

    for (const item of content.items) {
      if ('str' in item) {
        const text = item.str;
        currentLine += text;
        if (item.hasEOL) {
          if (currentLine.trim()) pageLines.push(currentLine.trim());
          currentLine = '';
        } else if (text && !text.endsWith(' ')) {
          currentLine += ' ';
        }
      }
    }
    if (currentLine.trim()) pageLines.push(currentLine.trim());

    let buffer = '';
    for (const line of pageLines) {
      const trimmed = line.replace(/\s+/g, ' ').trim();
      if (!trimmed) continue;
      if (buffer && /[.!?:”"']$/.test(buffer) && trimmed.length > 30 && buffer.length > 180) {
        paragraphs.push(buffer);
        buffer = trimmed;
      } else {
        buffer = buffer ? `${buffer} ${trimmed}` : trimmed;
      }
    }
    if (buffer) paragraphs.push(buffer);
  }

  if (paragraphs.length === 0) {
    paragraphs.push(
      'This PDF appears to contain scanned page images without embedded selectable text. It is saved in your local vault and ready for review.'
    );
  }

  return { title, author, paragraphs, coverDataUrl };
}

async function parseEpubFile(file: File): Promise<{
  title: string;
  author: string;
  paragraphs: string[];
  coverDataUrl?: string;
}> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const parser = new DOMParser();

  let title = cleanTitleFromFilename(file.name);
  let author = 'EPUB Book';
  let coverDataUrl: string | undefined;
  const paragraphs: string[] = [];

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
        coverDataUrl = await blobToDataUrl(blob);
      } catch {
        // Fallback to editorial cover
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
    const html = await chFile.async('string');
    const doc = parser.parseFromString(html, 'text/html');
    doc.querySelectorAll('script, style, nav').forEach((el) => el.remove());

    const nodes = doc.querySelectorAll('h1, h2, h3, h4, p, blockquote, li');
    nodes.forEach((node) => {
      const txt = (node.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt.length > 1) paragraphs.push(txt);
    });
  }

  if (paragraphs.length === 0) {
    paragraphs.push('EPUB imported into Sanchaya local vault.');
  }

  return { title, author, paragraphs, coverDataUrl };
}

async function parseDocxFile(file: File): Promise<{ title: string; author: string; paragraphs: string[] }> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const xml = await zip.file('word/document.xml')?.async('string');
  const title = cleanTitleFromFilename(file.name);
  const paragraphs: string[] = [];

  if (xml) {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const pNodes = doc.getElementsByTagNameNS('*', 'p');
    for (let i = 0; i < pNodes.length; i++) {
      const textRuns = pNodes[i].getElementsByTagNameNS('*', 't');
      let line = '';
      for (let j = 0; j < textRuns.length; j++) {
        line += textRuns[j].textContent || '';
      }
      const clean = line.replace(/\s+/g, ' ').trim();
      if (clean) paragraphs.push(clean);
    }
  }

  return {
    title,
    author: 'Word Document (.docx)',
    paragraphs: paragraphs.length > 0 ? paragraphs : ['Document imported cleanly into Sanchaya.'],
  };
}

async function parseHtmlFile(file: File): Promise<{ title: string; author: string; paragraphs: string[] }> {
  const raw = await file.text();
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  const title = doc.querySelector('title')?.textContent?.trim() || cleanTitleFromFilename(file.name);
  doc.querySelectorAll('script, style, nav, footer, header, aside').forEach((el) => el.remove());
  const paragraphs: string[] = [];
  doc.querySelectorAll('h1, h2, h3, p, blockquote, li').forEach((el) => {
    const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (txt.length > 1) paragraphs.push(txt);
  });
  return {
    title,
    author: 'Imported Web / HTML',
    paragraphs: paragraphs.length > 0 ? paragraphs : normalizeParagraphs(doc.body?.textContent || ''),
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
  paragraphs: string[];
  packageFiles: PackageEntry[];
}> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const packageFiles: PackageEntry[] = [];
  const readmeParagraphs: string[] = [];

  for (const [entryName, entry] of Object.entries(zip.files)) {
    if (entry.dir || entryName.startsWith('__MACOSX/') || entryName.endsWith('.DS_Store')) continue;
    const u8 = await entry.async('uint8array');
    packageFiles.push({
      name: entryName,
      kind: classifyZipEntry(entryName),
      size: formatBytes(u8.byteLength),
      noteCount: 0,
    });
    if (readmeParagraphs.length === 0 && /(readme|notes).*\.(txt|md)$/i.test(entryName)) {
      const txt = new TextDecoder().decode(u8);
      readmeParagraphs.push(...normalizeParagraphs(txt));
    }
  }

  return {
    title: file.name,
    author: `Review Package · ${packageFiles.length} file${packageFiles.length === 1 ? '' : 's'}`,
    paragraphs:
      readmeParagraphs.length > 0
        ? readmeParagraphs
        : [
            `Imported ${file.name} (${formatBytes(file.size)}) with ${packageFiles.length} file(s). Open individual items inside this package to add review notes and share back.`,
          ],
    packageFiles,
  };
}

export async function importLocalFile(
  file: File,
  options: { tags: string[]; shelfId: string }
): Promise<ParsedImportResult> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  const id = `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  const normalizedTags = options.tags.map((t) => t.trim()).filter(Boolean);
  const finalTags = normalizedTags.length > 0 ? normalizedTags : ['Reading Room'];

  let title = cleanTitleFromFilename(file.name);
  let author = 'Local Import';
  let kind: MediaKind = 'document';
  let paragraphs: string[] = [];
  let coverDataUrl: string | undefined;
  let packageFiles: PackageEntry[] | undefined;
  let storeBlob = false;

  if (ext === 'pdf') {
    const res = await parsePdfFile(file);
    title = res.title;
    author = res.author;
    paragraphs = res.paragraphs;
    coverDataUrl = res.coverDataUrl;
    storeBlob = true;
  } else if (ext === 'epub') {
    const res = await parseEpubFile(file);
    title = res.title;
    author = res.author;
    paragraphs = res.paragraphs;
    coverDataUrl = res.coverDataUrl;
    storeBlob = true;
  } else if (ext === 'docx') {
    const res = await parseDocxFile(file);
    title = res.title;
    author = res.author;
    paragraphs = res.paragraphs;
    storeBlob = true;
  } else if (ext === 'html' || ext === 'htm') {
    const res = await parseHtmlFile(file);
    title = res.title;
    author = res.author;
    paragraphs = res.paragraphs;
  } else if (ext === 'zip') {
    const res = await parseZipPackage(file);
    title = res.title;
    author = res.author;
    paragraphs = res.paragraphs;
    packageFiles = res.packageFiles;
    kind = 'package';
    storeBlob = true;
  } else if (['mp4', 'webm', 'mov', 'm4v'].includes(ext) || file.type.startsWith('video/')) {
    kind = 'video';
    author = `Local Video · ${formatBytes(file.size)}`;
    paragraphs = [
      'Local video stored in your on-device Sanchaya vault. Use the player above to watch offline, and open the right-edge sidebar to record notes or graft insights to Mandala.',
    ];
    storeBlob = true;
  } else if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext) || file.type.startsWith('image/')) {
    kind = 'image';
    author = `Image Plate · ${formatBytes(file.size)}`;
    coverDataUrl = await blobToDataUrl(file);
    paragraphs = [`Imported image: ${file.name} (${formatBytes(file.size)}). Use ✎ Sketch on the hidden edge bar to annotate directly.`];
    storeBlob = true;
  } else {
    const raw = await file.text();
    author = ext ? `${ext.toUpperCase()} Document` : 'Text Document';
    paragraphs = normalizeParagraphs(raw);
    if (paragraphs.length === 0) {
      paragraphs = ['Empty text file imported into Sanchaya.'];
    }
  }

  const item: SanchayaItem = {
    id,
    title,
    author,
    kind,
    tags: finalTags,
    shelfId: options.shelfId === 'all' ? 'study' : options.shelfId,
    storage: 'local',
    sizeLabel: formatBytes(file.size),
    progress: 0,
    bookmarked: false,
    lastOpenedAt: now,
    language: 'en',
    coverSeed: Math.floor(Math.random() * 900) + 100,
    coverDataUrl,
    sourceFileName: file.name,
    mimeType: file.type || undefined,
    hasLocalBlob: storeBlob,
    paragraphs,
    highlights: [],
    sketches: [],
    packageFiles,
  };

  return { item, rawBlob: storeBlob ? file : undefined };
}

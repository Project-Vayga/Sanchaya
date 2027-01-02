import JSZip from 'jszip';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { SanchayaItem } from '../types/sanchaya';
import { loadFileBlob } from './storage';
import { shareFileOutward } from './nativeBridge';

export type ExportFormat = 'pdf' | 'epub' | 'docx' | 'mandala';

export interface CompiledExportArtifact {
  blob: Blob;
  fileName: string;
  mimeType: string;
}

export interface CompileExportOptions {
  format: ExportFormat;
  coverTitle: string;
  coverSubtitle: string;
  coverAuthor: string;
  coverDate: string;
  coverImageDataUrl?: string;
  includeHighlights: boolean;
  includeSummaries?: boolean;
  items: SanchayaItem[];
}

function sanitizeWinAnsi(input: string): string {
  return input
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2014/g, ' -- ')
    .replace(/\u2013/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\u2022\u00B7]/g, '*')
    .replace(/\u2726/g, '*')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeXml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapLines(text: string, maxChars: number): string[] {
  const words = sanitizeWinAnsi(text).split(' ').filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if ((cur + ' ' + w).length <= maxChars) {
      cur += ' ' + w;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || 'sanchaya-compendium'
  );
}

async function buildCompiledPdfBlob(opts: CompileExportOptions): Promise<Blob> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(opts.coverTitle);
  pdfDoc.setAuthor(opts.coverAuthor || 'Sanchaya Studio');

  const serif = await pdfDoc.embedFont(StandardFonts.TimesRoman);
  const serifBold = await pdfDoc.embedFont(StandardFonts.TimesRomanBold);
  const serifItalic = await pdfDoc.embedFont(StandardFonts.TimesRomanItalic);
  const mono = await pdfDoc.embedFont(StandardFonts.Courier);

  const pageW = 595.28;
  const pageH = 841.89;
  const margin = 56;
  const ink = rgb(0.11, 0.12, 0.13);
  const terracotta = rgb(0.847, 0.322, 0.169);
  const muted = rgb(0.4, 0.37, 0.34);

  // 1. Custom Cover Page (clean white background for print economy)
  const cover = pdfDoc.addPage([pageW, pageH]);
  cover.drawRectangle({ x: margin, y: pageH - 64, width: pageW - margin * 2, height: 2, color: terracotta });
  cover.drawText('SANCHAYA COMPENDIUM', { x: margin, y: pageH - 86, size: 9, font: mono, color: muted });

  let cursorY = pageH - 148;
  for (const line of wrapLines(opts.coverTitle, 32)) {
    cover.drawText(line, { x: margin, y: cursorY, size: 28, font: serifBold, color: ink });
    cursorY -= 36;
  }

  if (opts.coverSubtitle.trim()) {
    cursorY -= 6;
    for (const line of wrapLines(opts.coverSubtitle, 58)) {
      cover.drawText(line, { x: margin, y: cursorY, size: 14, font: serifItalic, color: muted });
      cursorY -= 20;
    }
  }

  if (opts.coverImageDataUrl && opts.coverImageDataUrl.startsWith('data:image/')) {
    try {
      const b64 = opts.coverImageDataUrl.split(',')[1];
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const embedded = opts.coverImageDataUrl.includes('image/png')
        ? await pdfDoc.embedPng(bytes)
        : await pdfDoc.embedJpg(bytes);
      const maxImgW = 240;
      const maxImgH = 280;
      const scale = Math.min(maxImgW / embedded.width, maxImgH / embedded.height, 1);
      const drawW = embedded.width * scale;
      const drawH = embedded.height * scale;
      cover.drawImage(embedded, {
        x: margin,
        y: Math.max(160, cursorY - drawH - 28),
        width: drawW,
        height: drawH,
      });
    } catch {
      // Skip unembeddable cover image format gracefully
    }
  }

  cover.drawText(sanitizeWinAnsi(opts.coverAuthor || 'Compiled in Sanchaya'), {
    x: margin,
    y: 92,
    size: 11,
    font: serif,
    color: ink,
  });
  cover.drawText(sanitizeWinAnsi(opts.coverDate || new Date().toLocaleDateString()), {
    x: margin,
    y: 74,
    size: 9.5,
    font: mono,
    color: muted,
  });

  // 2. Table of Contents Page
  if (opts.items.length > 1) {
    const toc = pdfDoc.addPage([pageW, pageH]);
    toc.drawText('CONTENTS', { x: margin, y: pageH - 72, size: 10, font: mono, color: terracotta });
    toc.drawText('Included Materials', { x: margin, y: pageH - 102, size: 22, font: serifBold, color: ink });
    let ty = pageH - 144;
    opts.items.forEach((it, idx) => {
      if (ty < 72) return;
      const label = sanitizeWinAnsi(`${idx + 1}. [${it.materialType}] ${it.title}`);
      toc.drawText(label.slice(0, 74), { x: margin, y: ty, size: 12, font: serif, color: ink });
      ty -= 22;
    });
  }

  // 3. Append each Material
  for (const item of opts.items) {
    // If source is a PDF with local blob, copy its exact visual pages untouched!
    if (item.materialType === 'PDF' && item.hasLocalBlob) {
      const blob = await loadFileBlob(item.id);
      if (blob) {
        try {
          const srcPdf = await PDFDocument.load(await blob.arrayBuffer(), { ignoreEncryption: true });
          const copied = await pdfDoc.copyPages(srcPdf, srcPdf.getPageIndices());
          copied.forEach((p) => pdfDoc.addPage(p));
          if (opts.includeHighlights && (item.sketchNotes || []).length > 0) {
      for (const sk of item.sketchNotes || []) {
        if (!sk.dataUrl.startsWith('data:image/')) continue;
        try {
          const skPage = pdfDoc.addPage([pageW, pageH]);
          skPage.drawText(sanitizeWinAnsi(`HANDWRITTEN SKETCH -- ${item.title}${sk.pageNumber ? ` (Page ${sk.pageNumber})` : ''}`), {
            x: margin,
            y: pageH - 64,
            size: 9.5,
            font: mono,
            color: terracotta,
          });
          const b64 = sk.dataUrl.split(',')[1];
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          const emb = sk.dataUrl.includes('image/png') ? await pdfDoc.embedPng(bytes) : await pdfDoc.embedJpg(bytes);
          const maxW = pageW - margin * 2;
          const maxH = pageH - 160;
          const sc = Math.min(maxW / emb.width, maxH / emb.height, 1);
          skPage.drawImage(emb, {
            x: margin,
            y: pageH - 96 - emb.height * sc,
            width: emb.width * sc,
            height: emb.height * sc,
          });
        } catch {
          // Skip unembeddable sketch gracefully
        }
      }
    }

          if (opts.includeHighlights && (item.shrutiNotes || []).length > 0) {
            let shrutiPage = pdfDoc.addPage([pageW, pageH]);
            shrutiPage.drawText(sanitizeWinAnsi(`SHRUTI SPOKEN REFLECTIONS -- ${item.title}`), {
              x: margin,
              y: pageH - 64,
              size: 9.5,
              font: mono,
              color: terracotta,
            });
            let sy = pageH - 96;
            for (const sn of item.shrutiNotes || []) {
              const prefix = sn.pageNumber ? `[Page ${sn.pageNumber}] ` : '';
              for (const l of wrapLines(`${prefix}${sn.transcript}`, 72)) {
                if (sy < 64) {
                  shrutiPage = pdfDoc.addPage([pageW, pageH]);
                  sy = pageH - 64;
                }
                shrutiPage.drawText(l, { x: margin + 6, y: sy, size: 10.5, font: serifItalic, color: ink });
                sy -= 15;
              }
              sy -= 6;
            }
          }

    if (opts.includeHighlights && item.highlights.length > 0) {
            const notePage = pdfDoc.addPage([pageW, pageH]);
            notePage.drawText(sanitizeWinAnsi(`HIGHLIGHTS & NOTES -- ${item.title}`), {
              x: margin,
              y: pageH - 64,
              size: 10,
              font: mono,
              color: terracotta,
            });
            let ny = pageH - 96;
            for (const h of item.highlights) {
              for (const line of wrapLines(`"${h.quote}"`, 74)) {
                if (ny < 64) break;
                notePage.drawText(line, { x: margin, y: ny, size: 11, font: serifItalic, color: ink });
                ny -= 16;
              }
              if (h.note && ny >= 64) {
                for (const line of wrapLines(`Note: ${h.note}`, 74)) {
                  if (ny < 64) break;
                  notePage.drawText(line, { x: margin + 10, y: ny, size: 10.5, font: serif, color: muted });
                  ny -= 15;
                }
              }
              ny -= 10;
            }
          }
          continue;
        } catch {
          // Fall back to text typesetting below
        }
      }
    }

    // Reflowable typesetting onto clean A4 pages
    let page = pdfDoc.addPage([pageW, pageH]);
    let y = pageH - 64;
    page.drawText(sanitizeWinAnsi(`${item.materialType} | ${item.tags.join(', ')}`), {
      x: margin,
      y,
      size: 8.5,
      font: mono,
      color: terracotta,
    });
    y -= 26;

    for (const line of wrapLines(item.title, 44)) {
      page.drawText(line, { x: margin, y, size: 18, font: serifBold, color: ink });
      y -= 24;
    }
    page.drawText(sanitizeWinAnsi(item.author), { x: margin, y, size: 10, font: serifItalic, color: muted });
    y -= 28;

    if (opts.includeSummaries && item.summary) {
      if (y < 120) {
        page = pdfDoc.addPage([pageW, pageH]);
        y = pageH - 64;
      }
      page.drawText('EXECUTIVE SUMMARY', { x: margin, y, size: 9.5, font: mono, color: terracotta });
      y -= 16;
      for (const l of wrapLines(item.summary.overview, 74)) {
        if (y < 64) { page = pdfDoc.addPage([pageW, pageH]); y = pageH - 64; }
        page.drawText(l, { x: margin, y, size: 11, font: serifItalic, color: muted });
        y -= 16;
      }
      for (const tk of item.summary.takeaways) {
        for (const l of wrapLines('* ' + tk, 72)) {
          if (y < 64) { page = pdfDoc.addPage([pageW, pageH]); y = pageH - 64; }
          page.drawText(l, { x: margin + 8, y, size: 10.5, font: serif, color: ink });
          y -= 15;
        }
      }
      y -= 10;
    }

    const blocks = item.blocks && item.blocks.length > 0
      ? item.blocks
      : item.paragraphs.map((text) => ({ type: 'p' as const, text }));

    for (const blk of blocks) {
      if (blk.type === 'video' && (blk.videoUrl || blk.embedUrl)) {
        if (y < 84) { page = pdfDoc.addPage([pageW, pageH]); y = pageH - 64; }
        const label = `[Video: ${blk.caption || 'Embedded Video'}] ${blk.videoUrl || blk.embedUrl}`;
        for (const l of wrapLines(label, 74)) {
          if (y < 64) { page = pdfDoc.addPage([pageW, pageH]); y = pageH - 64; }
          page.drawText(l, { x: margin, y, size: 10, font: serifItalic, color: terracotta });
          y -= 14;
        }
        y -= 4;
        continue;
      }
      if (blk.type === 'code' && blk.text) {
        y -= 4;
        for (const rawCl of blk.text.split('\n').slice(0, 80)) {
          for (const l of wrapLines(rawCl || ' ', 82)) {
            if (y < 64) { page = pdfDoc.addPage([pageW, pageH]); y = pageH - 64; }
            page.drawText(l, { x: margin + 10, y, size: 9, font: mono, color: ink });
            y -= 12;
          }
        }
        y -= 6;
        continue;
      }
      if (blk.type === 'table' && blk.headers) {
        y -= 4;
        for (const l of wrapLines(blk.headers.join(' | '), 74)) {
          if (y < 64) { page = pdfDoc.addPage([pageW, pageH]); y = pageH - 64; }
          page.drawText(l, { x: margin, y, size: 9.5, font: serifBold, color: terracotta });
          y -= 14;
        }
        for (const row of blk.rows || []) {
          for (const l of wrapLines(row.join(' | '), 74)) {
            if (y < 64) { page = pdfDoc.addPage([pageW, pageH]); y = pageH - 64; }
            page.drawText(l, { x: margin + 4, y, size: 9.5, font: serif, color: ink });
            y -= 14;
          }
        }
        y -= 8;
        continue;
      }
      if (!blk.text) continue;
      const isHeading = blk.type === 'h1' || blk.type === 'h2' || blk.type === 'h3';
      const font = isHeading ? serifBold : blk.type === 'blockquote' ? serifItalic : serif;
      const size = blk.type === 'h1' ? 15 : blk.type === 'h2' ? 13 : 11;
      const maxChars = isHeading ? 56 : 76;
      const prefix = blk.type === 'li' ? '* ' : '';
      const lines = wrapLines(prefix + blk.text, maxChars);

      for (const l of lines) {
        if (y < 64) {
          page = pdfDoc.addPage([pageW, pageH]);
          y = pageH - 64;
        }
        page.drawText(l, { x: blk.type === 'blockquote' ? margin + 14 : margin, y, size, font, color: ink });
        y -= size + 5;
      }
      y -= isHeading ? 8 : 6;
    }

    if (opts.includeHighlights && (item.shrutiNotes || []).length > 0) {
      if (y < 120) {
        page = pdfDoc.addPage([pageW, pageH]);
        y = pageH - 64;
      }
      y -= 10;
      page.drawText('SHRUTI SPOKEN REFLECTIONS', { x: margin, y, size: 9, font: mono, color: terracotta });
      y -= 16;
      for (const sn of item.shrutiNotes || []) {
        const prefix = sn.pageNumber ? `[Page ${sn.pageNumber}] ` : '';
        for (const l of wrapLines(`${prefix}${sn.transcript}`, 72)) {
          if (y < 64) {
            page = pdfDoc.addPage([pageW, pageH]);
            y = pageH - 64;
          }
          page.drawText(l, { x: margin + 8, y, size: 10.5, font: serifItalic, color: ink });
          y -= 15;
        }
        y -= 4;
      }
    }

    if (opts.includeHighlights && item.highlights.length > 0) {
      if (y < 120) {
        page = pdfDoc.addPage([pageW, pageH]);
        y = pageH - 64;
      }
      y -= 10;
      page.drawText('HIGHLIGHTS & NOTES', { x: margin, y, size: 9, font: mono, color: terracotta });
      y -= 18;
      for (const h of item.highlights) {
        for (const l of wrapLines(`"${h.quote}"${h.note ? ' -- ' + h.note : ''}`, 74)) {
          if (y < 64) {
            page = pdfDoc.addPage([pageW, pageH]);
            y = pageH - 64;
          }
          page.drawText(l, { x: margin + 8, y, size: 10.5, font: serifItalic, color: muted });
          y -= 15;
        }
        y -= 6;
      }
    }
  }

  const outBytes = await pdfDoc.save();
  return new Blob([outBytes.slice().buffer], { type: 'application/pdf' });
}

async function buildPdfArtifact(opts: CompileExportOptions): Promise<CompiledExportArtifact> {
  const blob = await buildCompiledPdfBlob(opts);
  return { blob, fileName: `${slugify(opts.coverTitle)}.pdf`, mimeType: 'application/pdf' };
}

/**
 * Builds a single-material shareable PDF (either clean original without annotations,
 * or compiled with highlights, margin notes, sketches, and voice transcripts).
 */
export async function buildMaterialSharePdf(
  item: SanchayaItem,
  includeAnnotations: boolean
): Promise<{ blob: Blob; fileName: string; mimeType: string }> {
  const baseName = slugify(item.title || 'sanchaya-material');
  const suffix = includeAnnotations ? '-annotated' : '';
  const fileName = `${baseName}${suffix}.pdf`;

  // Clean original PDF straight from local storage when sharing without annotations
  if (!includeAnnotations && item.materialType === 'PDF' && item.hasLocalBlob) {
    const localBlob = await loadFileBlob(item.id);
    if (localBlob && localBlob.size > 0) {
      return {
        blob: new Blob([await localBlob.arrayBuffer()], { type: 'application/pdf' }),
        fileName,
        mimeType: 'application/pdf',
      };
    }
  }

  const blob = await buildCompiledPdfBlob({
    items: [item],
    format: 'pdf',
    coverTitle: item.title,
    coverSubtitle: item.author || (includeAnnotations ? 'Shared with Annotations' : 'Shared from Sanchaya'),
    coverAuthor: item.author || '',
    coverDate: new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
    coverImageDataUrl: item.coverDataUrl,
    includeHighlights: includeAnnotations,
    includeSummaries: includeAnnotations,
  });

  return { blob, fileName, mimeType: 'application/pdf' };
}

async function buildEpubArtifact(opts: CompileExportOptions): Promise<CompiledExportArtifact> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );

  zip.file(
    'OEBPS/style.css',
    `body { font-family: Georgia, serif; line-height: 1.7; color: #1c1e21; margin: 1.5em; }
h1, h2, h3 { font-weight: 600; color: #1c1e21; }
blockquote { border-left: 3px solid #d8522b; padding-left: 1em; font-style: italic; color: #555; }
.kicker { font-family: monospace; font-size: 0.78em; color: #d8522b; letter-spacing: 0.08em; text-transform: uppercase; }`
  );

  const manifestItems: string[] = [
    '<item id="css" href="style.css" media-type="text/css"/>',
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>',
  ];
  const spineRefs: string[] = ['<itemref idref="cover"/>'];
  const navLinks: string[] = ['<li><a href="cover.xhtml">Cover</a></li>'];

  let coverImgMarkup = '';
  if (opts.coverImageDataUrl && opts.coverImageDataUrl.startsWith('data:image/')) {
    const isPng = opts.coverImageDataUrl.includes('image/png');
    const ext = isPng ? 'png' : 'jpg';
    const b64 = opts.coverImageDataUrl.split(',')[1];
    zip.file(`OEBPS/cover.${ext}`, b64, { base64: true });
    manifestItems.push(
      `<item id="cover-img" href="cover.${ext}" media-type="image/${isPng ? 'png' : 'jpeg'}" properties="cover-image"/>`
    );
    coverImgMarkup = `<p><img src="cover.${ext}" alt="Cover" style="max-width:85%;height:auto;"/></p>`;
  }

  zip.file(
    'OEBPS/cover.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${escapeXml(opts.coverTitle)}</title><link rel="stylesheet" href="style.css"/></head>
<body>
  <p class="kicker">SANCHAYA COMPENDIUM</p>
  <h1>${escapeXml(opts.coverTitle)}</h1>
  ${opts.coverSubtitle ? `<p><em>${escapeXml(opts.coverSubtitle)}</em></p>` : ''}
  ${coverImgMarkup}
  <p>${escapeXml(opts.coverAuthor || 'Sanchaya Studio')} · ${escapeXml(opts.coverDate)}</p>
</body></html>`
  );

  opts.items.forEach((item, idx) => {
    const chId = `ch-${idx + 1}`;
    const href = `${chId}.xhtml`;
    manifestItems.push(`<item id="${chId}" href="${href}" media-type="application/xhtml+xml"/>`);
    spineRefs.push(`<itemref idref="${chId}"/>`);
    navLinks.push(`<li><a href="${href}">${escapeXml(item.title)}</a></li>`);

    const blocks = item.blocks && item.blocks.length > 0
      ? item.blocks
      : item.paragraphs.map((text) => ({ type: 'p' as const, text }));

    const summaryHtml =
      opts.includeSummaries && item.summary
        ? `<section style="background:#f3eee4;padding:10px 14px;border-left:3px solid #d8522b;margin:1em 0;">
            <p style="font-size:0.8em;text-transform:uppercase;color:#d8522b;margin:0 0 6px;">Summary</p>
            <p>${escapeXml(item.summary.overview)}</p>
            ${item.summary.takeaways.length > 0 ? `<ul>${item.summary.takeaways.map((t) => `<li>${escapeXml(t)}</li>`).join('')}</ul>` : ''}
          </section>`
        : '';

    const bodyHtml = summaryHtml + blocks
      .map((b) => {
        if (b.type === 'video' && (b.videoUrl || b.embedUrl)) {
          const vLink = b.videoUrl || b.embedUrl || '';
          const pImg = b.cachedPosterUrl || b.posterUrl;
          return `<figure style="margin:14px 0;padding:10px;border:1px solid #d8d0c2;border-radius:8px;">${pImg ? `<img src="${escapeXml(pImg)}" alt="${escapeXml(b.caption || 'Video')}" style="max-width:100%;height:auto;border-radius:6px;"/>` : ''}<figcaption>▶ ${escapeXml(b.caption || 'Embedded Video')} — <a href="${escapeXml(vLink)}">${escapeXml(vLink)}</a></figcaption></figure>`;
        }
        if (b.type === 'code' && b.text) {
          return `<pre style="background:#f3eee4;padding:10px;border-radius:6px;overflow-x:auto;font-family:monospace;font-size:0.88em;white-space:pre-wrap;"><code>${escapeXml(b.text)}</code></pre>`;
        }
        if (b.type === 'img' && b.src) {
          return `<figure><img src="${escapeXml(b.src)}" alt="${escapeXml(b.alt || 'Diagram')}" style="max-width:100%"/>${b.caption ? `<figcaption>${escapeXml(b.caption)}</figcaption>` : ''}</figure>`;
        }
        if (b.type === 'table' && b.headers) {
          const ths = b.headers.map((h) => `<th style="border:1px solid #ccc;padding:4px 6px;background:#f3eee4;">${escapeXml(h)}</th>`).join('');
          const trs = (b.rows || []).map((r) => `<tr>${r.map((c) => `<td style="border:1px solid #ccc;padding:4px 6px;">${escapeXml(c)}</td>`).join('')}</tr>`).join('');
          return `<table style="border-collapse:collapse;width:100%;margin:1em 0;font-size:0.9em;"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`;
        }
        if (!b.text) return '';
        if (b.type === 'h1') return `<h2>${escapeXml(b.text)}</h2>`;
        if (b.type === 'h2' || b.type === 'h3') return `<h3>${escapeXml(b.text)}</h3>`;
        if (b.type === 'blockquote') return `<blockquote>${escapeXml(b.text)}</blockquote>`;
        if (b.type === 'li') return `<p>• ${escapeXml(b.text)}</p>`;
        return `<p>${escapeXml(b.text)}</p>`;
      })
      .join('\n');

    const hlHtml =
      opts.includeHighlights && item.highlights.length > 0
        ? `<h3>Highlights &amp; Notes</h3>${item.highlights
            .map((h) => `<blockquote>${escapeXml(h.quote)}${h.note ? `<br/><em>${escapeXml(h.note)}</em>` : ''}</blockquote>`)
            .join('\n')}`
        : '';

    zip.file(
      `OEBPS/${href}`,
      `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${escapeXml(item.title)}</title><link rel="stylesheet" href="style.css"/></head>
<body>
  <p class="kicker">${escapeXml(item.materialType)} · ${escapeXml(item.tags.join(' · '))}</p>
  <h1>${escapeXml(item.title)}</h1>
  <p><em>${escapeXml(item.author)}</em></p>
  ${bodyHtml}
  ${hlHtml}
</body></html>`
    );
  });

  zip.file(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Contents</title><link rel="stylesheet" href="style.css"/></head>
<body><nav epub:type="toc"><h1>Contents</h1><ol>${navLinks.join('')}</ol></nav></body></html>`
  );

  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:sanchaya-${Date.now()}</dc:identifier>
    <dc:title>${escapeXml(opts.coverTitle)}</dc:title>
    <dc:creator>${escapeXml(opts.coverAuthor || 'Sanchaya Studio')}</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta>
  </metadata>
  <manifest>${manifestItems.join('\n    ')}</manifest>
  <spine>${spineRefs.join('\n    ')}</spine>
</package>`
  );

  const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/epub+zip' });
  return { blob, fileName: `${slugify(opts.coverTitle)}.epub`, mimeType: 'application/epub+zip' };
}

async function buildDocxArtifact(opts: CompileExportOptions): Promise<CompiledExportArtifact> {
  const zip = new JSZip();

  const wP = (text: string, style?: string, bold = false, italic = false, sizeHalfPt = 22) => {
    const pPr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : '';
    const rPr = `<w:rPr><w:rFonts w:ascii="EB Garamond" w:hAnsi="EB Garamond"/><w:sz w:val="${sizeHalfPt}"/>${bold ? '<w:b/>' : ''}${italic ? '<w:i/>' : ''}</w:rPr>`;
    return `<w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
  };
  const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';

  const parts: string[] = [
    wP('SANCHAYA COMPENDIUM', undefined, true, false, 18),
    wP(opts.coverTitle, 'Heading1', true, false, 48),
  ];
  if (opts.coverSubtitle.trim()) parts.push(wP(opts.coverSubtitle, undefined, false, true, 26));
  parts.push(wP(`${opts.coverAuthor || 'Sanchaya Studio'} · ${opts.coverDate}`, undefined, false, false, 20));
  parts.push(pageBreak);

  opts.items.forEach((item, idx) => {
    if (idx > 0) parts.push(pageBreak);
    parts.push(wP(`${item.materialType} · ${item.tags.join(' · ')}`, undefined, true, false, 18));
    parts.push(wP(item.title, 'Heading1', true, false, 34));
    parts.push(wP(item.author, undefined, false, true, 20));

    const blocks = item.blocks && item.blocks.length > 0
      ? item.blocks
      : item.paragraphs.map((text) => ({ type: 'p' as const, text }));

    if (opts.includeSummaries && item.summary) {
      parts.push(wP('Executive Summary', 'Heading3', true, false, 22));
      parts.push(wP(item.summary.overview, undefined, false, true, 21));
      item.summary.takeaways.forEach((tk) => parts.push(wP(`• ${tk}`, undefined, false, false, 21)));
    }

    blocks.forEach((b) => {
      if (b.type === 'video' && (b.videoUrl || b.embedUrl)) {
        const vLink = b.videoUrl || b.embedUrl || '';
        parts.push(wP(`▶ Video: ${b.caption || 'Embedded Video'} — ${vLink}`, undefined, false, true, 20));
        return;
      }
      if (b.type === 'code' && b.text) {
        b.text.split('\n').forEach((cl) => {
          parts.push(wP(cl || ' ', undefined, false, false, 18));
        });
        return;
      }
      if (b.type === 'table' && b.headers) {
        const allRows = [b.headers, ...(b.rows || [])];
        const rowsXml = allRows
          .map(
            (r, rIdx) =>
              `<w:tr>${r.map((c) => `<w:tc>${wP(c, undefined, rIdx === 0, false, 20)}</w:tc>`).join('')}</w:tr>`
          )
          .join('');
        parts.push(`<w:tbl>${rowsXml}</w:tbl>`);
        return;
      }
      if (!b.text) return;
      if (b.type === 'h1') parts.push(wP(b.text, 'Heading2', true, false, 28));
      else if (b.type === 'h2' || b.type === 'h3') parts.push(wP(b.text, 'Heading3', true, false, 24));
      else if (b.type === 'blockquote') parts.push(wP(`“${b.text}”`, undefined, false, true, 22));
      else if (b.type === 'li') parts.push(wP(`• ${b.text}`, undefined, false, false, 22));
      else parts.push(wP(b.text, undefined, false, false, 22));
    });

    if (opts.includeHighlights && item.highlights.length > 0) {
      parts.push(wP('Highlights & Notes', 'Heading2', true, false, 24));
      item.highlights.forEach((h) => {
        parts.push(wP(`“${h.quote}”${h.note ? ` — ${h.note}` : ''}`, undefined, false, true, 21));
      });
    }
  });

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`
  );

  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
  );

  zip.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
  );

  zip.file(
    'word/styles.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:ascii="EB Garamond" w:hAnsi="EB Garamond"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/><w:sz w:val="34"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style>
</w:styles>`
  );

  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${parts.join('\n    ')}
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
  </w:body>
</w:document>`
  );

  const mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const blob = await zip.generateAsync({ type: 'blob', mimeType });
  return { blob, fileName: `${slugify(opts.coverTitle)}.docx`, mimeType };
}


async function buildMandalaJsonArtifact(opts: CompileExportOptions): Promise<CompiledExportArtifact> {
  const rootId = `mandala-root-${Date.now()}`;
  const nodes: Array<{
    id: string;
    parentId: string | null;
    label: string;
    kind: 'root' | 'material' | 'quote' | 'note' | 'sketch';
    materialType?: string;
    sourceUrl?: string;
    note?: string;
    pageNumber?: number;
    sketchDataUrl?: string;
    tags?: string[];
  }> = [
    {
      id: rootId,
      parentId: null,
      label: opts.coverTitle || 'Sanchaya Study Export',
      kind: 'root',
      note: opts.coverSubtitle || undefined,
    },
  ];

  opts.items.forEach((item) => {
    const matNodeId = `mat-${item.id}`;
    nodes.push({
      id: matNodeId,
      parentId: rootId,
      label: item.title,
      kind: 'material',
      materialType: item.materialType,
      sourceUrl: item.sourceUrl,
      note: item.description,
      tags: item.tags,
    });

    if (opts.includeSummaries && item.summary) {
      nodes.push({
        id: `sum-${item.id}`,
        parentId: matNodeId,
        label: `Summary: ${item.summary.overview.slice(0, 140)}`,
        kind: 'note',
        note: [item.summary.overview, ...item.summary.takeaways.map((t) => `• ${t}`)].join('\n'),
      });
    }

    if (opts.includeHighlights) {
      item.highlights.forEach((h) => {
        nodes.push({
          id: h.id,
          parentId: matNodeId,
          label: h.quote.slice(0, 140),
          kind: 'quote',
          note: h.note,
          pageNumber: h.pageNumber,
        });
      });

      (item.notes || []).forEach((n) => {
        nodes.push({
          id: n.id,
          parentId: matNodeId,
          label: n.text.slice(0, 140),
          kind: 'note',
          note: n.text,
          pageNumber: n.pageNumber,
        });
      });

      (item.shrutiNotes || []).forEach((sn) => {
        nodes.push({
          id: sn.id,
          parentId: matNodeId,
          label: `🎙 ${sn.transcript.slice(0, 120)}`,
          kind: 'note',
          note: sn.transcript,
          pageNumber: sn.pageNumber,
        });
      });

      (item.sketchNotes || []).forEach((sk) => {
        nodes.push({
          id: sk.id,
          parentId: matNodeId,
          label: sk.title || (sk.pageNumber ? `Handwritten Note (Page ${sk.pageNumber})` : 'Handwritten Sketch'),
          kind: 'sketch',
          pageNumber: sk.pageNumber,
          sketchDataUrl: sk.dataUrl,
        });
      });
    }
  });

  const payload = {
    format: 'sutra-mandala-handoff',
    version: '1.0',
    exportedAt: new Date().toISOString(),
    sourceApp: 'Sanchaya (VAYGA-006)',
    title: opts.coverTitle || 'Sanchaya Study Export',
    author: opts.coverAuthor || 'Sanchaya Studio',
    nodes,
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  return { blob, fileName: `${slugify(opts.coverTitle)}.mandala.json`, mimeType: 'application/json' };
}

export async function compileMaterialsArtifact(opts: CompileExportOptions): Promise<CompiledExportArtifact> {
  if (opts.items.length === 0) throw new Error('Select at least one material to export.');
  if (opts.format === 'mandala') return buildMandalaJsonArtifact(opts);
  if (opts.format === 'pdf') return buildPdfArtifact(opts);
  if (opts.format === 'epub') return buildEpubArtifact(opts);
  return buildDocxArtifact(opts);
}

export async function compileAndExportMaterials(
  opts: CompileExportOptions
): Promise<{ artifact: CompiledExportArtifact; mode: 'native' | 'webshare' | 'download' }> {
  const artifact = await compileMaterialsArtifact(opts);
  const mode = await shareFileOutward(
    artifact.blob,
    artifact.fileName,
    artifact.mimeType,
    opts.coverTitle || 'Sanchaya Export'
  );
  return { artifact, mode };
}

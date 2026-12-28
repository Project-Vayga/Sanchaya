import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { HighlightColor, HighlightItem, HighlightRect, PaperTheme, PdfFitMode } from '../types/sanchaya';

export type PdfDocHandle = Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>;
type PdfRenderTask = ReturnType<Awaited<ReturnType<PdfDocHandle['getPage']>>['render']>;

interface PdfPageCanvasProps {
  pdfDoc: PdfDocHandle;
  pageNumber: number;
  maxWidth: number;
  maxHeight: number;
  fitMode: PdfFitMode;
  autoCrop: boolean;
  zoomScale: number;
  theme: PaperTheme;
  brightness: number;
  sketchMode?: boolean;
  highlights?: HighlightItem[];
  highlightQuery?: string;
}

interface TextSpanBox {
  str: string;
  left: number;
  top: number;
  fontSize: number;
  width: number;
  matched: boolean;
}

interface CropMargins {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const HL_RGBA: Record<HighlightColor, string> = {
  amber: 'rgba(232, 184, 75, 0.42)',
  sage: 'rgba(110, 155, 99, 0.38)',
  indigo: 'rgba(91, 118, 178, 0.34)',
  terracotta: 'rgba(216, 82, 43, 0.34)',
};

function multiplyTransform(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function detectInkCropBox(canvas: HTMLCanvasElement): CropMargins {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { left: 0, top: 0, right: 1, bottom: 1 };
  const w = canvas.width;
  const h = canvas.height;
  if (w < 20 || h < 20) return { left: 0, top: 0, right: 1, bottom: 1 };

  const data = ctx.getImageData(0, 0, w, h).data;
  let minX = w;
  let minY = h;
  let maxX = 0;
  let maxY = 0;
  let found = false;

  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const idx = (y * w + x) * 4;
      if (data[idx + 3] > 20 && (data[idx] < 242 || data[idx + 1] < 242 || data[idx + 2] < 242)) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        found = true;
      }
    }
  }

  if (!found || maxX - minX < w * 0.25 || maxY - minY < h * 0.15) {
    return { left: 0, top: 0, right: 1, bottom: 1 };
  }

  const padX = Math.round(w * 0.025);
  const padY = Math.round(h * 0.025);
  return {
    left: Math.max(0, (minX - padX) / w),
    top: Math.max(0, (minY - padY) / h),
    right: Math.min(1, (maxX + padX) / w),
    bottom: Math.min(1, (maxY + padY) / h),
  };
}

export const PdfPageCanvas: React.FC<PdfPageCanvasProps> = ({
  pdfDoc,
  pageNumber,
  maxWidth,
  maxHeight,
  fitMode,
  autoCrop,
  zoomScale,
  theme,
  brightness,
  sketchMode,
  highlights = [],
  highlightQuery,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderTaskRef = useRef<PdfRenderTask | null>(null);
  const [dims, setDims] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [spans, setSpans] = useState<TextSpanBox[]>([]);

  useEffect(() => {
    let cancelled = false;

    const renderPage = async () => {
      if (pageNumber < 1 || pageNumber > pdfDoc.numPages) return;
      if (maxWidth < 40 || maxHeight < 40) return;

      try {
        renderTaskRef.current?.cancel();
      } catch {
        // Ignore cancel race
      }

      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const baseVp = page.getViewport({ scale: 1 });
        let crop: CropMargins = { left: 0, top: 0, right: 1, bottom: 1 };

        if (autoCrop && typeof document !== 'undefined') {
          try {
            const probeScale = Math.min(0.45, 220 / Math.max(baseVp.width, 1));
            const probeVp = page.getViewport({ scale: probeScale });
            const probeCanvas = document.createElement('canvas');
            probeCanvas.width = Math.max(1, Math.floor(probeVp.width));
            probeCanvas.height = Math.max(1, Math.floor(probeVp.height));
            const pCtx = probeCanvas.getContext('2d');
            if (pCtx) {
              await page.render({ canvasContext: pCtx, viewport: probeVp }).promise;
              if (!cancelled) crop = detectInkCropBox(probeCanvas);
            }
          } catch {
            crop = { left: 0, top: 0, right: 1, bottom: 1 };
          }
        }
        if (cancelled) return;

        const cropFracW = Math.max(0.4, crop.right - crop.left);
        const cropFracH = Math.max(0.3, crop.bottom - crop.top);
        const effPdfW = baseVp.width * cropFracW;
        const effPdfH = baseVp.height * cropFracH;

        const baseFit =
          fitMode === 'fit-width'
            ? maxWidth / Math.max(effPdfW, 1)
            : Math.min(maxWidth / Math.max(effPdfW, 1), maxHeight / Math.max(effPdfH, 1));
        const finalCssScale = Math.max(0.25, baseFit * Math.max(1, zoomScale));
        const dpr = Math.min(window.devicePixelRatio || 1, 2.25);

        const cssW = Math.floor(effPdfW * finalCssScale);
        const cssH = Math.floor(effPdfH * finalCssScale);
        const fullCssVp = page.getViewport({ scale: finalCssScale });
        const fullRenderVp = page.getViewport({ scale: finalCssScale * dpr });

        const offsetCssX = fullCssVp.width * crop.left;
        const offsetCssY = fullCssVp.height * crop.top;
        const offsetRenderX = fullRenderVp.width * crop.left;
        const offsetRenderY = fullRenderVp.height * crop.top;

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        canvas.width = Math.max(1, Math.floor(cssW * dpr));
        canvas.height = Math.max(1, Math.floor(cssH * dpr));
        setDims({ w: cssW, h: cssH });

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        ctx.save();
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.translate(-offsetRenderX, -offsetRenderY);
        const task = page.render({ canvasContext: ctx, viewport: fullRenderVp });
        renderTaskRef.current = task;
        await task.promise;
        ctx.restore();
        if (cancelled) return;

        const textContent = await page.getTextContent();
        if (cancelled) return;

        const q = (highlightQuery || '').trim().toLowerCase();
        const boxes: TextSpanBox[] = [];
        for (const rawItem of textContent.items) {
          if ('str' in rawItem && rawItem.str) {
            const tx = multiplyTransform(fullCssVp.transform, rawItem.transform);
            const fontSize = Math.max(6, Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || 10);
            const left = tx[4] - offsetCssX;
            const top = tx[5] - fontSize * 0.85 - offsetCssY;
            const width = Math.max(4, (rawItem.width || 0) * fullCssVp.scale);
            if (left + width < -10 || left > cssW + 10 || top + fontSize < -10 || top > cssH + 10) continue;
            boxes.push({
              str: rawItem.str,
              left,
              top,
              fontSize,
              width,
              matched: Boolean(q && rawItem.str.toLowerCase().includes(q)),
            });
          }
        }
        setSpans(boxes);
      } catch (err) {
        if ((err as { name?: string })?.name !== 'RenderingCancelledException') {
          // Non-fatal render error
        }
      }
    };

    renderPage();

    return () => {
      cancelled = true;
      try {
        renderTaskRef.current?.cancel();
      } catch {
        // Ignore
      }
    };
  }, [pdfDoc, pageNumber, maxWidth, maxHeight, fitMode, autoCrop, zoomScale, highlightQuery]);

  // Compute rendered highlight rectangles for this page (supports exact saved rects + legacy quote fallback!)
  const pageHighlightOverlays = useMemo(() => {
    const pageHls = highlights.filter((h) => !h.pageNumber || h.pageNumber === pageNumber);
    const rendered: Array<{ key: string; color: string; rect: HighlightRect }> = [];

    for (const h of pageHls) {
      const color = HL_RGBA[h.color] || HL_RGBA.amber;
      if (h.rects && h.rects.length > 0 && h.pageNumber === pageNumber) {
        h.rects.forEach((r, idx) => {
          rendered.push({ key: `${h.id}-${idx}`, color, rect: r });
        });
      } else if (dims.w > 10 && dims.h > 10 && spans.length > 0 && h.quote.trim().length > 2) {
        const needle = h.quote.trim().toLowerCase().replace(/\s+/g, ' ');
        const words = needle.split(' ').filter((w) => w.length >= 3);
        spans.forEach((sp, sIdx) => {
          const st = sp.str.trim().toLowerCase();
          if (!st || st.length < 2) return;
          const hit = needle.includes(st) && (st.length >= 4 || words.includes(st));
          if (hit) {
            rendered.push({
              key: `${h.id}-fb-${sIdx}`,
              color,
              rect: {
                x: (sp.left / dims.w) * 100,
                y: (sp.top / dims.h) * 100,
                w: (sp.width / dims.w) * 100,
                h: ((sp.fontSize * 1.18) / dims.h) * 100,
              },
            });
          }
        });
      }
    }
    return rendered;
  }, [highlights, pageNumber, spans, dims.w, dims.h]);

  return (
    <div
      className={`pdf-page-frame pdf-theme-${theme}`}
      data-pdf-page={pageNumber}
      style={{
        width: dims.w || undefined,
        height: dims.h || undefined,
        filter: `brightness(${brightness}%)`,
      }}
    >
      <canvas
        ref={canvasRef}
        className="pdf-canvas"
        style={{ width: dims.w || '100%', height: dims.h || '100%' }}
      />
      {/* Visual Saved Highlights Layer (renders directly over PDF pages!) */}
      {pageHighlightOverlays.length > 0 && (
        <div className="pdf-highlight-layer" aria-hidden="true">
          {pageHighlightOverlays.map((hl) => (
            <div
              key={hl.key}
              className="pdf-hl-rect"
              style={{
                left: `${hl.rect.x}%`,
                top: `${hl.rect.y}%`,
                width: `${hl.rect.w}%`,
                height: `${hl.rect.h}%`,
                background: hl.color,
              }}
            />
          ))}
        </div>
      )}
      <div
        className={`pdf-text-layer ${sketchMode ? 'sketch-disabled' : ''}`}
        aria-label={`Page ${pageNumber} text layer`}
      >
        {spans.map((sp, i) => (
          <span
            key={i}
            className={sp.matched ? 'pdf-text-hit' : undefined}
            style={{
              left: `${sp.left}px`,
              top: `${sp.top}px`,
              fontSize: `${sp.fontSize}px`,
              minWidth: `${sp.width}px`,
            }}
          >
            {sp.str}
          </span>
        ))}
      </div>
    </div>
  );
};

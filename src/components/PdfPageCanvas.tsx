import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type {
  HighlightColor,
  HighlightItem,
  HighlightRect,
  PaperTheme,
  PdfFitMode,
  SketchStroke,
} from '../types/sanchaya';
import { buildSmoothSvgPath, isPointNearStroke, resolveStrokePixelWidth } from '../lib/inkUtils';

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
  markupTool?: 'pen' | 'highlighter' | 'eraser';
  markupColor?: string;
  markupWidthPx?: number;
  markerStraight?: boolean;
  pageSketches?: SketchStroke[];
  onAddSketchStroke?: (stroke: SketchStroke) => void;
  onEraseSketch?: (strokeId: string) => void;
  onAutoActivateSketch?: () => void;
  highlights?: HighlightItem[];
  onTapHighlight?: (highlight: HighlightItem) => void;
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

const HL_BORDER: Record<HighlightColor, string> = {
  amber: '#D89B32',
  sage: '#5E8A54',
  indigo: '#4F6BA8',
  terracotta: '#D8522B',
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
  sketchMode = false,
  markupTool = 'pen',
  markupColor = '#D8522B',
  markupWidthPx = 2,
  markerStraight = false,
  pageSketches = [],
  onAddSketchStroke,
  onEraseSketch,
  onAutoActivateSketch,
  highlights = [],
  onTapHighlight,
  highlightQuery,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const inkSvgRef = useRef<SVGSVGElement | null>(null);
  const activeStrokeRef = useRef<SketchStroke | null>(null);
  const renderTaskRef = useRef<PdfRenderTask | null>(null);
  const [dims, setDims] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [spans, setSpans] = useState<TextSpanBox[]>([]);
  const [liveStroke, setLiveStroke] = useState<SketchStroke | null>(null);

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
            probeCanvas.width = 0;
            probeCanvas.height = 0;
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
        const navMem = (navigator as unknown as { deviceMemory?: number }).deviceMemory;
        const isOlderIos = /iPad|iPhone|iPod/i.test(navigator.userAgent || '') && /OS 1[2-6]_/i.test(navigator.userAgent || '');
        const maxDpr = isOlderIos || (typeof navMem === 'number' && navMem <= 3) ? 1.5 : 2.0;
        const maxCanvasPixels = isOlderIos ? 2400000 : 5500000;
        let dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
        const estCssArea = Math.max(1, effPdfW * finalCssScale * effPdfH * finalCssScale);
        if (estCssArea * dpr * dpr > maxCanvasPixels) {
          dpr = Math.max(1, Math.sqrt(maxCanvasPixels / estCssArea));
        }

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

  // Page-anchored drawing handlers (scroll & zoom locked directly to the PDF page!)
  const eraseNear = (px: number, py: number) => {
    if (!onEraseSketch) return;
    for (const st of pageSketches) {
      if (isPointNearStroke(px, py, st, 3.2)) {
        onEraseSketch(st.id);
        return;
      }
    }
  };

  const startPageStroke = (e: React.PointerEvent<Element>) => {
    const isApplePencil = e.pointerType === 'pen';
    if (!sketchMode && !isApplePencil) return;
    if (isApplePencil && !sketchMode && onAutoActivateSketch) {
      onAutoActivateSketch();
    }
    const svg = inkSvgRef.current;
    if (!svg) return;
    e.preventDefault();
    e.stopPropagation();
    try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch {}

    const rect = svg.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100;
    const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 100;

    if (markupTool === 'eraser') {
      eraseNear(x, y);
      activeStrokeRef.current = { id: 'eraser', pageNumber, color: '', width: 0, widthUnit: 'px', points: [{ x, y }] };
      return;
    }

    const isHl = markupTool === 'highlighter';
    const swPx = Math.max(1, Math.min(36, markupWidthPx || (isHl ? 14 : 2)));

    const stroke: SketchStroke = {
      id: `sk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      pageNumber,
      tool: markupTool,
      color: markupColor,
      width: swPx,
      widthUnit: 'px',
      opacity: isHl ? (theme === 'dark' ? 0.38 : 0.34) : 0.96,
      points: [{ x, y }],
    };
    activeStrokeRef.current = stroke;
    setLiveStroke({ ...stroke, points: [{ x, y }] });
  };

  const movePageStroke = (e: React.PointerEvent<Element>) => {
    if (!activeStrokeRef.current || !inkSvgRef.current) return;
    e.preventDefault();
    const rect = inkSvgRef.current.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100;
    const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 100;
    if (activeStrokeRef.current.id === 'eraser') {
      eraseNear(x, y);
      return;
    }
    const pts = activeStrokeRef.current.points;
    if (activeStrokeRef.current.tool === 'highlighter' && markerStraight && pts.length >= 1) {
      const origin = pts[0];
      const dx = Math.abs(x - origin.x);
      const dy = Math.abs(y - origin.y);
      const snapped = dx >= dy ? { x, y: origin.y } : { x: origin.x, y };
      activeStrokeRef.current.points = [origin, snapped];
      setLiveStroke({ ...activeStrokeRef.current, points: [origin, snapped] });
      return;
    }
    const prev = pts[pts.length - 1];
    if (prev && Math.hypot(x - prev.x, y - prev.y) < 0.12) return;
    pts.push({ x, y });
    setLiveStroke({ ...activeStrokeRef.current, points: [...pts] });
  };

  const endPageStroke = () => {
    if (activeStrokeRef.current && activeStrokeRef.current.id !== 'eraser' && activeStrokeRef.current.points.length >= 1) {
      onAddSketchStroke?.({ ...activeStrokeRef.current, points: [...activeStrokeRef.current.points] });
    }
    activeStrokeRef.current = null;
    setLiveStroke(null);
  };

  // Saved highlight overlays (supports both Color Highlight & Underline + tappable for edit/delete)
  const pageHighlightOverlays = useMemo(() => {
    const pageHls = highlights.filter((h) => h.pageNumber === pageNumber);
    const rendered: Array<{ key: string; highlight: HighlightItem; rect: HighlightRect }> = [];

    for (const h of pageHls) {
      if (h.rects && h.rects.length > 0) {
        h.rects.forEach((r, idx) => rendered.push({ key: `${h.id}-${idx}`, highlight: h, rect: r }));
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
              highlight: h,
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

  const allStrokes = [...pageSketches, ...(liveStroke ? [liveStroke] : [])];

  return (
    <div
      className={`pdf-page-frame pdf-theme-${theme}`}
      data-pdf-page={pageNumber}
      style={{
        width: dims.w || undefined,
        height: dims.h || undefined,
        filter: `brightness(${brightness}%)`,
      }}
      onPointerDown={(e) => {
        if (e.pointerType === 'pen' && !sketchMode) startPageStroke(e);
      }}
      onPointerMove={(e) => {
        if (activeStrokeRef.current) movePageStroke(e);
      }}
      onPointerUp={() => {
        if (activeStrokeRef.current) endPageStroke();
      }}
      onPointerCancel={() => {
        if (activeStrokeRef.current) endPageStroke();
      }}
    >
      <canvas
        ref={canvasRef}
        className="pdf-canvas"
        style={{ width: dims.w || '100%', height: dims.h || '100%' }}
      />

      {/* Text Layer */}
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

      {/* Saved Highlights & Underlines Layer (tappable to change color or delete!) */}
      {pageHighlightOverlays.length > 0 && (
        <div className="pdf-highlight-layer">
          {pageHighlightOverlays.map((hl) => {
            const isUnderline = hl.highlight.style === 'underline';
            const fill = HL_RGBA[hl.highlight.color] || HL_RGBA.amber;
            const border = HL_BORDER[hl.highlight.color] || HL_BORDER.amber;
            return (
              <div
                key={hl.key}
                className={`pdf-hl-rect ${isUnderline ? 'is-underline' : ''} ${!sketchMode && onTapHighlight ? 'tappable' : ''}`}
                style={{
                  left: `${hl.rect.x}%`,
                  top: `${hl.rect.y}%`,
                  width: `${hl.rect.w}%`,
                  height: `${hl.rect.h}%`,
                  background: isUnderline ? 'transparent' : fill,
                  borderBottom: isUnderline ? `2.5px solid ${border}` : undefined,
                }}
                onClick={(e) => {
                  if (sketchMode || !onTapHighlight) return;
                  const sel = window.getSelection()?.toString().trim();
                  if (sel && sel.length > 1) return;
                  e.stopPropagation();
                  onTapHighlight(hl.highlight);
                }}
              />
            );
          })}
        </div>
      )}

      {/* Page-Anchored Ink Overlay (Pen marks ?, X, underlines + Translucent Highlighter) */}
      <svg
        ref={inkSvgRef}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className={`pdf-page-ink-svg ${sketchMode ? 'drawing' : ''}`}
        onPointerDown={startPageStroke}
        onPointerMove={movePageStroke}
        onPointerUp={endPageStroke}
        onPointerCancel={endPageStroke}
        onTouchStart={(e) => {
          if (sketchMode) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        {allStrokes.map((st) => {
          const isHl = st.tool === 'highlighter';
          const swPx = resolveStrokePixelWidth(st);
          const d = buildSmoothSvgPath(st.points);
          if (!d) return null;
          return (
            <path
              key={st.id}
              d={d}
              fill="none"
              stroke={st.color}
              strokeWidth={swPx}
              vectorEffect="non-scaling-stroke"
              strokeOpacity={st.opacity ?? (isHl ? (theme === 'dark' ? 0.38 : 0.34) : 0.96)}
              strokeLinecap={isHl ? 'round' : 'round'}
              strokeLinejoin="round"
              style={isHl ? { mixBlendMode: theme === 'dark' ? 'screen' : 'multiply' } : undefined}
            />
          );
        })}
      </svg>
    </div>
  );
};

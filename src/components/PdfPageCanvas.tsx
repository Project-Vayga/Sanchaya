import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';

export type PdfDocHandle = Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>;
type PdfRenderTask = ReturnType<Awaited<ReturnType<PdfDocHandle['getPage']>>['render']>;
import type { PaperTheme } from '../types/sanchaya';

interface PdfPageCanvasProps {
  pdfDoc: PdfDocHandle;
  pageNumber: number;
  maxWidth: number;
  maxHeight: number;
  theme: PaperTheme;
  brightness: number;
  highlightQuery?: string;
  onTextSelect?: (selectedText: string, pageNumber: number) => void;
}

interface TextSpanBox {
  str: string;
  left: number;
  top: number;
  fontSize: number;
  width: number;
  matched: boolean;
}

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

export const PdfPageCanvas: React.FC<PdfPageCanvasProps> = ({
  pdfDoc,
  pageNumber,
  maxWidth,
  maxHeight,
  theme,
  brightness,
  highlightQuery,
  onTextSelect,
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
        const fitScale = Math.min(maxWidth / Math.max(baseVp.width, 1), maxHeight / Math.max(baseVp.height, 1));
        const cssViewport = page.getViewport({ scale: Math.max(0.2, fitScale) });
        const dpr = Math.min(window.devicePixelRatio || 1, 2.25);
        const renderViewport = page.getViewport({ scale: Math.max(0.2, fitScale) * dpr });

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        canvas.width = Math.max(1, Math.floor(renderViewport.width));
        canvas.height = Math.max(1, Math.floor(renderViewport.height));
        setDims({ w: Math.floor(cssViewport.width), h: Math.floor(cssViewport.height) });

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const task = page.render({ canvasContext: ctx, viewport: renderViewport });
        renderTaskRef.current = task;
        await task.promise;
        if (cancelled) return;

        const textContent = await page.getTextContent();
        if (cancelled) return;

        const q = (highlightQuery || '').trim().toLowerCase();
        const boxes: TextSpanBox[] = [];
        for (const rawItem of textContent.items) {
          if ('str' in rawItem && rawItem.str) {
            const tx = multiplyTransform(cssViewport.transform, rawItem.transform);
            const fontSize = Math.max(6, Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || 10);
            const top = tx[5] - fontSize * 0.85;
            const width = Math.max(4, (rawItem.width || 0) * cssViewport.scale);
            boxes.push({
              str: rawItem.str,
              left: tx[4],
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
  }, [pdfDoc, pageNumber, maxWidth, maxHeight, highlightQuery]);

  const handleMouseUp = () => {
    if (!onTextSelect) return;
    const sel = window.getSelection()?.toString().trim();
    if (sel && sel.length > 1) {
      onTextSelect(sel, pageNumber);
    }
  };

  return (
    <div
      className={`pdf-page-frame pdf-theme-${theme}`}
      style={{
        width: dims.w || undefined,
        height: dims.h || undefined,
        filter: `brightness(${brightness}%)`,
      }}
      onMouseUp={handleMouseUp}
      onTouchEnd={handleMouseUp}
    >
      <canvas
        ref={canvasRef}
        className="pdf-canvas"
        style={{ width: dims.w || '100%', height: dims.h || '100%' }}
      />
      <div className="pdf-text-layer" aria-label={`Page ${pageNumber} text layer`}>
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

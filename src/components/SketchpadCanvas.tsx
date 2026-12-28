import React, { useEffect, useRef, useState } from 'react';
import type { SketchStroke } from '../types/sanchaya';

interface SketchpadCanvasProps {
  currentPage: number;
  onSaveSketchNote: (dataUrl: string, pageNumber?: number, title?: string) => void;
}

const PAD_COLORS = [
  { hex: '#1C1E21', label: 'Ink' },
  { hex: '#D8522B', label: 'Terracotta' },
  { hex: '#2E6B3E', label: 'Sage' },
  { hex: '#3B5998', label: 'Indigo' },
  { hex: '#C28A24', label: 'Ochre' },
];

export const SketchpadCanvas: React.FC<SketchpadCanvasProps> = ({
  currentPage,
  onSaveSketchNote,
}) => {
  const [strokes, setStrokes] = useState<SketchStroke[]>([]);
  const [liveStroke, setLiveStroke] = useState<SketchStroke | null>(null);
  const [tool, setTool] = useState<'pen' | 'eraser'>('pen');
  const [color, setColor] = useState<string>('#1C1E21');
  const [size, setSize] = useState<'fine' | 'med' | 'broad'>('med');
  const [attachPage, setAttachPage] = useState(true);
  const [titleInput, setTitleInput] = useState('');

  const svgRef = useRef<SVGSVGElement | null>(null);
  const activeRef = useRef<SketchStroke | null>(null);

  useEffect(() => {
    setLiveStroke(null);
    activeRef.current = null;
  }, [currentPage]);

  const eraseAt = (x: number, y: number) => {
    setStrokes((prev) => prev.filter((st) => !st.points.some((pt) => Math.hypot(pt.x - x, pt.y - y) < 4.2)));
  };

  const getRelPt = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100,
      y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * 100,
    };
  };

  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    e.preventDefault();
    e.stopPropagation();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    const pt = getRelPt(e);
    if (tool === 'eraser') {
      eraseAt(pt.x, pt.y);
      activeRef.current = { id: 'eraser', color: '', width: 0, points: [pt] };
      return;
    }
    const sw = size === 'fine' ? 0.55 : size === 'broad' ? 1.55 : 0.95;
    const st: SketchStroke = {
      id: `pad-${Date.now()}`,
      tool: 'pen',
      color,
      width: sw,
      points: [pt],
    };
    activeRef.current = st;
    setLiveStroke({ ...st, points: [pt] });
  };

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!activeRef.current) return;
    e.preventDefault();
    const pt = getRelPt(e);
    if (activeRef.current.id === 'eraser') {
      eraseAt(pt.x, pt.y);
      return;
    }
    activeRef.current.points.push(pt);
    setLiveStroke({ ...activeRef.current, points: [...activeRef.current.points] });
  };

  const onUp = () => {
    if (activeRef.current && activeRef.current.id !== 'eraser' && activeRef.current.points.length > 1) {
      const done = { ...activeRef.current, points: [...activeRef.current.points] };
      setStrokes((prev) => [...prev, done]);
    }
    activeRef.current = null;
    setLiveStroke(null);
  };

  const handleSave = () => {
    if (strokes.length === 0) return;
    // Rasterize crisp 640x400 PNG with warm Shweta dot-grid paper so thumbnails & PDF exports render cleanly
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 400;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#FAF8F3';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Subtle dot grid
    ctx.fillStyle = 'rgba(28, 30, 33, 0.14)';
    for (let gx = 20; gx < canvas.width; gx += 20) {
      for (let gy = 20; gy < canvas.height; gy += 20) {
        ctx.beginPath();
        ctx.arc(gx, gy, 0.9, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    for (const st of strokes) {
      if (st.points.length < 2) continue;
      ctx.beginPath();
      ctx.strokeStyle = st.color;
      ctx.lineWidth = Math.max(1.8, st.width * 3.8);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      st.points.forEach((pt, idx) => {
        const px = (pt.x / 100) * canvas.width;
        const py = (pt.y / 100) * canvas.height;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }

    const dataUrl = canvas.toDataURL('image/png');
    onSaveSketchNote(dataUrl, attachPage ? currentPage : undefined, titleInput.trim() || undefined);
    setStrokes([]);
    setTitleInput('');
  };

  const allStrokes = [...strokes, ...(liveStroke ? [liveStroke] : [])];

  return (
    <div className="sketchpad-box">
      <div className="sketchpad-bar">
        <button type="button" className={`dock-mini ${tool === 'pen' ? 'active' : ''}`} onClick={() => setTool('pen')}>
          ✎ Pen
        </button>
        <button type="button" className={`dock-mini ${tool === 'eraser' ? 'active' : ''}`} onClick={() => setTool('eraser')}>
          ⌫ Erase
        </button>
        {(['fine', 'med', 'broad'] as const).map((s) => (
          <button key={s} type="button" className={`dock-mini ${size === s ? 'active' : ''}`} onClick={() => setSize(s)}>
            {s === 'fine' ? 'S' : s === 'med' ? 'M' : 'L'}
          </button>
        ))}
        <button
          type="button"
          className="dock-mini"
          disabled={strokes.length === 0}
          onClick={() => setStrokes((prev) => prev.slice(0, -1))}
        >
          ↶
        </button>
        <button
          type="button"
          className="dock-mini"
          disabled={strokes.length === 0}
          onClick={() => setStrokes([])}
        >
          Clear
        </button>
      </div>

      <div className="sketchpad-colors">
        {PAD_COLORS.map((c) => (
          <button
            key={c.hex}
            type="button"
            className={`color-dot ${color === c.hex && tool === 'pen' ? 'selected-dot' : ''}`}
            style={{ background: c.hex, width: 20, height: 20 }}
            title={c.label}
            onClick={() => {
              setColor(c.hex);
              setTool('pen');
            }}
          />
        ))}
      </div>

      <div className="sketchpad-canvas-wrap">
        <svg
          ref={svgRef}
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="sketchpad-svg"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
        >
          {allStrokes.map((st) => (
            <polyline
              key={st.id}
              fill="none"
              stroke={st.color}
              strokeWidth={st.width}
              strokeLinecap="round"
              strokeLinejoin="round"
              points={st.points.map((pt) => `${pt.x},${pt.y}`).join(' ')}
            />
          ))}
        </svg>
        {allStrokes.length === 0 && (
          <span className="sketchpad-hint">Write or draw with finger or stylus…</span>
        )}
      </div>

      <input
        className="note-composer-input"
        style={{ padding: '6px 9px', fontSize: 12.5 }}
        value={titleInput}
        onChange={(e) => setTitleInput(e.target.value)}
        placeholder="Optional sketch label (e.g., Ring-3 Diagram)…"
      />

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <label className="checkbox-row" style={{ fontSize: 11.5, color: '#d8d2c6' }}>
          <input type="checkbox" checked={attachPage} onChange={(e) => setAttachPage(e.target.checked)} />
          <span>Page {currentPage}</span>
        </label>
        <button
          type="button"
          className="primary-btn"
          style={{ padding: '6px 12px', fontSize: 12 }}
          disabled={strokes.length === 0}
          onClick={handleSave}
        >
          Save Sketch Note
        </button>
      </div>
    </div>
  );
};

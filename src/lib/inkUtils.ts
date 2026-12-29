import type { SketchStroke } from '../types/sanchaya';

/**
 * Resolves a stroke's true screen pixel width for `vector-effect="non-scaling-stroke"`.
 * New v1.0.19+ strokes store exact CSS pixels (`widthUnit: 'px'`).
 * Older pre-v1.0.19 percentage strokes are mapped cleanly to sensible pixel equivalents.
 */
export function resolveStrokePixelWidth(st: SketchStroke): number {
  const isHl = st.tool === 'highlighter';
  if (st.widthUnit === 'px') {
    return Math.max(1, Math.min(36, st.width || (isHl ? 14 : 2)));
  }
  const raw = st.width || (isHl ? 2.6 : 0.48);
  if (isHl) {
    return Math.max(10, Math.min(24, Number((raw * 5.2).toFixed(1))));
  }
  return Math.max(1.5, Math.min(5.0, Number((raw * 4.2).toFixed(1))));
}

/**
 * Builds a smooth quadratic Bezier SVG path string from percentage points.
 * Handles single-point taps cleanly so dots (like the dot under `?` or `!`) render crisply.
 */
export function buildSmoothSvgPath(points: Array<{ x: number; y: number }>): string {
  const n = points.length;
  if (n === 0) return '';
  if (n === 1) {
    const p = points[0];
    return `M ${p.x.toFixed(2)} ${p.y.toFixed(2)} L ${(p.x + 0.04).toFixed(2)} ${(p.y + 0.04).toFixed(2)}`;
  }
  if (n === 2) {
    return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)} L ${points[1].x.toFixed(2)} ${points[1].y.toFixed(2)}`;
  }

  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 1; i < n - 1; i++) {
    const cur = points[i];
    const next = points[i + 1];
    const midX = (cur.x + next.x) / 2;
    const midY = (cur.y + next.y) / 2;
    d += ` Q ${cur.x.toFixed(2)} ${cur.y.toFixed(2)} ${midX.toFixed(2)} ${midY.toFixed(2)}`;
  }
  const last = points[n - 1];
  d += ` L ${last.x.toFixed(2)} ${last.y.toFixed(2)}`;
  return d;
}

function distPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Hit-tests eraser touch against all stroke segments (works on long straight highlighter bars too!).
 */
export function isPointNearStroke(
  px: number,
  py: number,
  st: SketchStroke,
  thresholdPct = 3.2
): boolean {
  const pts = st.points;
  if (!pts || pts.length === 0) return false;
  if (pts.length === 1) {
    return Math.hypot(pts[0].x - px, pts[0].y - py) < thresholdPct;
  }
  for (let i = 0; i < pts.length - 1; i++) {
    if (distPointToSegment(px, py, pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y) < thresholdPct) {
      return true;
    }
  }
  return false;
}

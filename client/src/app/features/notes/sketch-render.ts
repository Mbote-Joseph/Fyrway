/** Canvas rendering + PNG/PDF export for vector sketches (browser only). */
import type { SketchData, Stroke } from '../../core/model/types';
import { imagePdf } from '../../core/domain/export';

export const HIGHLIGHTER_ALPHA = 0.35;
export const HIGHLIGHTER_WIDTH_FACTOR = 3;

/** Draw one stroke with midpoint quadratic smoothing and pressure-varying width. */
export function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke) {
  const pts = s.points;
  if (!pts.length) return;
  const hl = s.tool === 'highlighter';
  ctx.save();
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineCap = hl ? 'square' : 'round';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = hl ? HIGHLIGHTER_ALPHA : 1;
  const w = (p: number) => (hl ? s.width * HIGHLIGHTER_WIDTH_FACTOR : s.width * (0.5 + p));
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, w(pts[0].p) / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  if (hl) {
    // Single path so overlaps don't darken the highlighter.
    ctx.lineWidth = w(0.5);
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i].x + pts[i + 1].x) / 2;
      const my = (pts[i].y + pts[i + 1].y) / 2;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
    ctx.restore();
    return;
  }
  let px = pts[0].x;
  let py = pts[0].y;
  for (let i = 1; i < pts.length; i++) {
    const cur = pts[i];
    const next = pts[i + 1];
    const ex = next ? (cur.x + next.x) / 2 : cur.x;
    const ey = next ? (cur.y + next.y) / 2 : cur.y;
    ctx.lineWidth = w(cur.p);
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.quadraticCurveTo(cur.x, cur.y, ex, ey);
    ctx.stroke();
    px = ex;
    py = ey;
  }
  ctx.restore();
}

export function drawSketch(ctx: CanvasRenderingContext2D, sketch: SketchData, background: string | null) {
  if (background) {
    ctx.save();
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, sketch.width, sketch.height);
    ctx.restore();
  }
  for (const s of sketch.strokes) drawStroke(ctx, s);
}

/** Render the sketch to an offscreen canvas `targetWidth` px wide (white background). */
export function renderToCanvas(sketch: SketchData, targetWidth: number): HTMLCanvasElement {
  const scale = targetWidth / sketch.width;
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(sketch.width * scale));
  c.height = Math.max(1, Math.round(sketch.height * scale));
  const ctx = c.getContext('2d') as CanvasRenderingContext2D;
  ctx.scale(scale, scale);
  drawSketch(ctx, sketch, '#FFFFFF');
  return c;
}

/** Small PNG preview (≤ 480 px wide) for lists and search results. */
export function previewDataUrl(sketch: SketchData, maxWidth = 480): string {
  return renderToCanvas(sketch, Math.min(maxWidth, sketch.width)).toDataURL('image/png');
}

export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Full-resolution PNG export (2x the logical size, capped at 3000 px). */
export function sketchPng(sketch: SketchData): Uint8Array {
  return dataUrlToBytes(renderToCanvas(sketch, Math.min(3000, sketch.width * 2)).toDataURL('image/png'));
}

/** Printable A4 PDF (domain `imagePdf`) with the sketch fitted to the page. */
export function sketchPdf(sketch: SketchData, title: string): Uint8Array {
  const c = renderToCanvas(sketch, Math.min(2400, sketch.width * 2));
  return imagePdf({ title: title || 'Sketch', pngDataUrl: c.toDataURL('image/png'), width: c.width, height: c.height });
}

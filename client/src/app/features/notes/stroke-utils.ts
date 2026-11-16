/**
 * Pure helpers for vector sketch strokes (no DOM). Strokes are stored in
 * sketch coordinates, quantized to 1 decimal place, with bounded payloads.
 */
import type { SketchData, Stroke, StrokePoint } from '../../core/model/types';

/** Cap per stroke; longer input continues in a new stroke. */
export const MAX_POINTS_PER_STROKE = 1500;
/** Cap per sketch. */
export const MAX_STROKES = 1500;
/** Soft size budget for a sketch payload (bytes of JSON). */
export const MAX_SKETCH_BYTES = 2_000_000;
export const DEFAULT_SKETCH_SIZE = { width: 1200, height: 800 };

export function emptySketch(): SketchData {
  return { width: DEFAULT_SKETCH_SIZE.width, height: DEFAULT_SKETCH_SIZE.height, strokes: [] };
}

export function q1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Quantize a point: coords to 1 decimal, pressure to 2 decimals, clamped 0..1. */
export function quantizePoint(p: StrokePoint): StrokePoint {
  const pr = Number.isFinite(p.p) ? Math.min(1, Math.max(0, p.p)) : 0.5;
  return { x: q1(p.x), y: q1(p.y), p: Math.round(pr * 100) / 100 };
}

/** Pressure to use for a pointer event: real pressure for pens (or when reported), else 0.5. */
export function pointerPressure(pointerType: string, pressure: number): number {
  if (pointerType === 'pen') return pressure > 0 ? pressure : 0.5;
  // Mouse reports 0.5 while pressed; touch usually reports 0 or 1 without real force.
  if (pressure > 0 && pressure !== 0.5 && pressure !== 1) return pressure;
  return 0.5;
}

/**
 * Exponential smoothing of an incoming point toward the previous one.
 * `amount` 0 = raw input, 1 = strongest smoothing.
 */
export function smoothPoint(prev: StrokePoint | undefined, next: StrokePoint, amount: number): StrokePoint {
  if (!prev) return next;
  const a = Math.min(0.85, Math.max(0, amount) * 0.7);
  return { x: prev.x + (next.x - prev.x) * (1 - a), y: prev.y + (next.y - prev.y) * (1 - a), p: next.p };
}

/** Skip points closer than `minDist` to the last kept point (reduces payload). */
export function shouldAddPoint(last: StrokePoint | undefined, p: StrokePoint, minDist = 0.6): boolean {
  if (!last) return true;
  return Math.hypot(p.x - last.x, p.y - last.y) >= minDist;
}

/** Distance from point to segment ab. */
export function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** True when (x, y) within `radius` (+ half stroke width) touches the stroke. */
export function hitStroke(stroke: Stroke, x: number, y: number, radius: number): boolean {
  const r = radius + stroke.width / 2;
  const pts = stroke.points;
  if (pts.length === 1) return Math.hypot(pts[0].x - x, pts[0].y - y) <= r;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (distToSegment(x, y, a.x, a.y, b.x, b.y) <= r) return true;
  }
  return false;
}

/** Ids of strokes hit at (x, y). */
export function strokesHit(strokes: readonly Stroke[], x: number, y: number, radius: number): string[] {
  return strokes.filter((s) => hitStroke(s, x, y, radius)).map((s) => s.id);
}

/** Enforce bounds on a sketch: quantize, drop empty strokes, cap points and stroke count. */
export function boundSketch(s: SketchData): SketchData {
  const strokes = s.strokes
    .filter((st) => st.points.length > 0)
    .slice(-MAX_STROKES)
    .map((st) => ({
      ...st,
      width: q1(Math.max(0.5, Math.min(80, st.width))),
      points: st.points.slice(0, MAX_POINTS_PER_STROKE).map(quantizePoint),
    }));
  return { width: Math.round(s.width), height: Math.round(s.height), strokes };
}

/** Approximate stored size (JSON bytes). */
export function sketchBytes(s: SketchData | null | undefined): number {
  if (!s) return 0;
  return new TextEncoder().encode(JSON.stringify(s)).length;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function strokeCountLabel(n: number): string {
  return `${n} ${n === 1 ? 'stroke' : 'strokes'}`;
}

/** Bounding box of all strokes (sketch coords), or null when empty. */
export function sketchBounds(s: SketchData): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const st of s.strokes)
    for (const p of st.points) {
      minX = Math.min(minX, p.x - st.width);
      minY = Math.min(minY, p.y - st.width);
      maxX = Math.max(maxX, p.x + st.width);
      maxY = Math.max(maxY, p.y + st.width);
    }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

/** Safe download filename: letters, digits, dash, underscore, dot; never empty. */
export function safeFilename(name: string, fallback = 'file'): string {
  const cleaned = (name || '')
    .normalize('NFKD')
    .replace(/[^\w.\- ]+/g, '')
    .replace(/\s+/g, '-')
    .replace(/^\.+/, '')
    .slice(0, 120);
  return cleaned || fallback;
}

/** Parse "a, b ,c" into unique trimmed tags. */
export function parseTags(text: string): string[] {
  return [...new Set(text.split(',').map((t) => t.trim()).filter(Boolean))];
}

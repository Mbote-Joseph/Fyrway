import { describe, expect, it } from 'vitest';
import type { Stroke } from '../../core/model/types';
import {
  MAX_POINTS_PER_STROKE,
  MAX_STROKES,
  boundSketch,
  hitStroke,
  parseTags,
  pointerPressure,
  quantizePoint,
  safeFilename,
  shouldAddPoint,
  smoothPoint,
  strokeCountLabel,
  strokesHit,
} from './stroke-utils';

const stroke = (id: string, pts: [number, number][], width = 4): Stroke => ({
  id,
  tool: 'pen',
  color: '#211725',
  width,
  points: pts.map(([x, y]) => ({ x, y, p: 0.5 })),
});

describe('stroke-utils', () => {
  it('quantizes coords to 1 decimal and clamps pressure', () => {
    expect(quantizePoint({ x: 1.234, y: 9.876, p: 1.7 })).toEqual({ x: 1.2, y: 9.9, p: 1 });
    expect(quantizePoint({ x: 0, y: 0, p: Number.NaN }).p).toBe(0.5);
  });

  it('uses pen pressure, else 0.5', () => {
    expect(pointerPressure('pen', 0.8)).toBe(0.8);
    expect(pointerPressure('pen', 0)).toBe(0.5);
    expect(pointerPressure('mouse', 0.5)).toBe(0.5);
    expect(pointerPressure('touch', 0)).toBe(0.5);
    expect(pointerPressure('touch', 1)).toBe(0.5);
    expect(pointerPressure('touch', 0.3)).toBe(0.3);
  });

  it('smooths toward previous point and filters tiny moves', () => {
    const s = smoothPoint({ x: 0, y: 0, p: 0.5 }, { x: 10, y: 0, p: 0.5 }, 1);
    expect(s.x).toBeGreaterThan(0);
    expect(s.x).toBeLessThan(10);
    expect(smoothPoint(undefined, { x: 3, y: 3, p: 0.5 }, 1)).toEqual({ x: 3, y: 3, p: 0.5 });
    expect(shouldAddPoint({ x: 0, y: 0, p: 0.5 }, { x: 0.1, y: 0.1, p: 0.5 })).toBe(false);
    expect(shouldAddPoint({ x: 0, y: 0, p: 0.5 }, { x: 2, y: 0, p: 0.5 })).toBe(true);
  });

  it('hit-tests strokes by segment distance', () => {
    const a = stroke('a', [[0, 0], [100, 0]]);
    const b = stroke('b', [[0, 50], [100, 50]]);
    expect(hitStroke(a, 50, 3, 2)).toBe(true);
    expect(hitStroke(a, 50, 20, 2)).toBe(false);
    expect(strokesHit([a, b], 50, 49, 2)).toEqual(['b']);
    expect(hitStroke(stroke('dot', [[5, 5]]), 6, 6, 1)).toBe(true);
  });

  it('bounds sketches (caps points and strokes, drops empty strokes)', () => {
    const long = stroke('long', Array.from({ length: MAX_POINTS_PER_STROKE + 50 }, (_, i) => [i + 0.123, 1] as [number, number]));
    const many = Array.from({ length: MAX_STROKES + 5 }, (_, i) => stroke(`s${i}`, [[i, i]]));
    const out = boundSketch({ width: 1200.4, height: 800, strokes: [long, stroke('empty', []), ...many] });
    expect(out.strokes.length).toBe(MAX_STROKES);
    expect(out.width).toBe(1200);
    const out2 = boundSketch({ width: 100, height: 100, strokes: [long] });
    expect(out2.strokes[0].points.length).toBe(MAX_POINTS_PER_STROKE);
    expect(out2.strokes[0].points[0].x).toBe(0.1);
  });

  it('formats labels and sanitizes filenames and tags', () => {
    expect(strokeCountLabel(1)).toBe('1 stroke');
    expect(strokeCountLabel(3)).toBe('3 strokes');
    expect(safeFilename('../../etc/pa ss<wd>.png')).toBe('etcpa-sswd.png');
    expect(safeFilename('***')).toBe('file');
    expect(parseTags(' a, b,,a ,c')).toEqual(['a', 'b', 'c']);
  });
});

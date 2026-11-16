import '@angular/compiler';
import { describe, expect, it } from 'vitest';
import { countDemoIds, demoKey, mergeDemoIds, parseDemoIds, shiftDate } from './demo-data.service';

describe('demo id tracking', () => {
  it('merges without duplicates and counts', () => {
    const m = mergeDemoIds({ task: ['a', 'b'] }, { task: ['b', 'c'], client: ['x'] });
    expect(m).toEqual({ task: ['a', 'b', 'c'], client: ['x'] });
    expect(countDemoIds(m)).toBe(4);
  });
  it('parses defensively', () => {
    expect(parseDemoIds(null)).toEqual({});
    expect(parseDemoIds('garbage')).toEqual({});
    expect(parseDemoIds('[1]')).toEqual({});
    expect(parseDemoIds('{"task":["a"]}')).toEqual({ task: ['a'] });
    expect(demoKey('w1')).toBe('demo:ids:w1');
  });
  it('shifts calendar dates across month ends', () => {
    expect(shiftDate('2026-11-30', 1)).toBe('2026-12-01');
    expect(shiftDate('2026-03-01', -1)).toBe('2026-02-28');
  });
});

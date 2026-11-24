import { describe, expect, it } from 'vitest';
import { makeTask } from './planning-fixtures';
import { averageText, completedByDay, countFromDate, countFromSetting, doneSince, lastWeekSentence, taskCounts, weekStart, weekStats, weekTarget } from './productivity';

const cal = { workingDays: [1, 2, 3, 4, 5], holidays: [] as string[] };
/** Local noon, so the day is the same in every time zone. */
const at = (d: string) => new Date(`${d}T12:00:00`).toISOString();
const done = (d: string | null, o = {}) => makeTask({ status: 'done', completedAt: d ? at(d) : null, createdAt: at('2026-10-01'), ...o });

describe('count from', () => {
  it('accepts presets and past dates, else the last 7 days', () => {
    const t = '2026-11-24';
    expect(countFromSetting('month', t)).toBe('month');
    expect(countFromSetting('2026-11-01', t)).toBe('2026-11-01');
    for (const bad of [undefined, 5, '', 'ever', '2026-02-31', '2026-11-25']) expect(countFromSetting(bad, t)).toBe('last7');
  });

  it('starts each period on the right day', () => {
    const from = (c: Parameters<typeof countFromDate>[0]) => countFromDate(c, '2026-11-24');
    expect([from('last7'), from('week'), from('month'), from('last30'), from('year'), from('all'), from('2026-11-10')])
      .toEqual(['2026-11-18', '2026-11-23', '2026-11-01', '2026-10-26', '2026-01-01', null, '2026-11-10']);
    expect(weekStart('2026-11-29')).toBe('2026-11-23'); // Sunday belongs to the week before it
  });

  it('counts completed and added from that day, on the local calendar', () => {
    const tasks = [
      done('2026-11-18'), done('2026-11-17'), done(null),
      makeTask({ status: 'ready', createdAt: at('2026-11-20') }),
      makeTask({ status: 'cancelled', createdAt: at('2026-11-20') }),
    ];
    expect(taskCounts(tasks, '2026-11-18')).toEqual({ completed: 1, added: 1 });
    expect(taskCounts(tasks, null)).toEqual({ completed: 3, added: 4 });
    expect(doneSince(makeTask({ status: 'ready', completedAt: at('2026-11-18') }), null)).toBe(false);
    expect(doneSince(done(null), '2026-11-18')).toBe(false);
    const edge = makeTask({ status: 'done', completedAt: new Date('2026-11-17T23:59:59').toISOString() });
    expect(doneSince(edge, '2026-11-18')).toBe(false);
    expect(doneSince(edge, '2026-11-17')).toBe(true);
  });
});

describe('week against the week before', () => {
  const days = (o: Record<string, number>) => new Map(Object.entries(o));

  it('averages the previous Monday to Sunday over its working days', () => {
    const by = days({ '2026-11-15': 9, '2026-11-16': 4, '2026-11-20': 6, '2026-11-22': 2, '2026-11-23': 3, '2026-11-24': 1 });
    const s = weekStats(by, '2026-11-24', cal);
    expect(s).toMatchObject({ lastWeek: 12, lastAverage: 2.4, lastFrom: '2026-11-16', lastTo: '2026-11-22', thisWeek: 4, thisAverage: 2, today: 1 });
    expect(lastWeekSentence(s)).toBe('Last week: 12 tasks finished, an average of 2.4 a working day.');
    expect(weekTarget(s)).toBe('Finish 9 more this week to beat last week’s total.');
  });

  it('leaves out holidays and copes with weekends and no working days', () => {
    const by = days({ '2026-11-16': 8, '2026-11-28': 2 });
    expect(weekStats(by, '2026-11-24', { ...cal, holidays: ['2026-11-18'] }).lastAverage).toBe(2);
    expect(weekStats(by, '2026-11-24', { workingDays: [], holidays: [] }).lastAverage).toBeCloseTo(8 / 7);
    expect(weekStats(by, '2026-11-28', { workingDays: [6], holidays: [] }).thisAverage).toBe(2);
    // Saturday-only worker on a Monday: no working day has passed yet.
    expect(weekStats(days({ '2026-11-23': 1 }), '2026-11-23', { workingDays: [6], holidays: [] }).thisAverage).toBe(1);
  });

  it('says what comes next', () => {
    const s = (lastWeek: number, thisWeek: number) => ({ ...weekStats(new Map(), '2026-11-24', cal), lastWeek, thisWeek });
    expect(weekTarget(s(0, 0))).toContain('Finish one task');
    expect(weekTarget(s(0, 2))).toContain('raises your average');
    expect(weekTarget(s(3, 3))).toContain('matched');
    expect(weekTarget(s(3, 5))).toContain('2 ahead');
    expect(lastWeekSentence({ lastWeek: 0, lastAverage: 0 })).toBe('No tasks finished last week.');
    expect(lastWeekSentence({ lastWeek: 1, lastAverage: 0.2 })).toContain('1 task finished');
    expect([averageText(2), averageText(2.44)]).toEqual(['2', '2.4']);
  });

  it('only counts completed tasks with a known day', () => {
    expect([...completedByDay([done('2026-11-18'), done('2026-11-18'), done(null), makeTask({ status: 'ready' })])]).toEqual([['2026-11-18', 2]]);
  });
});

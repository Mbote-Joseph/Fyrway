import { describe, expect, it } from 'vitest';
import type { LearningObjective, PracticeEntry, Skill } from '../model/types';
import {
  addDays, dueState, formatMinutes, learningSummary, levelLabel, objectiveProgress, practiceStreak, skillProgress, sortObjectives,
  statusAfterActivity, weekStart, weeklyMinutes, withLevel,
} from './learning';

const base = { workspaceId: 'w', createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', version: 0, deletedAt: null };
const entry = (date: string, minutes: number): PracticeEntry => ({ id: date + minutes, date, minutes, note: '' });
const skill = (over: Partial<Skill> = {}): Skill => ({
  ...base, id: 's', name: 'Stats', category: '', description: '', level: 1, targetLevel: 3, status: 'active', log: [], ...over,
});
const objective = (over: Partial<LearningObjective> = {}): LearningObjective => ({
  ...base, id: 'o' + Math.random(), title: 'O', outcome: '', status: 'not_started', skillIds: [], criteria: [], resources: [],
  reflection: '', taskIds: [], ...over,
});
const TODAY = '2026-11-18'; // Wednesday

describe('learning', () => {
  it('labels levels and measures progress to target', () => {
    expect(levelLabel(0)).toBe('Not yet');
    expect(levelLabel(3)).toBe('Competent');
    expect(levelLabel(9)).toBe('Expert');
    expect(skillProgress({ level: 1, targetLevel: 4 })).toBe(0.25);
    expect(skillProgress({ level: 5, targetLevel: 4 })).toBe(1);
    expect(skillProgress({ level: 0, targetLevel: 0 })).toBe(1);
  });

  it('counts a practice streak ending today or yesterday', () => {
    const log = [entry('2026-11-18', 20), entry('2026-11-17', 10), entry('2026-11-16', 5), entry('2026-11-14', 30)];
    expect(practiceStreak(log, TODAY)).toBe(3);
    expect(practiceStreak(log.slice(1), TODAY)).toBe(2); // not practised yet today: streak still alive
    expect(practiceStreak(log.slice(2), TODAY)).toBe(0);
    expect(practiceStreak([entry('2026-11-18', 0)], TODAY)).toBe(0); // level changes are not practice
  });

  it('works out due states for open work only', () => {
    expect(dueState('2026-11-10', true, TODAY)).toBe('overdue');
    expect(dueState('2026-11-25', true, TODAY)).toBe('due_soon');
    expect(dueState('2026-12-25', true, TODAY)).toBe('scheduled');
    expect(dueState('2026-11-10', false, TODAY)).toBe('none');
    expect(dueState(null, true, TODAY)).toBe('none');
  });

  it('tracks objective progress from success criteria', () => {
    const crit = (done: boolean) => ({ id: String(Math.random()), text: 'c', done });
    expect(objectiveProgress(objective())).toBeNull();
    expect(objectiveProgress(objective({ criteria: [crit(true), crit(false), crit(false), crit(true)] }))).toBe(0.5);
    expect(objectiveProgress(objective({ status: 'achieved' }))).toBe(1);
    expect(statusAfterActivity(objective())).toBe('in_progress');
    expect(statusAfterActivity(objective({ status: 'achieved' }))).toBe('achieved');
  });

  it('logs level changes and marks a skill achieved at its target (and active again below it)', () => {
    const up = withLevel(skill({ level: 2 }), 3, TODAY, 'e1');
    expect(up).toMatchObject({ level: 3, status: 'achieved' });
    expect(up.log[0]).toMatchObject({ minutes: 0, levelFrom: 2, levelTo: 3, note: 'Level Advanced beginner → Competent' });
    const down = withLevel(skill({ level: 3, status: 'achieved' }), 2, TODAY, 'e2');
    expect(down.status).toBe('active');
    expect(withLevel(skill({ status: 'paused' }), 2, TODAY, 'e3').status).toBe('paused');
    expect(withLevel(skill(), 8, TODAY, 'e4').level).toBe(5);
  });

  it('summarises the week, last week, due work and achievements', () => {
    expect(weekStart(TODAY)).toBe('2026-11-16');
    expect(weekStart('2026-11-22')).toBe('2026-11-16'); // Sunday belongs to the week that started Monday
    const skills = [
      skill({ log: [entry('2026-11-16', 30), entry('2026-11-18', 15), entry('2026-11-12', 60)] }),
      skill({ id: 's2', level: 3, targetLevel: 3, status: 'achieved', log: [entry('2026-11-17', 45)] }),
      skill({ id: 's3', status: 'paused' }),
    ];
    const objs = [
      objective({ targetDate: '2026-11-01' }),
      objective({ status: 'in_progress', targetDate: '2026-11-20' }),
      objective({ status: 'achieved', achievedAt: '2026-11-05T10:00:00Z', targetDate: '2026-11-01' }),
      objective({ status: 'achieved', achievedAt: '2026-09-01T10:00:00Z' }),
      objective({ status: 'dropped' }),
    ];
    expect(learningSummary(skills, objs, TODAY)).toEqual({
      openObjectives: 2, overdue: 1, dueSoon: 1, achievedLast30: 1, minutesThisWeek: 90, minutesLastWeek: 60,
      streak: 3, skillsAtTarget: 1, activeSkills: 1,
    });
    const weeks = weeklyMinutes(skills, TODAY, 3);
    expect(weeks).toEqual([{ week: '2026-11-02', minutes: 0 }, { week: '2026-11-09', minutes: 60 }, { week: '2026-11-16', minutes: 90 }]);
  });

  it('sorts objectives by status then urgency', () => {
    const list = [
      objective({ title: 'later', targetDate: '2027-01-01' }),
      objective({ title: 'done', status: 'achieved' }),
      objective({ title: 'late', targetDate: '2026-11-01' }),
      objective({ title: 'doing', status: 'in_progress' }),
      objective({ title: 'undated' }),
    ];
    expect(sortObjectives(list, TODAY).map((o) => o.title)).toEqual(['doing', 'late', 'later', 'undated', 'done']);
  });

  it('formats minutes and dates', () => {
    expect(formatMinutes(0)).toBe('0 min');
    expect(formatMinutes(45)).toBe('45 min');
    expect(formatMinutes(120)).toBe('2 h');
    expect(formatMinutes(135)).toBe('2 h 15 min');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

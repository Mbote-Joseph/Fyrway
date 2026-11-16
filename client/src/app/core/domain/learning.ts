/**
 * Skills and learning objectives: levels, progress, due states, practice streaks and the
 * weekly practice summary. Pure functions (dates are local ISO days `YYYY-MM-DD`).
 */
import type { LearningObjective, ObjectiveStatus, PracticeEntry, Skill, SkillLevel } from '../model/types';

export const SKILL_LEVELS: readonly { level: SkillLevel; label: string; hint: string }[] = [
  { level: 0, label: 'Not yet', hint: 'Not started' },
  { level: 1, label: 'Novice', hint: 'Follows steps and rules' },
  { level: 2, label: 'Advanced beginner', hint: 'Handles simple cases alone' },
  { level: 3, label: 'Competent', hint: 'Plans and delivers routine work' },
  { level: 4, label: 'Proficient', hint: 'Sees the big picture, adapts' },
  { level: 5, label: 'Expert', hint: 'Works intuitively, teaches others' },
];

export function levelLabel(level: number): string {
  return SKILL_LEVELS[Math.max(0, Math.min(5, Math.round(level)))].label;
}

export const OBJECTIVE_STATUS: Record<ObjectiveStatus, { label: string; cls: string }> = {
  not_started: { label: 'Not started', cls: 'planned' },
  in_progress: { label: 'In progress', cls: 'active' },
  achieved: { label: 'Achieved', cls: 'done' },
  dropped: { label: 'Dropped', cls: 'blocked' },
};

const DAY = 86_400_000;
const toTime = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
export function addDays(d: string, n: number): string {
  return new Date(toTime(d) + n * DAY).toISOString().slice(0, 10);
}
export function daysFrom(from: string, to: string): number {
  return Math.round((toTime(to) - toTime(from)) / DAY);
}
/** Monday of the ISO week containing `d`. */
export function weekStart(d: string): string {
  const dow = new Date(toTime(d)).getUTCDay(); // 0 Sun … 6 Sat
  return addDays(d, -((dow + 6) % 7));
}

/** Progress towards the target level, 0–1 (1 when the target is reached or there is none above 0). */
export function skillProgress(s: Pick<Skill, 'level' | 'targetLevel'>): number {
  if (s.targetLevel <= 0) return 1;
  return Math.max(0, Math.min(1, s.level / s.targetLevel));
}

export function minutesPractised(log: readonly PracticeEntry[], from?: string, to?: string): number {
  return log.filter((e) => (!from || e.date >= from) && (!to || e.date <= to)).reduce((m, e) => m + (e.minutes > 0 ? e.minutes : 0), 0);
}

export function lastPractised(log: readonly PracticeEntry[]): string | null {
  return log.filter((e) => e.minutes > 0).reduce<string | null>((m, e) => (!m || e.date > m ? e.date : m), null);
}

/**
 * Consecutive days with practice ending today (or yesterday, so the streak isn't
 * "lost" before you have practised today).
 */
export function practiceStreak(logs: readonly PracticeEntry[], today: string): number {
  const days = new Set(logs.filter((e) => e.minutes > 0).map((e) => e.date));
  let d = days.has(today) ? today : addDays(today, -1);
  let n = 0;
  while (days.has(d)) {
    n++;
    d = addDays(d, -1);
  }
  return n;
}

export type DueState = 'overdue' | 'due_soon' | 'scheduled' | 'none';

/** Due state of an open objective or active skill target (achieved/dropped/paused → none). */
export function dueState(targetDate: string | null | undefined, open: boolean, today: string, soonDays = 7): DueState {
  if (!targetDate || !open) return 'none';
  const d = daysFrom(today, targetDate);
  if (d < 0) return 'overdue';
  if (d <= soonDays) return 'due_soon';
  return 'scheduled';
}

export function isObjectiveOpen(o: Pick<LearningObjective, 'status'>): boolean {
  return o.status === 'not_started' || o.status === 'in_progress';
}

/** Share of success criteria met, 0–1; null when there are none. */
export function objectiveProgress(o: Pick<LearningObjective, 'criteria' | 'status'>): number | null {
  if (o.status === 'achieved') return 1;
  if (!o.criteria.length) return null;
  return o.criteria.filter((c) => c.done).length / o.criteria.length;
}

/** Status after a criterion or practice change: starting work moves "not started" to "in progress". */
export function statusAfterActivity(o: Pick<LearningObjective, 'status'>): ObjectiveStatus {
  return o.status === 'not_started' ? 'in_progress' : o.status;
}

/** Skill state after a level change; reaching the target marks it achieved (and back again when lowered). */
export function withLevel(s: Skill, level: number, date: string, id: string): Pick<Skill, 'level' | 'status' | 'log'> {
  const to = Math.max(0, Math.min(5, Math.round(level))) as SkillLevel;
  const entry: PracticeEntry = { id, date, minutes: 0, note: `Level ${levelLabel(s.level)} → ${levelLabel(to)}`, levelFrom: s.level, levelTo: to };
  const status: Skill['status'] =
    s.targetLevel > 0 && to >= s.targetLevel ? 'achieved' : s.status === 'achieved' ? 'active' : s.status;
  return { level: to, status, log: [...s.log, entry] };
}

export interface LearningSummary {
  openObjectives: number;
  overdue: number;
  dueSoon: number;
  achievedLast30: number;
  minutesThisWeek: number;
  minutesLastWeek: number;
  streak: number;
  skillsAtTarget: number;
  activeSkills: number;
}

export function learningSummary(skills: readonly Skill[], objectives: readonly LearningObjective[], today: string): LearningSummary {
  const ws = weekStart(today);
  const logs = skills.flatMap((s) => s.log);
  const open = objectives.filter(isObjectiveOpen);
  return {
    openObjectives: open.length,
    overdue: open.filter((o) => dueState(o.targetDate, true, today) === 'overdue').length,
    dueSoon: open.filter((o) => dueState(o.targetDate, true, today) === 'due_soon').length,
    achievedLast30: objectives.filter((o) => o.status === 'achieved' && !!o.achievedAt && o.achievedAt.slice(0, 10) >= addDays(today, -30)).length,
    minutesThisWeek: minutesPractised(logs, ws, today),
    minutesLastWeek: minutesPractised(logs, addDays(ws, -7), addDays(ws, -1)),
    streak: practiceStreak(logs, today),
    skillsAtTarget: skills.filter((s) => s.status !== 'paused' && s.targetLevel > 0 && s.level >= s.targetLevel).length,
    activeSkills: skills.filter((s) => s.status === 'active').length,
  };
}

/** Minutes practised per week for the last `weeks` weeks (oldest first). */
export function weeklyMinutes(skills: readonly Skill[], today: string, weeks = 8): { week: string; minutes: number }[] {
  const logs = skills.flatMap((s) => s.log);
  const ws = weekStart(today);
  return Array.from({ length: weeks }, (_, i) => {
    const start = addDays(ws, -7 * (weeks - 1 - i));
    return { week: start, minutes: minutesPractised(logs, start, addDays(start, 6)) };
  });
}

/** "1 h 30 min", "45 min", "0 min". */
export function formatMinutes(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Open objectives sorted by urgency: overdue, due soon, scheduled, undated; then title. */
export function sortObjectives(list: readonly LearningObjective[], today: string): LearningObjective[] {
  const rank: Record<DueState, number> = { overdue: 0, due_soon: 1, scheduled: 2, none: 3 };
  const statusRank: Record<ObjectiveStatus, number> = { in_progress: 0, not_started: 1, achieved: 2, dropped: 3 };
  return [...list].sort(
    (a, b) =>
      statusRank[a.status] - statusRank[b.status] ||
      rank[dueState(a.targetDate, isObjectiveOpen(a), today)] - rank[dueState(b.targetDate, isObjectiveOpen(b), today)] ||
      (a.targetDate ?? '9999').localeCompare(b.targetDate ?? '9999') ||
      a.title.localeCompare(b.title),
  );
}

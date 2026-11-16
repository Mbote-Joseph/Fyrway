import type { Dependency, Issue, Project, ProjectStatus, Risk, Task, WorkspaceSettings } from '../../core/model/types';
import { HealthLevel, ProjectHealth, projectHealth } from '../../core/domain/health';
import { scheduleProject } from '../../core/domain/schedule';

export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  planning: 'Planning',
  active: 'Active',
  on_hold: 'On hold',
  completed: 'Completed',
  archived: 'Archived',
};
export const PROJECT_STATUSES: ProjectStatus[] = ['planning', 'active', 'on_hold', 'completed', 'archived'];

export const HEALTH_UI: Record<HealthLevel, { label: string; cls: string }> = {
  on_track: { label: 'On track', cls: 'in-progress' },
  at_risk: { label: 'At risk', cls: 'due-soon' },
  off_track: { label: 'Off track', cls: 'overdue' },
  not_started: { label: 'Not started', cls: 'planned' },
  done: { label: 'Done', cls: 'done' },
};

/** Health for one project from shared store data (schedule-aware, like the detail page). */
export function healthFor(
  project: Project,
  tasks: Task[],
  deps: Dependency[],
  risks: Risk[],
  issues: Issue[],
  settings: WorkspaceSettings,
  today: string,
): ProjectHealth {
  const live = tasks.filter((t) => !t.archivedAt);
  const dated = live.flatMap((t) => [t.startDate, t.dueDate]).filter((d): d is string => !!d);
  const start = [project.plannedStart, ...dated].filter((d): d is string => !!d).sort()[0] ?? today;
  const schedule = live.length
    ? scheduleProject(live, deps, { workingDays: settings.workingDays, holidays: settings.holidays }, { projectStart: start, today, deadline: project.plannedEnd ?? null })
    : null;
  return projectHealth({ project, tasks: live, deps, schedule, today, risks, issues });
}

/** Group a list by key, keeping first-seen order. */
export function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    const l = m.get(k);
    if (l) l.push(it);
    else m.set(k, [it]);
  }
  return m;
}

/** File-name friendly project name. */
export function slug(s: string | undefined): string {
  return (s ?? 'project').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project';
}

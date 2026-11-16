/**
 * Project templates: the five built-ins, instantiation into WBS nodes + tasks, phase
 * editing helpers (add / remove / reorder without drag), and turning a finished project
 * into a reusable template ("successful practices become templates").
 */
import type {
  ISODate,
  ISODateTime,
  Project,
  ProjectTemplate,
  ProjectType,
  Task,
  TemplatePhase,
  UUID,
  WbsKind,
  WbsNode,
} from '../model/types';
import { DEFAULT_CALENDAR, WorkCalendar, addWorkingDays, nextWorkingDay } from './dates';
import { buildTask, deterministicId } from './task-rules';
import { buildWbsNode } from './wbs';

const SEEDED_AT = '2026-01-01T00:00:00.000Z';

function phase(key: string, title: string, deliverables: string[], tasks: string[], milestone = true, kind: WbsKind = 'phase'): TemplatePhase {
  return { key, title, kind, milestone, deliverables, tasks };
}

function tpl(id: string, name: string, type: ProjectType, description: string, phases: TemplatePhase[]): ProjectTemplate {
  return { id, workspaceId: '*', createdAt: SEEDED_AT, updatedAt: SEEDED_AT, version: 0, deletedAt: null, name, type, description, phases, builtIn: true };
}

/** Id of the one-phase "Start from scratch" template (works with any project type). */
export const BLANK_TEMPLATE_ID = 'tpl-blank';

export const BUILT_IN_TEMPLATES: ProjectTemplate[] = [
  tpl('tpl-freelance', 'Freelance client project', 'freelance', 'From first call to handoff, with a review gate before delivery.', [
    phase('discovery', 'Discovery', ['Discovery notes', 'Goals and constraints'], ['Kickoff call with client', 'Collect existing assets and access', 'Summarize goals and success criteria']),
    phase('proposal', 'Proposal', ['Proposal and estimate', 'Signed agreement'], ['Draft scope and out-of-scope list', 'Estimate effort and price', 'Send proposal for approval']),
    phase('design', 'Design', ['Design concepts', 'Approved design'], ['Sketch options', 'Present concepts to client', 'Revise from feedback']),
    phase('build', 'Build', ['Working build'], ['Set up project workspace', 'Build core features', 'Internal test pass']),
    phase('review', 'Review', ['Client review notes', 'Final fixes'], ['Share build for client review', 'Log and fix feedback', 'Get sign-off']),
    phase('handoff', 'Handoff', ['Delivered files', 'Handoff guide', 'Final invoice'], ['Package deliverables', 'Write handoff notes', 'Send final invoice']),
  ]),
  tpl('tpl-thesis', 'Thesis', 'thesis', 'Proposal to submission, with feedback loops built in.', [
    phase('proposal', 'Proposal', ['Research proposal', 'Supervisor approval'], ['Define research question', 'Draft proposal', 'Meet supervisor to agree scope']),
    phase('literature', 'Literature review', ['Annotated bibliography', 'Literature review chapter'], ['Search databases and collect sources', 'Annotate key papers', 'Write literature review draft']),
    phase('methodology', 'Methodology', ['Methodology chapter', 'Ethics approval (if needed)'], ['Choose methods and justify them', 'Prepare instruments or datasets', 'Submit ethics application']),
    phase('analysis', 'Analysis', ['Results', 'Figures and tables'], ['Collect or generate data', 'Run analysis', 'Interpret results']),
    phase('draft', 'Draft', ['Full thesis draft'], ['Write results and discussion', 'Write introduction and conclusion', 'Format references']),
    phase('feedback', 'Feedback', ['Supervisor feedback log', 'Revised draft'], ['Send draft to supervisor', 'Log feedback and decisions', 'Revise draft']),
    phase('submission', 'Submission', ['Submitted thesis'], ['Final proofread', 'Check formatting rules', 'Submit thesis']),
  ]),
  tpl('tpl-senior', 'Senior project', 'senior', 'Capstone flow from scope to final presentation.', [
    phase('scope', 'Scope', ['Project charter'], ['Pick problem and stakeholders', 'Write scope statement', 'Agree on team roles']),
    phase('requirements', 'Requirements', ['Requirements register', 'Acceptance criteria'], ['Interview stakeholders', 'List requirements with priorities', 'Review requirements with advisor']),
    phase('design', 'Design', ['System design', 'Design review'], ['Draft architecture', 'Design data model and interfaces', 'Hold design review']),
    phase('implementation', 'Implementation', ['Working prototype', 'Source repository'], ['Set up repository and CI', 'Implement core features', 'Weekly demo']),
    phase('validation', 'Validation', ['Test plan', 'Test results'], ['Write test plan from acceptance criteria', 'Run tests and record evidence', 'Fix critical defects']),
    phase('report', 'Report', ['Final report'], ['Draft report', 'Advisor review', 'Finalize report']),
    phase('presentation', 'Presentation', ['Slides', 'Demo'], ['Build slides', 'Rehearse demo', 'Present']),
  ]),
  tpl('tpl-side', 'Side project', 'side', 'Small batches: ship an MVP, learn, iterate.', [
    phase('idea', 'Idea', ['One-page pitch'], ['Write the problem in one sentence', 'List riskiest assumption']),
    phase('mvp', 'MVP', ['Smallest useful version'], ['Cut scope to one core flow', 'Build the core flow', 'Dogfood for a week']),
    phase('launch', 'Launch', ['Public release', 'Launch post'], ['Prepare landing page', 'Publish', 'Share with first users']),
    phase('iterate', 'Iterate', ['Feedback log', 'Next experiment'], ['Collect feedback', 'Pick one improvement', 'Run a time-boxed experiment'], false),
  ]),
  tpl('tpl-personal', 'Personal project', 'personal', 'Plan, do, and reflect — no billing.', [
    phase('plan', 'Plan', ['Goal and why'], ['Write the goal', 'Choose a finish date', 'List first steps'], false),
    phase('do', 'Do', ['Progress check-ins'], ['Do the first step', 'Weekly check-in'], false),
    phase('wrap', 'Wrap up', ['Reflection'], ['Celebrate the finish', 'Note lessons learned'], true),
  ]),
  // Start from scratch: one empty phase. Add phases in the wizard or later in the WBS.
  tpl('tpl-blank', 'Start from scratch', 'side', 'One phase, no example tasks. Add your own tasks and more phases as you go.', [
    phase('phase-1', 'Phase 1', [], [], false),
  ]),
];

export function builtInTemplate(type: ProjectType): ProjectTemplate {
  return BUILT_IN_TEMPLATES.find((t) => t.type === type && t.id !== BLANK_TEMPLATE_ID) as ProjectTemplate;
}

export interface InstantiateContext {
  projectId: UUID;
  workspaceId: UUID;
  /** When given, tasks get TENTATIVE sequential dates (2 working days each) from this date. */
  startDate?: ISODate;
  now: ISODateTime;
  newId: () => string;
  calendar?: WorkCalendar;
  /** Working days per template task when laying out tentative dates (default 2). */
  daysPerTask?: number;
  /** Client of the generated tasks: the project's default client, else the self client. */
  clientId?: UUID | null;
}

/**
 * Turn a template into WBS nodes (phase → deliverables) and tasks under each phase.
 * Everything is `origin: 'template'`, tentative and unlocked so the user can edit freely.
 */
export function instantiateTemplate(tpl: ProjectTemplate, ctx: InstantiateContext): { nodes: WbsNode[]; tasks: Task[] } {
  const nodes: WbsNode[] = [];
  const tasks: Task[] = [];
  const cal = ctx.calendar ?? DEFAULT_CALENDAR;
  const per = Math.max(1, Math.trunc(ctx.daysPerTask ?? 2));
  let cursor = ctx.startDate ? nextWorkingDay(ctx.startDate, cal) : null;
  let taskOrder = 0;
  tpl.phases.forEach((ph, i) => {
    const phaseNode = buildWbsNode(
      { projectId: ctx.projectId, workspaceId: ctx.workspaceId, kind: ph.kind, title: ph.title, order: i, milestone: ph.milestone, origin: 'template' },
      { id: ctx.newId(), now: ctx.now },
    );
    nodes.push(phaseNode);
    ph.deliverables.forEach((d, di) => {
      nodes.push(
        buildWbsNode(
          { projectId: ctx.projectId, workspaceId: ctx.workspaceId, kind: 'deliverable', title: d, parentId: phaseNode.id, order: di, origin: 'template' },
          { id: ctx.newId(), now: ctx.now },
        ),
      );
    });
    let last: ISODate | null = null;
    ph.tasks.forEach((title) => {
      const extra: Partial<Task> = {};
      if (cursor) {
        const due = addWorkingDays(cursor, per - 1, cal);
        extra.startDate = cursor;
        extra.dueDate = due;
        extra.durationDays = per;
        last = due;
        cursor = addWorkingDays(due, 1, cal);
      }
      tasks.push(
        buildTask(
          { projectId: ctx.projectId, workspaceId: ctx.workspaceId, clientId: ctx.clientId ?? null, title, wbsNodeId: phaseNode.id, origin: 'template', order: taskOrder++, commitment: 'tentative', ...extra },
          { id: ctx.newId(), now: ctx.now },
        ),
      );
    });
    if (ph.milestone && last) phaseNode.milestoneDate = last;
  });
  return { nodes, tasks };
}

// ------------------------------------------------------------------ phase editing

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'phase';
}

/** Insert a phase (default: at the end). Keys stay unique. Returns a new array. */
export function addPhase(phases: TemplatePhase[], phase: Partial<TemplatePhase> & { title: string }, index = phases.length): TemplatePhase[] {
  const keys = new Set(phases.map((p) => p.key));
  let key = phase.key ? slug(phase.key) : slug(phase.title);
  for (let n = 2; keys.has(key); n++) key = `${slug(phase.key ?? phase.title)}-${n}`;
  const next: TemplatePhase = {
    key,
    title: phase.title.trim() || 'New phase',
    kind: phase.kind ?? 'phase',
    milestone: phase.milestone ?? false,
    deliverables: [...(phase.deliverables ?? [])],
    tasks: [...(phase.tasks ?? [])],
  };
  const out = phases.slice();
  out.splice(Math.max(0, Math.min(index, out.length)), 0, next);
  return out;
}

/** Remove the phase at `index` or with `key`. Returns a new array. */
export function removePhase(phases: TemplatePhase[], indexOrKey: number | string): TemplatePhase[] {
  const i = typeof indexOrKey === 'number' ? indexOrKey : phases.findIndex((p) => p.key === indexOrKey);
  if (i < 0 || i >= phases.length) return phases.slice();
  return phases.filter((_, k) => k !== i);
}

/** Move a phase one step up/down (non-drag reorder). Returns a new array. */
export function movePhase(phases: TemplatePhase[], index: number, dir: 'up' | 'down'): TemplatePhase[] {
  const j = dir === 'up' ? index - 1 : index + 1;
  const out = phases.slice();
  if (index < 0 || index >= out.length || j < 0 || j >= out.length) return out;
  const tmp = out[index] as TemplatePhase;
  out[index] = out[j] as TemplatePhase;
  out[j] = tmp;
  return out;
}

/** Patch one phase (title, deliverables, tasks, milestone). Returns a new array. */
export function updatePhase(phases: TemplatePhase[], index: number, patch: Partial<Omit<TemplatePhase, 'key'>>): TemplatePhase[] {
  return phases.map((p, i) => (i === index ? { ...p, ...patch } : p));
}

// ------------------------------------------------------------------ project → template

export interface TemplateFromProjectContext {
  id?: string;
  now?: ISODateTime;
  description?: string;
}

/**
 * Capture a project's structure as a reusable template: each top-level node becomes a
 * phase, its deliverable children become deliverables, and the tasks anywhere under it
 * (top-level tasks only, not cancelled) become example tasks. Tasks outside the WBS go
 * into a final "General" phase. Dates, owners and progress are not copied.
 */
export function templateFromProject(project: Project, nodes: WbsNode[], tasks: Task[], name: string, ctx: TemplateFromProjectContext = {}): ProjectTemplate {
  const live = nodes.filter((n) => n.projectId === project.id && !n.deletedAt);
  const ids = new Set(live.map((n) => n.id));
  const order = (a: WbsNode, b: WbsNode) => a.order - b.order || a.title.localeCompare(b.title);
  const roots = live.filter((n) => !n.parentId || !ids.has(n.parentId)).sort(order);
  const liveTasks = tasks
    .filter((t) => t.projectId === project.id && !t.deletedAt && t.status !== 'cancelled' && !t.parentTaskId)
    .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  const rootOf = (nodeId: UUID | null | undefined): UUID | null => {
    const seen = new Set<UUID>();
    let cur = nodeId && ids.has(nodeId) ? nodeId : null;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const n = live.find((x) => x.id === cur);
      if (!n?.parentId || !ids.has(n.parentId)) return cur;
      cur = n.parentId;
    }
    return cur;
  };
  let phases: TemplatePhase[] = [];
  for (const r of roots) {
    phases = addPhase(phases, {
      title: r.title,
      kind: r.kind === 'work_package' ? 'phase' : r.kind,
      milestone: r.milestone,
      deliverables: live.filter((n) => n.parentId === r.id && n.kind === 'deliverable').sort(order).map((n) => n.title),
      tasks: liveTasks.filter((t) => rootOf(t.wbsNodeId) === r.id).map((t) => t.title),
    });
  }
  const general = liveTasks.filter((t) => rootOf(t.wbsNodeId) === null).map((t) => t.title);
  if (general.length) phases = addPhase(phases, { title: 'General', tasks: general });
  const now = ctx.now ?? project.updatedAt;
  return {
    id: ctx.id ?? deterministicId(`template|${project.id}|${name}`),
    workspaceId: project.workspaceId,
    createdAt: now,
    updatedAt: now,
    version: 0,
    deletedAt: null,
    name: name.trim() || `${project.name} template`,
    type: project.type,
    description: ctx.description ?? `Based on ${project.name}.`,
    phases,
    builtIn: false,
  };
}

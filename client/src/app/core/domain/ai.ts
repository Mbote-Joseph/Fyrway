/**
 * Optional AI suggestion adapter contract + reviewable diff.
 *
 * No network code lives here. A provider (implemented elsewhere, server-side
 * proxied so no API key reaches the frontend) is only called after the user
 * explicitly approves sending project text. Its suggestions are turned into a
 * field-level diff marked `ai_suggested`; nothing is applied until the user
 * approves individual entries, and approved requirements are never modified.
 */
import type { Dependency, DependencyType, ISODateTime, ReqPriority, Requirement, Task, UUID } from '../model/types';
import { type DependencyInput, type DependencyLike, validateDependency } from './schedule';

export type AiSuggestionKind = 'requirement' | 'task' | 'estimate' | 'dependency';

export interface AiRequirementProposal {
  /** Existing requirement to change (by id or ref); omitted = new. */
  id?: UUID;
  ref?: string;
  title: string;
  description?: string;
  priority?: ReqPriority;
  acceptanceCriteria?: string[];
  source?: string;
}

export interface AiTaskProposal {
  id?: UUID;
  title: string;
  description?: string;
  estimateMinutes?: number | null;
  durationDays?: number | null;
}

export interface AiEstimateProposal {
  taskId: UUID;
  estimateMinutes?: number | null;
  durationDays?: number | null;
}

export interface AiDependencyProposal {
  predecessorId: UUID;
  successorId: UUID;
  type?: DependencyType;
  lagDays?: number;
}

export type AiSuggestion =
  | { kind: 'requirement'; proposed: AiRequirementProposal; rationale: string; assumptions: string[] }
  | { kind: 'task'; proposed: AiTaskProposal; rationale: string; assumptions: string[] }
  | { kind: 'estimate'; proposed: AiEstimateProposal; rationale: string; assumptions: string[] }
  | { kind: 'dependency'; proposed: AiDependencyProposal; rationale: string; assumptions: string[] };

export interface AiSuggestionProvider {
  /** Human-readable provider name shown in the consent dialog. */
  readonly name?: string;
  suggest(input: { projectText: string; existing: { requirements: Requirement[]; tasks: Task[] } }): Promise<AiSuggestion[]>;
}

/** A provider that never suggests anything (default when AI is disabled). */
export const NO_AI: AiSuggestionProvider = { name: 'disabled', suggest: async () => [] };

export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface DiffEntry {
  diffId: string;
  kind: AiSuggestionKind;
  entity: 'requirement' | 'task' | 'dependency';
  op: 'add' | 'change';
  /** Existing record for 'change'. */
  targetId?: UUID;
  title: string;
  fields: FieldChange[];
  rationale: string;
  assumptions: string[];
  flag: 'ai_suggested';
  /** Set when the entry cannot be applied (shown, but not approvable). */
  blocked?: string;
}

export const APPROVED_REQUIREMENT_SKIP = 'approved requirement — not modified';

const norm = (s: string) => s.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function changes(current: Record<string, unknown> | null, proposed: Record<string, unknown>, fields: readonly string[]): FieldChange[] {
  const out: FieldChange[] = [];
  for (const f of fields) {
    if (!(f in proposed) || proposed[f] === undefined) continue;
    const before = current ? current[f] : undefined;
    if (!current || !same(before, proposed[f])) out.push({ field: f, before: current ? (before ?? null) : null, after: proposed[f] });
  }
  return out;
}

const REQ_FIELDS = ['title', 'description', 'priority', 'acceptanceCriteria', 'source'] as const;
const TASK_FIELDS = ['title', 'description', 'estimateMinutes', 'durationDays'] as const;

/** Build a reviewable, field-level diff from provider suggestions. Pure. */
export function buildSuggestionDiff(
  current: { requirements: readonly Requirement[]; tasks: readonly Task[]; dependencies?: readonly Dependency[] },
  suggestions: readonly AiSuggestion[],
): DiffEntry[] {
  const reqs = current.requirements.filter((r) => !r.deletedAt);
  const tasks = current.tasks.filter((t) => !t.deletedAt);
  const deps = (current.dependencies ?? []).filter((d) => !d.deletedAt);
  const out: DiffEntry[] = [];
  suggestions.forEach((s, i) => {
    const base = { diffId: `ai-${i + 1}`, kind: s.kind, rationale: s.rationale ?? '', assumptions: [...(s.assumptions ?? [])], flag: 'ai_suggested' as const };
    if (s.kind === 'requirement') {
      const p = s.proposed;
      const match =
        reqs.find((r) => (p.id && r.id === p.id) || (p.ref && r.ref === p.ref)) ?? reqs.find((r) => norm(r.title) === norm(p.title ?? ''));
      const fields = changes(match ? (match as unknown as Record<string, unknown>) : null, p as unknown as Record<string, unknown>, REQ_FIELDS);
      if (match && fields.length === 0) return; // nothing new
      out.push({
        ...base,
        entity: 'requirement',
        op: match ? 'change' : 'add',
        ...(match ? { targetId: match.id } : {}),
        title: match ? `${match.ref} ${match.title}` : p.title,
        fields,
        ...(match?.reviewStatus === 'approved' ? { blocked: APPROVED_REQUIREMENT_SKIP } : {}),
      });
    } else if (s.kind === 'task' || s.kind === 'estimate') {
      const p: AiTaskProposal =
        s.kind === 'task' ? s.proposed : { id: s.proposed.taskId, title: '', estimateMinutes: s.proposed.estimateMinutes, durationDays: s.proposed.durationDays };
      const match = tasks.find((t) => p.id && t.id === p.id) ?? (s.kind === 'task' ? tasks.find((t) => norm(t.title) === norm(p.title)) : undefined);
      if (s.kind === 'estimate' && !match) {
        out.push({ ...base, entity: 'task', op: 'change', title: `Estimate for unknown task ${p.id ?? ''}`, fields: [], blocked: 'task not found' });
        return;
      }
      const proposed = { ...p } as Record<string, unknown>;
      if (s.kind === 'estimate') delete proposed['title'];
      const fields = changes(match ? (match as unknown as Record<string, unknown>) : null, proposed, TASK_FIELDS);
      if (match && fields.length === 0) return;
      out.push({ ...base, entity: 'task', op: match ? 'change' : 'add', ...(match ? { targetId: match.id } : {}), title: match ? match.title : p.title, fields });
    } else {
      const p = s.proposed;
      const known = (id: UUID) => tasks.some((t) => t.id === id);
      const exists = deps.some((d) => d.predecessorId === p.predecessorId && d.successorId === p.successorId);
      if (exists) return;
      const blocked =
        p.predecessorId === p.successorId ? 'a task cannot depend on itself' : !known(p.predecessorId) || !known(p.successorId) ? 'task not found' : undefined;
      const name = (id: UUID) => tasks.find((t) => t.id === id)?.title ?? id;
      out.push({
        ...base,
        entity: 'dependency',
        op: 'add',
        title: `${name(p.predecessorId)} → ${name(p.successorId)}`,
        fields: [
          { field: 'predecessorId', before: null, after: p.predecessorId },
          { field: 'successorId', before: null, after: p.successorId },
          { field: 'type', before: null, after: p.type ?? 'FS' },
          { field: 'lagDays', before: null, after: p.lagDays ?? 0 },
        ],
        ...(blocked ? { blocked } : {}),
      });
    }
  });
  return out;
}

export interface ApplyContext {
  projectId: UUID;
  workspaceId: UUID;
  now: ISODateTime;
  newId: () => UUID;
  /** Current state at apply time (re-checked: approvals may have changed). */
  requirements: readonly Requirement[];
  tasks: readonly Task[];
}

export interface ApplyResult {
  creates: ({ entity: 'requirement'; record: Requirement } | { entity: 'task'; record: Task } | { entity: 'dependency'; record: Dependency })[];
  updates: { entity: 'requirement' | 'task'; id: UUID; patch: Record<string, unknown> }[];
  skipped: { diffId: string; reason: string }[];
}

function nextRef(reqs: readonly Requirement[], used: Set<string>): string {
  let max = 0;
  for (const r of reqs) {
    const m = /^REQ-(\d+)$/.exec(r.ref);
    if (m?.[1]) max = Math.max(max, Number(m[1]));
  }
  for (const u of used) {
    const m = /^REQ-(\d+)$/.exec(u);
    if (m?.[1]) max = Math.max(max, Number(m[1]));
  }
  const ref = `REQ-${String(max + 1).padStart(3, '0')}`;
  used.add(ref);
  return ref;
}

const fieldsToObject = (fs: readonly FieldChange[]) => Object.fromEntries(fs.map((f) => [f.field, f.after]));

/**
 * Apply ONLY the approved diff entries. New requirements start as `draft`
 * (never accepted automatically); approved requirements are never modified.
 */
export function applyApprovedSuggestions(diff: readonly DiffEntry[], approvedIds: readonly string[], ctx: ApplyContext): ApplyResult {
  const approved = new Set(approvedIds);
  const res: ApplyResult = { creates: [], updates: [], skipped: [] };
  const usedRefs = new Set<string>();
  const base = { workspaceId: ctx.workspaceId, createdAt: ctx.now, updatedAt: ctx.now, version: 0, deletedAt: null };
  for (const e of diff) {
    if (!approved.has(e.diffId)) continue;
    if (e.entity === 'requirement' && e.op === 'change') {
      const cur = ctx.requirements.find((r) => r.id === e.targetId);
      if (!cur || cur.deletedAt) {
        res.skipped.push({ diffId: e.diffId, reason: 'requirement not found' });
        continue;
      }
      if (cur.reviewStatus === 'approved' || e.blocked === APPROVED_REQUIREMENT_SKIP) {
        res.skipped.push({ diffId: e.diffId, reason: APPROVED_REQUIREMENT_SKIP });
        continue;
      }
    }
    if (e.blocked) {
      res.skipped.push({ diffId: e.diffId, reason: e.blocked });
      continue;
    }
    const f = fieldsToObject(e.fields);
    if (e.entity === 'requirement') {
      if (e.op === 'change') {
        res.updates.push({ entity: 'requirement', id: e.targetId as UUID, patch: { ...f, changedAt: ctx.now, updatedAt: ctx.now } });
        continue;
      }
      const record: Requirement = {
        ...base,
        id: ctx.newId(),
        projectId: ctx.projectId,
        ref: nextRef(ctx.requirements, usedRefs),
        title: String(f['title'] ?? e.title),
        description: String(f['description'] ?? ''),
        source: String(f['source'] ?? 'AI suggestion'),
        priority: (f['priority'] as ReqPriority | undefined) ?? 'should',
        acceptanceCriteria: Array.isArray(f['acceptanceCriteria']) ? (f['acceptanceCriteria'] as string[]).map(String) : [],
        reviewStatus: 'draft',
        origin: 'ai_suggested',
        provenance: e.assumptions.length ? `AI assumptions: ${e.assumptions.join('; ')}` : 'AI suggestion',
      };
      res.creates.push({ entity: 'requirement', record });
    } else if (e.entity === 'task') {
      if (e.op === 'change') {
        const cur = ctx.tasks.find((t) => t.id === e.targetId);
        if (!cur || cur.deletedAt) {
          res.skipped.push({ diffId: e.diffId, reason: 'task not found' });
          continue;
        }
        res.updates.push({ entity: 'task', id: cur.id, patch: { ...f, updatedAt: ctx.now } });
        continue;
      }
      const record: Task = {
        ...base,
        id: ctx.newId(),
        projectId: ctx.projectId,
        wbsNodeId: null,
        parentTaskId: null,
        title: String(f['title'] ?? e.title),
        description: String(f['description'] ?? ''),
        status: 'backlog',
        priority: 'medium',
        workType: 'planned',
        startDate: null,
        dueDate: null,
        durationDays: (f['durationDays'] as number | null | undefined) ?? null,
        estimateMinutes: (f['estimateMinutes'] as number | null | undefined) ?? null,
        constraint: 'asap',
        constraintDate: null,
        commitment: 'tentative',
        milestone: false,
        blocked: false,
        checklist: [],
        acceptance: [],
        tags: ['ai-suggested'],
        recurrence: null,
        progress: 0,
        order: 0,
        billable: false,
        customFields: [],
        origin: 'ai_suggested',
      };
      res.creates.push({ entity: 'task', record });
    } else {
      const record: Dependency = {
        ...base,
        id: ctx.newId(),
        projectId: ctx.projectId,
        predecessorId: String(f['predecessorId']),
        successorId: String(f['successorId']),
        type: (f['type'] as DependencyType | undefined) ?? 'FS',
        lagDays: Number(f['lagDays'] ?? 0),
      };
      res.creates.push({ entity: 'dependency', record });
    }
  }
  return res;
}

// ------------------------------------------------------------ server response mapping

/** One item of `POST /api/ai/suggest` (`suggestions[]`). Older servers send only `title`/`detail`. */
export interface ServerAiSuggestion {
  kind?: string;
  title?: string;
  detail?: string;
  proposed?: Record<string, unknown>;
  rationale?: string;
  assumptions?: unknown[];
}

const PRIORITIES: readonly ReqPriority[] = ['must', 'should', 'could', 'wont'];
const DEP_TYPES: readonly DependencyType[] = ['FS', 'SS', 'FF', 'SF'];
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const posInt = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined);

/**
 * Map server suggestions onto `AiSuggestion[]` (all four kinds). Task titles in estimates and
 * dependencies are resolved to this project's task ids; an unresolved title is kept as the id
 * so the diff shows it and marks the entry "task not found". Malformed items are skipped.
 */
export function mapServerSuggestions(
  items: readonly ServerAiSuggestion[] | undefined,
  current: { tasks: readonly Task[]; requirements: readonly Requirement[] },
): AiSuggestion[] {
  const tasks = current.tasks.filter((t) => !t.deletedAt);
  const taskId = (title: string): UUID => tasks.find((t) => norm(t.title) === norm(title))?.id ?? title;
  const out: AiSuggestion[] = [];
  for (const s of items ?? []) {
    if (!s || typeof s !== 'object') continue;
    const p = (s.proposed && typeof s.proposed === 'object' ? s.proposed : {}) as Record<string, unknown>;
    const rationale = str(s.rationale) || 'Proposed by the server AI provider from the text you approved.';
    const assumptions = Array.isArray(s.assumptions) ? s.assumptions.map(str).filter(Boolean) : [];
    const kind = s.kind ?? 'requirement';
    if (kind === 'requirement') {
      const title = str(p['title']) || str(s.title);
      if (!title) continue;
      const priority = PRIORITIES.find((x) => x === p['priority']);
      const criteria = Array.isArray(p['acceptanceCriteria']) ? (p['acceptanceCriteria'] as unknown[]).map(str).filter(Boolean) : [];
      if (!s.proposed) assumptions.push('Priority and acceptance criteria were not provided — review before approving.');
      out.push({
        kind: 'requirement',
        proposed: {
          title,
          description: str(p['description']) || str(s.detail),
          ...(priority ? { priority } : {}),
          ...(criteria.length ? { acceptanceCriteria: criteria } : {}),
          source: 'AI suggestion',
        },
        rationale,
        assumptions,
      });
    } else if (kind === 'task') {
      const title = str(p['title']) || str(s.title);
      if (!title) continue;
      const ref = str(p['requirementRef']);
      const req = ref ? current.requirements.find((r) => !r.deletedAt && r.ref === ref) : undefined;
      const estimate = posInt(p['estimateMinutes']);
      out.push({
        kind: 'task',
        proposed: { title, ...(req ? { description: `Delivers ${req.ref} ${req.title}.` } : {}), ...(estimate ? { estimateMinutes: estimate } : {}) },
        rationale,
        assumptions,
      });
    } else if (kind === 'estimate') {
      const title = str(p['taskTitle']);
      const estimate = posInt(p['estimateMinutes']);
      if (!title || !estimate) continue;
      out.push({ kind: 'estimate', proposed: { taskId: taskId(title), estimateMinutes: estimate }, rationale, assumptions });
    } else if (kind === 'dependency') {
      const pred = str(p['predecessorTitle']);
      const succ = str(p['successorTitle']);
      const type = DEP_TYPES.find((x) => x === p['type']) ?? 'FS';
      const lag = typeof p['lagDays'] === 'number' && Number.isInteger(p['lagDays']) ? (p['lagDays'] as number) : 0;
      if (!pred || !succ) continue;
      out.push({ kind: 'dependency', proposed: { predecessorId: taskId(pred), successorId: taskId(succ), type, lagDays: lag }, rationale, assumptions });
    }
  }
  return out;
}

const depInput = (e: DiffEntry): DependencyInput => {
  const f = fieldsToObject(e.fields);
  return { predecessorId: String(f['predecessorId']), successorId: String(f['successorId']), type: f['type'] as DependencyType, lagDays: Number(f['lagDays'] ?? 0) };
};

/** Mark dependency entries that `validateDependency` rejects against the current links as blocked. */
export function blockInvalidDependencies(diff: readonly DiffEntry[], tasks: readonly Task[], existing: readonly Dependency[]): DiffEntry[] {
  return diff.map((e) => {
    if (e.entity !== 'dependency' || e.blocked) return e;
    const v = validateDependency(depInput(e), [...tasks], [...existing]);
    return v.ok ? e : { ...e, blocked: v.error };
  });
}

/**
 * Re-check approved dependency entries in order, each against the existing links plus the ones
 * already accepted from this batch, so two suggestions cannot combine into a cycle. Rejected
 * entries are removed from the approved list and reported as skipped.
 */
export function vetApprovedDependencies(
  diff: readonly DiffEntry[],
  approvedIds: readonly string[],
  tasks: readonly Task[],
  existing: readonly Dependency[],
): { approvedIds: string[]; skipped: { diffId: string; reason: string }[] } {
  const approved = new Set(approvedIds);
  const accepted: DependencyLike[] = [...existing];
  const skipped: { diffId: string; reason: string }[] = [];
  for (const e of diff) {
    if (e.entity !== 'dependency' || !approved.has(e.diffId) || e.blocked) continue;
    const dep = depInput(e);
    const v = validateDependency(dep, [...tasks], accepted);
    if (v.ok) accepted.push(dep);
    else {
      approved.delete(e.diffId);
      skipped.push({ diffId: e.diffId, reason: v.error });
    }
  }
  return { approvedIds: approvedIds.filter((id) => approved.has(id)), skipped };
}

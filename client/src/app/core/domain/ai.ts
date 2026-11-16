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

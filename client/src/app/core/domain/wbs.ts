/**
 * Work breakdown structure: tree building, outline codes, roll-ups, non-drag reordering,
 * CSV export and the deterministic offline WBS generator.
 *
 * Hierarchy: project → phase | deliverable → work package → task → subtask.
 * Outline codes (1.2.3) come from sibling position (child nodes first, then tasks),
 * sorted by `order`, then title, then id — so codes are stable for a given data set.
 */
import type {
  ISODateTime,
  Project,
  ProjectTemplate,
  ReqPriority,
  Requirement,
  Task,
  TaskStatus,
  TraceLink,
  UUID,
  WbsKind,
  WbsNode,
} from '../model/types';
import { maxISODate, minISODate } from './dates';
import { buildTask, deterministicId, taskProgress } from './task-rules';

export type WbsTreeKind = WbsKind | 'task';

export interface WbsTreeNode {
  id: string;
  kind: WbsTreeKind;
  /** Outline code, e.g. "1.2.3" */
  code: string;
  title: string;
  depth: number;
  children: WbsTreeNode[];
  /** 0..100 roll-up, weighted by estimate when every leaf has one, otherwise by count. */
  progress: number;
  /** Roll-up estimate in minutes. */
  estimateMinutes: number;
  start?: string;
  finish?: string;
  status?: TaskStatus;
  /** Missing-information labels, e.g. ['dates','estimate']. */
  missing: string[];
  ref: WbsNode | Task;
  /** True for the synthetic "Unassigned" group. */
  synthetic?: boolean;
}

export const UNASSIGNED_GROUP_ID = 'wbs-unassigned';

export interface WbsTreeOptions {
  /** Label tasks without an assignee as missing 'owner' (useful for multi-owner projects). */
  requireOwner?: boolean;
}

interface Leaf {
  weight: number | null;
  progress: number;
}

const byOrder = <T extends { order: number; title: string; id: string }>(a: T, b: T) =>
  a.order - b.order || a.title.localeCompare(b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Build the WBS tree for one project. Deleted/archived records are skipped; cancelled tasks are shown but excluded from roll-ups. */
export function buildWbsTree(projectId: UUID, nodes: WbsNode[], tasks: Task[], opts: WbsTreeOptions = {}): WbsTreeNode[] {
  const liveNodes = nodes.filter((n) => n.projectId === projectId && !n.deletedAt);
  const liveTasks = tasks.filter((t) => t.projectId === projectId && !t.deletedAt && !t.archivedAt);
  const nodeById = new Map(liveNodes.map((n) => [n.id, n]));
  const taskById = new Map(liveTasks.map((t) => [t.id, t]));

  // Resolve parents defensively: missing or cyclic parents become roots.
  const parentOf = new Map<UUID, UUID | null>();
  for (const n of liveNodes) {
    let p = n.parentId && nodeById.has(n.parentId) ? n.parentId : null;
    const seen = new Set<UUID>([n.id]);
    for (let cur = p; cur; cur = nodeById.get(cur)?.parentId ?? null) {
      if (seen.has(cur)) {
        p = null;
        break;
      }
      seen.add(cur);
      if (!nodeById.has(cur)) break;
    }
    parentOf.set(n.id, p);
  }
  const childNodes = new Map<UUID | null, WbsNode[]>();
  for (const n of liveNodes) {
    const p = parentOf.get(n.id) ?? null;
    const list = childNodes.get(p) ?? [];
    list.push(n);
    childNodes.set(p, list);
  }
  const subtasks = new Map<UUID, Task[]>();
  const nodeTasks = new Map<UUID, Task[]>();
  const unassigned: Task[] = [];
  const taskParentOk = (t: Task): boolean => {
    if (!t.parentTaskId || !taskById.has(t.parentTaskId)) return false;
    // guard against parent cycles
    const seen = new Set<UUID>([t.id]);
    for (let cur: UUID | null | undefined = t.parentTaskId; cur; cur = taskById.get(cur)?.parentTaskId) {
      if (seen.has(cur)) return false;
      seen.add(cur);
    }
    return true;
  };
  for (const t of liveTasks) {
    if (taskParentOk(t)) {
      const list = subtasks.get(t.parentTaskId as UUID) ?? [];
      list.push(t);
      subtasks.set(t.parentTaskId as UUID, list);
    } else if (t.wbsNodeId && nodeById.has(t.wbsNodeId)) {
      const list = nodeTasks.get(t.wbsNodeId) ?? [];
      list.push(t);
      nodeTasks.set(t.wbsNodeId, list);
    } else {
      unassigned.push(t);
    }
  }

  const leavesOf = new Map<string, Leaf[]>();

  const buildTaskNode = (t: Task, code: string, depth: number): WbsTreeNode => {
    const subs = (subtasks.get(t.id) ?? []).slice().sort(byOrder);
    const children = subs.map((s, i) => buildTaskNode(s, `${code}.${i + 1}`, depth + 1));
    const missing: string[] = [];
    if (!t.startDate && !t.dueDate) missing.push('dates');
    if (t.estimateMinutes == null && t.durationDays == null && !t.milestone && !subs.some((s) => s.estimateMinutes)) missing.push('estimate');
    if (opts.requireOwner && !t.assignee) missing.push('owner');
    const childLeaves = children.flatMap((c) => leavesOf.get(c.id) ?? []);
    let leaves: Leaf[];
    if (t.status === 'cancelled') leaves = [];
    else if (childLeaves.length && t.status !== 'done') leaves = childLeaves;
    else leaves = [{ weight: t.estimateMinutes && t.estimateMinutes > 0 ? t.estimateMinutes : null, progress: taskProgress(t, subs) }];
    leavesOf.set(t.id, leaves);
    const childEstimate = children.reduce((s, c) => s + c.estimateMinutes, 0);
    const own = t.status === 'cancelled' ? 0 : (t.estimateMinutes ?? 0);
    const node: WbsTreeNode = {
      id: t.id,
      kind: 'task',
      code,
      title: t.title,
      depth,
      children,
      progress: t.status === 'cancelled' ? 0 : rollup(leaves),
      estimateMinutes: childEstimate > 0 ? childEstimate : own,
      status: t.status,
      missing,
      ref: t,
    };
    const start = minISODate([t.startDate ?? t.dueDate, ...children.map((c) => c.start)]);
    const finish = maxISODate([t.dueDate ?? t.startDate, ...children.map((c) => c.finish)]);
    if (start) node.start = start;
    if (finish) node.finish = finish;
    return node;
  };

  const buildGroup = (n: WbsNode, kidsNodes: WbsNode[], kidsTasks: Task[], code: string, depth: number, synthetic: boolean): WbsTreeNode => {
    const children: WbsTreeNode[] = [];
    let i = 0;
    for (const c of kidsNodes.slice().sort(byOrder)) {
      i++;
      children.push(buildGroup(c, childNodes.get(c.id) ?? [], nodeTasks.get(c.id) ?? [], `${code}.${i}`, depth + 1, false));
    }
    for (const t of kidsTasks.slice().sort(byOrder)) {
      i++;
      children.push(buildTaskNode(t, `${code}.${i}`, depth + 1));
    }
    const leaves = children.flatMap((c) => leavesOf.get(c.id) ?? []);
    leavesOf.set(n.id, leaves);
    const taskCount = countTasks(children);
    const start = minISODate(children.map((c) => c.start));
    const finish = maxISODate([...children.map((c) => c.finish), n.milestone ? n.milestoneDate : null]);
    const estimate = children.reduce((s, c) => s + c.estimateMinutes, 0);
    const missing: string[] = [];
    if (!synthetic) {
      if (taskCount === 0 && !children.length) missing.push('tasks');
      if (!start && !finish) missing.push('dates');
      if (taskCount > 0 && estimate === 0) missing.push('estimate');
      for (const m of n.missing ?? []) if (!['tasks', 'dates', 'estimate'].includes(m) && !missing.includes(m)) missing.push(m);
    }
    const node: WbsTreeNode = {
      id: n.id,
      kind: n.kind,
      code,
      title: n.title,
      depth,
      children,
      progress: rollup(leaves),
      estimateMinutes: estimate,
      status: groupStatus(children),
      missing,
      ref: n,
    };
    if (start) node.start = start;
    if (finish) node.finish = finish;
    if (synthetic) node.synthetic = true;
    return node;
  };

  const roots = (childNodes.get(null) ?? []).slice().sort(byOrder);
  const tree = roots.map((n, i) => buildGroup(n, childNodes.get(n.id) ?? [], nodeTasks.get(n.id) ?? [], String(i + 1), 0, false));
  if (unassigned.length) {
    const ref: WbsNode = {
      id: UNASSIGNED_GROUP_ID,
      workspaceId: unassigned[0]?.workspaceId ?? '',
      projectId,
      createdAt: '',
      updatedAt: '',
      version: 0,
      parentId: null,
      kind: 'phase',
      title: 'Unassigned',
      order: Number.MAX_SAFE_INTEGER,
      milestone: false,
      approved: false,
      locked: false,
      origin: 'manual',
    };
    tree.push(buildGroup(ref, [], unassigned, String(tree.length + 1), 0, true));
  }
  return tree;
}

function rollup(leaves: Leaf[]): number {
  if (!leaves.length) return 0;
  const weighted = leaves.every((l) => l.weight !== null);
  let num = 0;
  let den = 0;
  for (const l of leaves) {
    const w = weighted ? (l.weight as number) : 1;
    num += w * l.progress;
    den += w;
  }
  return den ? Math.round(num / den) : 0;
}

function countTasks(children: WbsTreeNode[]): number {
  let n = 0;
  for (const c of children) n += (c.kind === 'task' ? 1 : 0) + countTasks(c.children);
  return n;
}

function groupStatus(children: WbsTreeNode[]): TaskStatus | undefined {
  const st = children.map((c) => c.status).filter((s): s is TaskStatus => !!s && s !== 'cancelled');
  if (!st.length) return undefined;
  if (st.every((s) => s === 'done')) return 'done';
  if (st.some((s) => s === 'in_progress' || s === 'in_review' || s === 'done')) return 'in_progress';
  if (st.some((s) => s === 'ready')) return 'ready';
  return 'backlog';
}

// ------------------------------------------------------------------ flatten / reorder

export interface FlatWbsRow {
  node: WbsTreeNode;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
}

/** Visible rows for an outline/table view. Roots are always visible; children only under expanded rows. */
export function flattenWbs(tree: WbsTreeNode[], expanded: Set<string>): FlatWbsRow[] {
  const out: FlatWbsRow[] = [];
  const walk = (list: WbsTreeNode[]) => {
    for (const n of list) {
      const open = expanded.has(n.id);
      out.push({ node: n, depth: n.depth, hasChildren: n.children.length > 0, expanded: open && n.children.length > 0 });
      if (open) walk(n.children);
    }
  };
  walk(tree);
  return out;
}

/** Every node id in the tree (for "expand all"). */
export function allWbsIds(tree: WbsTreeNode[]): Set<string> {
  const out = new Set<string>();
  const walk = (l: WbsTreeNode[]) => l.forEach((n) => (out.add(n.id), walk(n.children)));
  walk(tree);
  return out;
}

/**
 * Move one sibling up or down (keyboard/button alternative to drag). Returns the full
 * sibling list in its new sequence with normalized orders 0..n−1. Unknown id or a move
 * past either end returns the current sequence unchanged (normalized).
 */
export function reorderSibling<T extends { id: string; order: number }>(
  items: T[],
  id: string,
  direction: 'up' | 'down',
): { id: string; order: number }[] {
  const list = items.slice().sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const i = list.findIndex((x) => x.id === id);
  const j = direction === 'up' ? i - 1 : i + 1;
  if (i >= 0 && j >= 0 && j < list.length) {
    const tmp = list[i] as T;
    list[i] = list[j] as T;
    list[j] = tmp;
  }
  return list.map((x, k) => ({ id: x.id, order: k }));
}

// ------------------------------------------------------------------ CSV

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const STATUS_LABEL: Record<TaskStatus, string> = {
  backlog: 'Backlog',
  ready: 'Ready',
  in_progress: 'In progress',
  in_review: 'In review',
  done: 'Done',
  cancelled: 'Cancelled',
};

const KIND_LABEL: Record<WbsTreeKind, string> = {
  phase: 'Phase',
  deliverable: 'Deliverable',
  work_package: 'Work package',
  task: 'Task',
};

/** RFC 4180 CSV of the full tree (ignores expand state). */
export function wbsCsv(tree: WbsTreeNode[]): string {
  const rows: string[] = ['Code,Type,Title,Status,Progress %,Estimate h,Start,Finish,Missing'];
  const walk = (list: WbsTreeNode[]) => {
    for (const n of list) {
      const est = n.estimateMinutes ? String(Math.round((n.estimateMinutes / 60) * 100) / 100) : '';
      rows.push(
        [
          n.code,
          n.synthetic ? 'Group' : KIND_LABEL[n.kind],
          n.title,
          n.status ? STATUS_LABEL[n.status] : '',
          n.progress,
          est,
          n.start ?? '',
          n.finish ?? '',
          n.missing.join('; '),
        ]
          .map(csvCell)
          .join(','),
      );
      walk(n.children);
    }
  };
  walk(tree);
  return rows.join('\r\n') + '\r\n';
}

// ------------------------------------------------------------------ node builder

export interface WbsNodeInit extends Partial<WbsNode> {
  projectId: UUID;
  workspaceId: UUID;
  kind: WbsKind;
  title: string;
}

export function buildWbsNode(init: WbsNodeInit, ctx: { id: UUID; now: ISODateTime }): WbsNode {
  return {
    id: ctx.id,
    createdAt: ctx.now,
    updatedAt: ctx.now,
    version: 0,
    deletedAt: null,
    parentId: null,
    order: 0,
    milestone: false,
    milestoneDate: null,
    approved: false,
    approvedAt: null,
    locked: false,
    origin: 'manual',
    ...init,
  };
}

// ------------------------------------------------------------------ generator

export interface WbsProposalInput {
  project: Project;
  requirements: Requirement[];
  nodes: WbsNode[];
  tasks: Task[];
  /** Existing trace links: requirements already linked to a node/task are skipped. */
  traceLinks?: TraceLink[];
  /** Optional template whose phases are added when no node with the same title exists. */
  template?: ProjectTemplate;
  /** Timestamp for new records (default: project.updatedAt, keeping output deterministic). */
  now?: ISODateTime;
  /** Id factory. Default: deterministic ids derived from project + requirement ids. */
  newId?: (seed: string) => UUID;
}

export interface WbsProposalSkip {
  requirementId?: UUID;
  ref?: string;
  title: string;
  reason: string;
}

export interface WbsProposal {
  nodes: WbsNode[];
  tasks: Task[];
  traceLinks: TraceLink[];
  /** Missing-information labels per new node/task id. */
  missing: Record<UUID, string[]>;
  skipped: WbsProposalSkip[];
  /** Existing nodes reused as parents (never modified). */
  reusedNodeIds: UUID[];
  summary: string;
}

const GROUP_TITLE: Record<Exclude<ReqPriority, 'wont'>, string> = {
  must: 'Must-have scope',
  should: 'Should-have scope',
  could: 'Could-have scope',
};
const PRIORITY_MAP = { must: 'high', should: 'medium', could: 'low' } as const;
const PRIORITY_RANK: Record<ReqPriority, number> = { must: 0, should: 1, could: 2, wont: 3 };

export function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/^req-\d+\s*[:\-–]?\s*/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Deterministic WBS draft from requirements (and optionally a template). Purely additive:
 * it never deletes or modifies existing nodes, tasks or notes. It skips requirements that
 * already trace to planned work, rejected/won't requirements, and anything whose title
 * matches an existing node. Every new item is `origin: 'generated'` with `missing` labels
 * so the draft is valid without dates or estimates.
 */
export function generateWbsProposal(input: WbsProposalInput): WbsProposal {
  const { project } = input;
  const now = input.now ?? project.updatedAt;
  const ids = new Set<string>();
  const newId =
    input.newId ??
    ((seed: string) => {
      let id = deterministicId(`${project.id}|${seed}`);
      for (let k = 1; ids.has(id); k++) id = deterministicId(`${project.id}|${seed}|${k}`);
      ids.add(id);
      return id;
    });
  const existingNodes = input.nodes.filter((n) => n.projectId === project.id && !n.deletedAt);
  const existingTasks = input.tasks.filter((t) => t.projectId === project.id && !t.deletedAt);
  const titleIndex = new Map<string, WbsNode>();
  for (const n of existingNodes.slice().sort(byOrder)) {
    const k = `${n.kind}|${normalizeTitle(n.title)}`;
    if (!titleIndex.has(k)) titleIndex.set(k, n);
  }
  const anyKindTitle = new Map<string, WbsNode>();
  for (const n of existingNodes) {
    const k = normalizeTitle(n.title);
    if (!anyKindTitle.has(k) || n.locked) anyKindTitle.set(k, n);
  }
  const taskTitles = new Set(existingTasks.map((t) => normalizeTitle(t.title)));
  const liveTargets = new Set<UUID>([...existingNodes.map((n) => n.id), ...existingTasks.filter((t) => t.status !== 'cancelled').map((t) => t.id)]);
  const covered = new Set(
    (input.traceLinks ?? [])
      .filter((l) => !l.deletedAt && l.targetType !== 'evidence' && l.targetId && liveTargets.has(l.targetId))
      .map((l) => l.requirementId),
  );

  const out: WbsProposal = { nodes: [], tasks: [], traceLinks: [], missing: {}, skipped: [], reusedNodeIds: [], summary: '' };
  const nextOrder = new Map<UUID | null, number>();
  const orderFor = (parent: UUID | null): number => {
    if (!nextOrder.has(parent)) {
      const sib = existingNodes.filter((n) => (n.parentId ?? null) === parent).map((n) => n.order);
      nextOrder.set(parent, sib.length ? Math.max(...sib) + 1 : 0);
    }
    const o = nextOrder.get(parent) as number;
    nextOrder.set(parent, o + 1);
    return o;
  };
  const addNode = (kind: WbsKind, title: string, parentId: UUID | null, seed: string, missing: string[], extra: Partial<WbsNode> = {}): WbsNode => {
    const node = buildWbsNode(
      { projectId: project.id, workspaceId: project.workspaceId, kind, title, parentId, order: orderFor(parentId), origin: 'generated', missing, ...extra },
      { id: newId(seed), now },
    );
    out.nodes.push(node);
    out.missing[node.id] = missing;
    return node;
  };
  let taskOrder = existingTasks.length ? Math.max(...existingTasks.map((t) => t.order)) + 1 : 0;
  const addTask = (title: string, wbsNodeId: UUID, seed: string, extra: Partial<Task>, missing: string[]): Task => {
    const t = buildTask(
      { projectId: project.id, workspaceId: project.workspaceId, title, wbsNodeId, origin: 'generated', order: taskOrder++, billable: project.billingEnabled, ...extra },
      { id: newId(seed), now },
    );
    out.tasks.push(t);
    out.missing[t.id] = missing;
    return t;
  };
  const addLink = (req: Requirement, targetType: 'wbs_node' | 'task', targetId: UUID) => {
    out.traceLinks.push({
      id: newId(`link|${req.id}|${targetId}`),
      workspaceId: project.workspaceId,
      projectId: project.id,
      createdAt: now,
      updatedAt: now,
      version: 0,
      deletedAt: null,
      requirementId: req.id,
      targetType,
      targetId,
      evidence: null,
      verified: false,
    });
  };

  // 1) template phases (only those not already present)
  if (input.template) {
    input.template.phases.forEach((ph) => {
      const existing = titleIndex.get(`${ph.kind}|${normalizeTitle(ph.title)}`) ?? anyKindTitle.get(normalizeTitle(ph.title));
      if (existing) {
        out.skipped.push({ title: ph.title, reason: 'A node with this title already exists.' });
        return;
      }
      const phase = addNode(ph.kind, ph.title, null, `tpl|${input.template?.id}|${ph.key}`, ['dates', 'estimate'], { milestone: ph.milestone, origin: 'generated' });
      ph.deliverables.forEach((d, di) =>
        addNode('deliverable', d, phase.id, `tpl|${input.template?.id}|${ph.key}|d${di}`, ['dates', 'tasks']),
      );
      ph.tasks.forEach((t, ti) => {
        if (taskTitles.has(normalizeTitle(t))) return;
        addTask(t, phase.id, `tpl|${input.template?.id}|${ph.key}|t${ti}`, {}, ['dates', 'estimate', 'owner']);
      });
    });
  }

  // 2) requirements → deliverable per priority group → work package per requirement → tasks
  const reqs = input.requirements
    .filter((r) => r.projectId === project.id && !r.deletedAt)
    .slice()
    .sort(
      (a, b) =>
        PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
        a.ref.localeCompare(b.ref, undefined, { numeric: true }) ||
        (a.id < b.id ? -1 : 1),
    );
  const groupNode = new Map<string, WbsNode>();
  for (const req of reqs) {
    const label = `${req.ref} ${req.title}`;
    if (req.reviewStatus === 'rejected') {
      out.skipped.push({ requirementId: req.id, ref: req.ref, title: req.title, reason: 'Rejected requirement.' });
      continue;
    }
    if (req.priority === 'wont') {
      out.skipped.push({ requirementId: req.id, ref: req.ref, title: req.title, reason: "Marked won't have." });
      continue;
    }
    if (covered.has(req.id)) {
      out.skipped.push({ requirementId: req.id, ref: req.ref, title: req.title, reason: 'Already linked to planned work.' });
      continue;
    }
    const clash = anyKindTitle.get(normalizeTitle(req.title)) ?? anyKindTitle.get(normalizeTitle(label));
    if (clash) {
      out.skipped.push({
        requirementId: req.id,
        ref: req.ref,
        title: req.title,
        reason: `Matches existing ${clash.locked ? 'locked ' : ''}node "${clash.title}". Link it instead.`,
      });
      continue;
    }
    const prio = req.priority;
    let group = groupNode.get(prio);
    if (!group) {
      const title = GROUP_TITLE[prio];
      const existing = titleIndex.get(`deliverable|${normalizeTitle(title)}`);
      if (existing) {
        group = existing;
        out.reusedNodeIds.push(existing.id);
      } else {
        group = addNode('deliverable', title, null, `group|${prio}`, ['dates']);
      }
      groupNode.set(prio, group);
    }
    const criteria = req.acceptanceCriteria.map((c) => c.trim()).filter(Boolean);
    const wpMissing = ['dates', 'estimate', ...(criteria.length ? [] : ['acceptance'])];
    const wp = addNode('work_package', label, group.id, `wp|${req.id}`, wpMissing, { description: req.description });
    addLink(req, 'wbs_node', wp.id);
    const taskExtra: Partial<Task> = { priority: PRIORITY_MAP[prio], description: req.description };
    if (criteria.length) {
      criteria.forEach((c, ci) => {
        const t = addTask(truncate(c, 140), wp.id, `task|${req.id}|${ci}`, {
          ...taskExtra,
          description: c.length > 140 ? c : req.description,
          acceptance: [{ id: newId(`ac|${req.id}|${ci}`), text: c, done: false }],
        }, ['dates', 'estimate', 'owner']);
        addLink(req, 'task', t.id);
      });
    } else {
      const t = addTask(`Define and deliver: ${truncate(req.title, 120)}`, wp.id, `task|${req.id}|0`, taskExtra, ['dates', 'estimate', 'owner', 'acceptance']);
      addLink(req, 'task', t.id);
    }
  }

  const wpCount = out.nodes.filter((n) => n.kind === 'work_package').length;
  out.summary = out.nodes.length || out.tasks.length
    ? `Draft adds ${plural(out.nodes.length, 'node')} and ${plural(out.tasks.length, 'task')}` +
      (wpCount ? ` across ${plural(wpCount, 'work package')}` : '') +
      `. Nothing existing changes.` +
      (out.skipped.length ? ` ${plural(out.skipped.length, 'item')} skipped.` : '')
    : out.skipped.length
      ? `Nothing new to add. ${plural(out.skipped.length, 'item')} already covered or skipped.`
      : 'Nothing to generate yet. Add requirements or pick a template.';
  return out;
}

function truncate(s: string, n: number): string {
  if (s.length <= n) return s;
  const cut = s.slice(0, n - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > n * 0.6 ? cut.slice(0, sp) : cut).trimEnd()}…`;
}

function plural(n: number, one: string): string {
  return `${n} ${n === 1 ? one : `${one}s`}`;
}

import { describe, expect, it } from 'vitest';
import { makeLink, makeNode, makeProject, makeRequirement, makeTask } from './planning-fixtures';
import {
  UNASSIGNED_GROUP_ID,
  allWbsIds,
  buildWbsTree,
  flattenWbs,
  generateWbsProposal,
  reorderSibling,
  wbsCsv,
} from './wbs';

const phase1 = makeNode({ id: 'ph1', kind: 'phase', title: 'Discovery', order: 0 });
const phase2 = makeNode({ id: 'ph2', kind: 'phase', title: 'Build', order: 1 });
const wp = makeNode({ id: 'wp1', kind: 'work_package', title: 'API', parentId: 'ph2', order: 0 });

describe('buildWbsTree', () => {
  const tasks = [
    makeTask({ id: 'a', title: 'Interview client', wbsNodeId: 'ph1', status: 'done', estimateMinutes: 60, startDate: '2026-11-02', dueDate: '2026-11-03', order: 0 }),
    makeTask({ id: 'b', title: 'Write brief', wbsNodeId: 'ph1', progress: 50, estimateMinutes: 180, dueDate: '2026-11-06', order: 1 }),
    makeTask({ id: 'c', title: 'Endpoints', wbsNodeId: 'wp1', estimateMinutes: 240, order: 0 }),
    makeTask({ id: 'c1', title: 'GET /items', parentTaskId: 'c', estimateMinutes: 120, status: 'done', order: 0 }),
    makeTask({ id: 'c2', title: 'POST /items', parentTaskId: 'c', estimateMinutes: 120, order: 1 }),
    makeTask({ id: 'loose', title: 'Buy domain', order: 0 }),
    makeTask({ id: 'gone', title: 'Deleted', wbsNodeId: 'ph1', deletedAt: '2026-11-01T00:00:00Z' }),
    makeTask({ id: 'other', projectId: 'p-2', wbsNodeId: 'ph1' }),
  ];
  const tree = buildWbsTree('p-1', [phase2, wp, phase1], tasks);

  it('nests nodes, tasks and subtasks with outline codes', () => {
    expect(tree.map((n) => [n.code, n.title])).toEqual([['1', 'Discovery'], ['2', 'Build'], ['3', 'Unassigned']]);
    expect(tree[0]?.children.map((n) => [n.code, n.id])).toEqual([['1.1', 'a'], ['1.2', 'b']]);
    const api = tree[1]?.children[0];
    expect(api).toMatchObject({ code: '2.1', kind: 'work_package', depth: 1 });
    expect(api?.children[0]).toMatchObject({ code: '2.1.1', id: 'c', kind: 'task' });
    expect(api?.children[0]?.children.map((n) => n.code)).toEqual(['2.1.1.1', '2.1.1.2']);
    expect(tree[2]).toMatchObject({ id: UNASSIGNED_GROUP_ID, synthetic: true });
    expect(tree[2]?.children.map((c) => c.id)).toEqual(['loose']);
  });

  it('rolls up progress weighted by estimate, plus estimates and dates', () => {
    // Discovery: done 60min + 50% of 180 → (60*100 + 180*50)/240 = 62.5 → 63
    expect(tree[0]).toMatchObject({ progress: 63, estimateMinutes: 240, start: '2026-11-02', finish: '2026-11-06', status: 'in_progress' });
    // Endpoints rolls up its subtasks (one of two equal halves done)
    expect(tree[1]?.children[0]?.children[0]).toMatchObject({ progress: 50, estimateMinutes: 240 });
    expect(tree[1]).toMatchObject({ progress: 50, estimateMinutes: 240 });
  });

  it('falls back to count weighting and labels missing information', () => {
    const t2 = buildWbsTree('p-1', [phase1, makeNode({ id: 'empty', title: 'Later', order: 5 })], [
      makeTask({ id: 'x', wbsNodeId: 'ph1', status: 'done' }),
      makeTask({ id: 'y', wbsNodeId: 'ph1', estimateMinutes: 600 }),
      makeTask({ id: 'z', wbsNodeId: 'ph1', status: 'cancelled', estimateMinutes: 999 }),
    ], { requireOwner: true });
    expect(t2[0]?.progress).toBe(50);
    expect(t2[0]?.estimateMinutes).toBe(600);
    expect(t2[0]?.children[0]?.missing).toEqual(['dates', 'estimate', 'owner']);
    expect(t2[1]?.missing).toEqual(['tasks', 'dates']);
  });

  it('survives orphaned and cyclic parents', () => {
    const n1 = makeNode({ id: 'n1', parentId: 'n2', title: 'One' });
    const n2 = makeNode({ id: 'n2', parentId: 'n1', title: 'Two' });
    const orphan = makeNode({ id: 'n3', parentId: 'missing', title: 'Three' });
    const t = buildWbsTree('p-1', [n1, n2, orphan], [makeTask({ id: 'q', parentTaskId: 'q2' }), makeTask({ id: 'q2', parentTaskId: 'q' })]);
    expect(t.map((n) => n.title)).toEqual(['One', 'Three', 'Two', 'Unassigned']);
    expect(t[3]?.children.map((c) => c.id).sort()).toEqual(['q', 'q2']);
  });

  it('returns an empty tree for an empty project', () => {
    expect(buildWbsTree('p-1', [], [])).toEqual([]);
  });

  it('flattens by expansion state', () => {
    expect(flattenWbs(tree, new Set()).map((r) => r.node.code)).toEqual(['1', '2', '3']);
    const rows = flattenWbs(tree, new Set(['ph2', 'wp1']));
    expect(rows.map((r) => r.node.code)).toEqual(['1', '2', '2.1', '2.1.1', '3']);
    expect(rows[1]).toMatchObject({ hasChildren: true, expanded: true });
    expect(flattenWbs(tree, allWbsIds(tree))).toHaveLength(10);
  });

  it('exports CSV with escaping', () => {
    const csv = wbsCsv(buildWbsTree('p-1', [makeNode({ id: 'q', title: 'Scope, "v2"' })], [makeTask({ wbsNodeId: 'q', title: 'Draft', estimateMinutes: 90, dueDate: '2026-11-20' })]));
    expect(csv.split('\r\n')).toEqual([
      'Code,Type,Title,Status,Progress %,Estimate h,Start,Finish,Missing',
      '1,Phase,"Scope, ""v2""",Backlog,0,1.5,2026-11-20,2026-11-20,',
      '1.1,Task,Draft,Backlog,0,1.5,2026-11-20,2026-11-20,',
      '',
    ]);
  });
});

describe('reorderSibling', () => {
  const items = [{ id: 'a', order: 10 }, { id: 'b', order: 20 }, { id: 'c', order: 30 }];
  it('moves up and down with normalized orders', () => {
    expect(reorderSibling(items, 'b', 'up')).toEqual([{ id: 'b', order: 0 }, { id: 'a', order: 1 }, { id: 'c', order: 2 }]);
    expect(reorderSibling(items, 'b', 'down')).toEqual([{ id: 'a', order: 0 }, { id: 'c', order: 1 }, { id: 'b', order: 2 }]);
  });
  it('is a no-op at the edges and for unknown ids', () => {
    expect(reorderSibling(items, 'a', 'up').map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(reorderSibling(items, 'c', 'down').map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(reorderSibling(items, 'zz', 'down').map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('generateWbsProposal', () => {
  const project = makeProject({ updatedAt: '2026-11-16T00:00:00.000Z' });
  const reqs = [
    makeRequirement({ id: 'r1', ref: 'REQ-001', title: 'Export invoices to PDF', priority: 'must', acceptanceCriteria: ['PDF includes line items', 'PDF opens in Preview'] }),
    makeRequirement({ id: 'r2', ref: 'REQ-002', title: 'Dark mode', priority: 'should' }),
    makeRequirement({ id: 'r3', ref: 'REQ-003', title: 'Offline sync', priority: 'must' }),
    makeRequirement({ id: 'r4', ref: 'REQ-004', title: 'Gamification', priority: 'wont' }),
    makeRequirement({ id: 'r5', ref: 'REQ-005', title: 'Fax support', priority: 'could', reviewStatus: 'rejected' }),
    makeRequirement({ id: 'r6', ref: 'REQ-006', title: 'Search', priority: 'must' }),
  ];

  it('builds deliverables per priority group, work packages per requirement and tasks from criteria', () => {
    const p = generateWbsProposal({ project, requirements: reqs, nodes: [], tasks: [] });
    const titles = p.nodes.map((n) => `${n.kind}:${n.title}`);
    expect(titles).toEqual([
      'deliverable:Must-have scope',
      'work_package:REQ-001 Export invoices to PDF',
      'work_package:REQ-003 Offline sync',
      'work_package:REQ-006 Search',
      'deliverable:Should-have scope',
      'work_package:REQ-002 Dark mode',
    ]);
    expect(p.tasks.map((t) => t.title)).toEqual([
      'PDF includes line items',
      'PDF opens in Preview',
      'Define and deliver: Offline sync',
      'Define and deliver: Search',
      'Define and deliver: Dark mode',
    ]);
    expect(p.tasks.every((t) => t.origin === 'generated' && !t.startDate && !t.estimateMinutes)).toBe(true);
    expect(p.tasks[0]).toMatchObject({ priority: 'high', status: 'backlog' });
    expect(p.missing[p.tasks[0]?.id as string]).toEqual(['dates', 'estimate', 'owner']);
    expect(p.missing[p.tasks[2]?.id as string]).toContain('acceptance');
    expect(p.nodes[2]?.missing).toContain('acceptance');
    expect(p.skipped.map((s) => s.ref)).toEqual(['REQ-005', 'REQ-004']); // could (rejected) before wont
    expect(p.traceLinks.filter((l) => l.requirementId === 'r1').map((l) => l.targetType)).toEqual(['wbs_node', 'task', 'task']);
    expect(p.summary).toBe('Draft adds 6 nodes and 5 tasks across 4 work packages. Nothing existing changes. 2 items skipped.');
    // valid tree even with no dates or estimates
    const tree = buildWbsTree('p-1', p.nodes, p.tasks);
    expect(tree.map((n) => n.code)).toEqual(['1', '2']);
    expect(tree[0]?.missing).toEqual(['dates', 'estimate']);
  });

  it('is deterministic', () => {
    const a = generateWbsProposal({ project, requirements: reqs, nodes: [], tasks: [] });
    const b = generateWbsProposal({ project, requirements: [...reqs].reverse(), nodes: [], tasks: [] });
    expect(b).toEqual(a);
    expect(new Set([...a.nodes, ...a.tasks, ...a.traceLinks].map((x) => x.id)).size).toBe(a.nodes.length + a.tasks.length + a.traceLinks.length);
  });

  it('is additive: skips covered requirements and locked titles, reuses groups, never edits existing records', () => {
    const lockedNode = makeNode({ id: 'locked', kind: 'work_package', title: 'Offline Sync', locked: true, parentId: 'must' });
    const mustGroup = makeNode({ id: 'must', kind: 'deliverable', title: 'Must-have scope', order: 3 });
    const doneTask = makeTask({ id: 'existing', title: 'Search index', wbsNodeId: 'must', order: 7 });
    const nodes = [mustGroup, lockedNode];
    const tasks = [doneTask];
    const snapshot = JSON.stringify({ nodes, tasks });
    const links = [makeLink('r6', 'task', 'existing')];
    const p = generateWbsProposal({ project, requirements: reqs, nodes, tasks, traceLinks: links });
    expect(JSON.stringify({ nodes, tasks })).toBe(snapshot);
    expect(p.reusedNodeIds).toEqual(['must']);
    expect(p.nodes.find((n) => n.title.includes('Export'))?.parentId).toBe('must');
    expect(p.nodes.find((n) => n.title.includes('Export'))?.order).toBe(1); // after existing sibling
    expect(p.tasks[0]?.order).toBe(8);
    const reasons = Object.fromEntries(p.skipped.map((s) => [s.ref, s.reason]));
    expect(reasons['REQ-003']).toBe('Matches existing locked node "Offline Sync". Link it instead.');
    expect(reasons['REQ-006']).toBe('Already linked to planned work.');
    expect(p.nodes.some((n) => n.id === 'must' || n.id === 'locked')).toBe(false);
  });

  it('adds template phases that do not exist yet', () => {
    const template = {
      id: 'tpl-x', workspaceId: '*', createdAt: '', updatedAt: '', version: 0, name: 'X', type: 'side' as const, description: '', builtIn: true,
      phases: [
        { key: 'plan', title: 'Plan', kind: 'phase' as const, milestone: false, deliverables: ['Plan doc'], tasks: ['Write plan'] },
        { key: 'ship', title: 'Ship', kind: 'phase' as const, milestone: true, deliverables: [], tasks: ['Release'] },
      ],
    };
    const p = generateWbsProposal({ project, requirements: [], nodes: [makeNode({ title: 'plan' })], tasks: [], template });
    expect(p.nodes.map((n) => n.title)).toEqual(['Ship']);
    expect(p.nodes[0]?.milestone).toBe(true);
    expect(p.tasks.map((t) => t.title)).toEqual(['Release']);
    expect(generateWbsProposal({ project, requirements: [], nodes: [], tasks: [] }).summary).toBe('Nothing to generate yet. Add requirements or pick a template.');
  });
});

import { describe, expect, it } from 'vitest';
import { buildWbsTree } from './wbs';
import { makeNode, makeProject, makeTask } from './planning-fixtures';
import {
  BUILT_IN_TEMPLATES,
  addPhase,
  builtInTemplate,
  instantiateTemplate,
  movePhase,
  removePhase,
  templateFromProject,
  updatePhase,
} from './templates';

const titles = (id: string) => BUILT_IN_TEMPLATES.find((t) => t.id === id)?.phases.map((p) => p.title.toLowerCase()) ?? [];

describe('BUILT_IN_TEMPLATES', () => {
  it('has the five fixed ids, shared workspace and builtIn flag', () => {
    expect(BUILT_IN_TEMPLATES.map((t) => t.id)).toEqual(['tpl-freelance', 'tpl-thesis', 'tpl-senior', 'tpl-side', 'tpl-personal', 'tpl-blank']);
    expect(BUILT_IN_TEMPLATES.every((t) => t.workspaceId === '*' && t.builtIn)).toBe(true);
    expect(builtInTemplate('thesis').id).toBe('tpl-thesis');
  });
  it('includes the required milestones', () => {
    expect(titles('tpl-thesis')).toEqual(['proposal', 'literature review', 'methodology', 'analysis', 'draft', 'feedback', 'submission']);
    expect(titles('tpl-senior')).toEqual(['scope', 'requirements', 'design', 'implementation', 'validation', 'report', 'presentation']);
    expect(titles('tpl-freelance')).toEqual(['discovery', 'proposal', 'design', 'build', 'review', 'handoff']);
  });
  it('every phase of the typed templates has example deliverables and tasks with unique keys', () => {
    for (const t of BUILT_IN_TEMPLATES.filter((x) => x.id !== 'tpl-blank')) {
      expect(new Set(t.phases.map((p) => p.key)).size).toBe(t.phases.length);
      for (const p of t.phases) {
        expect(p.deliverables.length).toBeGreaterThan(0);
        expect(p.tasks.length).toBeGreaterThan(0);
      }
    }
  });

  it('"Start from scratch" has exactly one empty phase and is never picked by type', () => {
    const blank = BUILT_IN_TEMPLATES.find((t) => t.id === 'tpl-blank')!;
    expect(blank.phases).toHaveLength(1);
    expect(blank.phases[0].tasks).toEqual([]);
    expect(builtInTemplate('side').id).toBe('tpl-side');
  });
});

describe('instantiateTemplate', () => {
  let n = 0;
  const ctx = { projectId: 'p-1', workspaceId: 'ws-1', now: '2026-11-16T00:00:00.000Z', newId: () => `id-${++n}` };

  it('creates phase + deliverable nodes and tasks under phases', () => {
    const tpl = builtInTemplate('senior');
    const { nodes, tasks } = instantiateTemplate(tpl, ctx);
    const phases = nodes.filter((x) => x.kind === 'phase');
    expect(phases).toHaveLength(7);
    expect(nodes.filter((x) => x.kind === 'deliverable').every((d) => phases.some((p) => p.id === d.parentId))).toBe(true);
    expect(tasks.every((t) => t.origin === 'template' && t.commitment === 'tentative' && !t.startDate)).toBe(true);
    expect(new Set([...nodes, ...tasks].map((x) => x.id)).size).toBe(nodes.length + tasks.length);
    const tree = buildWbsTree('p-1', nodes, tasks);
    expect(tree.map((x) => x.code)).toEqual(['1', '2', '3', '4', '5', '6', '7']);
  });

  it('lays out tentative working-day dates when a start date is given', () => {
    const { nodes, tasks } = instantiateTemplate(builtInTemplate('personal'), { ...ctx, startDate: '2026-11-14' }); // Saturday
    expect(tasks[0]).toMatchObject({ startDate: '2026-11-16', dueDate: '2026-11-17', durationDays: 2 });
    expect(tasks[1]).toMatchObject({ startDate: '2026-11-18', dueDate: '2026-11-19' });
    expect(tasks[2]).toMatchObject({ startDate: '2026-11-20', dueDate: '2026-11-23' });
    const wrap = nodes.find((x) => x.title === 'Wrap up');
    expect(wrap?.milestoneDate).toBe(tasks[tasks.length - 1]?.dueDate);
  });
});

describe('phase editing', () => {
  const base = builtInTemplate('side').phases;
  it('adds with unique keys at an index', () => {
    const out = addPhase(base, { title: 'MVP' }, 1);
    expect(out).toHaveLength(base.length + 1);
    expect(out[1]).toMatchObject({ key: 'mvp-2', title: 'MVP', deliverables: [], tasks: [] });
    expect(base).toHaveLength(4); // input untouched
  });
  it('removes by index or key', () => {
    expect(removePhase(base, 0).map((p) => p.key)).toEqual(['mvp', 'launch', 'iterate']);
    expect(removePhase(base, 'launch').map((p) => p.key)).toEqual(['idea', 'mvp', 'iterate']);
    expect(removePhase(base, 'nope')).toEqual(base);
  });
  it('moves up/down and ignores edges', () => {
    expect(movePhase(base, 1, 'up').map((p) => p.key)).toEqual(['mvp', 'idea', 'launch', 'iterate']);
    expect(movePhase(base, 3, 'down').map((p) => p.key)).toEqual(['idea', 'mvp', 'launch', 'iterate']);
    expect(updatePhase(base, 0, { title: 'Spark' })[0]?.title).toBe('Spark');
  });
});

describe('templateFromProject', () => {
  it('captures phases, deliverables and tasks but no dates', () => {
    const project = makeProject({ name: 'Acme site', type: 'freelance' });
    const nodes = [
      makeNode({ id: 'a', title: 'Plan', order: 0, milestone: true }),
      makeNode({ id: 'b', title: 'Make', order: 1 }),
      makeNode({ id: 'a1', title: 'Brief', kind: 'deliverable', parentId: 'a' }),
      makeNode({ id: 'b1', title: 'Pages', kind: 'work_package', parentId: 'b' }),
    ];
    const tasks = [
      makeTask({ title: 'Call client', wbsNodeId: 'a', dueDate: '2026-11-20', order: 0 }),
      makeTask({ title: 'Build home page', wbsNodeId: 'b1', order: 1 }),
      makeTask({ title: 'Dropped idea', wbsNodeId: 'b', status: 'cancelled' }),
      makeTask({ title: 'Buy fonts', order: 2 }),
    ];
    const t = templateFromProject(project, nodes, tasks, 'Website playbook', { now: '2026-11-16T00:00:00.000Z' });
    expect(t).toMatchObject({ name: 'Website playbook', type: 'freelance', builtIn: false, workspaceId: 'ws-1' });
    expect(t.phases).toEqual([
      { key: 'plan', title: 'Plan', kind: 'phase', milestone: true, deliverables: ['Brief'], tasks: ['Call client'] },
      { key: 'make', title: 'Make', kind: 'phase', milestone: false, deliverables: [], tasks: ['Build home page'] },
      { key: 'general', title: 'General', kind: 'phase', milestone: false, deliverables: [], tasks: ['Buy fonts'] },
    ]);
    expect(templateFromProject(project, nodes, tasks, 'Website playbook').id).toBe(t.id);
  });
});

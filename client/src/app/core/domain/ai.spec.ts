import { describe, expect, it } from 'vitest';
import type { Requirement, Task } from '../model/types';
import { APPROVED_REQUIREMENT_SKIP, NO_AI, applyApprovedSuggestions, buildSuggestionDiff, type AiSuggestion } from './ai';

const base = { workspaceId: 'ws', createdAt: '', updatedAt: '', version: 1 };
const req = (over: Partial<Requirement>): Requirement => ({
  ...base, id: 'r1', projectId: 'p1', ref: 'REQ-001', title: 'Export PDF', description: 'Printable export', source: 'brief', priority: 'must',
  acceptanceCriteria: ['A4'], reviewStatus: 'draft', origin: 'manual', ...over,
});
const task = (over: Partial<Task>): Task => ({ ...base, id: 't1', projectId: 'p1', title: 'Build exporter', description: '', estimateMinutes: 120, durationDays: 1, ...over }) as Task;

const current = {
  requirements: [req({}), req({ id: 'r2', ref: 'REQ-002', title: 'Offline mode', reviewStatus: 'approved' })],
  tasks: [{ ...task({}), id: 't1' } as Task, { ...task({}), id: 't2', title: 'Write tests' } as Task],
};

const suggestions: AiSuggestion[] = [
  { kind: 'requirement', proposed: { title: 'Sync conflicts are visible', priority: 'should', acceptanceCriteria: ['Shown in settings'] }, rationale: 'Brief §9', assumptions: ['Single user'] },
  { kind: 'requirement', proposed: { ref: 'REQ-001', title: 'Export PDF', acceptanceCriteria: ['A4', 'Letter'] }, rationale: 'US clients', assumptions: [] },
  { kind: 'requirement', proposed: { title: 'offline MODE', description: 'Rewrite!' }, rationale: 'x', assumptions: [] },
  { kind: 'requirement', proposed: { id: 'r1', title: 'Export PDF', description: 'Printable export' }, rationale: 'no-op', assumptions: [] },
  { kind: 'task', proposed: { title: 'Design PDF layout', estimateMinutes: 90 }, rationale: 'needed', assumptions: ['Brand kit available'] },
  { kind: 'estimate', proposed: { taskId: 't1', estimateMinutes: 240 }, rationale: 'complex', assumptions: [] },
  { kind: 'estimate', proposed: { taskId: 'nope', estimateMinutes: 1 }, rationale: '', assumptions: [] },
  { kind: 'dependency', proposed: { predecessorId: 't1', successorId: 't2' }, rationale: 'test after build', assumptions: [] },
  { kind: 'dependency', proposed: { predecessorId: 't1', successorId: 't1' }, rationale: '', assumptions: [] },
];

describe('buildSuggestionDiff', () => {
  const diff = buildSuggestionDiff(current, suggestions);
  it('produces add/change entries with field-level before/after, flagged ai_suggested', () => {
    expect(diff.map((d) => [d.diffId, d.entity, d.op, d.blocked ?? null])).toEqual([
      ['ai-1', 'requirement', 'add', null],
      ['ai-2', 'requirement', 'change', null],
      ['ai-3', 'requirement', 'change', APPROVED_REQUIREMENT_SKIP],
      ['ai-5', 'task', 'add', null],
      ['ai-6', 'task', 'change', null],
      ['ai-7', 'task', 'change', 'task not found'],
      ['ai-8', 'dependency', 'add', null],
      ['ai-9', 'dependency', 'add', 'a task cannot depend on itself'],
    ]);
    expect(diff.every((d) => d.flag === 'ai_suggested')).toBe(true);
    expect(diff[1]?.fields).toEqual([{ field: 'acceptanceCriteria', before: ['A4'], after: ['A4', 'Letter'] }]);
    expect(diff[4]?.fields).toEqual([{ field: 'estimateMinutes', before: 120, after: 240 }]);
    expect(diff[0]?.assumptions).toEqual(['Single user']);
    expect(diff[6]?.title).toBe('Build exporter → Write tests');
  });
  it('skips dependencies that already exist', () => {
    const d = buildSuggestionDiff({ ...current, dependencies: [{ ...base, id: 'd', projectId: 'p1', predecessorId: 't1', successorId: 't2', type: 'FS', lagDays: 0 }] }, [suggestions[7] as AiSuggestion]);
    expect(d).toEqual([]);
  });
  it('the disabled provider returns nothing', async () => {
    expect(await NO_AI.suggest({ projectText: 'x', existing: { requirements: [], tasks: [] } })).toEqual([]);
  });
});

describe('applyApprovedSuggestions', () => {
  const diff = buildSuggestionDiff(current, suggestions);
  let id = 0;
  const ctx = { projectId: 'p1', workspaceId: 'ws', now: 'NOW', newId: () => `new-${++id}`, requirements: current.requirements, tasks: current.tasks };
  it('applies only approved entries; new requirements are drafts, never accepted', () => {
    const r = applyApprovedSuggestions(diff, ['ai-1', 'ai-5', 'ai-6', 'ai-8'], ctx);
    expect(r.creates.map((c) => c.entity)).toEqual(['requirement', 'task', 'dependency']);
    const newReq = r.creates[0]?.record as Requirement;
    expect(newReq).toMatchObject({ ref: 'REQ-003', reviewStatus: 'draft', origin: 'ai_suggested', priority: 'should', acceptanceCriteria: ['Shown in settings'], provenance: 'AI assumptions: Single user' });
    expect(r.creates[1]?.record).toMatchObject({ title: 'Design PDF layout', estimateMinutes: 90, origin: 'ai_suggested', status: 'backlog', commitment: 'tentative' });
    expect(r.updates).toEqual([{ entity: 'task', id: 't1', patch: { estimateMinutes: 240, updatedAt: 'NOW' } }]);
    expect(r.skipped).toEqual([]);
  });
  it('never touches approved requirements, even if approval happened after the diff was built', () => {
    const r = applyApprovedSuggestions(diff, ['ai-2', 'ai-3', 'ai-7', 'ai-9'], { ...ctx, requirements: [req({ reviewStatus: 'approved' }), current.requirements[1] as Requirement] });
    expect(r.updates).toEqual([]);
    expect(r.creates).toEqual([]);
    expect(r.skipped).toEqual([
      { diffId: 'ai-2', reason: APPROVED_REQUIREMENT_SKIP },
      { diffId: 'ai-3', reason: APPROVED_REQUIREMENT_SKIP },
      { diffId: 'ai-7', reason: 'task not found' },
      { diffId: 'ai-9', reason: 'a task cannot depend on itself' },
    ]);
    expect(APPROVED_REQUIREMENT_SKIP).toBe('approved requirement — not modified');
  });
  it('changes draft requirements with changedAt and allocates unique refs for several adds', () => {
    const r = applyApprovedSuggestions(diff, ['ai-2'], ctx);
    expect(r.updates).toEqual([{ entity: 'requirement', id: 'r1', patch: { acceptanceCriteria: ['A4', 'Letter'], changedAt: 'NOW', updatedAt: 'NOW' } }]);
    const two = buildSuggestionDiff(current, [suggestions[0] as AiSuggestion, { ...(suggestions[0] as AiSuggestion), proposed: { title: 'Another' } } as AiSuggestion]);
    const res = applyApprovedSuggestions(two, ['ai-1', 'ai-2'], ctx);
    expect(res.creates.map((c) => (c.record as Requirement).ref)).toEqual(['REQ-003', 'REQ-004']);
  });
});

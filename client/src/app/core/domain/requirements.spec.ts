import { describe, expect, it } from 'vitest';
import { makeLink, makeNode, makeRequirement, makeTask } from './planning-fixtures';
import {
  detectPriority,
  extractRequirements,
  jaccard,
  nextRequirementRef,
  requirementTokens,
  reviewRequirements,
  summarizeReview,
  summarizeReviewDetail,
  traceabilityRows,
  vagueTerms,
} from './requirements';

const BRIEF = `# Client portal brief

Background: the studio wants a portal. It has a blue logo.

## Requirements
- Clients must be able to log in with email and password.
  Acceptance: Login works with a valid account; Wrong password shows an error
- Invoices should be downloadable as PDF (Must)
  - include the logo
Acceptance criteria:
- PDF matches the on-screen invoice
- File name contains the invoice number

1. The portal could show project progress.
2) Dark mode won't be part of v1.

The system shall send a reminder 3 days before an invoice is due. It looks nice.
When offline, the app needs to queue changes.
Given a client with two projects
When they open the portal
Then both projects are listed
`;

describe('extractRequirements', () => {
  const reqs = extractRequirements(BRIEF, { source: 'brief.md', startIndex: 4 });

  it('finds bullets, numbered items and keyword sentences with provenance', () => {
    expect(reqs.map((r) => [r.ref, r.kind, r.provenance, r.priority])).toEqual([
      ['REQ-004', 'bullet', 'line 6', 'must'],
      ['REQ-005', 'bullet', 'line 8', 'must'],
      ['REQ-006', 'numbered', 'line 14', 'could'],
      ['REQ-007', 'numbered', 'line 15', 'wont'],
      ['REQ-008', 'sentence', 'line 17', 'must'],
      ['REQ-009', 'sentence', 'line 18', 'must'],
    ]);
    expect(reqs[0]?.title).toBe('Clients must be able to log in with email and password');
    expect(reqs[0]?.section).toBe('Requirements');
    expect(reqs[0]?.source).toBe('brief.md');
    expect(reqs[1]?.title).toBe('Invoices should be downloadable as PDF');
    expect(reqs[1]?.description).toContain('- include the logo');
  });

  it('attaches acceptance criteria from AC lines, following bullets and Given/When/Then', () => {
    expect(reqs[0]?.acceptanceCriteria).toEqual(['Login works with a valid account', 'Wrong password shows an error']);
    expect(reqs[1]?.acceptanceCriteria).toEqual(['PDF matches the on-screen invoice', 'File name contains the invoice number']);
    expect(reqs[5]?.acceptanceCriteria).toEqual(['Given a client with two projects; When they open the portal; Then both projects are listed']);
    expect(reqs[2]?.acceptanceCriteria).toEqual([]);
  });

  it('is deterministic and handles empty input', () => {
    expect(extractRequirements(BRIEF, { source: 'brief.md', startIndex: 4 })).toEqual(reqs);
    expect(extractRequirements('', { source: 'x', startIndex: 1 })).toEqual([]);
    expect(extractRequirements('Just a note about the weather.', { source: 'x', startIndex: 1 })).toEqual([]);
  });

  it('extracts per page with page provenance', () => {
    const r = extractRequirements('', {
      source: 'spec.pdf',
      startIndex: 1,
      pages: [{ page: 1, text: 'Intro text.' }, { page: 2, text: 'Overview\n- Users must export CSV' }],
    });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ ref: 'REQ-001', provenance: 'page 2, line 2', page: 2 });
  });

  it('truncates long titles but keeps the full description', () => {
    const long = `- The app must ${'support many things '.repeat(12)}`;
    const [r] = extractRequirements(long, { source: 'x', startIndex: 1 });
    expect(r?.title.length).toBeLessThanOrEqual(120);
    expect(r?.title.endsWith('…')).toBe(true);
    expect(r?.description.length).toBeGreaterThan(200);
  });
});

describe('detectPriority', () => {
  it('prefers explicit tags over keywords', () => {
    expect(detectPriority('Users should export data [M]')).toBe('must');
    expect(detectPriority('Priority: could — users must see a tour')).toBe('could');
    expect(detectPriority('MoSCoW: W, sync must work')).toBe('wont');
    expect(detectPriority('The system will not support fax')).toBe('wont');
    expect(detectPriority('It is required to log in')).toBe('must');
    expect(detectPriority('Nice to have: confetti')).toBe('could');
    expect(detectPriority('Show a calendar')).toBe('should');
  });
});

describe('nextRequirementRef', () => {
  it('uses max + 1 and pads', () => {
    expect(nextRequirementRef([])).toBe('REQ-001');
    expect(nextRequirementRef([{ ref: 'REQ-002' }, { ref: 'REQ-010' }, { ref: 'custom' }])).toBe('REQ-011');
    expect(nextRequirementRef([{ ref: 'REQ-999' }])).toBe('REQ-1000');
  });
});

describe('reviewRequirements', () => {
  const r1 = makeRequirement({ id: 'r1', ref: 'REQ-001', title: 'Export invoices as PDF files', acceptanceCriteria: ['Opens in Preview'] });
  const r2 = makeRequirement({ id: 'r2', ref: 'REQ-002', title: 'The system must export invoice as PDF file' });
  const r3 = makeRequirement({ id: 'r3', ref: 'REQ-003', title: 'Pages load fast and are user-friendly', acceptanceCriteria: ['ok'] });
  const r4 = makeRequirement({ id: 'r4', ref: 'REQ-004', title: 'Pages load in under 2 seconds', acceptanceCriteria: ['ok'] });
  const rejected = makeRequirement({ id: 'rx', ref: 'REQ-005', title: 'Fax', reviewStatus: 'rejected' });
  const wont = makeRequirement({ id: 'rw', ref: 'REQ-006', title: 'Gamified badges for streaks', priority: 'wont', acceptanceCriteria: ['n/a'] });
  const t1 = makeTask({ id: 't1', title: 'Build PDF export' });
  const t2 = makeTask({ id: 't2', title: 'Set up CI' });
  const t2sub = makeTask({ id: 't3', title: 'Child of linked', parentTaskId: 't1' });
  const hotfix = makeTask({ id: 't4', title: 'Hotfix', workType: 'unplanned' });
  const links = [makeLink('r1', 'task', 't1'), makeLink('r3', 'wbs_node', 'n1'), makeLink('r4', 'task', 'ghost')];
  const findings = reviewRequirements([r1, r2, r3, r4, rejected, wont], links, [t1, t2, t2sub, hotfix], { traceabilityExpected: true });
  const of = (kind: string) => findings.filter((f) => f.kind === kind);

  it('flags missing acceptance criteria', () => {
    expect(of('missing_acceptance').map((f) => f.requirementId)).toEqual(['r2']);
    expect(of('missing_acceptance')[0]?.nextAction).toBe('Add how you will know it is done.');
  });
  it('flags duplicates by token Jaccard ≥ 0.8 and names both ids', () => {
    expect(of('duplicate')).toEqual([
      expect.objectContaining({ requirementId: 'r2', relatedId: 'r1', message: 'REQ-002 looks like a duplicate of REQ-001.' }),
    ]);
  });
  it('flags requirements with no live planned work (wont exempt)', () => {
    expect(of('no_planned_work').map((f) => f.requirementId)).toEqual(['r2', 'r4']);
  });
  it('flags vague wording only without numbers', () => {
    expect(of('vague').map((f) => f.requirementId)).toEqual(['r3']);
    expect(of('vague')[0]?.message).toBe('REQ-003 uses vague wording: "fast", "user-friendly".');
  });
  it('flags unlinked tasks only when traceability is expected (subtasks of linked tasks and unplanned work exempt)', () => {
    expect(of('task_without_requirement').map((f) => f.taskId)).toEqual(['t2']);
    const relaxed = reviewRequirements([r1], links, [t1, t2], { traceabilityExpected: false });
    expect(relaxed.some((f) => f.kind === 'task_without_requirement')).toBe(false);
  });
  it('summarizes in brand voice', () => {
    expect(summarizeReview(findings)).toBe('Review 3 requirements with missing details. Check 1 possible duplicate. Link 1 task to a requirement.');
    expect(summarizeReview([])).toBe('Requirements look ready. Keep work moving.');
    expect(summarizeReview(of('missing_acceptance').concat(of('vague')))).toBe('Review 2 requirements with missing details.');
    expect(summarizeReviewDetail(findings).lines).toContain('1 with vague wording');
  });
});

describe('similarity helpers', () => {
  it('normalizes tokens and computes Jaccard', () => {
    expect([...requirementTokens('The Users must export Invoices!')]).toEqual(['export', 'invoice']);
    expect(jaccard(new Set(['a', 'b']), new Set(['a', 'b']))).toBe(1);
    expect(jaccard(new Set(['a', 'b']), new Set(['b', 'c']))).toBeCloseTo(1 / 3);
    expect(vagueTerms('Respond within 200 ms, fast')).toEqual([]);
    expect(vagueTerms('Supports CSV, Excel, etc.')).toEqual(['etc']);
  });
});

describe('traceabilityRows', () => {
  it('walks requirement → deliverable → work package → task → evidence', () => {
    const d = makeNode({ id: 'd', kind: 'deliverable', title: 'Billing' });
    const wp = makeNode({ id: 'wp', kind: 'work_package', title: 'PDF export', parentId: 'd' });
    const empty = makeNode({ id: 'wp2', kind: 'work_package', title: 'Reminders', parentId: 'd' });
    const t = makeTask({ id: 't', title: 'Render PDF', wbsNodeId: 'wp', status: 'done' });
    const sub = makeTask({ id: 'ts', title: 'Fonts', parentTaskId: 't' });
    const loose = makeTask({ id: 'tl', title: 'Write docs' });
    const reqs = [
      makeRequirement({ id: 'r2', ref: 'REQ-002', title: 'Reminders' }),
      makeRequirement({ id: 'r1', ref: 'REQ-001', title: 'PDF' }),
      makeRequirement({ id: 'r3', ref: 'REQ-003', title: 'Docs' }),
      makeRequirement({ id: 'r4', ref: 'REQ-004', title: 'Nothing yet' }),
    ];
    const links = [
      makeLink('r1', 'wbs_node', 'wp'),
      makeLink('r1', 'evidence', null, { id: 'ev', evidence: 'Test run #12', verified: true }),
      makeLink('r2', 'wbs_node', 'wp2'),
      makeLink('r3', 'task', 'tl'),
    ];
    const rows = traceabilityRows(reqs, links, [d, wp, empty], [t, sub, loose]);
    expect(rows.map((r) => [r.ref, r.deliverable?.title ?? null, r.workPackage?.title ?? null, r.task?.title ?? null, r.status])).toEqual([
      ['REQ-001', 'Billing', 'PDF export', 'Render PDF', 'verified'],
      ['REQ-002', 'Billing', 'Reminders', null, 'partial'],
      ['REQ-003', null, null, 'Write docs', 'traced'],
      ['REQ-004', null, null, null, 'untraced'],
    ]);
    expect(rows[0]?.evidence).toEqual([{ linkId: 'ev', text: 'Test run #12', verified: true }]);
  });
});

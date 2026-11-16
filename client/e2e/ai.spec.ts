import { expect, Page, Route, test } from '@playwright/test';
import { openApp } from './helpers';

/**
 * Optional AI suggestions, end to end against a mocked server (page.route): no Django, no AI provider.
 * The workspace becomes "synced" through the real Settings → Sync UI (sign in + enable sync), with
 * every /api/** call answered by the mock. Verifies: availability is checked up front, nothing is sent
 * before consent, the diff marks AI suggestions, only approved items are applied, an approved
 * requirement is never modified, and a dependency cycle is skipped and reported.
 */

const APPROVED_TITLE = 'Export invoices as PDF';
const APPROVED_CRITERION = 'A4 and Letter sizes';

const SUGGESTIONS = [
  {
    kind: 'requirement', title: APPROVED_TITLE, detail: 'Rewritten by AI',
    proposed: { title: APPROVED_TITLE, description: 'Rewritten by AI', priority: 'could', acceptanceCriteria: ['Anything'] },
    rationale: 'Tries to rewrite an approved requirement.', assumptions: [],
  },
  {
    kind: 'requirement', title: 'Password reset by email', detail: 'Self-service reset',
    proposed: { title: 'Password reset by email', description: 'Self-service reset', priority: 'must', acceptanceCriteria: ['Link expires after one hour'] },
    rationale: 'Accounts need recovery.', assumptions: ['Users have verified email addresses'],
  },
  {
    kind: 'requirement', title: 'Dark mode', detail: '',
    proposed: { title: 'Dark mode', description: '', priority: 'could', acceptanceCriteria: [] },
    rationale: 'Nice to have.', assumptions: [],
  },
  { kind: 'task', title: 'Write reset email copy', detail: '', proposed: { title: 'Write reset email copy', estimateMinutes: 60, requirementRef: null }, rationale: 'Needed for reset.', assumptions: [] },
  { kind: 'estimate', title: 'Estimate: Write the goal', detail: '', proposed: { taskTitle: 'Write the goal', estimateMinutes: 120 }, rationale: 'Short task.', assumptions: [] },
  {
    kind: 'dependency', title: 'Write the goal → Choose a finish date', detail: '',
    proposed: { predecessorTitle: 'Write the goal', successorTitle: 'Choose a finish date', type: 'FS', lagDays: 0 }, rationale: 'Goal first.', assumptions: [],
  },
  {
    kind: 'dependency', title: 'Choose a finish date → Write the goal', detail: '',
    proposed: { predecessorTitle: 'Choose a finish date', successorTitle: 'Write the goal', type: 'FS', lagDays: 0 }, rationale: 'Contradicts the other.', assumptions: [],
  },
  {
    kind: 'dependency', title: 'Write the goal → Ghost task', detail: '',
    proposed: { predecessorTitle: 'Write the goal', successorTitle: 'Ghost task', type: 'FS', lagDays: 0 }, rationale: 'Unknown task.', assumptions: [],
  },
];

interface MockState {
  available: boolean;
  statusCalls: number;
  suggestBodies: { kind: string; context: string; workspaceId: string }[];
}

async function mockServer(page: Page, available: boolean): Promise<MockState> {
  const state: MockState = { available, statusCalls: 0, suggestBodies: [] };
  let cursor = 0;
  await page.addInitScript(() => {
    (window as unknown as { __FYRWAY_API__: string }).__FYRWAY_API__ = location.origin;
  });
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    if (method === 'POST' && path === '/api/auth/login') return json(route, { token: 'e2e-token', user: { id: 'u1', email: 'ai@example.test' } });
    if (method === 'POST' && path === '/api/workspaces') return json(route, { id: (req.postDataJSON() as { id: string }).id, name: 'ws', role: 'owner' }, 201);
    if (method === 'GET' && path === '/api/workspaces') return json(route, []);
    if (method === 'POST' && path === '/api/sync/push') {
      const ops = (req.postDataJSON() as { ops: { opId: string }[] }).ops;
      cursor += ops.length;
      return json(route, { results: ops.map((o) => ({ opId: o.opId, status: 'applied', version: 1 })), cursor });
    }
    if (method === 'GET' && path === '/api/sync/pull') return json(route, { records: [], cursor, more: false });
    if (method === 'GET' && path === '/api/ai/status') {
      state.statusCalls++;
      return json(route, { available: state.available });
    }
    if (method === 'POST' && path === '/api/ai/suggest') {
      state.suggestBodies.push(req.postDataJSON() as MockState['suggestBodies'][number]);
      return json(route, { proposalOnly: true, suggestions: SUGGESTIONS, dropped: 0 });
    }
    return json(route, { error: { code: 'not_found', message: 'Not found.' } }, 404);
  });
  return state;
}

async function enableSyncThroughSettings(page: Page) {
  await openApp(page, '/settings/sync');
  await page.getByLabel('Email').fill('ai@example.test');
  await page.getByLabel('Password').fill('correct-horse-battery-9');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Signed in as ai@example.test.')).toBeVisible();
  await page.getByRole('button', { name: 'Enable sync for this workspace' }).click();
  await expect(page.getByText(/Sync is on for/)).toBeVisible();
}

async function createProjectWithTasks(page: Page, name: string) {
  await openApp(page, '/projects/new');
  await page.getByRole('radio', { name: /^Personal project/ }).check();
  await page.getByLabel('Project name').fill(name);
  const names = await page.getByRole('button', { name: /^Add suggested task:/ }).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
  for (const n of names) await page.getByRole('button', { name: n, exact: true }).click();
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await page.getByRole('navigation', { name: 'Project sections' }).getByRole('link', { name: 'Requirements', exact: true }).click();
}

async function addApprovedRequirement(page: Page) {
  await page.getByRole('button', { name: 'Add requirement' }).click();
  await page.getByLabel('Title', { exact: true }).fill(APPROVED_TITLE);
  await page.getByLabel('Description', { exact: true }).fill('Original description');
  await page.getByLabel('Criterion 1', { exact: true }).fill(APPROVED_CRITERION);
  await page.locator('#rq-status').selectOption('approved');
  await page.getByRole('button', { name: 'Save requirement' }).click();
  await expect(page.getByRole('table', { name: 'Requirements' }).getByText(APPROVED_TITLE)).toBeVisible();
}

test('AI button is disabled with a reason when the server reports AI unavailable', async ({ page }) => {
  const state = await mockServer(page, false);
  await enableSyncThroughSettings(page);
  await createProjectWithTasks(page, 'AI unavailable project');
  const button = page.getByRole('button', { name: 'Suggest with AI' });
  await expect(button).toBeDisabled();
  await expect(page.getByText('AI suggestions are not configured on this server.')).toBeVisible();
  expect(state.statusCalls).toBeGreaterThan(0);
  expect(state.suggestBodies).toHaveLength(0);
});

test('consent → diff → approve applies only approved items and never modifies an approved requirement', async ({ page }) => {
  const state = await mockServer(page, true);
  await enableSyncThroughSettings(page);
  await createProjectWithTasks(page, 'AI planning project');
  await addApprovedRequirement(page);

  const button = page.getByRole('button', { name: 'Suggest with AI' });
  await expect(button).toBeEnabled();
  await button.click();

  // Consent: nothing sent yet; the payload is shown.
  const consent = page.getByRole('dialog', { name: 'Send project text for AI suggestions?' });
  await expect(consent).toBeVisible();
  await expect(consent.getByText('Nothing has been sent.')).toBeVisible();
  expect(state.suggestBodies).toHaveLength(0);
  await consent.getByText('Show exactly what will be sent').click();
  await expect(consent.getByText(APPROVED_TITLE, { exact: false })).toBeVisible();
  await consent.getByRole('button', { name: 'Approve and send' }).click();

  // Diff
  const diff = page.getByRole('dialog', { name: 'AI suggestions' });
  await expect(diff.locator('article.ai-item')).toHaveCount(8);
  expect(state.suggestBodies).toHaveLength(1);
  expect(state.suggestBodies[0]?.kind).toBe('plan');
  expect(state.suggestBodies[0]?.context).toContain('Write the goal');
  await expect(diff.locator('.chip', { hasText: 'AI suggestion' })).toHaveCount(8);

  const item = (text: string) => diff.locator('article.ai-item', { hasText: text });
  const approvedChange = item(`Change requirement: REQ-001 ${APPROVED_TITLE}`);
  await expect(approvedChange.getByText('Not applied: approved requirement — not modified')).toBeVisible();
  await expect(approvedChange.getByRole('checkbox')).toBeDisabled();
  await expect(item('Write the goal → Ghost task').getByText('Not applied: task not found')).toBeVisible();
  await expect(item('Password reset by email').getByText('Assumptions: Users have verified email addresses')).toBeVisible();

  await item('Add requirement: Password reset by email').getByRole('checkbox').check();
  await item('Add task: Write reset email copy').getByRole('checkbox').check();
  await item('Change estimate: Write the goal').getByRole('checkbox').check();
  await item('Add dependency: Write the goal → Choose a finish date').getByRole('checkbox').check();
  await item('Add dependency: Choose a finish date → Write the goal').getByRole('checkbox').check();
  // "Dark mode" is left unapproved.
  await diff.getByRole('button', { name: 'Apply 5 approved' }).click();
  await expect(diff).toBeHidden();
  await expect(page.getByText(/Applied 4 suggestions, skipped 1 \(This link would create a loop/)).toBeVisible();

  const register = page.getByRole('table', { name: 'Requirements' });
  await expect(register.getByText('Password reset by email')).toBeVisible();
  await expect(register.getByText('Dark mode')).toHaveCount(0);
  await expect(register.locator('tbody tr')).toHaveCount(2);

  // The approved requirement is untouched: still approved, original description and criteria.
  await page.getByRole('button', { name: 'Edit REQ-001' }).click();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue(APPROVED_TITLE);
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue('Original description');
  await expect(page.getByLabel('Criterion 1', { exact: true })).toHaveValue(APPROVED_CRITERION);
  await expect(page.locator('#rq-status')).toHaveValue('approved');
  await page.getByRole('button', { name: 'Cancel' }).click();
  // The new AI requirement is a draft, never accepted automatically.
  await expect(page.getByRole('button', { name: 'Approve REQ-002' })).toBeVisible();
});

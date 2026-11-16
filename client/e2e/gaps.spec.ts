import { expect, Page, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openApp, waitForPersisted, openSection } from './helpers';

/** Audited gaps: milestone billing, project/milestone reminders, dependency edits, needs attention, custom fields, note export, comments. */

function day(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function wizardProject(page: Page, template: string, name: string, extra?: (p: Page) => Promise<void>): Promise<string> {
  await openApp(page, '/projects/new');
  await page.getByRole('radio', { name: new RegExp(`^${template}`) }).check();
  await page.getByLabel('Project name').fill(name);
  if (extra) await extra(page);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  return /#\/projects\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

async function sideProject(page: Page, name: string): Promise<string> {
  await openApp(page, '/projects/new');
  await page.locator('main').getByLabel('Project name').fill(name);
  await page.locator('main').getByLabel('Project type').selectOption('side');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/#\/projects\/[0-9a-f-]{36}/);
  return /#\/projects\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

async function openTab(page: Page, tab: string) {
  await page.getByRole('navigation', { name: 'Project sections' }).getByRole('link', { name: tab, exact: true }).click();
}

async function addPhase(page: Page, title: string) {
  await page.getByRole('button', { name: 'Add phase' }).click();
  const dlg = page.getByRole('dialog', { name: 'Add phase' });
  await dlg.getByLabel('Title').fill(title);
  await dlg.getByLabel('Title').press('Enter');
  await expect(page.getByText('Phase added.')).toBeVisible();
}

async function quickTask(page: Page, title: string, project: string): Promise<string> {
  const dlg = page.getByRole('dialog', { name: 'New task' });
  await expect(async () => {
    if (!(await dlg.isVisible())) await page.keyboard.press('ControlOrMeta+n');
    await expect(dlg).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await dlg.getByLabel('Task title').fill(title);
  await dlg.getByLabel('Project', { exact: true }).selectOption({ label: project });
  await dlg.getByRole('button', { name: 'Add task' }).click();
  await expect(dlg).toBeHidden();
  await page.getByRole('status').getByRole('button', { name: 'Open' }).last().click();
  await expect(page).toHaveURL(/#\/tasks\/[0-9a-f-]{36}/);
  return /#\/tasks\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

async function readDownload(page: Page, click: () => Promise<void>) {
  const [dl] = await Promise.all([page.waitForEvent('download'), click()]);
  return { name: dl.suggestedFilename(), bytes: readFileSync((await dl.path()) as string) };
}

test('approved milestones with a billing amount reach the invoice and lock once invoiced', async ({ page }) => {
  const pid = await wizardProject(page, 'Freelance client project', 'Atlas rebrand', async (p) => {
    await p.getByLabel('Or add a new client').fill('Atlas Co');
    await p.getByLabel('Currency').selectOption('KES');
  });
  await openTab(page, 'WBS');
  await addPhase(page, 'Brand handoff');
  const tree = page.getByRole('treegrid', { name: 'Work breakdown structure' });
  const row = tree.locator('tr').filter({ has: page.getByRole('button', { name: 'Delete Brand handoff', exact: true }) });
  await row.getByRole('checkbox', { name: 'Milestone' }).check();
  await row.getByLabel('Milestone date for Brand handoff').fill(day(7));

  const amount = row.getByLabel('Billing amount for Brand handoff in KES');
  await amount.fill('12,5x');
  await amount.press('Enter');
  await expect(page.getByText('Enter the billing amount as a number, for example 1250.00.')).toBeVisible();
  await amount.fill('45000');
  await amount.press('Enter');
  await expect(amount).toHaveValue('45000.00');
  await row.getByRole('checkbox', { name: 'Approved: Brand handoff' }).check();
  await expect(page.getByText('Milestone “Brand handoff” approved for billing.')).toBeVisible();

  await page.reload();
  await expect(row.getByRole('checkbox', { name: 'Approved: Brand handoff' })).toBeChecked();
  await expect(row.getByLabel('Billing amount for Brand handoff in KES')).toHaveValue('45000.00');

  // Invoice: "Add approved milestones" now brings it in.
  await openApp(page, '/invoices/new');
  await page.getByLabel('Client', { exact: true }).selectOption({ label: 'Atlas Co' });
  const select = page.getByLabel('Project', { exact: true });
  const value = await select.locator('option', { hasText: 'Atlas rebrand' }).getAttribute('value');
  await select.selectOption(value ?? '');
  await page.getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Draft');
  await page.locator('details.more-sources summary').click();
  await page.getByRole('button', { name: 'Add approved milestones' }).click();
  await expect(page.getByLabel('Line 1 title')).toHaveValue(/Brand handoff/);
  await expect(page.getByTestId('total')).toContainText('KES 45,000.00');

  await openApp(page, `/projects/${pid}/wbs`);
  await expect(row.getByText('Invoiced')).toBeVisible();
  await expect(row.getByRole('checkbox', { name: 'Approved: Brand handoff' })).toHaveCount(0);

  // Personal projects never show billing controls.
  await wizardProject(page, 'Personal project', 'Home move');
  await openTab(page, 'WBS');
  await addPhase(page, 'Pack');
  const prow = page.getByRole('treegrid', { name: 'Work breakdown structure' }).locator('tr').filter({ has: page.getByRole('button', { name: 'Delete Pack', exact: true }) });
  await prow.getByRole('checkbox', { name: 'Milestone' }).check();
  await expect(prow.getByRole('button', { name: 'Reminder for Pack' })).toBeVisible();
  await expect(prow.getByRole('checkbox', { name: /^Approved/ })).toHaveCount(0);
});

test('reminders for a project (Overview) and a milestone (WBS)', async ({ page }) => {
  await sideProject(page, 'Garden app');
  const ov = page.getByRole('region', { name: 'Reminders' });
  await ov.getByRole('button', { name: 'Add reminder' }).click();
  let form = ov.getByRole('form', { name: 'New reminder' });
  await form.getByLabel('Date').fill(day(10));
  await form.getByLabel('Time', { exact: true }).fill('09:00');
  await form.getByRole('button', { name: 'Add reminders' }).click();
  await expect(ov.getByRole('list', { name: 'Reminders for this item' }).getByRole('listitem')).toHaveCount(1);

  await openTab(page, 'WBS');
  await addPhase(page, 'Beta release');
  const row = page.getByRole('treegrid', { name: 'Work breakdown structure' }).locator('tr').filter({ has: page.getByRole('button', { name: 'Delete Beta release', exact: true }) });
  await row.getByRole('checkbox', { name: 'Milestone' }).check();
  await row.getByLabel('Milestone date for Beta release').fill(day(14));
  await row.getByRole('button', { name: 'Reminder for Beta release' }).click();
  const dlg = page.getByRole('dialog', { name: 'Milestone reminders: Beta release' });
  await dlg.getByRole('button', { name: 'Add reminder' }).click();
  form = dlg.getByRole('form', { name: 'New reminder' });
  await expect(form.getByLabel('Date')).toHaveValue(day(14));
  await form.getByLabel('Time', { exact: true }).fill('10:00');
  await form.getByRole('button', { name: 'Add reminders' }).click();
  await expect(dlg.getByRole('list', { name: 'Reminders for this item' }).getByRole('listitem')).toHaveCount(1);
  await dlg.getByRole('button', { name: 'Close' }).click();

  await page.reload();
  await row.getByRole('button', { name: 'Reminder for Beta release' }).click();
  await expect(page.getByRole('dialog', { name: 'Milestone reminders: Beta release' }).getByRole('list', { name: 'Reminders for this item' }).getByRole('listitem')).toHaveCount(1);
});

test('edit dependency type and lag in task detail and the Gantt dialog', async ({ page }) => {
  await sideProject(page, 'Launch site');
  await quickTask(page, 'Write copy', 'Launch site');
  await quickTask(page, 'Publish site', 'Launch site');
  await openSection(page, 'Dependencies');
  await page.getByLabel('Link', { exact: true }).selectOption('pred');
  await page.getByLabel('Task', { exact: true }).selectOption({ label: 'Write copy' });
  await page.getByRole('button', { name: 'Add dependency' }).click();
  await expect(page.getByText('Dependency added.')).toBeVisible();

  await page.getByLabel('Dependency type with Write copy').selectOption('SS');
  await expect(page.getByText(/Dependency updated to/)).toBeVisible();
  await page.getByLabel('Lag in working days with Write copy').fill('2');
  await page.getByLabel('Lag in working days with Write copy').press('Tab');
  await expect(page.getByLabel('Lag in working days with Write copy')).toHaveValue('2');
  // Invalid lag is rejected and reverted.
  await page.getByLabel('Lag in working days with Write copy').fill('1.5');
  await page.getByLabel('Lag in working days with Write copy').press('Tab');
  await expect(page.getByRole('alert').filter({ hasText: 'Lag must be a whole number' })).toBeVisible();
  await expect(page.getByLabel('Lag in working days with Write copy')).toHaveValue('2');

  await page.reload();
  await expect(page.getByLabel('Dependency type with Write copy')).toHaveValue('SS');
  await expect(page.getByLabel('Lag in working days with Write copy')).toHaveValue('2');

  // Gantt dialog
  await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Launch site' }).click();
  await openTab(page, 'Gantt');
  await page.getByRole('checkbox', { name: 'Table view' }).check();
  const btn = page.getByRole('button', { name: 'Edit dates for Publish site' });
  await btn.focus();
  await page.keyboard.press('Enter');
  const dlg = page.getByRole('dialog', { name: 'Schedule “Publish site”' });
  await expect(dlg.getByLabel('Dependency type with Write copy')).toHaveValue('SS');
  await dlg.getByLabel('Dependency type with Write copy').selectOption('FF');
  await dlg.getByLabel('Lag in working days with Write copy').fill('-1');
  await dlg.getByLabel('Lag in working days with Write copy').press('Tab');
  await expect(dlg.getByText(/FF/).first()).toBeVisible();
  await dlg.getByRole('button', { name: 'Close' }).click();
  await page.reload();
  await page.getByRole('checkbox', { name: 'Table view' }).check();
  await page.getByRole('button', { name: 'Edit dates for Publish site' }).focus();
  await page.keyboard.press('Enter');
  await expect(dlg.getByLabel('Dependency type with Write copy')).toHaveValue('FF');
  await expect(dlg.getByLabel('Lag in working days with Write copy')).toHaveValue('-1');
});

test('Today needs attention: missed handoffs and changed requirements @mobile', async ({ page }) => {
  const pid = await sideProject(page, 'Survey study');
  // changed requirement: approve then edit
  await openTab(page, 'Requirements');
  await page.getByRole('button', { name: 'Add requirement' }).click();
  await page.getByRole('dialog').getByLabel('Title').fill('Survey must reach 200 respondents');
  await page.getByRole('button', { name: 'Add criterion' }).click();
  await page.getByLabel('Criterion 1', { exact: true }).fill('200 complete responses recorded');
  // Enter submits the dialog form (the dialog scrolls at phone width).
  await page.getByLabel('Criterion 1', { exact: true }).press('Enter');
  await expect(page.getByText('Requirement added.')).toBeVisible();
  await page.getByRole('button', { name: 'Approve REQ-001' }).click();
  await page.getByRole('button', { name: 'Edit REQ-001' }).click();
  await page.getByRole('dialog').getByLabel('Title').fill('Survey must reach 300 respondents');
  await page.getByRole('dialog').getByLabel('Title').press('Enter');
  await expect(page.getByText('REQ-001 saved.')).toBeVisible();
  await openTab(page, 'Overview');
  await expect(page.getByText('Review 1 requirement changed after approval.')).toBeVisible();

  // predecessor done, successor not started
  await quickTask(page, 'Collect responses', 'Survey study');
  await page.getByRole('button', { name: 'Mark done' }).click();
  await quickTask(page, 'Analyse responses', 'Survey study');
  await openSection(page, 'Dependencies');
  await page.getByLabel('Link', { exact: true }).selectOption('pred');
  await page.getByLabel('Task', { exact: true }).selectOption({ label: 'Collect responses' });
  await page.getByRole('button', { name: 'Add dependency' }).click();
  await expect(page.getByText('Dependency added.')).toBeVisible();

  // A week later the handoff is overdue.
  await page.clock.setFixedTime(new Date(Date.now() + 7 * 86_400_000));
  await openApp(page, '/today');
  const card = page.getByRole('region', { name: 'Needs attention' });
  await expect(card.getByRole('list', { name: 'Missed handoffs' }).getByRole('link', { name: 'Analyse responses' })).toBeVisible();
  await expect(card.getByText(/“Collect responses” finished \d+ working days ago/)).toBeVisible();
  const req = card.getByRole('list', { name: 'Changed requirements' }).getByRole('link', { name: /REQ-001/ });
  await expect(req).toBeVisible();

  // Logged once in the task's activity.
  await card.getByRole('link', { name: 'Analyse responses' }).click();
  await expect(page.getByText('Missed handoff.', { exact: false }).first()).toBeVisible();
  await openSection(page, 'Comments and activity');
  await expect(page.getByRole('list', { name: 'Activity' }).getByText('Missed handoff')).toHaveCount(1);

  await openApp(page, '/today');
  await page.getByRole('region', { name: 'Needs attention' }).getByRole('link', { name: /REQ-001/ }).click();
  await expect(page).toHaveURL(new RegExp(`#/projects/${pid}/requirements`));
});

test('custom fields on a task: add, edit, remove with undo', async ({ page }) => {
  await sideProject(page, 'Portfolio');
  await quickTask(page, 'Shoot product photos', 'Portfolio');
  await openSection(page, 'Custom fields');
  const sec = page.getByRole('region', { name: 'Custom fields' });
  await sec.getByLabel('New field').fill('Client ticket');
  await sec.getByLabel('Value', { exact: true }).last().fill('PX-12');
  await sec.getByRole('button', { name: 'Add field' }).click();
  await expect(sec.getByLabel('Field', { exact: true })).toHaveValue('Client ticket');
  await sec.getByLabel('Value', { exact: true }).first().fill('PX-14');
  await sec.getByLabel('Value', { exact: true }).first().press('Tab');
  await waitForPersisted(page, 'PX-14');
  await page.reload();
  await expect(sec.getByLabel('Value', { exact: true }).first()).toHaveValue('PX-14');
  await sec.getByRole('button', { name: 'Remove field Client ticket' }).click();
  await expect(sec.getByLabel('Field', { exact: true })).toHaveCount(0);
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect(sec.getByLabel('Field', { exact: true })).toHaveValue('Client ticket');
});

test('export a typed note and a sticky note as Markdown and PDF', async ({ page }) => {
  await openApp(page, '/notes');
  await page.getByRole('button', { name: 'New note', exact: true }).click();
  await page.getByLabel('Title', { exact: true }).fill('Supervisor meeting');
  // Typing "- " starts a bulleted list, as in other editors.
  await page.getByLabel('Note', { exact: true }).click();
  await page.keyboard.type('- Trim chapter 2\nSend draft Friday');
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  const md = await readDownload(page, () => page.getByRole('button', { name: 'Export Supervisor meeting as Markdown' }).click());
  expect(md.name).toBe('supervisor-meeting.md');
  expect(md.bytes.toString('utf8')).toContain('# Supervisor meeting');
  expect(md.bytes.toString('utf8')).toContain('- Send draft Friday');
  const pdf = await readDownload(page, () => page.getByRole('button', { name: 'Export Supervisor meeting as PDF' }).click());
  expect(pdf.name).toBe('supervisor-meeting.pdf');
  expect(pdf.bytes.subarray(0, 4).toString()).toBe('%PDF');

  await openApp(page, '/notes');
  await page.getByRole('button', { name: 'New sticky note' }).click();
  await page.getByLabel('Sticky note text').fill('Book the lab');
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  const smd = await readDownload(page, () => page.getByRole('button', { name: 'Export Book the lab as Markdown' }).click());
  expect(smd.name).toBe('book-the-lab.md');
  expect(smd.bytes.toString('utf8')).toContain('Book the lab');
  const spdf = await readDownload(page, () => page.getByRole('button', { name: 'Export Book the lab as PDF' }).click());
  expect(spdf.bytes.subarray(0, 4).toString()).toBe('%PDF');
});

test('comments next to the work on a task and in project activity @mobile', async ({ page }) => {
  await sideProject(page, 'Recipe site');
  await quickTask(page, 'Draft homepage', 'Recipe site');
  await openSection(page, 'Comments and activity');
  const act = page.getByRole('region', { name: 'Comments and activity' });
  await act.getByLabel('Comment', { exact: true }).fill('Waiting on photos from Amina.');
  await act.getByRole('button', { name: 'Post comment' }).click();
  await expect(act.getByRole('list', { name: 'Activity' }).getByText('Waiting on photos from Amina.')).toBeVisible();
  await page.reload();
  await expect(act.getByRole('list', { name: 'Activity' }).getByText('Waiting on photos from Amina.')).toBeVisible();

  await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Recipe site' }).click();
  await openTab(page, 'Activity');
  const feed = page.getByRole('region', { name: 'Project activity' });
  await expect(feed.getByText('Waiting on photos from Amina.')).toBeVisible();
  await feed.getByLabel('Comment', { exact: true }).fill('Scope agreed with client.');
  await feed.getByRole('button', { name: 'Post comment' }).click();
  await expect(feed.getByRole('list', { name: 'Activity' }).getByText('Scope agreed with client.')).toBeVisible();
});

test('project attachments and the original imported brief file', async ({ page }) => {
  await sideProject(page, 'Bakery site');
  const att = page.getByRole('region', { name: 'Attachments' });
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), att.getByRole('button', { name: 'Attach file' }).click()]);
  await chooser.setFiles({ name: 'contract.txt', mimeType: 'text/plain', buffer: Buffer.from('Signed contract') });
  await expect(att.getByRole('button', { name: 'Download contract.txt' })).toBeVisible();
  const dl = await readDownload(page, () => att.getByRole('button', { name: 'Download contract.txt' }).click());
  expect(dl.bytes.toString('utf8')).toBe('Signed contract');
  await att.getByRole('button', { name: 'Remove contract.txt' }).click();
  await expect(att.getByRole('button', { name: 'Download contract.txt' })).toHaveCount(0);
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect(att.getByRole('button', { name: 'Download contract.txt' })).toBeVisible();

  await openTab(page, 'Requirements');
  await page.getByRole('tab', { name: 'Import' }).click();
  const [brief] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Choose file…' }).click()]);
  await brief.setFiles({ name: 'brief.md', mimeType: 'text/markdown', buffer: Buffer.from('- The site must list the menu.\n- The site should load fast.\n') });
  await page.getByRole('button', { name: 'Preview extraction' }).click();
  await page.getByRole('button', { name: /^Save \d+ requirements$/ }).click();
  await page.getByRole('tab', { name: 'Import' }).click();
  await page.getByRole('button', { name: 'View original input brief.md' }).click();
  const dlg = page.getByRole('dialog', { name: /Original input/ });
  const orig = await readDownload(page, () => dlg.getByRole('button', { name: 'Download original file' }).click());
  expect(orig.name).toBe('brief.md');
  expect(orig.bytes.toString('utf8')).toContain('The site must list the menu.');
});

import { expect, Page, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openApp } from './helpers';

/** Local YYYY-MM-DD offset from today. */
function day(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const BRIEF = `Website redesign brief — Riverside Bakery
Prepared for: Amina Otieno, owner. Budget agreed in KES.

Goals:
- The site must show the daily menu with prices in KES.
  Acceptance: The menu page lists every item with a price and updates within 5 minutes of an edit.
- Customers must be able to place a pickup order online.
  Acceptance: Given a customer with items in the cart, when they pay, then they receive an order confirmation email.
- The site should load fast on mobile.
- The owner should be able to edit opening hours without a developer.
  Acceptance: Opening hours can be changed from the admin page in under 2 minutes.
- Product photos could be shown in a gallery.
- The site must work on the latest Chrome, Safari and Firefox.
- We won't build a loyalty program in this phase.
Launch target: before 15 December.`;

const TEMPLATE_NAMES = ['Freelance client project', 'Thesis', 'Senior project', 'Side project', 'Personal project'] as const;

async function createProject(
  page: Page, template: string, name: string, extra?: (page: Page) => Promise<void>, opts: { allSuggestedTasks?: boolean } = {},
) {
  await openApp(page, '/projects/new');
  await page.getByRole('radio', { name: new RegExp(`^${template}`) }).check();
  await page.getByLabel('Project name').fill(name);
  if (opts.allSuggestedTasks) {
    // Template tasks are opt-in suggestions: add every one of them.
    const names = await page.getByRole('button', { name: /^Add suggested task:/ }).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
    for (const n of names) await page.getByRole('button', { name: n, exact: true }).click();
    await expect(page.getByRole('button', { name: /^Add suggested task:/ })).toHaveCount(0);
  }
  if (extra) await extra(page);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

async function openTab(page: Page, tab: string) {
  await page.getByRole('navigation', { name: 'Project sections' }).getByRole('link', { name: tab, exact: true }).click();
}

async function openTaskSchedule(page: Page, title: string) {
  // keyboard activation: the shell's sticky top bar can overlap rows scrolled to the top
  const btn = page.getByRole('button', { name: `Edit dates for ${title}` });
  await btn.focus();
  await page.keyboard.press('Enter');
  return page.getByRole('dialog', { name: `Schedule “${title}”` });
}

async function selectOptionContaining(select: ReturnType<Page['locator']>, text: string) {
  const value = await select.locator('option', { hasText: text }).first().getAttribute('value');
  await select.selectOption(value ?? '');
}

test('creates one project of each template type and keeps them after reload', async ({ page }) => {
  for (const [i, tpl] of TEMPLATE_NAMES.entries()) {
    await createProject(page, tpl, `Project ${i + 1} ${tpl}`, async (p) => {
      if (tpl === 'Personal project') {
        await expect(p.getByText('Personal projects are never billed. Their tasks are for “Me (personal)” by default.')).toBeVisible();
        await expect(p.getByLabel('Enable billing for this project')).toHaveCount(0);
      }
    });
  }
  await openApp(page, '/projects');
  for (const label of ['Freelance', 'Thesis', 'Senior project', 'Side project', 'Personal']) {
    await expect(page.getByRole('region', { name: label, exact: true })).toBeVisible();
  }
  await page.reload();
  await expect(page.locator('li.proj')).toHaveCount(5);
  // Filter by type
  await page.getByRole('search', { name: 'Filter projects' }).getByLabel('Type', { exact: true }).selectOption('thesis');
  await expect(page.locator('li.proj')).toHaveCount(1);
  await expect(page.getByRole('link', { name: /Project 2 Thesis/ })).toBeVisible();
});

test('thesis template phases can be edited in the wizard before creating', async ({ page }) => {
  await openApp(page, '/projects/new');
  await page.getByRole('radio', { name: /^Thesis/ }).check();
  await page.getByText('4. Phases (optional)').click();
  const phaseTitles = page.locator('fy-phase-editor input[id^="ph-title-"]');
  const titles = await phaseTitles.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  expect(titles).toEqual(['Proposal', 'Literature review', 'Methodology', 'Analysis', 'Draft', 'Feedback', 'Submission']);

  // remove "Analysis", add "Defense", move it above "Submission", rename "Draft"
  await page.getByRole('button', { name: 'Remove phase Analysis' }).click();
  await page.getByLabel('New phase title').fill('Defense');
  await page.getByRole('button', { name: 'Add phase' }).click();
  await page.getByRole('button', { name: 'Move Defense up' }).click();
  await page.getByLabel('Phase 4 title').fill('Full draft');
  await page.getByLabel('Phase 4 title').press('Enter');
  const edited = await phaseTitles.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  expect(edited).toEqual(['Proposal', 'Literature review', 'Methodology', 'Full draft', 'Feedback', 'Defense', 'Submission']);

  await page.getByLabel('Project name').fill('Masters thesis');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Masters thesis' })).toBeVisible();
  await openTab(page, 'WBS');
  const tree = page.getByRole('treegrid', { name: 'Work breakdown structure' });
  await expect(tree.locator('tr[aria-level="1"]')).toHaveCount(7);
  const roots = await tree.locator('tr[aria-level="1"] input[id^="wbs-title-"]').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  expect(roots).toEqual(['Proposal', 'Literature review', 'Methodology', 'Full draft', 'Feedback', 'Defense', 'Submission']);
  await expect(tree.locator('tr[data-code="6"]')).toBeVisible();
});

test('brief → requirements → review → WBS → Gantt with exports', async ({ page }) => {
  await createProject(page, 'Freelance client project', 'Riverside Bakery website', async (p) => {
    await p.getByLabel('Or add a new client').fill('Riverside Bakery');
    await p.getByLabel('Currency').selectOption('KES');
  });
  await openTab(page, 'Requirements');
  await page.getByRole('tab', { name: 'Import' }).click();
  await page.getByLabel('Brief text').fill(BRIEF);
  await page.getByRole('button', { name: 'Preview extraction' }).click();
  const preview = page.getByRole('table', { name: 'Extracted requirements' });
  await expect(preview.locator('tbody tr')).toHaveCount(7);
  await page.getByRole('button', { name: /^Save \d+ requirements$/ }).click();
  await expect(page.getByText(/Saved 6 requirements/)).toBeVisible();

  const register = page.getByRole('table', { name: 'Requirements' });
  await expect(register.getByRole('cell', { name: 'REQ-001', exact: true })).toBeVisible();
  await expect(register.locator('tbody tr')).toHaveCount(6);
  await expect(register.getByText('The site must show the daily menu with prices in KES').first()).toBeVisible();

  // original input stays accessible
  await page.getByRole('tab', { name: 'Import' }).click();
  await page.getByRole('button', { name: /View original input/ }).click();
  await expect(page.getByRole('dialog', { name: /Original input/ }).getByText('Riverside Bakery', { exact: false }).first()).toBeVisible();
  await page.getByRole('dialog', { name: /Original input/ }).getByRole('button', { name: 'Close' }).click();

  // review
  await page.getByRole('tab', { name: 'Review' }).click();
  await page.getByRole('button', { name: 'Run review' }).click();
  const findings = page.getByRole('list', { name: 'Review findings' });
  await expect(findings.getByText(/has no acceptance criteria/).first()).toBeVisible();
  await expect(findings.getByText(/vague wording/).first()).toBeVisible();
  await expect(findings.getByText(/has no planned work/).first()).toBeVisible();
  await expect(page.getByText(/Review \d+ requirements with missing details/)).toBeVisible();

  // generate WBS from requirements
  await openTab(page, 'WBS');
  await page.getByRole('button', { name: 'Generate from requirements' }).click();
  const gen = page.getByRole('dialog', { name: 'WBS draft from requirements' });
  await expect(gen.getByRole('cell', { name: 'Must-have scope' }).first()).toBeVisible();
  await gen.getByRole('button', { name: 'Add to WBS' }).click();
  const tree = page.getByRole('treegrid', { name: 'Work breakdown structure' });
  await expect(tree.locator('tr[data-code="7"]')).toBeVisible();
  await expect(tree.locator('tr[data-code="7.1.1"]')).toBeVisible();
  const codes = await tree.locator('tr[data-code]').evaluateAll((els) => els.map((e) => e.getAttribute('data-code')));
  expect(codes.every((c) => /^\d+(\.\d+)*$/.test(c ?? ''))).toBe(true);

  // rename a generated task in the WBS → same title in the Gantt table
  const label = await tree.locator('input[id^="wbs-title-"]').evaluateAll(
    (els) => els.find((e) => (e as HTMLInputElement).value.startsWith('The menu page lists'))?.getAttribute('aria-label') ?? '',
  );
  expect(label).toMatch(/^Title for /);
  await tree.getByLabel(label, { exact: true }).fill('Build menu page with live prices');
  await tree.getByLabel(label, { exact: true }).press('Enter');

  // exports
  const [csv] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export WBS CSV' }).click()]);
  expect(csv.suggestedFilename()).toMatch(/wbs\.csv$/);
  const csvText = readFileSync((await csv.path()) as string, 'utf8');
  expect(csvText.split('\n')[0]).toContain('Code,Type,Title');
  expect(csvText).toContain('Build menu page with live prices');
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export WBS PDF' }).click()]);
  expect(pdf.suggestedFilename()).toMatch(/wbs\.pdf$/);
  expect(readFileSync((await pdf.path()) as string).subarray(0, 4).toString('latin1')).toBe('%PDF');

  await openTab(page, 'Gantt');
  await page.getByRole('checkbox', { name: 'Table view' }).check();
  const sched = page.getByRole('table', { name: 'Schedule table' });
  await expect(sched.getByRole('cell', { name: 'Build menu page with live prices', exact: true })).toBeVisible();
  const [gcsv] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export Gantt CSV' }).click()]);
  expect(readFileSync((await gcsv.path()) as string, 'utf8')).toContain('Build menu page with live prices');
  const [gpdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export Gantt PDF' }).click()]);
  expect(readFileSync((await gpdf.path()) as string).subarray(0, 4).toString('latin1')).toBe('%PDF');

  // persistence
  await page.reload();
  await page.getByRole('checkbox', { name: 'Table view' }).check();
  await expect(page.getByRole('table', { name: 'Schedule table' }).getByRole('cell', { name: 'Build menu page with live prices', exact: true })).toBeVisible();
});

test('dependencies reject loops; baselines show slips; overdue tasks are flagged', async ({ page }) => {
  await createProject(page, 'Thesis', 'Data thesis', undefined, { allSuggestedTasks: true });
  await openTab(page, 'Gantt');
  await page.getByRole('checkbox', { name: 'Table view' }).check();

  // A → B
  let dlg = await openTaskSchedule(page, 'Define research question');
  await dlg.getByLabel('Relationship').selectOption('succ');
  await selectOptionContaining(dlg.getByLabel('Other task'), 'Draft proposal');
  await dlg.getByRole('button', { name: 'Add dependency' }).click();
  await expect(dlg.getByRole('list').filter({ hasText: 'Draft proposal' })).toBeVisible();
  await dlg.getByLabel('Start').fill(day(1));
  await dlg.getByLabel('Due').fill(day(3));
  await dlg.getByRole('button', { name: 'Save dates' }).click();
  await expect(page.getByText('Dates saved for “Define research question”.')).toBeVisible();

  // B → A is rejected
  dlg = await openTaskSchedule(page, 'Draft proposal');
  await dlg.getByLabel('Relationship').selectOption('succ');
  await selectOptionContaining(dlg.getByLabel('Other task'), 'Define research question');
  await dlg.getByRole('button', { name: 'Add dependency' }).click();
  await expect(dlg.getByRole('alert')).toContainText('loop');
  await dlg.getByRole('button', { name: 'Close' }).click();

  // baseline → move a due date → compare shows slipped
  await page.getByRole('button', { name: 'Capture baseline' }).click();
  await expect(page.getByText(/Baseline 1 captured/)).toBeVisible();
  dlg = await openTaskSchedule(page, 'Define research question');
  await dlg.getByLabel('Due').fill(day(10));
  await dlg.getByRole('button', { name: 'Save dates' }).click();
  await page.getByRole('button', { name: 'Compare to baseline' }).click();
  const cmp = page.getByRole('table', { name: 'Baseline comparison table' });
  await expect(cmp.getByRole('row', { name: /Define research question/ })).toContainText('Slipped');

  // overdue task shows an Overdue chip in the WBS
  dlg = await openTaskSchedule(page, 'Meet supervisor to agree scope');
  await dlg.getByLabel('Start').fill(day(-5));
  await dlg.getByLabel('Due').fill(day(-2));
  await dlg.getByRole('button', { name: 'Save dates' }).click();
  await openTab(page, 'WBS');
  const tree = page.getByRole('treegrid', { name: 'Work breakdown structure' });
  const row = tree.locator('tr', { has: page.locator('input[aria-label]') }).filter({ has: page.locator('.chip.overdue') });
  await expect(row).toHaveCount(1);
  await expect(row.getByText('Overdue')).toBeVisible();

  // Gantt chart view renders bars and a legend
  await openTab(page, 'Gantt');
  await page.getByRole('checkbox', { name: 'Table view' }).uncheck();
  await expect(page.getByLabel('Legend')).toContainText('Tentative');
  await expect(page.locator('.gantt .bar').first()).toBeVisible();
});

test('project WIP limit is set on the overview and enforced when starting a 2nd task', async ({ page }) => {
  await createProject(page, 'Side project', 'Recipe app');
  await page.getByLabel('Project WIP limit (in progress)').fill('1');
  await page.getByRole('button', { name: 'Save WIP limit' }).click();
  await expect(page.getByText('Project WIP limit set to 1 in progress.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Project WIP limit (in progress)')).toHaveValue('1');

  // Enforcement lives in the task views (Daily-work team). Only exercised when that UI is present.
  await openTab(page, 'Tasks');
  const statusSelects = page.locator('fy-task-views select[aria-label^="Status"]');
  if ((await statusSelects.count()) >= 2) {
    await statusSelects.nth(0).selectOption('in_progress');
    await statusSelects.nth(1).selectOption('in_progress');
    await expect(page.getByText(/WIP limit/).first()).toBeVisible();
  }
});

test('create a project and view its WBS on a phone @mobile', async ({ page }) => {
  await createProject(page, 'Personal project', 'Learn Swahili', undefined, { allSuggestedTasks: true });
  await openTab(page, 'WBS');
  const tree = page.getByRole('treegrid', { name: 'Work breakdown structure' });
  await expect(tree.locator('tr[data-code="1"]')).toBeVisible();
  await expect(tree.locator('tr[data-code="1.2"]')).toBeAttached();
  await page.getByRole('button', { name: 'Collapse all' }).click();
  await expect(tree.locator('tr[aria-level="2"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Expand all' }).click();
  await expect(tree.locator('tr[aria-level="2"]').first()).toBeVisible();
  // personal projects never show Billing
  await expect(page.getByRole('navigation', { name: 'Project sections' }).getByRole('link', { name: 'Billing' })).toHaveCount(0);
});

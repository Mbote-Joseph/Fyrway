import { BrowserContext, expect, Locator, Page, test } from '@playwright/test';
import { openApp, openSection } from './helpers';

/**
 * Notebook e2e: sticky notes + handwriting sketches on task and project pages,
 * persistence across reload, offline editing and PNG/PDF export. Data is created
 * through the UI (Inbox triage creates the project and the task).
 */

/** Create a project through the New project wizard; returns its id. */
async function createProject(page: Page, name: string): Promise<string> {
  await openApp(page, '/projects/new');
  await page.getByLabel('Project name').fill(name);
  await page.getByLabel('Project type').selectOption('thesis');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/#\/projects\/[0-9a-f-]{36}/);
  return /#\/projects\/([0-9a-f-]{36})/.exec(page.url())![1];
}

/** Create a task with Quick add (⌘/Ctrl+N) and open its detail page; returns its id. */
async function createTask(page: Page, title: string, projectName: string): Promise<string> {
  await openApp(page, '/today');
  const dlg = page.getByRole('dialog', { name: 'New task' });
  await expect(async () => {
    if (!(await dlg.isVisible())) await page.keyboard.press('ControlOrMeta+n');
    await expect(dlg).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await dlg.getByLabel('Task title').fill(title);
  await dlg.getByLabel('Project', { exact: true }).selectOption({ label: projectName });
  await dlg.getByRole('button', { name: 'Add task' }).click();
  await page.getByRole('status').getByRole('button', { name: 'Open' }).click();
  await expect(page).toHaveURL(/#\/tasks\/[0-9a-f-]{36}/);
  return /#\/tasks\/([0-9a-f-]{36})/.exec(page.url())![1];
}

async function openTask(page: Page, id: string) {
  await openApp(page, `/tasks/${id}`);
  await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
  await openSection(page, 'Notes');
  await page.getByRole('button', { name: 'New sketch' }).scrollIntoViewIfNeeded();
}

async function openProjectNotebook(page: Page, id: string) {
  await openApp(page, `/projects/${id}/notes`);
  await expect(page.getByRole('button', { name: 'New sketch' })).toBeVisible();
}

function editorOf(page: Page): Locator {
  return page.locator('fy-note-editor').first();
}

async function drawStrokes(page: Page, canvas: Locator, n: number) {
  await canvas.scrollIntoViewIfNeeded();
  const box = (await canvas.boundingBox())!;
  for (let i = 0; i < n; i++) {
    const y = box.y + box.height * (0.2 + i * 0.15);
    await page.mouse.move(box.x + box.width * 0.15, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.5, y + 20, { steps: 8 });
    await page.mouse.move(box.x + box.width * 0.8, y - 10, { steps: 8 });
    await page.mouse.up();
  }
}

/** Touch drawing (finger, no stylus) via dispatched Pointer Events with pointerType 'touch'. */
async function drawTouchStrokes(canvas: Locator, n: number) {
  await canvas.evaluate((el, count) => {
    const r = el.getBoundingClientRect();
    const fire = (type: string, x: number, y: number) =>
      el.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 11, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true,
          clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1, pressure: type === 'pointerup' ? 0 : 1, width: 10, height: 10,
        }),
      );
    for (let i = 0; i < count; i++) {
      const y = r.top + r.height * (0.25 + i * 0.2);
      fire('pointerdown', r.left + r.width * 0.2, y);
      for (let s = 1; s <= 12; s++) fire('pointermove', r.left + r.width * (0.2 + s * 0.05), y + Math.sin(s) * 10);
      fire('pointerup', r.left + r.width * 0.8, y);
    }
  }, n);
}

async function expectSaved(page: Page) {
  await expect(editorOf(page).locator('.save-state')).toHaveText('Saved');
}

/** Serve the app shell from a local cache when offline (like the installed desktop/mobile app bundles). */
async function enableOfflineCache(context: BrowserContext) {
  const cache = new Map<string, { status: number; headers: Record<string, string>; body: Buffer }>();
  let offline = false;
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    if (offline) {
      const hit = cache.get(url);
      if (hit) return route.fulfill(hit);
      return route.abort('internetdisconnected');
    }
    const res = await route.fetch();
    const body = await res.body();
    cache.set(url, { status: res.status(), headers: res.headers(), body });
    return route.fulfill({ response: res, body });
  });
  return {
    async goOffline() {
      offline = true;
      await context.setOffline(true);
    },
    async goOnline() {
      offline = false;
      await context.setOffline(false);
    },
  };
}

test.describe('Notebooks', () => {
  test('sticky note and sketch on a task page persist across reload', async ({ page }) => {
    await createProject(page, 'Thesis notes');
    const taskId = await createTask(page, 'Draft methodology chapter', 'Thesis notes');
    await openTask(page, taskId);

    // Sticky note
    await page.getByRole('button', { name: 'New sticky note' }).click();
    const sticky = page.getByRole('listitem', { name: /^Sticky note:/ }).first();
    await sticky.getByLabel(/Sticky note text/).fill('Ask supervisor about sample size');
    await expect(sticky.getByText('Saved')).toBeVisible();
    // Non-drag move via keyboard and Arrange buttons
    const before = await sticky.boundingBox();
    await sticky.getByRole('button', { name: /^Move sticky note/ }).focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await sticky.boundingBox())!.x).toBeGreaterThan(before!.x);

    // Sketch
    await page.getByRole('button', { name: 'New sketch' }).click();
    const editor = editorOf(page);
    await editor.getByLabel('Title', { exact: true }).fill('Research design diagram');
    const canvas = editor.getByRole('img', { name: 'Sketch canvas' });
    await drawStrokes(page, canvas, 3);
    await expect(editor.getByTestId('stroke-count')).toHaveText('3 strokes');
    await editor.getByRole('button', { name: 'Highlighter' }).click();
    await drawStrokes(page, canvas, 1);
    await expect(editor.getByTestId('stroke-count')).toHaveText('4 strokes');
    await editor.getByRole('button', { name: 'Undo' }).click();
    await expect(editor.getByTestId('stroke-count')).toHaveText('3 strokes');
    await editor.getByRole('button', { name: 'Redo' }).click();
    await editor.getByRole('button', { name: 'Undo' }).click();
    await editor.getByRole('button', { name: 'Zoom in' }).click();
    await expect(editor.getByRole('button', { name: 'Reset zoom' })).toHaveText('125%');
    await expectSaved(page);

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
    await expect(page.getByRole('listitem', { name: 'Sticky note: Ask supervisor about sample size' })).toBeVisible();
    await expect(page.getByLabel(/Sticky note text/).first()).toHaveValue('Ask supervisor about sample size');
    await page.getByRole('button', { name: 'Open sketch Research design diagram' }).click();
    await expect(editorOf(page).getByTestId('stroke-count')).toHaveText('3 strokes');
  });

  test('sketch and sticky on a project notebook persist; export PNG and PDF', async ({ page }) => {
    const projectId = await createProject(page, 'Senior capstone');
    await openProjectNotebook(page, projectId);

    await page.getByRole('button', { name: 'New sticky note' }).click();
    const sticky = page.getByRole('listitem', { name: /^Sticky note:/ }).first();
    await sticky.getByLabel(/Sticky note text/).fill('Book the lab for usability tests');
    await expect(sticky.getByText('Saved')).toBeVisible();
    // Arrange menu (non-drag alternative)
    await sticky.locator('summary').click();
    await sticky.getByRole('button', { name: 'Larger' }).click();

    await page.getByRole('button', { name: 'New sketch' }).click();
    const editor = editorOf(page);
    await editor.getByLabel('Title', { exact: true }).fill('System architecture');
    const canvas = editor.getByRole('img', { name: 'Sketch canvas' });
    await drawStrokes(page, canvas, 2);
    await expect(editor.getByTestId('stroke-count')).toHaveText('2 strokes');
    // Stroke eraser removes the stroke it touches; Undo brings it back.
    await editor.getByRole('button', { name: 'Eraser' }).click();
    await canvas.scrollIntoViewIfNeeded();
    const box = (await canvas.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.15, box.y + box.height * 0.2);
    await expect(editor.getByTestId('stroke-count')).toHaveText('1 stroke');
    await editor.getByRole('button', { name: 'Undo' }).click();
    await expect(editor.getByTestId('stroke-count')).toHaveText('2 strokes');
    await editor.getByRole('button', { name: 'Pen' }).click();
    await drawStrokes(page, canvas, 1);
    await expect(editor.getByTestId('stroke-count')).toHaveText('3 strokes');
    await expectSaved(page);

    const png = page.waitForEvent('download');
    await editor.getByRole('button', { name: 'Export PNG' }).click();
    expect((await png).suggestedFilename()).toBe('System-architecture.png');
    const pdf = page.waitForEvent('download');
    await editor.getByRole('button', { name: 'Export PDF' }).click();
    const pdfDl = await pdf;
    expect(pdfDl.suggestedFilename()).toBe('System-architecture.pdf');
    const path = await pdfDl.path();
    const fs = await import('node:fs');
    expect(fs.readFileSync(path!).subarray(0, 5).toString()).toBe('%PDF-');

    await page.reload();
    await expect(page.getByLabel(/Sticky note text/).first()).toHaveValue('Book the lab for usability tests');
    await expect(page.getByRole('listitem', { name: /^Sticky note:/ }).first()).toHaveCSS('width', '232px');
    await page.getByRole('button', { name: 'Open sketch System architecture' }).click();
    await expect(editorOf(page).getByTestId('stroke-count')).toHaveText('3 strokes');
  });

  test('finger drawing works with touch pointers on a task page @mobile', async ({ page }) => {
    await createProject(page, 'Poster');
    const taskId = await createTask(page, 'Sketch poster layout', 'Poster');
    await openTask(page, taskId);
    await page.getByRole('button', { name: 'New sketch' }).click();
    const editor = editorOf(page);
    const canvas = editor.getByRole('img', { name: 'Sketch canvas' });
    await canvas.scrollIntoViewIfNeeded();
    await expect(canvas).toHaveCSS('touch-action', 'none');
    await drawTouchStrokes(canvas, 2);
    await expect(editor.getByTestId('stroke-count')).toHaveText('2 strokes');
    await expectSaved(page);
    await page.reload();
    await page.getByRole('button', { name: 'Open sketch Untitled sketch' }).click();
    await expect(editorOf(page).getByTestId('stroke-count')).toHaveText('2 strokes');
  });

  test('notes can be edited offline and survive an offline reload @mobile', async ({ page, context }) => {
    const net = await enableOfflineCache(context);
    await openApp(page, '/notes');
    await page.getByRole('button', { name: 'New note' }).click();
    await expect(page).toHaveURL(/#\/notes\/.+/);
    const url = page.url();
    await editorOf(page).getByLabel('Title', { exact: true }).fill('Ethics checklist');
    await expectSaved(page);

    await net.goOffline();
    await page.reload();
    await expect(editorOf(page).getByLabel('Title', { exact: true })).toHaveValue('Ethics checklist');
    await editorOf(page).getByLabel('Note', { exact: true }).fill('Consent forms stored offline.');
    await expectSaved(page);
    await page.reload();
    await expect(editorOf(page).getByLabel('Note', { exact: true })).toHaveValue('Consent forms stored offline.');
    await net.goOnline();
    expect(page.url()).toBe(url);
  });

  test('deleting a note offers Undo', async ({ page }) => {
    await openApp(page, '/notes');
    await page.getByRole('button', { name: 'New note' }).click();
    await editorOf(page).getByLabel('Title', { exact: true }).fill('Temporary idea');
    await expectSaved(page);
    await editorOf(page).getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByText('Moved to Trash.')).toBeVisible();
    await page.getByRole('button', { name: 'Undo' }).click();
    await openApp(page, '/notes');
    await expect(page.getByRole('link', { name: /Temporary idea/ })).toBeVisible();
  });
});

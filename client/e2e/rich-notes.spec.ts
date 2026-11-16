import { expect, test, type Page } from '@playwright/test';
import { openApp, waitForPersisted } from './helpers';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

async function readDownload(page: Page, trigger: () => Promise<unknown>) {
  const [download] = await Promise.all([page.waitForEvent('download'), trigger()]);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  return { name: download.suggestedFilename(), bytes: Buffer.concat(chunks) };
}

async function newNote(page: Page, title: string) {
  await openApp(page, '/notes');
  await page.getByRole('button', { name: 'New note', exact: true }).click();
  await page.getByLabel('Title', { exact: true }).fill(title);
  const body = page.getByLabel('Note', { exact: true });
  await body.click();
  return body;
}

/** Select the given text inside the editor. */
async function select(page: Page, text: string) {
  await page.getByLabel('Note', { exact: true }).evaluate((el, t) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = (n.textContent ?? '').indexOf(t);
      if (i >= 0) {
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + t.length);
        const s = window.getSelection()!;
        s.removeAllRanges();
        s.addRange(r);
        return;
      }
    }
    throw new Error(`text not found: ${t}`);
  }, text);
  await settle(page);
}

/** Let the editor pick up a selection change (selectionchange is async; real typing is never this fast). */
async function settle(page: Page) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

test('typed notes: fonts, sizes, styles, colours, lists and links persist and export', async ({ page }) => {
  const body = await newNote(page, 'Formatted plan');
  const toolbar = page.getByRole('toolbar', { name: 'Formatting for Note' });
  await expect(toolbar.getByLabel('Font size')).toHaveValue('16');
  await expect(toolbar.getByLabel('Font', { exact: true })).toHaveValue('default');

  // Heading via the paragraph style menu.
  await page.keyboard.type('Project kickoff');
  await toolbar.getByLabel('Paragraph style').selectOption('h1');
  // Choosing a style returns focus to the text.
  await expect(body).toBeFocused();
  await settle(page);
  await page.keyboard.press('Enter');
  await expect(toolbar.getByLabel('Paragraph style')).toHaveValue('p');

  // Inline styles with shortcuts and buttons.
  await page.keyboard.type('Bold italic underline struck big serif red marked');
  await select(page, 'Bold');
  await page.keyboard.press(`${mod}+b`);
  await select(page, 'italic');
  await toolbar.getByRole('button', { name: 'Italic' }).click();
  await expect(toolbar.getByRole('button', { name: 'Italic' })).toHaveAttribute('aria-pressed', 'true');
  await select(page, 'underline');
  await page.keyboard.press(`${mod}+u`);
  await select(page, 'struck');
  await toolbar.getByRole('button', { name: 'Strikethrough' }).click();
  await select(page, 'big');
  await toolbar.getByLabel('Font size').selectOption('24');
  await expect(toolbar.getByLabel('Font size')).toHaveValue('24');
  await select(page, 'serif');
  await toolbar.getByLabel('Font', { exact: true }).selectOption('serif');
  await select(page, 'red');
  await toolbar.getByRole('button', { name: 'Text colour' }).click();
  await toolbar.getByRole('button', { name: 'Red', exact: true }).click();
  await select(page, 'marked');
  await toolbar.getByRole('button', { name: 'Highlight', exact: true }).click();
  await toolbar.getByRole('button', { name: 'Yellow highlight' }).click();

  // Lists: "- " input rule, numbered list button, checklist. (ArrowRight collapses the selection to its end.)
  await page.keyboard.press('ArrowRight');
  await settle(page);
  await page.keyboard.press('Enter');
  await page.keyboard.type('- First bullet\nSecond bullet\n\n');
  await toolbar.getByRole('button', { name: 'Numbered list' }).click();
  await page.keyboard.type('Step one\n\n');
  await toolbar.getByRole('button', { name: 'Checklist' }).click();
  await page.keyboard.type('Book the room');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');

  // Link from the link box (⌘K), centred paragraph.
  await page.keyboard.type('See the brief');
  await select(page, 'the brief');
  await page.keyboard.press(`${mod}+k`);
  await page.getByLabel('Link address').fill('example.com/brief');
  await page.getByRole('button', { name: 'Apply' }).click();
  await toolbar.getByRole('button', { name: 'Align centre' }).click();

  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await waitForPersisted(page, 'example.com/brief');
  await page.reload();

  // Everything survives a reload.
  await expect(body.locator('h1')).toHaveText('Project kickoff');
  await expect(body.locator('strong')).toHaveText('Bold');
  await expect(body.locator('em')).toHaveText('italic');
  await expect(body.locator('u')).toHaveText('underline');
  await expect(body.locator('s')).toHaveText('struck');
  await expect(body.locator('span[style*="font-size: 24px"]')).toHaveText('big');
  await expect(body.locator('span[style*="Georgia"]')).toHaveText('serif');
  await expect(body.locator('span[style*="--fyr-note-red"]')).toHaveText('red');
  await expect(body.locator('mark')).toHaveText('marked');
  await expect(body.locator('ul:not([data-type]) > li')).toHaveText(['First bullet', 'Second bullet']);
  await expect(body.locator('ol > li')).toHaveText(['Step one']);
  await expect(body.locator('ul[data-type="taskList"] li > div')).toHaveText(['Book the room']);
  await expect(body.locator('a[href="https://example.com/brief"]')).toHaveText('the brief');
  await expect(body.locator('p[style*="text-align: center"]')).toContainText('See the brief');
  // Colours follow the theme (token, not a fixed value) and stay readable.
  const red = await body.locator('span[style*="--fyr-note-red"]').evaluate((el) => getComputedStyle(el).color);
  expect(red).not.toBe('rgb(0, 0, 0)');

  // The checklist item can be ticked in place.
  await body.locator('ul[data-type="taskList"] li input[type="checkbox"]').check();
  await expect(body.locator('ul[data-type="taskList"] li')).toHaveAttribute('data-checked', 'true');

  // Exports keep the formatting.
  const md = (await readDownload(page, () => page.getByRole('button', { name: 'Export Formatted plan as Markdown' }).click())).bytes.toString('utf8');
  for (const s of ['# Project kickoff', '**Bold**', '_italic_', '<u>underline</u>', '~~struck~~', '==marked==', '- First bullet', '1. Step one', '- [x] Book the room', '[the brief](https://example.com/brief)'])
    expect(md).toContain(s);
  const pdf = await readDownload(page, () => page.getByRole('button', { name: 'Export Formatted plan as PDF' }).click());
  expect(pdf.bytes.subarray(0, 4).toString()).toBe('%PDF');

  // Search and the notes list use the plain text.
  await openApp(page, '/notes');
  await page.getByLabel('Search notes').fill('kickoff');
  await expect(page.getByRole('link', { name: /Formatted plan/ })).toBeVisible();
});

test('pasted content is cleaned: no scripts, images, unsafe links or foreign colours', async ({ page }) => {
  const body = await newNote(page, 'Pasted');
  await body.evaluate((el) => {
    const dt = new DataTransfer();
    dt.setData(
      'text/html',
      '<h2 onclick="window.__xss=1">Title</h2><script>window.__xss=1</script><img src=x onerror="window.__xss=1">' +
        '<p><a href="javascript:window.__xss=1">bad link</a> <a href="https://ok.example/">good link</a> ' +
        '<span style="color:#000;font-family:Papyrus;font-size:99px">foreign</span> <b>kept bold</b></p>',
    );
    dt.setData('text/plain', 'Title bad link good link foreign kept bold');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expect(body.locator('h2')).toHaveText('Title');
  await expect(body.locator('strong')).toHaveText('kept bold');
  await expect(body.locator('a[href="https://ok.example/"]')).toHaveText('good link');
  await expect(body.locator('a')).toHaveCount(1);
  await expect(body.locator('img, script, [onclick], [onerror]')).toHaveCount(0);
  await expect(body.locator('span[style]')).toHaveCount(0);
  await body.locator('h2').click();
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
});

test('formatting toolbar works from the keyboard and at phone width @mobile', async ({ page }) => {
  await newNote(page, 'Keyboard');
  await page.keyboard.type('Hello');
  const toolbar = page.getByRole('toolbar', { name: 'Formatting for Note' });
  // One Tab stop: focus the first control, arrows move along the toolbar.
  await toolbar.getByLabel('Paragraph style').focus();
  await page.keyboard.press('ArrowRight');
  await expect(toolbar.getByLabel('Font', { exact: true })).toBeFocused();
  await page.keyboard.press('End');
  // Disabled controls are skipped (Redo is disabled until something is undone).
  await expect(toolbar.getByRole('button', { name: 'Undo' })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(toolbar.getByLabel('Paragraph style')).toBeFocused();
  const tabbable = await toolbar.evaluate((el) => [...el.querySelectorAll('select, button')].filter((b) => (b as HTMLElement).tabIndex === 0).length);
  expect(tabbable).toBe(1);
  // Undo is available after typing, and the toolbar never overflows the screen.
  await expect(toolbar.getByRole('button', { name: 'Undo' })).toBeEnabled();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

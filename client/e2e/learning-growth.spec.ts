import { expect, test } from '@playwright/test';
import { openApp, waitForPersisted } from './helpers';

test('skills: add, log practice, level up to target, streak and weekly minutes', async ({ page }) => {
  await openApp(page, '/learning');
  await expect(page.getByRole('tab', { name: 'Objectives' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'Skills' }).click();
  await expect(page.getByText('No skills yet')).toBeVisible();

  await page.getByLabel('Skill', { exact: true }).fill('Statistics with R');
  await page.getByLabel('Category').fill('Research');
  await page.getByLabel('Where you are now').selectOption({ label: '1 · Novice' });
  await page.getByLabel('Where you want to be').selectOption({ label: '3 · Competent' });
  await page.getByRole('button', { name: 'Add skill' }).click();

  const card = page.getByRole('list', { name: 'Skills' }).getByRole('listitem').filter({ hasText: 'Statistics with R' });
  await expect(card.getByRole('img', { name: /Level 1 of 5, Novice; target 3, Competent/ })).toBeVisible();

  // Practice log: validation, then a real entry.
  await card.getByRole('button', { name: 'Log practice' }).click();
  await card.getByLabel('Minutes').fill('0');
  await card.getByRole('button', { name: 'Save practice' }).click();
  await expect(page.getByText('Enter between 1 and 1440 minutes.')).toBeVisible();
  await card.getByLabel('Minutes').fill('45');
  await card.getByLabel('What you practised').fill('Regression exercises');
  await card.getByRole('button', { name: 'Save practice' }).click();
  await expect(page.getByText('Logged 45 min of Statistics with R.')).toBeVisible();
  await expect(card).toContainText('45 min practised');
  const stats = page.getByRole('region', { name: 'Practice summary' });
  await expect(stats).toContainText('45 min');
  await expect(stats).toContainText('1 day');

  // Level up twice reaches the target.
  await card.getByRole('button', { name: 'Level up Statistics with R' }).click();
  await expect(card).toContainText('Advanced beginner → target Competent');
  await card.getByRole('button', { name: 'Level up Statistics with R' }).click();
  await expect(page.getByText('Statistics with R reached your target: Competent.')).toBeVisible();
  await expect(card.getByText('At target', { exact: true })).toBeVisible();
  await card.getByText(/Practice log \(3\)/).click();
  await expect(card.getByRole('list', { name: 'Practice log for Statistics with R' })).toContainText('Regression exercises');
  await expect(card.getByRole('list', { name: 'Practice log for Statistics with R' })).toContainText('Level Advanced beginner → Competent');

  // Survives a reload.
  await waitForPersisted(page, 'Regression exercises');
  await page.reload();
  await page.getByRole('tab', { name: 'Skills' }).click();
  await expect(page.getByRole('list', { name: 'Skills' })).toContainText('Statistics with R');
  await expect(page.getByRole('list', { name: 'Skills' }).getByText('At target', { exact: true })).toBeVisible();
});

test('learning objectives: skills, success criteria, safe resources, practice tasks, achieve and raise a skill @mobile', async ({ page }) => {
  await openApp(page, '/learning?tab=objectives');
  await expect(page.getByText('No learning objectives yet')).toBeVisible();

  await page.getByLabel('I will be able to…').fill('Explain a multiple regression to my supervisor');
  await page.getByLabel('By (optional)').fill('2030-03-01');
  await page.getByLabel('New skill').fill('Statistics');
  await page.getByRole('button', { name: 'Add skill', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Statistics' })).toBeChecked();
  await page.getByText('More (optional)').click();
  await page.getByLabel("How you'll know (one per line)").fill('Interpret every coefficient\nCheck the assumptions');
  await page.getByRole('button', { name: 'Add objective' }).click();

  const card = page.getByRole('list', { name: 'Learning objectives' }).getByRole('listitem').filter({ hasText: 'Explain a multiple regression' });
  await expect(card).toContainText('Statistics · Novice → Competent');
  await expect(card).toContainText('0/2 criteria met');
  await expect(card.getByLabel(/Status of/)).toHaveValue('not_started');

  // Meeting a criterion starts the objective.
  await card.getByRole('checkbox', { name: /Interpret every coefficient/ }).check();
  await expect(card).toContainText('1/2 criteria met');
  await expect(card.getByLabel(/Status of/)).toHaveValue('in_progress');
  await expect(card.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');

  // Resources: web links only.
  await card.getByLabel('Resource', { exact: true }).fill('Bad link');
  await card.getByLabel('Link (optional)').fill('javascript:alert(1)');
  await card.getByRole('button', { name: 'Add resource' }).click();
  await expect(page.getByText('Use a web address (https://…).')).toBeVisible();
  await card.getByLabel('Resource', { exact: true }).fill('Regression course');
  await card.getByLabel('Link (optional)').fill('example.com/regression');
  await card.getByRole('button', { name: 'Add resource' }).click();
  await expect(card.getByRole('button', { name: 'Open Regression course' })).toBeVisible();
  await card.getByRole('checkbox', { name: 'Mark done: Regression course' }).check();

  // A practice task lands in the personal "Learning & growth" project for "Me", due on the target date.
  await card.getByRole('textbox', { name: 'Practice task' }).fill('Run the regression on pilot data');
  await card.getByRole('button', { name: 'Create task' }).click();
  await expect(page.getByText('Task “Run the regression on pilot data” added to Learning & growth.')).toBeVisible();
  await card.getByRole('link', { name: 'Run the regression on pilot data' }).click();
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Learning & growth');
  await expect(page.locator('main').getByLabel('Due date', { exact: true })).toHaveValue('2030-03-01');
  await expect(page.locator('main').getByLabel('Client', { exact: true })).toHaveValue(/.+/);
  await expect(page.locator('main')).toContainText('For Me (personal)');
  await page.goBack();

  // Achieve, then raise the skill from the prompt.
  const again = page.getByRole('list', { name: 'Learning objectives' }).getByRole('listitem').filter({ hasText: 'Explain a multiple regression' });
  await again.getByLabel('Reflection').fill('Explaining it out loud was the best test.');
  await again.getByLabel('Reflection').press('Tab');
  await again.getByRole('button', { name: 'Mark achieved' }).click();
  await expect(page.getByText('Achieved: Explain a multiple regression to my supervisor.')).toBeVisible();
  await page.getByRole('button', { name: 'Raise Statistics to Advanced beginner' }).click();
  await expect(page.getByText('Statistics is now Advanced beginner.')).toBeVisible();

  // Open filter hides it; Achieved shows it with its reflection.
  await page.getByLabel('Show').selectOption('open');
  await expect(page.getByText('Nothing here.')).toBeVisible();
  await page.getByLabel('Show').selectOption('achieved');
  await expect(page.getByRole('list', { name: 'Learning objectives' })).toContainText('Explain a multiple regression');
  await expect(page.getByRole('list', { name: 'Learning objectives' }).getByLabel('Reflection')).toHaveValue('Explaining it out loud was the best test.');

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  // Found by global search, which opens the Learning objectives tab.
  await openApp(page, '/search?q=supervisor');
  const hit = page.getByRole('link', { name: /^Explain a multiple regression to my supervisor/ });
  await expect(hit).toBeVisible();
  await hit.click();
  await expect(page).toHaveURL(/#\/learning\?tab=objectives/);
  await expect(page.getByRole('list', { name: 'Learning objectives' })).toContainText('Explain a multiple regression');
});

import { expect, test } from '@playwright/test';
import { create, nav, saved, signUp, watch } from './util.ts';

const VIEWS = ['studio', 'projects', 'recordings', 'vocal', 'guitar', 'beat', 'effects', 'mixing', 'mastering', 'assistant', 'sounds', 'collab', 'exports', 'tutorials', 'settings', 'dashboard'];

test('every workspace opens, in English and in Persian right-to-left', async ({ page }) => {
  const errs = watch(page);
  await page.goto('/'); await page.getByRole('button', { name: 'Open the demo' }).click(); await expect(page.locator('[data-clip]').first()).toBeVisible();
  for (const v of VIEWS) { await nav(page, v); await expect(page.locator('h1, [data-testid=timeline], [aria-label=Master]').first()).toBeVisible(); }
  await nav(page, 'settings'); await page.getByRole('button', { name: 'فارسی' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl'); await expect(page.locator('html')).toHaveAttribute('lang', 'fa');
  for (const v of VIEWS) { await nav(page, v); await page.waitForTimeout(80); for (const tab of await page.getByRole('tab').all()) { await tab.click(); } const d = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); expect(d, `${v} overflows`).toBeLessThanOrEqual(0); }
  // Musical time keeps running left to right.
  await nav(page, 'studio'); expect(await page.getByTestId('ruler').evaluate((e) => getComputedStyle(e).direction)).toBe('ltr');
  expect(await page.evaluate(() => [...(window as unknown as { __missingText: Set<string> }).__missingText])).toEqual([]);
  await page.reload(); await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  expect(errs).toEqual([]);
});

test('playback moves, meters show signal, undo and mute work', async ({ page }) => {
  await page.goto('/'); await page.getByRole('button', { name: 'Open the demo' }).click(); await expect(page.locator('[data-clip]').first()).toBeVisible();
  await nav(page, 'studio'); // Space must play after a mouse click on a button, not press that button again
  const pos = page.getByRole('button', { name: 'Playback position' }); const a = await pos.textContent();
  await page.keyboard.press('Space'); await expect.poll(() => pos.textContent()).not.toBe(a);
  const lit = () => page.getByRole('group', { name: 'Master', exact: true }).locator('canvas').evaluate((c: HTMLCanvasElement) => { const d = c.getContext('2d')!.getImageData(2, 0, 1, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 1] > 90) n++; return n; });
  await expect.poll(lit).toBeGreaterThan(20);
  await page.keyboard.press('Space');
  const n = await page.locator('[data-clip]').count(); await page.locator('[data-clip]').first().click(); await page.keyboard.press('Delete'); await expect(page.locator('[data-clip]')).toHaveCount(n - 1);
  await page.keyboard.press('Control+z'); await expect(page.locator('[data-clip]')).toHaveCount(n);
  await page.getByRole('button', { name: 'Mute Drums' }).first().click(); expect((await saved(page, 'Demo sketch')).tracks[0].mute).toBe(true);
});

test('sequencer, mastering measurements, mix advice and MP3 export', async ({ page }) => {
  const errs = watch(page);
  await page.goto('/'); await page.getByRole('button', { name: 'Open the demo' }).click(); await nav(page, 'beat');
  const cell = page.getByRole('button', { name: 'Kick 2', exact: true }); await expect(cell).toHaveAttribute('aria-pressed', 'false'); await cell.click(); await expect(cell).toHaveAttribute('aria-pressed', 'true');
  await nav(page, 'mastering'); await page.getByRole('button', { name: 'Measure mix and master' }).click(); await expect(page.getByRole('table').first()).toContainText('LUFS', { timeout: 40_000 });
  await nav(page, 'assistant'); await page.getByRole('button', { name: 'Check my mix' }).click(); await expect(page.getByRole('table')).toBeVisible({ timeout: 40_000 });
  await nav(page, 'exports'); await page.getByRole('button', { name: 'New export' }).click();
  const d = page.getByRole('dialog'); await d.getByLabel('Format').selectOption('mp3'); const dl = page.waitForEvent('download'); await d.getByRole('button', { name: 'Export', exact: true }).click();
  const f = await dl; expect(f.suggestedFilename()).toBe('Demo sketch.mp3'); await f.saveAs(`${import.meta.dirname}/.tmp/demo.mp3`); await expect(d.getByTestId('export-result')).toBeVisible();
  expect(errs).toEqual([]);
});

test('a backup restores the whole project after it was deleted', async ({ page }) => {
  await page.goto('/'); await create(page, 'Keep me', { tpl: 'Guitar recording' }); await nav(page, 'exports');
  const dl = page.waitForEvent('download'); await page.getByRole('button', { name: 'Download project backup' }).click(); const f = `${import.meta.dirname}/.tmp/keep.wanger`; await (await dl).saveAs(f);
  await nav(page, 'projects'); const row = page.locator('[data-project="Keep me"]'); await row.getByRole('button', { name: 'Actions for Keep me' }).click(); await page.getByRole('button', { name: /^Delete/ }).last().click();
  const d = page.getByRole('dialog'), del = d.getByRole('button', { name: /^Delete/ }); await expect(del).toBeDisabled(); await d.getByRole('textbox').fill('Keep me'); await del.click(); await expect(row).toHaveCount(0);
  await page.getByTestId('restore').setInputFiles(f); await expect(page.locator('[data-project="Keep me"]')).toHaveCount(1);
});

test('two people share a project', async ({ page, browser }) => {
  await page.goto('/'); await signUp(page, 'Olga'); await nav(page, 'dashboard'); await create(page, 'Shared'); await nav(page, 'collab');
  await page.getByRole('button', { name: 'Upload this project' }).click(); await page.getByPlaceholder('name@example.com').fill('ravi@example.com'); await page.getByLabel('Role', { exact: true }).selectOption('REVIEWER'); await page.getByRole('button', { name: 'Invite', exact: true }).click();
  const code = await page.getByTestId('invite-code').inputValue();
  const c2 = await browser.newContext(), q = await c2.newPage(); await q.goto(page.url()); await signUp(q, 'Ravi'); await nav(q, 'dashboard'); await create(q, 'Scratch'); await nav(q, 'collab');
  await q.getByLabel('Invitation code').fill(code); await q.getByRole('button', { name: 'Check code' }).click(); await expect(q.getByText('You are invited to “Shared” as Reviewer.')).toBeVisible(); await q.getByRole('button', { name: 'Join project' }).click();
  await q.getByRole('listitem').filter({ hasText: 'Shared' }).getByRole('button', { name: 'Open' }).click(); await expect(q.getByLabel('Project name')).toHaveValue('Shared'); await nav(q, 'collab'); await expect(q.getByRole('button', { name: 'Upload my changes' })).toBeDisabled();
  await q.getByLabel('Comment', { exact: true }).fill('Lovely intro'); await q.getByRole('button', { name: 'Send', exact: true }).click(); await expect(q.getByText('Lovely intro')).toBeVisible();
  await page.reload(); await nav(page, 'projects'); await page.locator('[data-project="Shared"]').getByText('Shared').click(); await nav(page, 'collab'); await expect(page.getByText('Lovely intro')).toBeVisible();
  await c2.close();
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('the main mobile tasks fit and work', async ({ page }) => {
    const errs = watch(page);
    await page.goto('/'); await page.getByRole('button', { name: 'Open the demo' }).click(); await expect(page.locator('[data-clip]').first()).toBeVisible();
    for (const v of ['studio', 'recordings', 'guitar', 'collab']) { await nav(page, v); await page.waitForTimeout(80); expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), v).toBeLessThanOrEqual(0); }
    for (const v of VIEWS) { await page.getByRole('navigation').getByRole('button', { name: 'More', exact: true }).click(); await page.getByRole('dialog').locator(`[data-nav=${v}]`).click(); await page.waitForTimeout(80); expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), v).toBeLessThanOrEqual(0); }
    expect(errs).toEqual([]);
  });
});

import { expect, test } from '@playwright/test';
import { create, nav, saved, track, watch } from './util.ts';

test('several takes are kept and survive a reload', async ({ page }) => {
  const errs = watch(page);
  await page.goto('/'); await create(page, 'Takes'); await nav(page, 'recordings');
  for (let i = 1; i <= 2; i++) {
    await page.getByRole('button', { name: 'Record', exact: true }).click(); await page.waitForTimeout(4200);
    await page.getByRole('button', { name: 'Stop recording' }).first().click(); await expect(page.locator('[data-take]')).toHaveCount(i);
  }
  const p = await saved(page, 'Takes'), x = p.tracks[0];
  expect(x.takes).toHaveLength(2);
  // Each take holds the microphone signal itself: a 440 Hz tone, not silence or a placeholder.
  const hz = await page.evaluate(async (ids) => { const db = await new Promise<IDBDatabase>((r) => { const q = indexedDB.open('wanger-studio'); q.onsuccess = () => r(q.result); }); const out: number[] = []; for (const id of ids) { const m = await new Promise<{ blob: Blob }>((r) => { const q = db.transaction('media').objectStore('media').get(id); q.onsuccess = () => r(q.result); }); const c = new OfflineAudioContext(1, 1, 48000), s = (await c.decodeAudioData(await m.blob.arrayBuffer())).getChannelData(0).slice(24000, 72000); let n = 0; for (let i = 1; i < s.length; i++) if (s[i - 1] < 0 && s[i] >= 0) n++; out.push(s.length === 48000 ? n : -1); } return out; }, x.takes.map((k) => k.mediaId));
  for (const f of hz) expect(Math.abs(f - 440)).toBeLessThan(6);
  await page.reload(); await nav(page, 'projects'); await page.locator('[data-project="Takes"]').getByText('Takes').click(); await nav(page, 'recordings');
  await expect(page.locator('[data-take]')).toHaveCount(2);
  expect(errs).toEqual([]);
});

test('a recording interrupted by a closed tab can be recovered', async ({ page }) => {
  await page.goto('/'); await create(page, 'Crash'); await nav(page, 'recordings');
  await page.getByRole('button', { name: 'Record', exact: true }).click(); await page.waitForTimeout(4200);
  page.on('dialog', (d) => void d.accept());
  await page.goto('about:blank'); await page.goto('/');
  await expect(page.getByText('An interrupted recording can be recovered.')).toBeVisible();
  await nav(page, 'recordings');
  await page.getByRole('button', { name: 'Recover', exact: true }).click();
  await expect(page.locator('[data-take]')).toHaveCount(1);
  const p = await saved(page, 'Crash'); expect(p.tracks.flatMap((x) => x.takes)[0].duration).toBeGreaterThan(1);
  await expect(page.getByRole('button', { name: 'Recover', exact: true })).toHaveCount(0);
});

test('a refused microphone is explained and records nothing', async ({ page }) => {
  await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError')); });
  await page.goto('/'); await create(page, 'Denied'); await nav(page, 'recordings');
  await page.getByRole('button', { name: 'Turn microphone on' }).click();
  await expect(page.getByText(/Microphone permission was denied/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Record', exact: true }).click();
  await expect(page.locator('[data-toast=error]')).toBeVisible();
  await expect(page.locator('[data-take]')).toHaveCount(0); expect(track(await saved(page, 'Denied'), (await saved(page, 'Denied')).tracks[0].name).clips).toHaveLength(0);
});

test('a missing microphone is explained', async ({ page }) => {
  await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('none', 'NotFoundError')); });
  await page.goto('/'); await create(page, 'NoMic'); await nav(page, 'recordings');
  await page.getByRole('button', { name: 'Record', exact: true }).click();
  await expect(page.getByText(/No matching microphone was found/).first()).toBeVisible();
});

test('the tuner reads the microphone', async ({ page }) => {
  await page.goto('/'); await create(page, 'Tune'); await nav(page, 'guitar');
  await page.getByRole('button', { name: 'Turn on the tuner' }).click();
  await expect(page.getByTestId('tuner')).toContainText('A4');
  await expect(page.getByTestId('tuner')).toContainText('In tune');
});

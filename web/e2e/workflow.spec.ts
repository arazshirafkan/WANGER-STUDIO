import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { detectPitchTrack } from '../src/dsp/pitch.ts';
import { hzToMidi } from '../src/dsp/util.ts';
import { decodeWav } from '../src/dsp/wav.ts';
import type { AudioClip } from '../src/model/types.ts';
import { BEAT, GUITAR, NOTE, SUNG, VOCAL } from './fixtures.ts';
import { create, drag, knob, nav, saved, signUp, track, watch } from './util.ts';

const wav = (f: string) => { const b = readFileSync(f); return decodeWav(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer); };
const level = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
/** Median pitch error in cents of each sung note against its intended pitch. */
function cents(x: Float32Array, sr: number, at = 0) {
  const t = detectPitchTrack(x, sr, { fmin: 80, fmax: 700 });
  return SUNG.map((m, k) => { const v: number[] = []; for (let s = at + k * NOTE + 0.25; s < at + k * NOTE + 0.75; s += t.hop) { const i = Math.round(s / t.hop); if (t.f0[i] > 0) v.push((hzToMidi(t.f0[i]) - m) * 100); } v.sort((a, b) => a - b); return v[v.length >> 1]; });
}

test('a song from account to verified WAV', async ({ page, browser, request }) => {
  test.setTimeout(100_000);
  const errs = watch(page), N = 'First Song';
  await page.goto('/');
  await signUp(page, 'Nima');
  await nav(page, 'dashboard');
  await create(page, N, { tempo: '100', sig: '3/4' });
  await expect(page.getByLabel('Tempo (BPM)')).toHaveValue('100');

  // Import: the empty template has one audio track; each file gets its own.
  for (const f of [VOCAL, BEAT, GUITAR]) { await page.getByTestId('import').setInputFiles(f); await expect(page.locator('[data-clip]')).toHaveCount([VOCAL, BEAT, GUITAR].indexOf(f) + 1); }
  let p = await saved(page, N);
  expect([p.tempo, p.timeSig]).toEqual([100, [3, 4]]);
  const names = p.tracks.filter((x) => x.clips.length).map((x) => x.name), [vn, bn, gn] = names, empty = p.tracks.find((x) => !x.clips.length)!.name;
  expect(names).toHaveLength(3);
  // The waveform is drawn from the decoded samples: the gap between notes is thin, the notes are not.
  const ink = await page.locator(`[data-track="${track(p, vn).id}"] canvas`).first().evaluate((c: HTMLCanvasElement) => { const g = c.getContext('2d')!, col = (x: number) => { const d = g.getImageData(Math.round(x * c.width), 0, 1, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++; return n / c.height; }; return { note: col(0.125), gap: col(0.2425) }; });
  expect(ink.note).toBeGreaterThan(0.1); expect(ink.gap).toBeLessThan(ink.note / 2);

  // Record a real take from the (fake) microphone.
  await nav(page, 'recordings');
  await page.getByRole('button', { name: 'Turn microphone on' }).click();
  await expect(page.getByText('Good level')).toBeVisible();
  await page.getByLabel('Record to').selectOption({ label: empty });
  await page.getByRole('button', { name: 'Record', exact: true }).click();
  await page.waitForTimeout(3500);
  await page.getByRole('button', { name: 'Stop recording' }).first().click();
  await expect(page.locator('[data-take]')).toHaveCount(1);
  p = await saved(page, N);
  expect(track(p, empty).takes[0].duration).toBeGreaterThan(1.5);

  // Move and trim clips by dragging.
  await nav(page, 'studio');
  const beatClip = page.locator(`[data-track="${track(p, bn).id}"] [data-clip]`);
  const before = track(p, bn).clips[0];
  await drag(page, beatClip, 60, { x: 40, y: 50 });
  p = await saved(page, N); const moved = track(p, bn).clips[0];
  expect(moved.start).toBeGreaterThan(before.start + 0.1); expect(moved.duration).toBeCloseTo(before.duration, 5);
  const w = (await beatClip.boundingBox())!.width;
  await drag(page, beatClip, -50, { x: w - 3, y: 50 });
  p = await saved(page, N); expect(track(p, bn).clips[0].duration).toBeLessThan(moved.duration - 0.1);

  // EQ, compressor, volume and pan on the beat.
  const insp = page.locator('main');
  const choose = async (n: string) => { await page.getByRole('group', { name: n, exact: true }).getByText(n, { exact: true }).click(); };
  await choose(bn);
  for (const [fx, q, v] of [['Parametric EQ', 'Bell 1 gain', '-4'], ['Compressor', 'Threshold', '-24']]) {
    await insp.getByRole('button', { name: 'Add effect' }).click(); await page.getByRole('button', { name: new RegExp(`^${fx}`) }).last().click();
    await knob(page.locator(`[data-fx=${fx === 'Compressor' ? 'compressor' : 'eq'}]`).first(), q, v);
  }
  const fader = page.getByRole('slider', { name: `Volume ${bn}` }).last(); await fader.focus(); for (let i = 0; i < 6; i++) await fader.press('ArrowDown');
  const pan = page.getByRole('slider', { name: `Pan ${bn}` }).last(); await pan.focus(); for (let i = 0; i < 5; i++) await pan.press('ArrowLeft');
  p = await saved(page, N);
  expect(track(p, bn).fx.map((f) => f.type)).toEqual(['eq', 'compressor']);
  expect([track(p, bn).fx[0].params.b1G, track(p, bn).fx[1].params.threshold]).toEqual([-4, -24]);
  expect(track(p, bn).volume).toBeCloseTo(-3, 5); expect(track(p, bn).pan).toBeCloseTo(-0.2, 2);

  // Vocal chain and pitch correction on a real (synthetic) sung line.
  await nav(page, 'vocal');
  await page.getByLabel(/^Track/).selectOption({ label: vn });
  await page.getByRole('tab', { name: 'Pitch' }).click();
  await page.getByRole('button', { name: 'Analyse pitch' }).click();
  await expect(page.getByRole('application', { name: /Pitch editor with 4 notes/ })).toBeVisible();
  await page.getByRole('button', { name: 'Electronic', exact: true }).click();
  await page.getByRole('button', { name: 'Apply correction' }).click();
  await expect(page.getByText('Changes not applied yet')).toBeHidden();
  await page.getByRole('tab', { name: 'Tone and effects' }).click();
  await page.getByRole('button', { name: 'Natural Vocal' }).first().click();
  // Guitar chain.
  await nav(page, 'studio'); await choose(gn);
  await page.getByRole('tab', { name: 'Presets' }).click();
  await page.getByRole('button', { name: 'Rock Crunch', exact: true }).click();
  p = await saved(page, N);
  const vc = track(p, vn).clips[0] as AudioClip;
  expect(vc.derived!.originalMediaId).not.toBe(vc.mediaId); expect(p.media[vc.derived!.originalMediaId]).toBeTruthy(); // the original stays
  expect(track(p, vn).fx.length).toBeGreaterThan(2); expect(track(p, gn).fx.map((f) => f.type)).toContain('amp');

  // Cloud copy, then close and reopen.
  await nav(page, 'collab');
  await page.getByRole('button', { name: 'Upload this project' }).click();
  await expect(page.locator('[data-toast]', { hasText: 'Uploaded' })).toBeVisible({ timeout: 30_000 });
  const was = await saved(page, N);
  await page.goto('about:blank'); await page.goto('/');
  await nav(page, 'projects');
  await page.locator(`[data-project="${N}"]`).getByText(N).click();
  await expect(page.locator('[data-clip]')).toHaveCount(4);
  const now = await saved(page, N);
  expect(now.tracks).toEqual(was.tracks); expect([now.tempo, now.timeSig, now.master]).toEqual([was.tempo, was.timeSig, was.master]);

  // Export the vocal on its own (effects on) and the mix, and measure both files.
  const exp = async (content: string, bits: string) => {
    await page.getByRole('button', { name: 'Export', exact: true }).first().click();
    const d = page.getByRole('dialog'); await d.getByLabel('Content').selectOption({ label: content }); await d.getByLabel('Bit depth').selectOption(bits);
    const dl = page.waitForEvent('download'); await d.getByRole('button', { name: 'Export', exact: true }).click();
    const f = await (await dl).path(); await expect(d.getByTestId('export-result')).toBeVisible(); await d.getByRole('button', { name: 'Close' }).click(); return wav(f);
  };
  const voc = await exp(`Only: ${vn}`, '24'), src = wav(VOCAL);
  expect([voc.sampleRate, voc.bitDepth, voc.channels.length]).toEqual([48000, 24, 2]);
  const raw = cents(src.channels[0], src.sampleRate), fixed = cents(voc.channels[0], voc.sampleRate);
  console.log('pitch error before (cents):', raw.map(Math.round).join(' '), '| after:', fixed.map(Math.round).join(' '));
  for (const c of raw) expect(Math.abs(c)).toBeGreaterThan(25);
  for (const c of fixed) expect(Math.abs(c)).toBeLessThan(8);
  const mix = await exp('Full mix', '32');
  const end = Math.max(...now.tracks.flatMap((x) => x.clips.map((c) => c.start + c.duration)));
  expect(mix.float).toBe(true); expect(mix.frames).toBe(Math.round((end + 2) * 48000));
  expect(level(mix.channels[0])).toBeGreaterThan(0.01); expect(level(mix.channels[0])).not.toBeCloseTo(level(src.channels[0]), 3);
  expect(level(mix.channels[0])).toBeGreaterThan(level(mix.channels[1])); // the beat was panned left

  // Nobody else can reach the project or its audio.
  const id = now.cloud!.projectId, media = `/api/v1/projects/${id}/media/${vc.mediaId}/content`;
  expect((await page.request.get(media)).status()).toBe(200);
  expect((await request.get(media)).status()).toBe(401);
  const eve = await browser.newContext(), r = eve.request;
  expect((await r.post(new URL('/api/v1/auth/register', page.url()).href, { data: { email: 'eve@example.com', password: 'a long password', display_name: 'Eve' }, headers: { 'X-Wanger-Client': 'web' } })).status()).toBe(201);
  for (const u of [media, `/api/v1/projects/${id}`, `/api/v1/projects/${id}/versions`]) expect((await r.get(new URL(u, page.url()).href)).status(), u).toBe(404);
  await eve.close();
  expect(errs).toEqual([]);
});

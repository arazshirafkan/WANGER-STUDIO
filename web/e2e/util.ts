import { expect, type Locator, type Page } from '@playwright/test';
import type { Project } from '../src/model/types.ts';

/** Fails a test on any uncaught error, and on console errors other than the expected 401 before sign-in. */
export function watch(page: Page) {
  const errs: string[] = [];
  page.on('pageerror', (e) => errs.push(String(e.stack ?? e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/401|Failed to load resource/.test(m.text())) errs.push(m.text()); });
  return errs;
}
export const nav = (p: Page, v: string) => p.locator(`[data-nav=${v}]:visible`).first().click();
export async function create(p: Page, name: string, o: { tempo?: string; sig?: string; tpl?: string } = {}) {
  await p.getByRole('button', { name: 'New project', exact: true }).click();
  const d = p.getByRole('dialog');
  await d.getByLabel('Project name').fill(name);
  if (o.tempo) { await d.getByRole('textbox', { name: 'Tempo (BPM)' }).fill(o.tempo); await d.getByRole('textbox', { name: 'Tempo (BPM)' }).press('Tab'); }
  if (o.sig) await d.getByLabel('Time signature').selectOption(o.sig);
  if (o.tpl) await d.getByRole('radio', { name: o.tpl }).check();
  await d.getByRole('button', { name: 'Create project' }).click();
  await expect(d).toBeHidden();
}
/** The newest saved document, read from IndexedDB once the app reports it as saved. */
export async function saved(p: Page, name: string): Promise<Project> {
  await expect(p.getByText('Saved on this device')).toBeVisible();
  return p.evaluate((n) => new Promise<Project>((res, rej) => { const r = indexedDB.open('wanger-studio'); r.onsuccess = () => { const q = r.result.transaction('projects').objectStore('projects').getAll(); q.onsuccess = () => { r.result.close(); const x = (q.result as Project[]).find((y) => y.name === n); if (x) res(x); else rej(new Error(`no project ${n}`)); }; }; }), name);
}
export const track = (p: Project, name: string) => { const t = p.tracks.find((x) => x.name === name); if (!t) throw new Error(`no track ${name}: ${p.tracks.map((x) => x.name)}`); return t; };
export async function drag(p: Page, l: Locator, dx: number, from: { x: number; y: number }, alt = true) {
  const b = (await l.boundingBox())!;
  if (alt) await p.keyboard.down('Alt');
  await p.mouse.move(b.x + from.x, b.y + from.y); await p.mouse.down(); await p.mouse.move(b.x + from.x + dx / 2, b.y + from.y, { steps: 4 }); await p.mouse.move(b.x + from.x + dx, b.y + from.y, { steps: 4 }); await p.mouse.up();
  if (alt) await p.keyboard.up('Alt');
}
/** Type an exact value into a knob's readout. */
export async function knob(scope: Locator, name: string, v: string) {
  const k = scope.getByRole('slider', { name, exact: true }).locator('xpath=..');
  await k.getByTitle('Type a value').click(); await k.getByRole('textbox').fill(v); await k.getByRole('textbox').press('Enter');
}
export async function signUp(p: Page, who: string) {
  await nav(p, 'settings');
  await p.getByRole('button', { name: 'Create an account instead' }).click();
  await p.getByLabel('Display name').fill(who); await p.getByLabel('Email').fill(`${who.toLowerCase()}@example.com`); await p.getByLabel(/^Password/).fill('a long password');
  await p.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(p.getByText(`Signed in as ${who}`)).toBeVisible();
}

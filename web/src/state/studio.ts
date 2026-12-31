import { create } from 'zustand';
import { engine } from '../engine/client.ts';
import { newProject, parseProject, uid, usedMedia } from '../model/project.ts';
import type { Project } from '../model/types.ts';
import { db } from '../storage/db.ts';
import { releasePcm } from '../storage/media.ts';
import { t as tr } from '../i18n/index.ts';

export type Workspace = 'dashboard' | 'studio' | 'projects' | 'recordings' | 'vocal' | 'guitar' | 'beat' | 'effects' | 'mixing' | 'mastering' | 'assistant' | 'sounds' | 'collab' | 'exports' | 'tutorials' | 'settings';
export type Tool = 'select' | 'split' | 'auto';
export type SaveState = 'saved' | 'saving' | 'unsaved' | 'error';
export interface Toast { id: string; kind: 'info' | 'error' | 'ok'; text: string; sticky?: boolean; action?: { label: string; run: () => void } }

interface Studio {
  view: Workspace; project: Project | null; past: Project[]; future: Project[]; save: SaveState; saveError: string;
  track: string | null; clips: string[]; range: [number, number] | null; editClip: string | null;
  tool: Tool; zoom: number; snap: number; ruler: 'bars' | 'time'; bottom: 'mixer' | 'clip' | 'none'; automation: Record<string, string | undefined>; takesOpen: Record<string, boolean>;
  playing: boolean; recording: boolean; cursor: number; toasts: Toast[]; job: { label: string; progress: number; cancel: () => void } | null; missing: string[]; exportOpen: boolean;
  set: (p: Partial<Studio>) => void;
}
export const useStudio = create<Studio>((set) => ({
  view: 'dashboard', project: null, past: [], future: [], save: 'saved', saveError: '', track: null, clips: [], range: null, editClip: null, tool: 'select', zoom: 60, snap: 0.25, ruler: 'bars', bottom: 'mixer',
  automation: {}, takesOpen: {}, playing: false, recording: false, cursor: 0, toasts: [], job: null, missing: [], exportOpen: false, set: (p) => set(p),
}));
export const S = () => useStudio.getState();

export function toast(text: string, kind: Toast['kind'] = 'info', o: Partial<Toast> = {}) {
  const t = { id: uid(), kind, text: tr(text), ...o };
  S().set({ toasts: [...S().toasts.slice(-4), t] });
  if (!t.sticky) setTimeout(() => dismiss(t.id), kind === 'error' ? 9000 : 4500);
}
export const dismiss = (id: string) => S().set({ toasts: S().toasts.filter((t) => t.id !== id) });
export const report = (e: unknown) => toast(e instanceof Error ? e.message : String(e), 'error');

/* ---------- Editing with undo ---------- */
let lastKey = '', lastAt = 0;
/** Apply an immutable edit. Edits sharing a `key` within a second (a fader), or a `g:` gesture key, form one undo step. */
export function edit(f: (p: Project) => Project, key = '') {
  const s = S();
  if (!s.project) return;
  const next = f(s.project);
  if (next === s.project) return;
  const now = Date.now(), merge = key !== '' && key === lastKey && (key.startsWith('g:') || now - lastAt < 1000);
  lastKey = key; lastAt = now;
  s.set({ project: { ...next, modifiedAt: new Date().toISOString() }, past: merge ? s.past : [...s.past.slice(-199), s.project], future: [], save: 'unsaved' });
}
export function undo() { const s = S(); if (!s.past.length || !s.project || s.recording) return; lastKey = ''; s.set({ project: s.past[s.past.length - 1], past: s.past.slice(0, -1), future: [s.project, ...s.future], save: 'unsaved' }); prune(); }
export function redo() { const s = S(); if (!s.future.length || !s.project || s.recording) return; lastKey = ''; s.set({ project: s.future[0], past: [...s.past, s.project], future: s.future.slice(1), save: 'unsaved' }); prune(); }
function prune() {
  const s = S(), p = s.project!;
  const ids = new Set(p.tracks.flatMap((t) => t.clips.map((c) => c.id)));
  s.set({ clips: s.clips.filter((c) => ids.has(c)), editClip: s.editClip && ids.has(s.editClip) ? s.editClip : null, track: p.tracks.some((t) => t.id === s.track) ? s.track : null });
}

/* ---------- Persistence ---------- */
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let lastCheckpoint = 0;
let saving: Promise<void> = Promise.resolve();
export function saveNow(): Promise<void> {
  clearTimeout(saveTimer);
  saving = saving.then(async () => {
    const p = S().project;
    if (!p || S().save === 'saved') return;
    S().set({ save: 'saving' });
    try {
      const other = await db.project(p.id);
      // Another tab may have saved since this one loaded: keep its state as a version instead of overwriting it silently.
      if (other && other.revision > p.revision) await db.putVersion({ id: uid(), projectId: p.id, at: new Date().toISOString(), label: 'Saved from another tab', auto: true, doc: other });
      const doc = { ...p, revision: Math.max(p.revision, other?.revision ?? 0) + 1 };
      await db.putProject(doc);
      if (Date.now() - lastCheckpoint > 5 * 60_000) { lastCheckpoint = Date.now(); await saveVersion('Autosave checkpoint', true); }
      const cur = S().project;
      if (cur?.id === p.id) S().set({ project: { ...cur, revision: doc.revision }, save: cur === p ? 'saved' : 'unsaved', saveError: '' });
    } catch (e) { S().set({ save: 'error', saveError: e instanceof Error ? e.message : String(e) }); toast('Saving failed. Free some disk space or export a backup.', 'error', { sticky: true }); }
  });
  return saving;
}
export async function saveVersion(label: string, auto = false) {
  const p = S().project;
  if (!p) return;
  await db.putVersion({ id: uid(), projectId: p.id, at: new Date().toISOString(), label, auto, doc: p });
  const old = (await db.versions(p.id)).filter((v) => v.auto);
  for (const v of old.slice(30)) await db.delVersion(v.id); // only automatic checkpoints are ever trimmed
}
export async function openProject(p: Project, view: Workspace = 'studio') {
  await closeProject();
  const q = parseProject(p);
  lastCheckpoint = Date.now(); lastKey = '';
  S().set({ project: q, past: [], future: [], save: 'saved', track: q.tracks[0]?.id ?? null, clips: [], range: null, editClip: null, automation: {}, takesOpen: {}, missing: [], cursor: 0, view });
  try { localStorage.setItem('wanger.last', q.id); } catch { /* optional */ }
}
export async function closeProject() {
  if (S().playing) engine.stop();
  if (S().project) await saveNow();
  S().set({ project: null, past: [], future: [], playing: false, recording: false });
  releasePcm(new Set());
}
export async function createProject(p: Partial<Project> = {}, view: Workspace = 'studio') {
  const q = newProject(p.name, p);
  await db.putProject(q);
  await openProject(q, view);
}
/** Deletes a project, its versions, and audio that no other project, version or library item uses. */
export async function deleteProject(id: string) {
  if (S().project?.id === id) { S().set({ save: 'saved' }); await closeProject(); }
  const d = await (await import('../storage/db.ts')).openDb();
  for (const v of await db.versions(id)) await db.delVersion(v.id);
  await new Promise<void>((res, rej) => { const t = d.transaction('projects', 'readwrite'); t.objectStore('projects').delete(id); t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
  return collectGarbage();
}
export async function collectGarbage(): Promise<number> {
  const keep = new Set<string>();
  for (const p of await db.projects()) { usedMedia(p).forEach((m) => keep.add(m)); Object.keys(p.media).forEach((m) => keep.add(m)); for (const v of await db.versions(p.id)) usedMedia(v.doc).forEach((m) => keep.add(m)); }
  for (const l of await db.library()) keep.add(l.mediaId);
  const s = S();
  for (const p of [s.project, ...s.past, ...s.future]) if (p) usedMedia(p).forEach((m) => keep.add(m));
  let n = 0;
  for (const m of await db.mediaIds()) if (!keep.has(m)) { await db.delMedia(m); n++; }
  return n;
}

/* ---------- Wiring ---------- */
let raf = 0;
useStudio.subscribe((s, prev) => {
  if (s.project !== prev.project && !raf) raf = requestAnimationFrame(() => { raf = 0; engine.sync(S().project); });
  if (s.project !== prev.project && s.save === 'unsaved') { clearTimeout(saveTimer); saveTimer = setTimeout(() => void saveNow(), 1200); }
});
engine.on((e) => {
  if (e.type === 'missing') { S().set({ missing: [...new Set([...S().missing, ...e.ids])] }); }
  if (e.type === 'error') toast(e.message, 'error');
  if (e.type === 'state' && e.state !== 'running' && S().playing) toast('The browser suspended audio. Press play to continue.', 'error');
});
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => { const s = S(); if (s.recording || s.save === 'unsaved' || s.save === 'saving' || s.save === 'error') { void saveNow(); e.preventDefault(); } });
  document.addEventListener('visibilitychange', () => { if (document.hidden && S().save === 'unsaved') void saveNow(); });
}

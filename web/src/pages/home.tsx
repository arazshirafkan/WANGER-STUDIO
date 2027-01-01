import { Fragment, useEffect, useRef, useState } from 'react';
import { demoProject } from '../content/demo.ts';
import { date, num, t } from '../i18n/index.ts';
import { newProject, uid, projectEnd } from '../model/project.ts';
import type { Project, ProjectStatus } from '../model/types.ts';
import { exportBackup, unpackProject } from '../storage/backup.ts';
import { db, type StoredVersion } from '../storage/db.ts';
import { createProject, deleteProject, edit, openProject, report, S, saveNow, saveVersion, toast, useStudio, type Workspace } from '../state/studio.ts';
import { clock } from '../i18n/index.ts';
import { Empty, Head, Icon, Menu, Modal, NumField, IconBtn } from '../ui/kit.tsx';

export const STATUSES: Record<ProjectStatus, string> = { DRAFT: 'Draft', IN_PROGRESS: 'In progress', IN_REVIEW: 'In review', READY_TO_EXPORT: 'Ready to export', COMPLETED: 'Completed', ARCHIVED: 'Archived' };
const TEMPLATES: { id: string; name: string; note: string; tracks: ('audio' | 'vocal' | 'guitar' | 'instrument' | 'drum')[]; view: Workspace }[] = [
  { id: 'empty', name: 'Empty project', note: 'One audio track', tracks: ['audio'], view: 'studio' }, { id: 'vocal', name: 'Song with vocals', note: 'Beat, vocal and double', tracks: ['audio', 'vocal', 'vocal'], view: 'studio' },
  { id: 'guitar', name: 'Guitar recording', note: 'Two guitars and drums', tracks: ['guitar', 'guitar', 'drum'], view: 'studio' }, { id: 'beat', name: 'Beat', note: 'Drums, bass and keys', tracks: ['drum', 'instrument', 'instrument'], view: 'beat' },
  { id: 'podcast', name: 'Podcast', note: 'Two voices and music', tracks: ['vocal', 'vocal', 'audio'], view: 'studio' },
];
export function useProjects(): [Project[] | null, () => void] {
  const [l, setL] = useState<Project[] | null>(null);
  const load = () => void db.projects().then((p) => setL(p.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)))).catch(report);
  useEffect(load, []);
  return [l, load];
}
export function NewProject({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState(''), [tempo, setTempo] = useState(120), [sig, setSig] = useState('4/4'), [tpl, setTpl] = useState('empty');
  const go = async () => {
    const { newTrack } = await import('../model/project.ts'), T = TEMPLATES.find((x) => x.id === tpl)!, [a, b] = sig.split('/').map(Number);
    const base = newProject(name.trim() || t('Untitled project'), { tempo, timeSig: [a, b] });
    base.metronome = { ...base.metronome, accents: [2, ...Array(a - 1).fill(1)] };
    for (const k of T.tracks) base.tracks = [...base.tracks, newTrack(k, base)];
    try { await createProject(base, T.view); } catch (e) { report(e); }
  };
  return <Modal title={t('New project')} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void go(); }}>
    <label className="label flex flex-col gap-1">{t('Project name')}<input autoFocus className="field" value={name} maxLength={200} placeholder={t('Untitled project')} onChange={(e) => setName(e.target.value)} /></label>
    <div className="flex gap-4"><label className="label flex flex-col gap-1">{t('Tempo (BPM)')}<NumField label={t('Tempo (BPM)')} value={tempo} min={20} max={400} w={90} onChange={setTempo} /></label><label className="label flex flex-col gap-1">{t('Time signature')}<select className="field" value={sig} onChange={(e) => setSig(e.target.value)}>{['4/4', '3/4', '2/4', '5/4', '6/8', '7/8', '12/8'].map((s) => <option key={s}>{s}</option>)}</select></label></div>
    <fieldset className="grid sm:grid-cols-2 gap-2"><legend className="label pb-1">{t('Start from')}</legend>{TEMPLATES.map((x) => <label key={x.id} className={`panel p-2.5 cursor-pointer flex gap-2 ${tpl === x.id ? '!border-brass' : ''}`}><input type="radio" name="tpl" className="accent-(--color-brass)" checked={tpl === x.id} onChange={() => setTpl(x.id)} /><span><span className="block font-semibold">{t(x.name)}</span><span className="label">{t(x.note)}</span></span></label>)}</fieldset>
    <div className="flex justify-end gap-2"><button type="button" className="btn" onClick={onClose}>{t('Cancel')}</button><button type="submit" className="btn btn-pri">{t('Create project')}</button></div>
  </form></Modal>;
}
/** A miniature of the arrangement, drawn from the real clips. */
export function Mini({ p }: { p: Project }) {
  const end = projectEnd(p) || 1, tr = p.tracks.filter((x) => x.clips.length).slice(0, 8);
  if (p.artwork) return <img src={p.artwork} alt="" className="h-full w-full object-cover" />;
  return <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="h-full w-full bg-well" aria-hidden>{tr.map((x, i) => x.clips.map((c) => <rect key={c.id} x={(c.start / end) * 100} y={3 + i * (34 / Math.max(4, tr.length))} width={Math.max(0.6, (c.duration / end) * 100 - 0.4)} height={34 / Math.max(4, tr.length) - 1} rx={0.6} fill={x.color} />))}</svg>;
}
export function Dashboard() {
  const [list, reload] = useProjects(), [dlg, setDlg] = useState(false), recent = (list ?? []).filter((p) => p.status !== 'ARCHIVED').slice(0, 6);
  const demo = () => createProject(demoProject(t('Demo sketch'))).then(reload).catch(report);
  return <div className="page">
    <Head title={recent.length ? t('Pick up where you left off') : t('Make something')} sub={recent.length ? undefined : t('Record, arrange, mix and master in this browser. Projects and audio stay on this device unless you choose to upload them.')}><button type="button" className="btn" onClick={demo}>{t('Open the demo')}</button><button type="button" className="btn btn-pri" onClick={() => setDlg(true)}><Icon n="plus" />{t('New project')}</button></Head>
    {recent.length > 0 && <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 mb-8">{recent.map((p) => <button key={p.id} type="button" className="panel overflow-hidden text-start hover:border-brass" onClick={() => void openProject(p)}><div className="h-20" dir="ltr"><Mini p={p} /></div><div className="p-3"><strong className="block truncate" dir="auto">{p.name}</strong><span className="label"><bdi>{num(p.tempo)} BPM</bdi> · <bdi>{clock(projectEnd(p))}</bdi> · <bdi>{date(p.modifiedAt)}</bdi></span></div></button>)}</div>}
    <h2 className="mb-2">{t('Start with a task')}</h2>
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{([['mic', 'Record a take', 'recordings'], ['vocal', 'Work on a vocal', 'vocal'], ['guitar', 'Tune and practise', 'guitar'], ['drum', 'Build a beat', 'beat'], ['mixer', 'Balance a mix', 'mixing'], ['master', 'Master a track', 'mastering'], ['sounds', 'Browse sounds', 'sounds'], ['learn', 'Learn a technique', 'tutorials']] as [string, string, Workspace][]).map(([i, n, v]) => <button key={v} type="button" className="btn !justify-start !h-11" onClick={() => S().set({ view: v })}><Icon n={i} />{t(n)}</button>)}</div>
    {dlg && <NewProject onClose={() => setDlg(false)} />}
  </div>;
}

function Details({ p, onClose, save }: { p: Project; onClose: () => void; save: (p: Project) => Promise<void> }) {
  const [d, setD] = useState(p), set = (x: Partial<Project>) => setD({ ...d, ...x });
  const art = async (f?: File) => { if (!f) return; try { const b = await createImageBitmap(f), c = document.createElement('canvas'), k = Math.min(1, 480 / Math.max(b.width, b.height)); c.width = b.width * k; c.height = b.height * k; c.getContext('2d')!.drawImage(b, 0, 0, c.width, c.height); set({ artwork: c.toDataURL('image/jpeg', 0.85) }); } catch { toast('That image could not be read', 'error'); } };
  const T = (l: string, k: 'name' | 'artist' | 'genre' | 'key') => <label className="label flex flex-col gap-1">{t(l)}<input className="field" value={d[k]} maxLength={200} onChange={(e) => set({ [k]: e.target.value })} /></label>;
  return <Modal title={t('Project details')} onClose={onClose}><form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void save({ ...d, name: d.name.trim() || p.name }).then(onClose).catch(report); }}>
    <div className="grid sm:grid-cols-2 gap-3">{T('Project name', 'name')}{T('Artist', 'artist')}{T('Genre', 'genre')}{T('Key', 'key')}<label className="label flex flex-col gap-1">{t('Status')}<select className="field" value={d.status} onChange={(e) => set({ status: e.target.value as ProjectStatus })}>{Object.entries(STATUSES).map(([k, n]) => <option key={k} value={k}>{t(n)}</option>)}</select></label><label className="label flex flex-col gap-1">{t('Contributors (comma separated)')}<input className="field" value={d.contributors.join(', ')} onChange={(e) => set({ contributors: e.target.value.split(/,\s*/) })} /></label></div>
    <label className="label flex flex-col gap-1">{t('Description')}<textarea className="field" rows={3} maxLength={5000} value={d.description} onChange={(e) => set({ description: e.target.value })} /></label>
    <div className="flex items-center gap-3">{d.artwork && <img src={d.artwork} alt={t('Artwork')} className="w-16 h-16 object-cover rounded" />}<label className="btn cursor-pointer">{t('Choose artwork')}<input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => void art(e.target.files?.[0])} /></label>{d.artwork && <button type="button" className="btn btn-ghost" onClick={() => set({ artwork: undefined })}>{t('Remove')}</button>}</div>
    <div className="flex justify-end gap-2"><button type="button" className="btn" onClick={onClose}>{t('Cancel')}</button><button type="submit" className="btn btn-pri">{t('Save details')}</button></div>
  </form></Modal>;
}
export function Versions({ p, onClose }: { p: Project; onClose: () => void }) {
  const [l, setL] = useState<StoredVersion[]>([]), load = () => void db.versions(p.id).then(setL).catch(report);
  useEffect(load, [p.id]);
  const open = useStudio((s) => s.project?.id === p.id);
  const restore = async (v: StoredVersion) => {
    if (open) { await saveVersion(t('Before restoring {name}', { name: v.label })); edit(() => ({ ...v.doc, id: p.id, revision: S().project!.revision, cloud: S().project!.cloud })); await saveNow(); toast('Version restored. Undo goes back.', 'ok'); }
    else { await db.putVersion({ id: uid(), projectId: p.id, at: new Date().toISOString(), label: t('Before restoring {name}', { name: v.label }), auto: false, doc: p }); await db.putProject({ ...v.doc, id: p.id, revision: p.revision + 1, cloud: p.cloud, modifiedAt: new Date().toISOString() }); toast('Version restored', 'ok'); }
    onClose();
  };
  return <Modal title={t('Versions of {name}', { name: p.name })} onClose={onClose}><div className="space-y-2">
    {open && <button type="button" className="btn" onClick={async () => { const n = prompt(t('Version name'), t('Manual save')); if (n) { await saveVersion(n); load(); } }}><Icon n="plus" size={14} />{t('Save current state as a version')}</button>}
    {!l.length && <Empty>{t('No versions yet. A checkpoint is stored every five minutes while you work.')}</Empty>}
    <ul className="divide-y divide-line">{l.map((v) => <li key={v.id} className="flex items-center gap-3 py-2"><span className="flex-1"><strong className="block" dir="auto">{t(v.label)}</strong><span className="label">{date(v.at)} · {t('{a} tracks, {b} clips', { a: v.doc.tracks.length, b: v.doc.tracks.reduce((s, x) => s + x.clips.length, 0) })}</span></span><button type="button" className="btn btn-sm" onClick={() => void restore(v).catch(report)}>{t('Restore')}</button></li>)}</ul></div></Modal>;
}
export function Projects() {
  const [list, load] = useProjects(), cur = useStudio((s) => s.project), [q, setQ] = useState(''), [st, setSt] = useState<'active' | ProjectStatus>('active'), [dlg, setDlg] = useState(false), [det, setDet] = useState<Project | null>(null), [ver, setVer] = useState<Project | null>(null), [del, setDel] = useState<Project | null>(null), [typed, setTyped] = useState('');
  const file = useRef<HTMLInputElement>(null);
  useEffect(load, [cur?.revision]);
  const fresh = (p: Project) => (cur?.id === p.id ? cur : p);
  const save = async (p: Project) => { if (cur?.id === p.id) { edit((c) => ({ ...c, name: p.name, artist: p.artist, genre: p.genre, key: p.key, status: p.status, contributors: p.contributors, description: p.description, artwork: p.artwork })); await saveNow(); } else await db.putProject({ ...p, revision: p.revision + 1, modifiedAt: new Date().toISOString() }); load(); };
  const dup = async (p: Project) => { const now = new Date().toISOString(); await db.putProject({ ...fresh(p), id: uid(), name: t('{name} (copy)', { name: p.name }), createdAt: now, modifiedAt: now, revision: 1, cloud: undefined }); load(); };
  const rows = (list ?? []).map(fresh).filter((p) => (st === 'active' ? p.status !== 'ARCHIVED' : p.status === st) && (p.name + p.artist + p.genre).toLowerCase().includes(q.toLowerCase()));
  return <div className="page"><Head title={t('Projects')}><button type="button" className="btn" onClick={() => file.current?.click()}>{t('Restore backup')}</button><input ref={file} type="file" accept=".wanger,.zip" className="hidden" data-testid="restore" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; try { const r = await unpackProject(new Uint8Array(await f.arrayBuffer())); load(); toast(r.damaged.length ? t('Restored, but these files were missing or damaged: {names}', { names: r.damaged.join(', ') }) : t('Restored “{name}”', { name: r.project.name }), r.damaged.length ? 'error' : 'ok'); } catch (x) { report(x); } }} /><button type="button" className="btn btn-pri" onClick={() => setDlg(true)}><Icon n="plus" />{t('New project')}</button></Head>
    <div className="flex gap-2 mb-3 flex-wrap"><input className="field flex-1 min-w-40" type="search" placeholder={t('Search projects')} aria-label={t('Search projects')} value={q} onChange={(e) => setQ(e.target.value)} /><select className="field" aria-label={t('Status')} value={st} onChange={(e) => setSt(e.target.value as never)}><option value="active">{t('All active')}</option>{Object.entries(STATUSES).map(([k, n]) => <option key={k} value={k}>{t(n)}</option>)}</select></div>
    {list && !rows.length && <Empty>{q || st !== 'active' ? t('No projects match.') : t('No projects yet.')}</Empty>}
    <ul className="space-y-2">{rows.map((p) => <li key={p.id} className="panel flex items-center gap-3 p-2 pe-3" data-project={p.name}><button type="button" className="flex items-center gap-3 flex-1 min-w-0 text-start" onClick={() => void openProject(p).catch(report)}><span className="w-24 h-12 rounded overflow-hidden shrink-0" dir="ltr"><Mini p={p} /></span><span className="min-w-0"><strong className="block truncate" dir="auto">{p.name}</strong><span className="label block truncate">{[p.artist, p.genre, `${num(p.tempo)} BPM`, p.key, clock(projectEnd(p)), date(p.modifiedAt)].filter(Boolean).map((x, i) => <Fragment key={i}>{i ? ' · ' : ''}<bdi>{x}</bdi></Fragment>)}</span></span></button><span className="label max-sm:hidden">{t(STATUSES[p.status])}</span>
      <Menu align="end" button={(o) => <IconBtn n="more" label={t('Actions for {name}', { name: p.name })} className="btn-ghost" onClick={o} />}>{(c) => { const A = (n: string, f: () => void, danger = false) => <button type="button" className={danger ? 'btn-danger' : ''} onClick={() => { c(); f(); }}>{t(n)}</button>; return <>{A('Details and rename', () => setDet(p))}{A('Versions', () => setVer(p))}{A('Duplicate', () => void dup(p).catch(report))}{A('Download backup', () => void exportBackup(p).catch(report))}{A(p.status === 'ARCHIVED' ? 'Unarchive' : 'Archive', () => void save({ ...p, status: p.status === 'ARCHIVED' ? 'IN_PROGRESS' : 'ARCHIVED' }).catch(report))}{A('Delete…', () => { setTyped(''); setDel(p); }, true)}</>; }}</Menu></li>)}</ul>
    {dlg && <NewProject onClose={() => setDlg(false)} />}{det && <Details p={det} onClose={() => setDet(null)} save={save} />}{ver && <Versions p={ver} onClose={() => { setVer(null); load(); }} />}
    {del && <Modal title={t('Delete “{name}”?', { name: del.name })} onClose={() => setDel(null)}><form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void deleteProject(del.id).then(() => { setDel(null); load(); toast('Project deleted'); }).catch(report); }}><p>{t('This permanently removes the project, its versions, and recordings no other project uses from this device. It cannot be undone. A cloud copy, if any, is not affected.')}</p><button type="button" className="btn" onClick={() => void exportBackup(del).catch(report)}>{t('Download a backup first')}</button><label className="label flex flex-col gap-1">{t('Type the project name to confirm')}<input className="field" value={typed} onChange={(e) => setTyped(e.target.value)} /></label><div className="flex justify-end gap-2"><button type="button" className="btn" onClick={() => setDel(null)}>{t('Cancel')}</button><button type="submit" className="btn btn-danger" disabled={typed.trim() !== del.name.trim()}>{t('Delete project')}</button></div></form></Modal>}
  </div>;
}

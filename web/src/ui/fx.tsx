import { useEffect, useRef, useState } from 'react';
import { eqResponseDb, FX, FX_BY_TYPE, type FxDef } from '../dsp/effects.ts';
import { CHAIN_PRESETS, buildChain, type ChainPreset } from '../content/presets.ts';
import { engine } from '../engine/client.ts';
import { mapTrack, newFx, uid } from '../model/project.ts';
import type { AutoLane, FxInstance, Project } from '../model/types.ts';
import { db, type UserPreset } from '../storage/db.ts';
import { getPcm, importFile } from '../storage/media.ts';
import { runJob } from '../engine/jobs.ts';
import { edit, report, S, toast, useStudio } from '../state/studio.ts';
import { t } from '../i18n/index.ts';
import { Icon, IconBtn, Menu, Param, prep, useFrame, Empty } from './kit.tsx';

/** `owner` is a track id or "master". */
export const chainOf = (p: Project, owner: string) => (owner === 'master' ? p.master.fx : (p.tracks.find((x) => x.id === owner)?.fx ?? []));
export function setChain(owner: string, f: (c: FxInstance[]) => FxInstance[], key?: string) {
  edit((p) => (owner === 'master' ? { ...p, master: { ...p.master, fx: f(p.master.fx) } } : mapTrack(p, owner, (x) => ({ ...x, fx: f(x.fx) }))), key);
}
export function setLanes(owner: string, f: (l: AutoLane[]) => AutoLane[], key?: string) {
  edit((p) => (owner === 'master' ? { ...p, master: { ...p.master, automation: f(p.master.automation) } } : mapTrack(p, owner, (x) => ({ ...x, automation: f(x.automation) }))), key);
}
const patch = (owner: string, id: string, f: (x: FxInstance) => FxInstance, key?: string) => setChain(owner, (c) => c.map((x) => (x.id === id ? f(x) : x)), key);
export const applyPreset = (owner: string, p: ChainPreset, replace = true) => { setChain(owner, (c) => (replace ? buildChain(p) : [...c, ...buildChain(p)])); toast(t('Applied “{name}”. Undo restores the previous chain.', { name: t(p.name) }), 'ok'); };
const clone = (l: FxInstance[]) => l.map((f) => ({ ...f, id: uid() }));

const LF = Math.log(20), HF = Math.log(20000);
/** Frequency response with draggable bands and the live output spectrum behind it. */
export function EqGraph({ fx, owner, h = 150, live = true }: { fx: FxInstance; owner: string; h?: number; live?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null), drag = useRef<string | null>(null), bins = useRef<Float32Array<ArrayBuffer> | null>(null);
  const p = fx.params, R = 20;
  const bands = [['hp', 'hpF', null], ['ls', 'lsF', 'lsG'], ['b1', 'b1F', 'b1G'], ['b2', 'b2F', 'b2G'], ['b3', 'b3F', 'b3G'], ['hs', 'hsF', 'hsG'], ['lp', 'lpF', null]] as const;
  useFrame(() => {
    const c = prep(ref.current);
    if (!c) return;
    const { g, w, h: H } = c, X = (f: number) => ((Math.log(f) - LF) / (HF - LF)) * w, Y = (d: number) => H / 2 - (d / R) * (H / 2);
    g.fillStyle = '#101214'; g.fillRect(0, 0, w, H);
    g.font = '9px JetBrains Mono Variable, monospace'; g.lineWidth = 1;
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) { g.strokeStyle = '#23292e'; g.beginPath(); g.moveTo(X(f), 0); g.lineTo(X(f), H); g.stroke(); g.fillStyle = '#74808a'; g.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, X(f) + 2, H - 3); }
    for (const d of [-12, 0, 12]) { g.strokeStyle = d ? '#23292e' : '#3a434b'; g.beginPath(); g.moveTo(0, Y(d)); g.lineTo(w, Y(d)); g.stroke(); g.fillStyle = '#74808a'; g.fillText(`${d}`, 2, Y(d) - 2); }
    const a = engine.analyser;
    if (live && a && engine.live.master.rms > 1e-5) {
      bins.current ??= new Float32Array(a.frequencyBinCount); a.getFloatFrequencyData(bins.current);
      g.beginPath(); g.moveTo(0, H);
      for (let x = 0; x < w; x += 2) { const f = Math.exp(LF + (x / w) * (HF - LF)), k = Math.min(a.frequencyBinCount - 1, Math.round((f / (engine.sampleRate / 2)) * a.frequencyBinCount)); g.lineTo(x, H - Math.max(0, (bins.current[k] + 100) / 90) * H); }
      g.lineTo(w, H); g.fillStyle = '#6fb0d826'; g.fill();
    }
    g.beginPath();
    for (let x = 0; x <= w; x += 2) { const y = Y(eqResponseDb(p, Math.exp(LF + (x / w) * (HF - LF)), engine.sampleRate)); if (x) g.lineTo(x, y); else g.moveTo(x, y); }
    g.strokeStyle = fx.enabled ? '#e0ac4c' : '#6b747c'; g.lineWidth = 2; g.stroke();
    for (const [n, fk, gk] of bands) { if (!gk && !p[n + 'On']) continue; g.beginPath(); g.arc(X(p[fk]), Y(gk ? p[gk] : 0), 5, 0, 7); g.fillStyle = drag.current === n ? '#fff' : '#e0ac4c'; g.fill(); }
  });
  const at = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return { f: Math.exp(LF + ((e.clientX - r.left) / r.width) * (HF - LF)), d: -(((e.clientY - r.top) / r.height) * 2 - 1) * R, x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height }; };
  return <canvas ref={ref} dir="ltr" className="w-full rounded-md touch-none cursor-crosshair" style={{ height: h }} role="img" aria-label={t('EQ frequency response. Use the band knobs below for keyboard control.')}
    onPointerDown={(e) => { const q = at(e); let best = 24; drag.current = null; for (const [n, fk, gk] of bands) { if (!gk && !p[n + 'On']) continue; const dx = ((Math.log(p[fk]) - LF) / (HF - LF)) * q.w - q.x, dy = q.h / 2 - ((gk ? p[gk] : 0) / R) * (q.h / 2) - q.y, m = Math.hypot(dx, dy); if (m < best) { best = m; drag.current = n; } } if (drag.current) e.currentTarget.setPointerCapture(e.pointerId); }}
    onPointerMove={(e) => { const b = bands.find((x) => x[0] === drag.current); if (!b) return; const q = at(e); patch(owner, fx.id, (x) => ({ ...x, params: { ...x.params, [b[1]]: Math.min(20000, Math.max(20, q.f)), ...(b[2] ? { [b[2]]: Math.round(Math.max(-18, Math.min(18, q.d)) * 10) / 10 } : {}) } }), `eq${fx.id}${b[0]}`); }}
    onPointerUp={() => { drag.current = null; }} />;
}

function GrMeter({ id }: { id: string }) {
  const ref = useRef<HTMLCanvasElement>(null), v = useRef(0), tx = useRef<HTMLSpanElement>(null);
  useFrame(() => { const c = prep(ref.current); if (!c) return; const g = engine.live.gr[id] ?? 0; v.current = Math.max(g, v.current * 0.88); c.g.fillStyle = '#101214'; c.g.fillRect(0, 0, c.w, c.h); c.g.fillStyle = '#e0ac4c'; const w = Math.min(1, v.current / 24) * c.w; c.g.fillRect(0, 0, w, c.h); if (tx.current) tx.current.textContent = `-${v.current.toFixed(1)} dB`; });
  return <div className="flex items-center gap-2" dir="ltr"><span className="label">{t('Gain reduction')}</span><canvas ref={ref} className="flex-1 h-2 rounded" aria-hidden /><span ref={tx} className="mono w-14 text-end" /></div>;
}

function NoiseLearn({ fx, owner }: { fx: FxInstance; owner: string }) {
  const range = useStudio((s) => s.range);
  const learn = async () => {
    const p = S().project!, r = S().range, tr = p.tracks.find((x) => x.id === owner), c = r && tr?.clips.find((k) => k.kind === 'audio' && k.start < r[1] && k.start + k.duration > r[0]);
    if (!r || !c || c.kind !== 'audio') return toast(t('Select a time range on this track that contains only noise, then learn.'), 'error');
    try { const pcm = await getPcm(c.mediaId); const a = Math.max(0, r[0] - c.start) + c.offset, b = Math.min(c.duration, r[1] - c.start) + c.offset; const pr = await runJob('learnNoise', { pcm, start: a, end: b }); patch(owner, fx.id, (x) => ({ ...x, data: { ...x.data, noiseProfile: pr } })); toast(t('Noise profile learned'), 'ok'); } catch (e) { report(e); }
  };
  return <div className="flex flex-wrap gap-2 items-center"><button type="button" className="btn btn-sm" disabled={owner === 'master'} onClick={learn}>{t('Learn noise from selection')}</button><span className="label">{fx.data?.noiseProfile ? t('Using a learned noise profile') : range ? t('Range selected') : t('Adaptive: tracks the noise floor')}</span>{fx.data?.noiseProfile && <button type="button" className="btn btn-sm btn-ghost" onClick={() => patch(owner, fx.id, (x) => ({ ...x, data: { ...x.data, noiseProfile: undefined } }))}>{t('Forget')}</button>}</div>;
}
function IrLoad({ fx, owner }: { fx: FxInstance; owner: string }) {
  return <label className="btn btn-sm w-fit cursor-pointer"><Icon n="folder" size={14} />{fx.data?.irName ?? t('Load impulse response')}<input type="file" accept="audio/*,.wav" className="sr-only" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; try { const m = await importFile(f, f.name); edit((p) => ({ ...p, media: { ...p.media, [m.id]: m } }), `ir${m.id}`); patch(owner, fx.id, (x) => ({ ...x, params: { ...x.params, model: 4 }, data: { ...x.data, irMediaId: m.id, irName: m.name } }), `ir${m.id}`); } catch (x) { report(x); } }} /></label>;
}

export function FxPicker({ onPick, close }: { onPick: (d: FxDef) => void; close: () => void }) {
  const [q, setQ] = useState('');
  const list = FX.filter((f) => (f.name + t(f.name) + f.category).toLowerCase().includes(q.toLowerCase()));
  return <><input className="field w-full mb-1" placeholder={t('Search effects')} aria-label={t('Search effects')} value={q} onChange={(e) => setQ(e.target.value)} />{list.map((f) => <button key={f.type} type="button" onClick={() => { onPick(f); close(); }}><span className="flex-1">{t(f.name)}</span><span className="text-[11px] text-faint">{t(CATS[f.category])}</span></button>)}</>;
}
export const CATS: Record<string, string> = { eq: 'EQ', dynamics: 'Dynamics', space: 'Space', modulation: 'Modulation', drive: 'Drive', guitar: 'Guitar', restoration: 'Restoration', utility: 'Utility', mastering: 'Mastering' };

function FxCard({ fx, owner, i, n, startOpen }: { fx: FxInstance; owner: string; i: number; n: number; startOpen: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const d = FX_BY_TYPE[fx.type];
  const move = (k: number) => setChain(owner, (c) => { const a = [...c]; const [x] = a.splice(i, 1); a.splice(i + k, 0, x); return a; });
  const automate = (pid: string, v: number) => { const target = `fx:${fx.id}:${pid}`; setLanes(owner, (l) => (l.some((x) => x.target === target) ? l : [...l, { id: uid(), target, enabled: true, points: [{ t: 0, v }] }])); S().set({ automation: { ...S().automation, [owner]: target }, view: S().view === 'studio' ? 'studio' : S().view }); toast(t('Automation lane added in the timeline')); };
  return (
    <section className={`rounded-lg border border-line bg-raise/50 ${fx.enabled ? '' : 'opacity-60'}`} aria-label={t(d.name)} data-fx={fx.type}>
      <div className="flex items-center gap-1 p-1.5">
        <IconBtn n="power" sm label={fx.enabled ? t('Bypass') : t('Enable')} on={fx.enabled} onClick={() => patch(owner, fx.id, (x) => ({ ...x, enabled: !x.enabled }))} />
        <button type="button" className="flex-1 text-start font-semibold px-1 truncate" aria-expanded={open} onClick={() => setOpen(!open)}>{t(d.name)}</button>
        <IconBtn n="up" sm label={t('Move up')} className="btn-ghost" disabled={i === 0} onClick={() => move(-1)} /><IconBtn n="down" sm label={t('Move down')} className="btn-ghost" disabled={i === n - 1} onClick={() => move(1)} />
        <Menu align="end" w={210} button={(o) => <IconBtn n="more" sm label={t('More')} className="btn-ghost" onClick={o} />}>{(close) => <>
          <button type="button" onClick={() => { setChain(owner, (c) => c.flatMap((x) => (x.id === fx.id ? [x, ...clone([x])] : [x]))); close(); }}>{t('Duplicate')}</button>
          <button type="button" onClick={() => { patch(owner, fx.id, (x) => ({ ...newFx(x.type), id: x.id })); close(); }}>{t('Reset parameters')}</button>
          <button type="button" className="btn-danger" onClick={() => { setChain(owner, (c) => c.filter((x) => x.id !== fx.id)); setLanes(owner, (l) => l.filter((x) => !x.target.startsWith(`fx:${fx.id}:`)), 'rm'); close(); }}>{t('Remove')}</button>
          <div className="label px-2 pt-2">{t('Automate')}</div>{d.params.filter((q) => !q.options).map((q) => <button key={q.id} type="button" onClick={() => { automate(q.id, fx.params[q.id]); close(); }}>{t(q.name)}</button>)}
        </>}</Menu>
      </div>
      {open && <div className="px-2 pb-2.5 space-y-2.5">
        {fx.type === 'eq' && <EqGraph fx={fx} owner={owner} />}
        {['compressor', 'limiter', 'gate', 'deesser'].includes(fx.type) && <GrMeter id={fx.id} />}
        <div className="flex flex-wrap gap-x-1 gap-y-2.5">{d.params.map((q) => <Param key={q.id} p={q} value={fx.params[q.id] ?? q.def} onChange={(v) => patch(owner, fx.id, (x) => ({ ...x, params: { ...x.params, [q.id]: v } }), `${fx.id}${q.id}`)} />)}</div>
        {fx.type === 'denoise' && <NoiseLearn fx={fx} owner={owner} />}{fx.type === 'cabinet' && <IrLoad fx={fx} owner={owner} />}
        {d.latencyNote && <p className="text-[11px] text-faint">{t('Adds latency ({x}); playback and exports are compensated.', { x: d.latencyNote })}</p>}
      </div>}
    </section>
  );
}

export function FxChain({ owner, group, wide }: { owner: string; group?: ChainPreset['group']; wide?: boolean }) {
  const p = useStudio((s) => s.project)!, chain = chainOf(p, owner);
  const [mine, setMine] = useState<UserPreset[]>([]);
  const load = () => void db.presets().then((l) => setMine(l.filter((x) => x.kind === 'chain')));
  useEffect(load, []);
  const save = async () => { const name = prompt(t('Preset name')); if (!name) return; await db.putPreset({ id: uid(), name, kind: 'chain', fx: chain }); load(); toast(t('Preset saved'), 'ok'); };
  return (
    <div className="space-y-2">
      <div className="flex gap-1.5 flex-wrap">
        <Menu button={(o) => <button type="button" className="btn btn-sm" onClick={o}><Icon n="plus" size={13} />{t('Add effect')}</button>}>{(close) => <FxPicker close={close} onPick={(d) => setChain(owner, (c) => [...c, newFx(d.type)])} />}</Menu>
        <Menu w={260} button={(o) => <button type="button" className="btn btn-sm" onClick={o}>{t('Presets')}</button>}>{(close) => <>
          {mine.length > 0 && <div className="label px-2 pt-1">{t('My presets')}</div>}
          {mine.map((m) => <div key={m.id} className="flex"><button type="button" onClick={() => { setChain(owner, () => clone(m.fx)); close(); }}>{m.name}</button><IconBtn n="trash" sm label={t('Delete preset {name}', { name: m.name })} className="btn-ghost !w-7" onClick={async () => { await db.delPreset(m.id); load(); }} /></div>)}
          {CHAIN_PRESETS.filter((c) => !group || c.group === group).map((c) => <button key={c.id} type="button" onClick={() => { applyPreset(owner, c); close(); }}><span><span className="block">{t(c.name)}</span><span className="block text-[11px] text-faint">{t(c.note)}</span></span></button>)}
        </>}</Menu>
        <button type="button" className="btn btn-sm btn-ghost" disabled={!chain.length} onClick={save}>{t('Save chain')}</button>
        <button type="button" className="btn btn-sm btn-ghost" disabled={!chain.length} onClick={() => { const on = chain.some((f) => f.enabled); setChain(owner, (c) => c.map((f) => ({ ...f, enabled: !on }))); }}>{chain.some((f) => f.enabled) || !chain.length ? t('Bypass all') : t('Enable all')}</button>
      </div>
      {!chain.length && <Empty>{t('No effects yet. Add one, or start from a preset.')}</Empty>}
      <div className={wide ? 'grid gap-2 lg:grid-cols-2 items-start' : 'space-y-2'}>{chain.map((f, i) => <FxCard key={f.id} fx={f} owner={owner} i={i} n={chain.length} startOpen={wide || chain.length < 4} />)}</div>
    </div>
  );
}

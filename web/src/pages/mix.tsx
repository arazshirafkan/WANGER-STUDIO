import { useEffect, useRef, useState } from 'react';
import { presetsFor } from '../content/presets.ts';
import type { AnalysisReport } from '../dsp/analysis.ts';
import { FX } from '../dsp/effects.ts';
import type { Pcm } from '../dsp/wav.ts';
import { engine } from '../engine/client.ts';
import { clock, fixed, num, t } from '../i18n/index.ts';
import { isMidiTrack, newFx, projectEnd } from '../model/project.ts';
import { exportMidi, importFiles, newClipAt } from '../state/actions.ts';
import { gatherMedia, job } from '../state/processing.ts';
import { useSettings } from '../state/settings.ts';
import { edit, report, S, toast, useStudio } from '../state/studio.ts';
import { importFile } from '../storage/media.ts';
import { InstrumentPanel, Keyboard, PianoRoll, StepSequencer } from '../ui/editors.tsx';
import { applyPreset, CATS, FxChain, setChain } from '../ui/fx.tsx';
import { Empty, fmtParam, Head, Icon, IconBtn, Note, prep, useFrame } from '../ui/kit.tsx';
import { LoudnessReadout, Mixer } from '../ui/mixer.tsx';
import { addTrackOf } from '../ui/timeline.tsx';

export function Beat() {
  const p = useStudio((s) => s.project)!, id = useStudio((s) => s.track), eid = useStudio((s) => s.editClip), ms = p.tracks.filter(isMidiTrack), x = ms.find((q) => q.id === id) ?? ms[0], clips = x?.clips.filter((c) => c.kind === 'midi') ?? [], c = clips.find((q) => q.id === eid) ?? clips[0];
  return <div className="page"><Head title={t('Beat and MIDI')}><label className="btn cursor-pointer"><Icon n="folder" />{t('Import MIDI')}<input type="file" accept=".mid,.midi" className="sr-only" onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; void importFiles(f, 0); }} /></label><button type="button" className="btn" disabled={!ms.length} onClick={() => exportMidi()}>{t('Export MIDI')}</button><button type="button" className="btn" onClick={() => { const n = addTrackOf('drum'); newClipAt(n, 0); }}><Icon n="plus" />{t('Drum track')}</button><button type="button" className="btn" onClick={() => { const n = addTrackOf('instrument'); newClipAt(n, 0); }}><Icon n="plus" />{t('Instrument track')}</button></Head>
    {!x ? <Empty>{t('Add a drum or instrument track to start a pattern.')}</Empty> : <div className="space-y-4">
      <div className="flex gap-1 flex-wrap">{ms.map((q) => <button key={q.id} type="button" className={`btn ${q.id === x.id ? '!border-brass text-brass' : ''}`} onClick={() => S().set({ track: q.id, editClip: null })}><span className="w-2.5 h-2.5 rounded-full" style={{ background: q.color }} /><span dir="auto">{q.name}</span></button>)}</div>
      <div className="flex items-center gap-2 flex-wrap">{clips.map((k) => <button key={k.id} type="button" className={`btn btn-sm ${k.id === c?.id ? 'on' : ''}`} onClick={() => S().set({ track: x.id, editClip: k.id })}><span dir="auto">{k.name}</span> · {clock(k.start)}</button>)}<button type="button" className="btn btn-sm" onClick={() => newClipAt(x.id)}><Icon n="plus" size={13} />{t('New clip at playhead')}</button></div>
      {c?.kind === 'midi' ? <section className="panel overflow-hidden">{c.pattern ? <StepSequencer key={c.id} c={c} track={x} /> : <PianoRoll key={c.id} c={c} track={x} h={400} />}</section> : <Empty>{t('This track has no clips yet.')}</Empty>}
      {x.type === 'instrument' && <section className="panel p-3"><Keyboard trackId={x.id} /></section>}
      <section className="panel p-4"><h2 className="mb-2">{t('Instrument')}</h2><InstrumentPanel x={x} /></section>
    </div>}</div>;
}
export function Effects() {
  const p = useStudio((s) => s.project), id = useStudio((s) => s.track), fav = useSettings((s) => s.favoriteFx), set = useSettings((s) => s.set), [q, setQ] = useState(''), [cat, setCat] = useState('all'), [open, setOpen] = useState('');
  const x = p?.tracks.find((y) => y.id === id), list = FX.filter((f) => (cat === 'all' || (cat === 'fav' ? fav.includes(f.type) : f.category === cat)) && (f.name + t(f.name) + f.category).toLowerCase().includes(q.toLowerCase()));
  return <div className="page"><Head title={t('Effects')} sub={t('Every effect runs in the built-in engine. Browsers cannot load VST, AU or AAX plug-ins.')} />
    <div className="flex gap-2 mb-4 flex-wrap"><input type="search" className="field flex-1 min-w-48" placeholder={t('Search effects')} aria-label={t('Search effects')} value={q} onChange={(e) => setQ(e.target.value)} /><select className="field" aria-label={t('Category')} value={cat} onChange={(e) => setCat(e.target.value)}><option value="all">{t('All categories')}</option><option value="fav">{t('Favourites')}</option>{Object.entries(CATS).map(([k, n]) => <option key={k} value={k}>{t(n)}</option>)}</select></div>
    <ul className="grid gap-2 md:grid-cols-2">{list.map((f) => <li key={f.type} className="panel p-3"><div className="flex items-center gap-2"><button type="button" className="flex-1 text-start" aria-expanded={open === f.type} onClick={() => setOpen(open === f.type ? '' : f.type)}><strong>{t(f.name)}</strong> <span className="label">{t(CATS[f.category])}</span></button><IconBtn n="star" sm label={fav.includes(f.type) ? t('Remove from favourites') : t('Add to favourites')} on={fav.includes(f.type)} onClick={() => set({ favoriteFx: fav.includes(f.type) ? fav.filter((y) => y !== f.type) : [...fav, f.type] })} /><button type="button" className="btn btn-sm" disabled={!p} title={p ? undefined : t('Open a project first')} onClick={() => { setChain(x?.id ?? 'master', (c) => [...c, newFx(f.type)]); toast(t('Added {fx} to {track}', { fx: t(f.name), track: x?.name ?? t('Master') }), 'ok'); }}>{t('Add')}</button></div>
      {open === f.type && <div className="pt-2"><table className="w-full"><tbody>{f.params.map((y) => <tr key={y.id} className="border-t border-line"><td className="py-1">{t(y.name)}</td><td className="mono text-end text-dim" dir="ltr">{y.options ? y.options.map((o) => t(o)).join(', ') : `${fmtParam(y, y.min)} … ${fmtParam(y, y.max)}`}</td></tr>)}</tbody></table><p className="label pt-2">{t('Version 1 · Mono and stereo · Works live and in exports')}{f.latencyNote ? ` · ${t('Latency: {x}', { x: f.latencyNote })}` : ''}</p></div>}</li>)}</ul>{!list.length && <Empty>{t('No effects match.')}</Empty>}</div>;
}
export function Spectrum({ h = 160 }: { h?: number }) {
  const ref = useRef<HTMLCanvasElement>(null), buf = useRef(new Float32Array(2048));
  useFrame(() => {
    const k = prep(ref.current); if (!k) return; const { g, w } = k, X = (f: number) => (Math.log(f / 20) / Math.log(1000)) * w, Y = (d: number) => (-d / 96) * k.h;
    g.fillStyle = '#7d8892'; g.strokeStyle = '#262c31'; g.font = '10px JetBrains Mono Variable, monospace';
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) { g.beginPath(); g.moveTo(X(f), 0); g.lineTo(X(f), k.h); g.stroke(); g.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, X(f) + 3, k.h - 4); }
    if (!engine.analyser) return; engine.analyser.getFloatFrequencyData(buf.current as Float32Array<ArrayBuffer>); const hz = engine.sampleRate / 4096;
    g.beginPath(); g.moveTo(0, k.h); for (let x = 0; x < w; x++) { const a = Math.max(1, Math.floor((20 * 1000 ** (x / w)) / hz)), b = Math.max(a + 1, Math.floor((20 * 1000 ** ((x + 1) / w)) / hz)); let m = -140; for (let i = a; i < b && i < 2048; i++) m = Math.max(m, buf.current[i]); g.lineTo(x, Math.min(k.h, Y(m))); } g.lineTo(w, k.h); g.fillStyle = '#6fb0d855'; g.fill(); g.strokeStyle = '#6fb0d8'; g.stroke();
  });
  return <canvas ref={ref} dir="ltr" className="w-full rounded bg-well block" style={{ height: h }} role="img" aria-label={t('Live spectrum of the master output')} />;
}
export function Mixing() {
  const p = useStudio((s) => s.project)!, id = useStudio((s) => s.track), x = p.tracks.find((q) => q.id === id), owner = x?.id ?? 'master';
  return <div className="h-full flex flex-col min-h-0 overflow-y-auto"><div className="h-[340px] shrink-0 border-b border-line bg-panel"><Mixer h={338} /></div><div className="p-4 grid gap-5 lg:grid-cols-[1fr_360px] items-start"><section><h2 className="mb-2">{t('Effects on {name}', { name: x?.name ?? t('Master') })}</h2><FxChain key={owner} owner={owner} wide group={owner === 'master' ? 'mastering' : undefined} /></section><section className="space-y-3"><h2>{t('Master output')}</h2><Spectrum /><LoudnessReadout /></section></div></div>;
}

export async function renderMix(bypassMaster = false, range?: [number, number]): Promise<Pcm | null> {
  const p = S().project!, [start, end] = range ?? [0, projectEnd(p)];
  if (end <= start) { toast('There is nothing on the timeline to export yet.', 'error'); return null; }
  return job(bypassMaster ? 'Rendering without mastering' : 'Rendering the master', 'render', { project: p, media: await gatherMedia(p), sampleRate: 48000, start, end: range ? end : end + 1, bypassMaster });
}
export const measureMix = async (bypassMaster = false, range?: [number, number]) => { const pcm = await renderMix(bypassMaster, range); return pcm && job('Measuring', 'analyze', { pcm }); };
export function ReportTable({ cols }: { cols: { name: string; a: AnalysisReport }[] }) {
  const R: [string, (a: AnalysisReport) => string][] = [['Integrated loudness (LUFS)', (a) => fixed(a.integratedLufs)], ['Loudest 3 s (LUFS)', (a) => fixed(a.maxShortTerm)], ['Loudness range (LU)', (a) => (a.loudnessRange === null ? t('too short') : fixed(a.loudnessRange))], ['True peak (dBTP)', (a) => fixed(a.truePeakDb)], ['Peak to loudness (dB)', (a) => fixed(a.plr)], ['Stereo correlation', (a) => fixed(a.correlation, 2)], ['Clipped samples', (a) => num(a.clippedSamples)]];
  return <div className="overflow-x-auto"><table className="w-full"><thead><tr><th />{cols.map((c) => <th key={c.name} className="text-end p-2 label">{c.name}</th>)}</tr></thead><tbody>{R.map(([n, f]) => <tr key={n} className="border-t border-line"><td className="p-2">{t(n)}</td>{cols.map((c) => <td key={c.name} className="mono text-end p-2" dir="ltr">{f(c.a)}</td>)}</tr>)}{cols[0].a.bands.map((b, i) => <tr key={b.name} className="border-t border-line"><td className="p-2">{t('{name} level (dB)', { name: t(b.name) })}</td>{cols.map((c) => <td key={c.name} className="mono text-end p-2" dir="ltr">{fixed(c.a.bands[i]?.db ?? NaN)}</td>)}</tr>)}</tbody></table></div>;
}
export function Mastering() {
  const p = useStudio((s) => s.project)!, [before, setB] = useState<AnalysisReport | null>(null), [after, setA] = useState<AnalysisReport | null>(null), [ref, setRef] = useState<AnalysisReport | null>(null), [ab, setAb] = useState(false), [secs, setSecs] = useState<{ name: string; a: AnalysisReport }[]>([]), [seen, setSeen] = useState<unknown>(null);
  useEffect(() => () => engine.setReference(false), []);
  const measure = async () => { try { const b = await measureMix(true), a = b && (await measureMix()); if (a) { setB(b); setA(a); setSeen(S().project); if (ref && S().project!.reference) edit((q) => ({ ...q, reference: { ...q.reference!, gainDb: a.integratedLufs - ref.integratedLufs } })); } } catch (e) { report(e); } };
  const load = async (f: File) => { try { const m = await importFile(f, f.name, 'reference'), { getPcm } = await import('../storage/media.ts'), r = await job('Measuring reference', 'analyze', { pcm: await getPcm(m.id) }), a = after ?? (r && (await measureMix())); if (!r || !a) return; setRef(r); setA(a); edit((q) => ({ ...q, media: { ...q.media, [m.id]: m }, reference: { mediaId: m.id, gainDb: a.integratedLufs - r.integratedLufs } })); } catch (e) { report(e); } };
  const sections = p.markers.filter((m) => m.length);
  const cols = [before && { name: t('Mix'), a: before }, after && { name: t('Master'), a: after }, ref && { name: t('Reference'), a: ref }].filter((c) => !!c);
  return <div className="page"><Head title={t('Mastering')}><button type="button" className="btn" onClick={() => void measure()}>{t('Measure mix and master')}</button><button type="button" className="btn btn-pri" onClick={() => S().set({ exportOpen: true })}>{t('Export')}</button></Head>
    <div className="grid gap-5 lg:grid-cols-[1fr_400px] items-start"><div className="space-y-5"><section><h2 className="mb-2">{t('Starting points')}</h2><div className="flex gap-2 flex-wrap">{presetsFor('mastering').map((q) => <button key={q.id} type="button" className="btn" title={t(q.note)} onClick={() => applyPreset('master', q)}>{t(q.name)}</button>)}</div><p className="label pt-2">{t('Profiles set a chain, not a loudness target. Listen and adjust; delivery requirements change, so check your service’s current specification.')}</p></section><section><h2 className="mb-2">{t('Master chain')}</h2><FxChain owner="master" group="mastering" wide /></section></div>
      <div className="space-y-4"><section className="panel p-3 space-y-3"><Spectrum h={130} /><LoudnessReadout /></section>
        <section className="panel p-3 space-y-2"><h2>{t('Measurements')}</h2>{cols.length ? <><ReportTable cols={cols} />{seen !== null && seen !== p && <Note>{t('The project changed since this was measured.')}</Note>}</> : <p className="text-dim">{t('Renders the whole song with and without the master chain, then measures both.')}</p>}</section>
        <section className="panel p-3 space-y-2"><h2>{t('Reference track')}</h2><label className="btn cursor-pointer w-fit">{p.reference ? t('Replace reference') : t('Choose reference')}<input type="file" accept="audio/*" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void load(f); }} /></label>{p.reference && <><div className="flex gap-2" role="group" aria-label={t('Compare')}><button type="button" aria-pressed={!ab} className={`btn flex-1 ${!ab ? 'on' : ''}`} onClick={() => { setAb(false); engine.setReference(false); }}>{t('Your master')}</button><button type="button" aria-pressed={ab} className={`btn flex-1 ${ab ? 'on' : ''}`} onClick={() => { setAb(true); engine.setReference(true); if (!S().playing) toast('Press play to compare.'); }}>{t('Reference')}</button></div><p className="label">{t('Reference is played {x} dB so both have the same loudness. It is never exported.', { x: `${p.reference.gainDb > 0 ? '+' : ''}${p.reference.gainDb.toFixed(1)}` })}</p></>}</section>
        <section className="panel p-3 space-y-2"><h2>{t('Compare sections')}</h2>{sections.length < 2 ? <p className="text-dim">{t('Give at least two markers a length in the Studio to compare, for example, verse and chorus.')}</p> : <><button type="button" className="btn" onClick={async () => { const o = []; for (const m of sections.slice(0, 5)) { const a = await measureMix(false, [m.t, m.t + m.length!]).catch((e) => (report(e), null)); if (!a) return; o.push({ name: m.name, a }); } setSecs(o); }}>{t('Measure sections')}</button>{secs.length > 0 && <ReportTable cols={secs} />}</>}</section>
      </div></div></div>;
}

import { useEffect, useState } from 'react';
import { gainToDb } from '../dsp/util.ts';
import type { Region } from '../dsp/restore.ts';
import { engine } from '../engine/client.ts';
import { presetsFor } from '../content/presets.ts';
import { clock, date, fixed, t } from '../i18n/index.ts';
import { clearRange, findClip, isMidiTrack, mapClip, mapTrack, newAudioClip, newFx, splitClip } from '../model/project.ts';
import type { AudioClip, Track } from '../model/types.ts';
import { getPcm } from '../storage/media.ts';
import { db, type RecSession } from '../storage/db.ts';
import { job, declickClip, spectralCut } from '../state/processing.ts';
import { useSettings } from '../state/settings.ts';
import { createProject, edit, openProject, report, S, toast, useStudio } from '../state/studio.ts';
import { record, recover, recoverable } from '../state/transport.ts';
import { ABButtons, PitchEditor, Spectrogram } from '../ui/editors.tsx';
import { applyPreset, FxChain, setChain } from '../ui/fx.tsx';
import { Empty, Head, Icon, IconBtn, Meter, Note, NumField, Slider, Switch, useFrame } from '../ui/kit.tsx';
import { addTrackOf } from '../ui/timeline.tsx';

/** Input device, processing flags, gain and a live level read from the engine's real input. */
export function InputPanel() {
  const { input, recordOffsetMs, set } = useSettings(), [devs, setDevs] = useState<MediaDeviceInfo[]>([]), [on, setOn] = useState(!!engine.inputStream), [err, setErr] = useState(''), [pk, setPk] = useState(-Infinity);
  const list = () => void navigator.mediaDevices?.enumerateDevices().then((d) => setDevs(d.filter((x) => x.kind === 'audioinput'))).catch(() => {});
  useEffect(() => { list(); const m = navigator.mediaDevices; m?.addEventListener?.('devicechange', list); const off = engine.on((e) => { if (e.type === 'inputLost') { setOn(false); setErr(t('The microphone was disconnected.')); } }); return () => { m?.removeEventListener?.('devicechange', list); off(); }; }, []);
  const open = async (o = useSettings.getState().input) => { setErr(''); try { await engine.openInput(o); setOn(true); list(); } catch (e) { setOn(false); setErr(e instanceof DOMException && e.name === 'NotAllowedError' ? t('Microphone permission was denied. Allow it in the browser’s site settings and try again.') : e instanceof Error ? e.message : String(e)); } };
  const upd = (x: Partial<typeof input>) => { const o = { ...input, ...x }; set({ input: o }); if (on) { if (Object.keys(x).join() === 'gainDb') engine.setInputGain(o.gainDb); else void open(o); } };
  let hold = 0;
  useFrame(() => { const v = gainToDb(engine.live.input), n = performance.now(); if (n - hold > 150) { hold = n; setPk((q) => (Math.abs(q - v) > 0.4 ? v : q)); } });
  return <section className="panel p-4 space-y-3" aria-label={t('Input')}>
    <div className="flex items-center justify-between"><h2>{t('Input')}</h2><button type="button" className={`btn ${on ? '' : 'btn-pri'}`} onClick={() => { if (on) { engine.closeInput(); setOn(false); } else void open(); }}>{on ? t('Turn microphone off') : t('Turn microphone on')}</button></div>
    {err && <Note warn>{err}</Note>}
    <div className="flex items-center gap-3" dir="ltr"><div className="flex-1"><Meter horizontal h={12} w={14} read={() => [engine.live.input, engine.live.input, 0]} /></div><span className="mono w-16 text-end">{on && pk > -90 ? `${pk.toFixed(0)} dB` : '–'}</span></div>
    {on && <p className="label">{pk > -1 ? t('Too loud: lower the gain') : pk > -18 ? t('Good level') : pk > -45 ? t('A little quiet: aim for peaks between −12 and −6 dB') : t('Waiting for sound')}</p>}
    <label className="label flex flex-col gap-1">{t('Input device')}<select className="field" value={input.deviceId ?? ''} onChange={(e) => upd({ deviceId: e.target.value || undefined })}><option value="">{t('System default')}</option>{devs.filter((d) => d.deviceId && d.deviceId !== 'default').map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || t('Input {n}', { n: i + 1 })}</option>)}</select></label>
    <Slider label={t('Input gain')} min={-24} max={24} unit=" dB" value={input.gainDb} onChange={(v) => upd({ gainDb: v })} />
    <div className="grid sm:grid-cols-2 gap-2">{([['stereo', 'Record in stereo'], ['echoCancellation', 'Echo cancellation'], ['noiseSuppression', 'Browser noise suppression'], ['autoGain', 'Automatic gain']] as const).map(([k, n]) => <label key={k} className="flex items-center gap-2"><Switch on={input[k]} label={t(n)} onChange={(v) => upd({ [k]: v })} />{t(n)}</label>)}</div>
    <p className="label">{t('Leave the last three off for music: they are built for calls and change the sound.')}</p>
    <label className="label flex items-center gap-2">{t('Recording offset (ms)')}<NumField label={t('Recording offset (ms)')} value={recordOffsetMs} min={-500} max={500} d={1} onChange={(v) => set({ recordOffsetMs: v })} /></label>
    <p className="label">{t('Takes are moved earlier by the latency the browser reports{x}. If they still sound late, raise the offset.', { x: on ? ` (${Math.round(engine.roundTripLatency() * 1000)} ms)` : '' })}</p>
  </section>;
}
export function RecordCard({ types }: { types: Track['type'][] }) {
  const p = useStudio((s) => s.project)!, rec = useStudio((s) => s.recording), id = useStudio((s) => s.track), able = p.tracks.filter((x) => x.type !== 'bus' && !isMidiTrack(x)), x = able.find((q) => q.id === id) ?? able.find((q) => types.includes(q.type));
  return <section className="panel p-4 flex flex-wrap items-end gap-3"><label className="label flex flex-col gap-1 flex-1 min-w-40">{t('Record to')}<select className="field" value={x?.id ?? ''} onChange={(e) => S().set({ track: e.target.value })}>{!x && <option value="">{t('No track')}</option>}{able.map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}</select></label>
    <button type="button" className="btn" onClick={() => addTrackOf(types[0])}><Icon n="plus" size={14} />{t('New track')}</button>
    <button type="button" className={`btn ${rec ? 'on-rec' : ''}`} disabled={!x} onClick={() => { if (x) S().set({ track: x.id }); void record(); }}><Icon n={rec ? 'stop' : 'rec'} />{rec ? t('Stop recording') : t('Record')}</button>
    <label className="flex items-center gap-2 label"><Switch on={p.loop.on} label={t('Loop recording')} onChange={(v) => edit((q) => ({ ...q, loop: { ...q.loop, on: v && q.loop.end > q.loop.start } }))} />{t('Loop recording: each pass becomes a take')}</label></section>;
}
export function Takes({ x }: { x: Track }) {
  const [playing, setPlaying] = useState('');
  useEffect(() => () => engine.stopPreview(), []);
  const play = async (id: string, m: string) => { if (playing === id) { engine.stopPreview(); return setPlaying(''); } try { await engine.playPreview(await getPcm(m), () => setPlaying((q) => (q === id ? '' : q))); setPlaying(id); } catch (e) { report(e); } };
  if (!x.takes.length) return <p className="label p-3">{t('No takes on this track yet.')}</p>;
  return <ul className="divide-y divide-line">{x.takes.map((k) => <li key={k.id} className="flex items-center gap-2 p-2" data-take><IconBtn n={playing === k.id ? 'stop' : 'play'} sm label={t('Play {name}', { name: k.name })} onClick={() => void play(k.id, k.mediaId)} /><input className="bg-transparent font-medium flex-1 min-w-0 rounded px-1 focus:bg-well" aria-label={t('Take name')} value={k.name} onChange={(e) => edit((p) => mapTrack(p, x.id, (q) => ({ ...q, takes: q.takes.map((y) => (y.id === k.id ? { ...y, name: e.target.value } : y)) })), `tk${k.id}`)} /><span className="mono text-dim" dir="ltr">{clock(k.duration, 1)}</span><span className="label max-sm:hidden">{date(k.createdAt)}</span>
    <button type="button" className="btn btn-sm" onClick={() => edit((p) => { const m = p.media[k.mediaId]; return mapTrack(clearRange(p, x.id, k.start, k.start + k.duration), x.id, (q) => ({ ...q, clips: [...q.clips, newAudioClip(m, k.start, { name: k.name })] })); })}>{t('Use this take')}</button></li>)}</ul>;
}
function Recovery() {
  const [l, setL] = useState<(RecSession & { seconds: number })[]>([]), load = () => void recoverable().then(setL).catch(() => {});
  useEffect(load, []);
  if (!l.length) return null;
  const go = async (r: RecSession) => { try { if (S().project?.id !== r.projectId) { const p = await db.project(r.projectId); if (p) await openProject(p, 'recordings'); else { await createProject({ name: t('Recovered recording') }, 'recordings'); r = { ...r, projectId: S().project!.id }; } } await recover(r); load(); } catch (e) { report(e); } };
  return <section className="panel p-4 !border-brass" aria-label={t('Recoverable recordings')}><h2>{t('Recoverable recordings')}</h2><p className="text-dim">{t('These recordings were interrupted before they were added to a project.')}</p><ul>{l.map((r) => <li key={r.id} className="flex items-center gap-3 py-2"><span className="flex-1">{date(r.startedAt)} · {clock(r.seconds, 1)}</span><button type="button" className="btn btn-pri" onClick={() => void go(r)}>{t('Recover')}</button><button type="button" className="btn btn-danger" onClick={() => { if (confirm(t('Discard this recording permanently?'))) void db.clearRec(r.id).then(load); }}>{t('Discard')}</button></li>)}</ul></section>;
}
export function Recordings() {
  const p = useStudio((s) => s.project), withTakes = p?.tracks.filter((x) => x.takes.length) ?? [];
  return <div className="page"><Head title={t('Recordings')} sub={t('Audio is written to this device while you record, so a crash or closed tab does not lose the take.')} />
    <div className="space-y-4"><Recovery /><div className="grid gap-4 lg:grid-cols-2 items-start"><InputPanel /><div className="space-y-4">{p ? <><RecordCard types={['audio', 'vocal', 'guitar']} />{withTakes.map((x) => <section key={x.id} className="panel"><h2 className="px-3 pt-3" dir="auto">{x.name}</h2><Takes x={x} /></section>)}{!withTakes.length && <Empty>{t('Takes appear here after you record.')}</Empty>}</> : <Empty action={<button type="button" className="btn btn-pri" onClick={() => void createProject({ name: t('New recording') }, 'recordings').then(() => addTrackOf('audio')).catch(report)}>{t('Create a recording project')}</button>}>{t('Open or create a project to record into it.')}</Empty>}</div></div></div></div>;
}

/* ---------- Vocal studio ---------- */
interface Sug { id: string; title: string; reason: string; act: string; run: () => Promise<unknown> | void }
async function inspect(c: AudioClip, trackId: string): Promise<Sug[]> {
  const pcm = await getPcm(c.mediaId), a = Math.round(c.offset * pcm.sampleRate), b = Math.round((c.offset + c.duration) * pcm.sampleRate), cut = { sampleRate: pcm.sampleRate, channels: pcm.channels.map((x) => x.slice(a, b)) };
  const d = await job('Listening for problems', 'detect', { pcm: cut, silenceDb: -50 }), an = d && (await job('Measuring', 'analyze', { pcm: cut }));
  if (!d || !an) return [];
  const at = (r: Region) => ({ start: r.start + c.start, end: r.end + c.start }), out: Sug[] = [], stamp = (r: Region[]) => r.slice(0, 4).map((x) => clock(x.start + c.start, 1)).join(', ') + (r.length > 4 ? '…' : '');
  const fx = (type: string, q: Record<string, number>) => () => setChain(trackId, (ch) => [...ch, newFx(type, q)]);
  if (d.clippedSamples > 0) out.push({ id: 'clip', title: t('Clipping in the recording'), reason: t('{n} flattened samples at {at}. Repair can soften clicks but cannot restore the lost peaks; recording again at a lower gain is better.', { n: d.clippedSamples, at: stamp(d.clipping) }), act: t('Repair clicks'), run: () => declickClip(c.id, 0.6) });
  const quiet = d.silence.filter((r) => r.end - r.start > 0.6);
  if (quiet.length) out.push({ id: 'sil', title: t('{n} silent gaps', { n: quiet.length }), reason: t('Removing them takes away room noise between phrases. Audio is hidden, not deleted.'), act: t('Remove gaps'), run: () => edit((p) => quiet.map(at).reduceRight((q, r) => clearRange(q, trackId, r.start + 0.12, r.end - 0.12), p)) });
  if (d.breaths.length && !c.loopLength) out.push({ id: 'br', title: t('{n} loud breaths', { n: d.breaths.length }), reason: t('Found at {at}. Lowering them by 9 dB usually sounds more natural than removing them.', { at: stamp(d.breaths) }), act: t('Lower breaths'), run: () => edit((p) => d.breaths.map(at).reduceRight((q, r) => { const ids = () => q.tracks.find((x) => x.id === trackId)!.clips.filter((k) => k.start < r.end - 0.005 && k.start + k.duration > r.start + 0.005).map((k) => k.id); for (const e of [r.start, r.end]) for (const id of ids()) q = splitClip(q, id, e); for (const id of ids()) { const f = findClip(q, id)!.clip; if (f.start >= r.start - 0.002) q = mapClip(q, id, (k) => ({ ...k, gain: k.gain - 9 })); } return q; }, p)) });
  d.plosives.slice(0, 6).forEach((r, i) => out.push({ id: `pl${i}`, title: t('Plosive at {at}', { at: clock(r.start + c.start, 1) }), reason: t('A burst of low frequency, as from a “p” or “b”. This lowers only 20–150 Hz during the burst.'), act: t('Soften'), run: () => spectralCut(c.id, { t0: c.offset + r.start, t1: c.offset + r.end, f0: 20, f1: 150, gainDb: -14 }) }));
  const B = Object.fromEntries(an.bands.map((x) => [x.name, x.db]));
  if (B['Low mid'] - B.Mid > 3) out.push({ id: 'mud', title: t('Heavy low mids'), reason: t('250–500 Hz is {x} dB above the midrange, which can sound boxy.', { x: fixed(B['Low mid'] - B.Mid) }), act: t('Add EQ cut'), run: fx('eq', { hpOn: 1, hpF: 90, b1F: 340, b1G: -3, b1Q: 1.1 }) });
  if (B.High - B['High mid'] > -2) out.push({ id: 'sib', title: t('Strong sibilance'), reason: t('6–12 kHz is nearly as strong as the presence range.'), act: t('Add de-esser'), run: fx('deesser', {}) });
  if (an.crestDb > 18) out.push({ id: 'dyn', title: t('Very uneven level'), reason: t('Peaks are {x} dB above the average level.', { x: fixed(an.crestDb) }), act: t('Add compression'), run: fx('compressor', { threshold: -24, ratio: 3, attack: 8, release: 120, makeup: 4 }) });
  if (an.integratedLufs < -28) out.push({ id: 'low', title: t('Quiet recording'), reason: t('Measured {x} LUFS. Raising the clip also raises its noise.', { x: fixed(an.integratedLufs) }), act: t('Raise level'), run: () => edit((p) => mapClip(p, c.id, (k) => ({ ...k, gain: k.gain + Math.min(24, -1 - an.truePeakDb, -20 - an.integratedLufs) }))) });
  return out;
}
export const audioClips = (x?: Track) => (x?.clips.filter((c) => c.kind === 'audio') ?? []) as AudioClip[];
export function ClipSelect({ x, value, onChange }: { x: Track; value?: string; onChange: (id: string) => void }) {
  return <label className="label flex items-center gap-2">{t('Clip')}<select className="field max-w-56" value={value ?? ''} onChange={(e) => onChange(e.target.value)}>{audioClips(x).map((c) => <option key={c.id} value={c.id}>{c.name} – {clock(c.start)}</option>)}</select></label>;
}
export function Vocal() {
  const p = useStudio((s) => s.project)!, id = useStudio((s) => s.track), able = p.tracks.filter((q) => q.type === 'vocal' || q.type === 'audio'), x = able.find((q) => q.id === id) ?? able.find((q) => q.type === 'vocal') ?? able[0];
  const [cid, setCid] = useState<string>(), [tab, setTab] = useState<'record' | 'tone' | 'pitch' | 'clean'>('record'), [sug, setSug] = useState<Sug[] | null>(null);
  const clips = audioClips(x), c = clips.find((q) => q.id === cid) ?? clips[0];
  useEffect(() => setSug(null), [c?.id]);
  if (!x) return <div className="page"><Head title={t('Vocal Studio')} /><Empty action={<button type="button" className="btn btn-pri" onClick={() => addTrackOf('vocal')}>{t('Add a vocal track')}</button>}>{t('Add a vocal track to start.')}</Empty></div>;
  return <div className="page"><Head title={t('Vocal Studio')}><label className="label flex items-center gap-2">{t('Track')}<select className="field" value={x.id} onChange={(e) => S().set({ track: e.target.value })}>{able.map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}</select></label></Head>
    <div role="tablist" className="flex gap-1 mb-4 border-b border-line overflow-x-auto">{([['record', 'Record and takes'], ['tone', 'Tone and effects'], ['pitch', 'Pitch'], ['clean', 'Clean-up']] as const).map(([k, n]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={`px-4 py-2 whitespace-nowrap ${tab === k ? 'text-brass border-b-2 border-brass' : 'text-dim'}`} onClick={() => setTab(k)}>{t(n)}</button>)}</div>
    {tab === 'record' && <div className="grid gap-4 lg:grid-cols-2 items-start"><InputPanel /><div className="space-y-4"><RecordCard types={['vocal']} /><section className="panel"><h2 className="p-3 pb-0">{t('Takes')}</h2><Takes x={x} />{x.takes.length > 1 && <p className="label px-3 pb-3">{t('To combine the best phrases, open the take lanes in the Studio and click a take over a selected range.')} <button type="button" className="text-brass underline" onClick={() => S().set({ view: 'studio', track: x.id, takesOpen: { ...S().takesOpen, [x.id]: true } })}>{t('Open take lanes')}</button></p>}</section></div></div>}
    {tab === 'tone' && <div className="grid gap-5 lg:grid-cols-[300px_1fr] items-start"><section><h2 className="mb-2">{t('Vocal presets')}</h2><ul className="space-y-1.5">{presetsFor('vocal').map((q) => <li key={q.id}><button type="button" className="panel w-full text-start p-2.5 hover:border-brass" onClick={() => applyPreset(x.id, q)}><strong className="block">{t(q.name)}</strong><span className="label">{t(q.note)}</span></button></li>)}</ul></section><section><h2 className="mb-2">{t('Effect chain')}</h2><FxChain key={x.id} owner={x.id} group="vocal" wide /></section></div>}
    {(tab === 'pitch' || tab === 'clean') && !c && <Empty>{t('Record or import audio on this track first.')}</Empty>}
    {tab === 'pitch' && c && <div className="space-y-4"><ClipSelect x={x} value={c.id} onChange={setCid} /><section className="panel p-3"><PitchEditor key={c.id} c={c} h={340} /></section><Note>{t('Works on a single voice. Chords, heavy noise or strong room echo make pitch detection unreliable. Large shifts sound artificial.')}</Note></div>}
    {tab === 'clean' && c && <div className="space-y-4"><div className="flex gap-3 flex-wrap items-center"><ClipSelect x={x} value={c.id} onChange={setCid} /><button type="button" className="btn btn-pri" onClick={() => void inspect(c, x.id).then(setSug).catch(report)}>{t('Check this clip')}</button><ABButtons c={c} /></div>
      {sug && (sug.length ? <ul className="space-y-2">{sug.map((s) => <li key={s.id} className="panel p-3 flex gap-3 items-center flex-wrap" data-suggestion={s.id}><div className="flex-1 min-w-60"><strong>{s.title}</strong><p className="text-dim">{s.reason}</p></div><button type="button" className="btn" onClick={async () => { try { await s.run(); setSug((l) => l!.filter((q) => q.id !== s.id)); toast('Applied. Undo restores the previous state.', 'ok'); } catch (e) { report(e); } }}>{s.act}</button><button type="button" className="btn btn-ghost" onClick={() => setSug(sug.filter((q) => q.id !== s.id))}>{t('Ignore')}</button></li>)}</ul> : <Note>{t('Nothing left to suggest for this clip.')}</Note>)}
      <section className="panel p-3 space-y-2"><h2>{t('Spectral editor')}</h2><Spectrogram key={c.id} c={c} /></section>
      <section><h2 className="mb-2">{t('Clean-up presets')}</h2><div className="flex gap-2 flex-wrap">{presetsFor('cleanup').map((q) => <button key={q.id} type="button" className="btn" title={t(q.note)} onClick={() => applyPreset(x.id, q)}>{t(q.name)}</button>)}</div></section></div>}
  </div>;
}

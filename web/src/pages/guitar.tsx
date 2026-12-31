import { useEffect, useMemo, useRef, useState } from 'react';
import { CHORD_TYPES, chordName, pluck, TUNINGS, voicings, type Shape } from '../content/guitar.ts';
import { presetsFor } from '../content/presets.ts';
import { NOTE_NAMES, noteName, SCALES, tunerRead, type TunerReading } from '../dsp/pitch.ts';
import { engine } from '../engine/client.ts';
import { clock, fixed, num, t } from '../i18n/index.ts';
import { barSec, mapTrack, setTempo } from '../model/project.ts';
import type { AudioClip } from '../model/types.ts';
import { getPcm } from '../storage/media.ts';
import { importFiles } from '../state/actions.ts';
import { job, revertClip, stretchClip } from '../state/processing.ts';
import { useSettings } from '../state/settings.ts';
import { createProject, edit, report, S, toast, useStudio } from '../state/studio.ts';
import { applyPreset, FxChain } from '../ui/fx.tsx';
import { Empty, Head, Icon, Note, NumField, Slider, Switch, useFrame } from '../ui/kit.tsx';
import { addTrackOf } from '../ui/timeline.tsx';
import { TempoSig } from '../ui/studio.tsx';
import { InputPanel, RecordCard, Takes } from './record.tsx';

const tone = (m: number[], strum?: number) => void engine.playPreview({ sampleRate: 48000, channels: [pluck(m, 48000, useSettings.getState().a4, strum)] }).catch(report);
function Tuner() {
  const { a4, set } = useSettings(), [tun, setTun] = useState('Standard'), [on, setOn] = useState(!!engine.inputStream), [r, setR] = useState<TunerReading | null>(null), last = useRef(0), sm = useRef<{ m: number; c: number }>({ m: 0, c: 0 }), quiet = useRef(0), strings = TUNINGS[tun];
  const start = async () => { try { await engine.openInput(useSettings.getState().input); setOn(true); } catch (e) { report(e instanceof DOMException && e.name === 'NotAllowedError' ? new Error('Microphone permission was denied. Allow it in the browser’s site settings and try again.') : e); } };
  const buf = useRef(new Float32Array(16384));
  useFrame(() => {
    const n = performance.now();
    if (!on || !engine.inputAnalyser || n - last.current < 70) return;
    last.current = n;
    engine.inputAnalyser.getFloatTimeDomainData(buf.current as Float32Array<ArrayBuffer>);
    const x = tunerRead(buf.current, engine.sampleRate, a4, Math.min(...strings) < 35 ? 25 : 55);
    if (!x) { if (++quiet.current > 12) setR(null); return; }
    quiet.current = 0;
    sm.current = sm.current.m === x.midi ? { m: x.midi, c: sm.current.c * 0.6 + x.cents * 0.4 } : { m: x.midi, c: x.cents };
    setR({ ...x, cents: sm.current.c });
  });
  const near = r && strings.reduce((a, b) => (Math.abs(b - r.midi) < Math.abs(a - r.midi) ? b : a)), ok = r && Math.abs(r.cents) < 3;
  return <section className="panel p-5 text-center" aria-label={t('Tuner')}>
    <div className="flex gap-3 justify-center flex-wrap mb-4"><label className="label flex items-center gap-2">{t('Tuning')}<select className="field" value={tun} onChange={(e) => setTun(e.target.value)}>{Object.keys(TUNINGS).map((k) => <option key={k} value={k}>{t(k)}</option>)}</select></label><label className="label flex items-center gap-2">{t('Reference A (Hz)')}<NumField label={t('Reference A (Hz)')} value={a4} min={400} max={480} d={1} onChange={(v) => set({ a4: v })} /></label></div>
    {!on ? <button type="button" className="btn btn-pri my-8" onClick={() => void start()}><Icon n="mic" />{t('Turn on the tuner')}</button> : <div dir="ltr" data-testid="tuner">
      <div className={`text-6xl font-semibold tabular-nums h-20 ${ok ? 'text-ok' : ''}`}>{r?.name ?? '–'}</div>
      <svg viewBox="-55 0 110 26" className="w-full max-w-lg mx-auto" aria-hidden>{Array.from({ length: 21 }, (_, i) => i * 5 - 50).map((c) => <line key={c} x1={c} x2={c} y1={c % 25 ? 8 : 4} y2={14} stroke={Math.abs(c) < 4 ? '#6cc18a' : '#59646e'} strokeWidth={0.6} />)}{r && <path d={`M${Math.max(-50, Math.min(50, r.cents))} 15l-2.4 6h4.8z`} fill={ok ? '#6cc18a' : '#e0ac4c'} />}</svg>
      <p className="mono h-5" aria-live="off">{r ? `${r.hz.toFixed(2)} Hz   ${r.cents > 0 ? '+' : ''}${r.cents.toFixed(1)} cents` : ''}</p><p className="h-5 text-dim" dir="auto">{r ? (ok ? t('In tune') : r.cents < 0 ? t('Flat: tighten') : t('Sharp: loosen')) : t('Pluck one string')}</p></div>}
    <div className="flex gap-2 justify-center mt-4 flex-wrap" dir="ltr">{strings.map((m, i) => <button key={i} type="button" title={t('Play reference tone')} className={`btn !w-14 ${near === m && r && Math.abs(r.midi - m) < 1 ? 'on' : ''}`} onClick={() => tone([m])}>{noteName(m)}</button>)}</div>
  </section>;
}
function Diagram({ s, tuning, name }: { s: Shape; tuning: number[]; name: string }) {
  const fr = s.filter((f): f is number => !!f), lo = fr.length && Math.max(...fr) > 4 ? Math.min(...fr) : 1, n = s.length, W = 14 * (n - 1);
  return <button type="button" className="panel p-3 hover:border-brass" onClick={() => tone(s.flatMap((f, i) => (f === null ? [] : [tuning[i] + f])))} aria-label={t('Play {name}: {frets}', { name, frets: s.map((f) => f ?? 'x').join(' ') })}><svg width={W + 40} height={112} viewBox={`-22 -18 ${W + 40} 112`} aria-hidden>
    {[0, 1, 2, 3, 4].map((f) => <line key={f} x1={0} x2={W} y1={f * 20} y2={f * 20} stroke="#7d8892" strokeWidth={f === 0 && lo === 1 ? 3.5 : 1} />)}{s.map((_, i) => <line key={i} x1={i * 14} x2={i * 14} y1={0} y2={80} stroke="#7d8892" />)}{lo > 1 && <text x={-20} y={14} fill="#a3adb6" fontSize={10}>{lo}fr</text>}
    {s.map((f, i) => (f ? <circle key={i} cx={i * 14} cy={(f - lo) * 20 + 10} r={5.5} fill="#e0ac4c" /> : <text key={i} x={i * 14} y={-6} fontSize={10} fill="#a3adb6" textAnchor="middle">{f === null ? '×' : '○'}</text>))}</svg></button>;
}
function Reference() {
  const [tun, setTun] = useState('Standard'), [root, setRoot] = useState(9), [type, setType] = useState('Minor'), [scale, setScale] = useState('Minor'), tuning = TUNINGS[tun], v = useMemo(() => voicings(tuning, root, type), [tuning, root, type]);
  const pcs = SCALES[scale] ?? SCALES.Minor, F = 15;
  return <div className="space-y-5"><div className="flex gap-3 flex-wrap"><label className="label flex items-center gap-2">{t('Tuning')}<select className="field" value={tun} onChange={(e) => setTun(e.target.value)}>{Object.keys(TUNINGS).map((k) => <option key={k} value={k}>{t(k)}</option>)}</select></label><label className="label flex items-center gap-2">{t('Root')}<select className="field" value={root} onChange={(e) => setRoot(+e.target.value)}>{NOTE_NAMES.map((n, i) => <option key={n} value={i}>{n}</option>)}</select></label></div>
    <section><div className="flex items-center gap-3 mb-2"><h2>{t('Chord')} <span dir="ltr">{chordName(root, type)}</span></h2><select className="field" aria-label={t('Chord type')} value={type} onChange={(e) => setType(e.target.value)}>{Object.keys(CHORD_TYPES).map((k) => <option key={k} value={k}>{t(k)}</option>)}</select><span className="label">{CHORD_TYPES[type].map((i) => NOTE_NAMES[(root + i) % 12]).join(' ')}</span></div><div className="flex gap-3 flex-wrap" dir="ltr">{v.map((s) => <Diagram key={s.join()} s={s} tuning={tuning} name={chordName(root, type)} />)}{!v.length && <p className="label" dir="auto">{t('No comfortable shape found in this tuning.')}</p>}</div></section>
    <section><div className="flex items-center gap-3 mb-2"><h2>{t('Scale')}</h2><select className="field" aria-label={t('Scale')} value={scale} onChange={(e) => setScale(e.target.value)}>{Object.keys(SCALES).map((k) => <option key={k} value={k}>{t(k)}</option>)}</select><button type="button" className="btn" onClick={() => tone([...pcs, 12].map((i) => 48 + root + i), 0.28)}>{t('Play scale')}</button></div>
      <div className="overflow-x-auto" dir="ltr"><svg width={F * 58 + 50} height={tuning.length * 26 + 28} role="img" aria-label={t('Fretboard with the notes of {name}', { name: `${NOTE_NAMES[root]} ${t(scale)}` })}>{Array.from({ length: F + 1 }, (_, f) => <g key={f}><line x1={40 + f * 58} x2={40 + f * 58} y1={13} y2={(tuning.length - 1) * 26 + 13} stroke="#59646e" strokeWidth={f ? 1 : 4} />{[3, 5, 7, 9, 12, 15].includes(f) && <text x={40 + f * 58 - 29} y={tuning.length * 26 + 18} fill="#7d8892" fontSize={11} textAnchor="middle">{f}</text>}</g>)}
        {[...tuning].reverse().map((o, r) => <g key={r}><line x1={40} x2={40 + F * 58} y1={13 + r * 26} y2={13 + r * 26} stroke="#59646e" />{Array.from({ length: F + 1 }, (_, f) => { const d = (((o + f - root) % 12) + 12) % 12; return pcs.includes(d) && <g key={f}><circle cx={f ? 40 + f * 58 - 29 : 16} cy={13 + r * 26} r={11} fill={d === 0 ? '#e0ac4c' : '#35414b'} /><text x={f ? 40 + f * 58 - 29 : 16} y={17 + r * 26} fontSize={10.5} textAnchor="middle" fill={d === 0 ? '#1d1605' : '#e6e9ec'}>{NOTE_NAMES[(o + f) % 12]}</text></g>; })}</g>)}</svg></div></section></div>;
}
function Practice() {
  const p = useStudio((s) => s.project)!, [tr, setTr] = useState({ on: false, by: 4, every: 2, max: 160 }), st = useRef({ pos: 0, n: 0 });
  // Speed trainer: raises the tempo each time the loop has come round `every` times.
  useFrame(() => { if (!tr.on || !S().playing || !S().project?.loop.on) return; const x = engine.live.pos; if (x < st.current.pos - 0.2 && ++st.current.n >= tr.every) { st.current.n = 0; edit((q) => (q.tempo >= tr.max ? q : setTempo(q, Math.min(tr.max, q.tempo + tr.by))), 'g:trainer'); } st.current.pos = engine.live.pos; });
  const loopBars = (n: number) => edit((q) => { const b = barSec(q), a = Math.floor(engine.position / b + 1e-6) * b; return { ...q, loop: { on: true, start: a, end: a + b * n } }; });
  return <div className="grid gap-4 md:grid-cols-2 items-start"><section className="panel p-4 space-y-3"><h2>{t('Metronome and loop')}</h2><div className="flex items-center gap-3 flex-wrap"><TempoSig /><label className="flex items-center gap-2"><Switch on={p.metronome.on} label={t('Metronome')} onChange={(v) => edit((q) => ({ ...q, metronome: { ...q.metronome, on: v } }))} />{t('Metronome')}</label></div><div className="flex gap-2 flex-wrap items-center"><span className="label">{t('Loop from the playhead')}</span>{[1, 2, 4, 8].map((n) => <button key={n} type="button" className="btn btn-sm" onClick={() => loopBars(n)}>{t('{n} bars', { n })}</button>)}</div><p className="label">{p.loop.on ? t('Looping {a} – {b}', { a: clock(p.loop.start, 1), b: clock(p.loop.end, 1) }) : t('Loop is off')}</p></section>
    <section className="panel p-4 space-y-3"><div className="flex justify-between"><h2>{t('Speed trainer')}</h2><Switch on={tr.on} label={t('Speed trainer')} onChange={(v) => { st.current = { pos: 0, n: 0 }; setTr({ ...tr, on: v }); }} /></div><Slider label={t('Raise tempo by')} min={1} max={20} unit=" BPM" value={tr.by} onChange={(v) => setTr({ ...tr, by: v })} /><Slider label={t('Every (loops)')} min={1} max={8} value={tr.every} onChange={(v) => setTr({ ...tr, every: v })} /><Slider label={t('Stop at')} min={60} max={260} unit=" BPM" value={tr.max} onChange={(v) => setTr({ ...tr, max: v })} /><p className="label">{t('Changes the project tempo while a loop plays. Recorded audio keeps its own speed.')}</p></section></div>;
}
function Cover() {
  const p = useStudio((s) => s.project)!, ref = p.tracks.find((x) => x.reference), clip = ref?.clips.find((c) => c.kind === 'audio') as AudioClip | undefined, [est, setEst] = useState<{ tempo: { value: number; confidence: number; alternatives: { value: number }[] } | null; key: { value: string; confidence: number } | null } | null>(null);
  const speed = clip?.derived?.stretch ? 1 / clip.derived.stretch : 1;
  const slow = async (r: number) => {
    if (!clip) return;
    if (speed !== 1) { revertClip(clip.id); edit((q) => setTempo(q, q.tempo / speed)); }
    if (r !== 1 && (await stretchClip(clip.id, 1 / r))) edit((q) => setTempo(q, q.tempo * r));
  };
  const steps: [string, boolean, React.ReactNode][] = [
    ['Import the song you want to cover', !!clip, <><label className="btn cursor-pointer w-fit"><Icon n="folder" />{clip ? t('Replace reference') : t('Import reference')}<input type="file" accept="audio/*" className="sr-only" data-testid="reference" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { if (ref) edit((q) => mapTrack(q, ref.id, (x) => ({ ...x, clips: [] }))); void importFiles([f], 0, ref?.id, { name: t('Reference'), reference: true, color: '#8a94a0', volume: -6 }, 'reference'); } }} /></label><p className="label">{t('The reference stays on its own marked track. Publishing a cover usually needs a licence for the song, and the original recording must not be in your release.')}</p></>],
    ['Find the tempo and key', !!est, <><button type="button" className="btn" disabled={!clip} onClick={async () => { try { setEst(await job('Listening for tempo and key', 'tempoKey', { pcm: await getPcm(clip!.mediaId) })); } catch (e) { report(e); } }}>{t('Analyse reference')}</button>{est && <div className="flex gap-2 flex-wrap items-center">{est.tempo ? [est.tempo.value, ...est.tempo.alternatives.map((a) => a.value)].filter((v, i, l) => l.findIndex((q) => Math.abs(q - v) < 1) === i).slice(0, 3).map((v) => <button key={v} type="button" className={`btn btn-sm ${Math.abs(p.tempo - v) < 0.05 ? 'on' : ''}`} onClick={() => edit((q) => setTempo(q, Math.round(v * 10) / 10))}>{fixed(v)} BPM</button>) : <span className="label">{t('No steady tempo found')}</span>}{est.key && <button type="button" className={`btn btn-sm ${p.key === est.key.value ? 'on' : ''}`} onClick={() => edit((q) => ({ ...q, key: est.key!.value }))}>{est.key.value}</button>}<span className="label">{t('Confidence: tempo {a}%, key {b}%. Estimates can be half or double speed; trust your ears.', { a: Math.round((est.tempo?.confidence ?? 0) * 100), b: Math.round((est.key?.confidence ?? 0) * 100) })}</span></div>}</>],
    ['Learn it slowly', speed !== 1, <><div className="flex gap-2">{[1, 0.85, 0.7, 0.5].map((r) => <button key={r} type="button" disabled={!clip} className={`btn btn-sm ${Math.abs(speed - r) < 0.02 ? 'on' : ''}`} onClick={() => void slow(r)}>{num(r * 100)}%</button>)}</div><p className="label">{t('Changes the reference and the project tempo together, at the same pitch. Return to 100% before recording.')}</p></>],
    ['Tune and choose a tone', false, <p className="label">{t('Use the Tuner and Tones tabs above.')}</p>],
    ['Record your part', p.tracks.some((x) => x.type === 'guitar' && x.takes.length), <RecordCard types={['guitar']} />],
    ['Balance against the reference', false, <>{ref && <Slider label={t('Reference level')} min={-40} max={6} step={0.5} unit=" dB" value={ref.volume} onChange={(v) => edit((q) => mapTrack(q, ref.id, (x) => ({ ...x, volume: v })), 'refv')} />}{ref && <label className="flex items-center gap-2"><Switch on={!ref.mute} label={t('Hear reference')} onChange={(v) => edit((q) => mapTrack(q, ref.id, (x) => ({ ...x, mute: !v })))} />{t('Hear reference')}</label>}<p className="label">{t('Exports warn you when the reference is still audible.')}</p></>],
  ];
  return <ol className="space-y-3 max-w-3xl">{steps.map(([n, done, body], i) => <li key={n} className="panel p-4 flex gap-4"><span className={`w-7 h-7 rounded-full grid place-items-center shrink-0 font-semibold ${done ? 'bg-ok text-brass-ink' : 'bg-raise'}`}>{done ? <Icon n="check" /> : num(i + 1)}</span><div className="flex-1 min-w-0 space-y-2"><h2>{t(n)}</h2>{body}</div></li>)}</ol>;
}
export function Guitar() {
  const p = useStudio((s) => s.project), id = useStudio((s) => s.track), gs = p?.tracks.filter((q) => q.type === 'guitar' || q.type === 'audio') ?? [], x = gs.find((q) => q.id === id) ?? gs.find((q) => q.type === 'guitar');
  const [tab, setTab] = useState('tuner');
  useEffect(() => () => engine.stopPreview(), []);
  const need = <Empty action={<button type="button" className="btn btn-pri" onClick={() => void (p ? Promise.resolve() : createProject({ name: t('Guitar session') }, 'guitar')).then(() => addTrackOf('guitar')).catch(report)}>{p ? t('Add a guitar track') : t('Create a guitar project')}</button>}>{t('Tones, practice and recording work on a guitar track in a project.')}</Empty>;
  return <div className="page"><Head title={t('Guitar Studio')} />
    <div role="tablist" className="flex gap-1 mb-4 border-b border-line overflow-x-auto">{([['tuner', 'Tuner'], ['tones', 'Tones'], ['record', 'Record'], ['practice', 'Practice'], ['cover', 'Cover a song'], ['ref', 'Chords and scales']] as const).map(([k, n]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={`px-4 py-2 whitespace-nowrap ${tab === k ? 'text-brass border-b-2 border-brass' : 'text-dim'}`} onClick={() => setTab(k)}>{t(n)}</button>)}</div>
    {tab === 'tuner' && <Tuner />}{tab === 'ref' && <Reference />}
    {tab === 'tones' && (x ? <div className="space-y-4"><div className="flex items-center gap-3 flex-wrap"><label className="label flex items-center gap-2">{t('Track')}<select className="field" value={x.id} onChange={(e) => S().set({ track: e.target.value })}>{gs.map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}</select></label><label className="flex items-center gap-2"><Switch on={x.monitor} label={t('Play through this tone live')} onChange={(v) => { edit((q) => mapTrack(q, x.id, (y) => ({ ...y, monitor: v, armed: v || y.armed }))); if (v) { toast(t('Use headphones while monitoring to avoid feedback.')); void engine.ensure().then(() => engine.inputStream ? undefined : engine.openInput(useSettings.getState().input)).catch(report); } }} />{t('Play through this tone live')}</label></div>{x.monitor && <p className="label">{t('You will hear a short delay. It depends on your interface, driver and browser, and is never zero.')}</p>}<div className="flex gap-2 flex-wrap">{presetsFor('guitar').map((q) => <button key={q.id} type="button" className="btn" title={t(q.note)} onClick={() => applyPreset(x.id, q)}>{t(q.name)}</button>)}</div><FxChain key={x.id} owner={x.id} group="guitar" wide /><Note>{t('Amps and cabinets are original models. They do not reproduce a specific brand. Load your own impulse response in the Cabinet effect.')}</Note></div> : need)}
    {tab === 'record' && (x ? <div className="grid gap-4 lg:grid-cols-2 items-start"><InputPanel /><div className="space-y-4"><RecordCard types={['guitar']} /><section className="panel"><h2 className="p-3 pb-0">{t('Takes')}</h2><Takes x={x} /></section></div></div> : need)}
    {tab === 'practice' && (p ? <Practice /> : need)}{tab === 'cover' && (p ? <Cover /> : need)}
  </div>;
}

import { useEffect, useRef, useState } from 'react';
import { clamp } from '../dsp/util.ts';
import { engine } from '../engine/client.ts';
import { presetsFor } from '../content/presets.ts';
import { INSTRUMENT_PRESETS, INSTRUMENTS } from '../engine/instruments.ts';
import { barSec, isMidiTrack, mapTrack, newFx, setTempo, wouldCycle, addTrack, newTrack } from '../model/project.ts';
import { ACTION_NAMES, comboOf, showCombo, useSettings, type ActionId } from '../state/settings.ts';
import { edit, redo, S, saveNow, saveVersion, toast, undo, useStudio, type Tool } from '../state/studio.ts';
import { addMarker, deleteSelection, duplicateSelection, importFiles, loopSelection, newClipAt, seek, splitAtPlayhead, toggleGroup, zoomBy } from '../state/actions.ts';
import { record, stop, togglePlay } from '../state/transport.ts';
import { clock, t } from '../i18n/index.ts';
import { ClipPanel, ClipTools, InstrumentPanel, Keyboard } from './editors.tsx';
import { applyPreset, FxChain, FxPicker, setChain } from './fx.tsx';
import { Icon, IconBtn, Knob, Menu, NumField, Slider, Splitter, useFrame } from './kit.tsx';
import { Mixer, PAN, setTrack } from './mixer.tsx';
import { SoundList } from './sounds.tsx';
import { Timeline } from './timeline.tsx';

export function runAction(a: ActionId) {
  const s = S();
  if (!s.project) return;
  const x = s.project.tracks.find((q) => q.id === s.track);
  const f: Record<ActionId, () => void> = {
    play: () => void togglePlay(), record: () => void record(), stop, home: () => seek(0), loop: loopSelection, metronome: () => edit((p) => ({ ...p, metronome: { ...p.metronome, on: !p.metronome.on } })), undo, redo,
    save: () => void saveVersion(t('Manual save')).then(saveNow).then(() => toast(t('Version saved'), 'ok')), split: () => splitAtPlayhead(), duplicate: duplicateSelection, delete: deleteSelection, group: toggleGroup,
    toolSelect: () => s.set({ tool: 'select' }), toolSplit: () => s.set({ tool: 'split' }), toolAuto: () => s.set({ tool: 'auto' }), zoomIn: () => zoomBy(1.4), zoomOut: () => zoomBy(1 / 1.4),
    mute: () => x && setTrack(x.id, { mute: !x.mute }), solo: () => x && setTrack(x.id, { solo: !x.solo }), marker: () => addMarker(),
  };
  f[a]();
}
export function useShortcuts() {
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && (el as HTMLInputElement).type !== 'range' || document.querySelector('dialog[open]')) return;
      let c = comboOf(e);
      if (c === 'Backspace') c = 'Delete';
      // A focused button keeps its native Space/Enter behaviour except in the timeline.
      if (c === 'Space' && el.closest('button,[role=switch]')) return;
      const a = (Object.entries(useSettings.getState().keys) as [ActionId, string][]).find(([, k]) => k === c);
      if (a) { e.preventDefault(); runAction(a[0]); }
    };
    // After a mouse or touch click the button gives focus back, so Space plays instead of pressing it again. Keyboard clicks (detail 0) keep focus.
    const g = (e: MouseEvent) => { const b = (e.target as Element).closest?.('button'); if (e.detail > 0 && b && b === document.activeElement && !b.closest('dialog')) b.blur(); };
    window.addEventListener('keydown', f); window.addEventListener('click', g);
    return () => { window.removeEventListener('keydown', f); window.removeEventListener('click', g); };
  }, []);
}
const tip = (a: ActionId) => `${t(ACTION_NAMES[a])} (${showCombo(useSettings.getState().keys[a])})`;

export function Position() {
  const a = useRef<HTMLSpanElement>(null), b = useRef<HTMLSpanElement>(null);
  useFrame(() => {
    const p = S().project; if (!p) return;
    const s = engine.displayPosition(), bar = barSec(p), bt = bar / p.timeSig[0], n = Math.floor(s / bar + 1e-6), k = Math.floor((s - n * bar) / bt + 1e-6), tk = Math.floor(((s - n * bar - k * bt) / bt) * 100);
    const ci = engine.live.countIn;
    if (a.current) a.current.textContent = ci > 0 ? `−${Math.ceil(ci / bt)}` : `${n + 1}.${k + 1}.${String(clamp(tk, 0, 99)).padStart(2, '0')}`;
    if (b.current) b.current.textContent = clock(s, 2);
  });
  return <button type="button" dir="ltr" className="bg-well rounded-md px-2.5 h-9 text-start leading-none min-w-[92px] border border-line" title={t('Switch between bars and time')} onClick={() => S().set({ ruler: S().ruler === 'bars' ? 'time' : 'bars' })} aria-label={t('Playback position')}><span ref={a} className="font-mono text-[15px] block tabular-nums" /><span ref={b} className="mono text-faint text-[10.5px]" /></button>;
}
export function Transport({ mini }: { mini?: boolean }) {
  const playing = useStudio((s) => s.playing), rec = useStudio((s) => s.recording), loop = useStudio((s) => !!s.project?.loop.on), m = useStudio((s) => s.project?.metronome);
  if (!m) return null;
  const met = (x: Partial<typeof m>, k = '') => edit((p) => ({ ...p, metronome: { ...p.metronome, ...x } }), k);
  const num = S().project!.timeSig[0];
  return (
    <div className="flex items-center gap-1" dir="ltr" role="group" aria-label={t('Transport')}>
      <IconBtn n="home" label={tip('home')} onClick={() => seek(0)} /><IconBtn n="stop" label={tip('stop')} onClick={stop} /><IconBtn n={playing ? 'pause' : 'play'} label={tip('play')} on={playing} onClick={() => void togglePlay()} /><IconBtn n="rec" label={tip('record')} on={rec} rec className={rec ? '' : 'text-rec'} onClick={() => void record()} />
      <Position />
      {!mini && <><IconBtn n="loop" label={tip('loop')} on={loop} onClick={loopSelection} /><IconBtn n="metro" label={tip('metronome')} on={m.on} onClick={() => runAction('metronome')} />
        <Menu w={250} button={(o) => <IconBtn n="down" sm label={t('Metronome settings')} className="btn-ghost !w-5" onClick={o} />}>{() => <div className="p-2 space-y-3" dir="auto">
          <Slider label={t('Count-in (bars)')} min={0} max={4} value={m.countInBars} onChange={(v) => met({ countInBars: v })} /><Slider label={t('Click volume')} min={-36} max={0} unit=" dB" value={m.volume} onChange={(v) => met({ volume: v }, 'mv')} />
          <label className="flex justify-between label items-center">{t('Subdivision')}<select className="field !min-h-7" value={m.subdivision} onChange={(e) => met({ subdivision: +e.target.value })}>{[1, 2, 3, 4].map((n) => <option key={n}>{n}</option>)}</select></label>
          <div><span className="label">{t('Accents: click a beat to change it')}</span><div className="flex gap-1 mt-1 flex-wrap" dir="ltr">{Array.from({ length: num }, (_, i) => m.accents[i] ?? 1).map((a, i) => <button key={i} type="button" className={`!w-8 !justify-center border border-line ${a === 2 ? 'on' : a === 1 ? '!bg-hover' : 'opacity-40'}`} aria-label={t('Beat {n}: {x}', { n: i + 1, x: t(['Silent', 'Normal', 'Accent'][a] ?? 'Normal') })} onClick={() => met({ accents: Array.from({ length: num }, (_, k) => { const v = m.accents[k] ?? 1; return k === i ? (v + 1) % 3 : v; }) })}>{i + 1}</button>)}</div></div>
        </div>}</Menu></>}
    </div>
  );
}
export function TempoSig() {
  const p = useStudio((s) => s.project)!, taps = useRef<number[]>([]);
  return <div className="flex items-center gap-1" dir="ltr"><NumField label={t('Tempo (BPM)')} value={p.tempo} min={20} max={400} w={62} onChange={(v) => edit((q) => setTempo(q, v), 'tempo')} /><button type="button" className="btn btn-sm btn-ghost" title={t('Tap tempo')} onClick={() => { const n = performance.now(); taps.current = [...taps.current.filter((x) => n - x < 2500), n].slice(-8); const l = taps.current; if (l.length > 2) edit((q) => setTempo(q, Math.round((60000 * (l.length - 1)) / (l[l.length - 1] - l[0]) * 10) / 10), 'tempo'); }}>{t('Tap')}</button>
    <select className="field mono" aria-label={t('Time signature')} value={p.timeSig.join('/')} onChange={(e) => { const [a, b] = e.target.value.split('/').map(Number); edit((q) => ({ ...q, timeSig: [a, b], metronome: { ...q.metronome, accents: [2, ...Array(a - 1).fill(1)] } })); }}>{[...new Set(['4/4', '3/4', '2/4', '5/4', '6/8', '7/8', '9/8', '12/8', p.timeSig.join('/')])].map((s) => <option key={s}>{s}</option>)}</select></div>;
}
export function SaveBadge() {
  const s = useStudio((q) => q.save), err = useStudio((q) => q.saveError);
  return <span role="status" title={err} className={`text-[11.5px] whitespace-nowrap ${s === 'error' ? 'text-rec' : 'text-faint'}`}>{t({ saved: 'Saved on this device', saving: 'Saving…', unsaved: 'Unsaved changes', error: 'Not saved' }[s])}</span>;
}

function Toolbar() {
  const p = useStudio((s) => s.project)!, tool = useStudio((s) => s.tool), snap = useStudio((s) => s.snap), past = useStudio((s) => s.past.length), fut = useStudio((s) => s.future.length), load = useRef<HTMLSpanElement>(null), warned = useRef(0);
  useFrame(() => { if (load.current) load.current.textContent = engine.ctx ? `${Math.round(engine.load * 100)}%` : '–'; if (engine.load > 0.85 && performance.now() - warned.current > 30_000 && S().playing) { warned.current = performance.now(); toast(t('Audio processing is close to the limit of this device. Print effects or bypass some to avoid drop-outs.'), 'error'); } });
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-2 border-b border-line bg-panel">
      <div className="flex flex-col min-w-0"><input className="bg-transparent font-semibold text-[14px] w-32 2xl:w-52 rounded px-1 -ms-1 focus:bg-well" aria-label={t('Project name')} value={p.name} onChange={(e) => edit((q) => ({ ...q, name: e.target.value }), 'pname')} onBlur={(e) => { if (!e.target.value.trim()) edit((q) => ({ ...q, name: t('Untitled project') }), 'pname'); }} /><SaveBadge /></div>
      <div className="flex gap-1"><IconBtn n="undo" label={tip('undo')} disabled={!past} onClick={undo} /><IconBtn n="redo" label={tip('redo')} disabled={!fut} onClick={redo} /></div>
      <Transport /><TempoSig />
      <div className="flex gap-1 max-md:hidden" role="group" aria-label={t('Editing tools')}>{([['select', 'cursor', 'toolSelect'], ['split', 'split', 'toolSplit'], ['auto', 'auto', 'toolAuto']] as [Tool, string, ActionId][]).map(([k, n, a]) => <IconBtn key={k} n={n} label={tip(a)} on={tool === k} onClick={() => S().set({ tool: k })} />)}</div>
      <label className="flex items-center gap-1.5 label max-md:hidden">{t('Snap')}<select className="field" value={snap} onChange={(e) => S().set({ snap: +e.target.value })}>{[[0, t('Off')], [4, '1/1'], [1, '1/4'], [0.5, '1/8'], [1 / 3, '1/8 T'], [0.25, '1/16'], [0.125, '1/32']].map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></label>
      <div className="flex gap-1 max-md:hidden"><button type="button" className="btn btn-icon" aria-label={tip('zoomOut')} title={tip('zoomOut')} onClick={() => zoomBy(1 / 1.4)}>−</button><button type="button" className="btn btn-icon" aria-label={tip('zoomIn')} title={tip('zoomIn')} onClick={() => zoomBy(1.4)}>+</button></div>
      <div className="flex-1" />
      <span className="mono text-faint max-2xl:hidden" title={t('Audio engine load')} dir="ltr">DSP <span ref={load} /></span>
      <label className="btn cursor-pointer"><Icon n="folder" />{t('Import')}<input type="file" multiple accept="audio/*,.wav,.mp3,.flac,.ogg,.m4a,.mid,.midi" className="sr-only" data-testid="import" onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; void importFiles(f, 0); }} /></label>
      <button type="button" className="btn btn-pri" onClick={() => S().set({ exportOpen: true })}><Icon n="export" />{t('Export')}</button>
    </div>
  );
}

function Browser() {
  const [tab, setTab] = useState<'sounds' | 'instruments' | 'effects' | 'presets'>('sounds'), track = useStudio((s) => s.track), p = useStudio((s) => s.project)!;
  const x = p.tracks.find((q) => q.id === track), owner = track ?? 'master';
  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex border-b border-line" role="tablist">{([['sounds', 'Samples'], ['instruments', 'Instruments'], ['effects', 'Effects'], ['presets', 'Presets']] as const).map(([k, n]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={`flex-1 py-2 text-[12px] ${tab === k ? 'text-brass border-b-2 border-brass' : 'text-dim'}`} onClick={() => setTab(k)}>{t(n)}</button>)}</div>
      <div className="flex-1 min-h-0 overflow-auto p-2">
        {tab === 'sounds' && <SoundList compact />}
        {tab === 'instruments' && <div className="menu !static !shadow-none !border-0 !bg-transparent !p-0">{INSTRUMENT_PRESETS.map((i) => <button key={i.name} type="button" onClick={() => { const drums = i.type === 'drums', n = newTrack(drums ? 'drum' : 'instrument', p, { name: t(i.name), instrument: { type: i.type, params: { ...INSTRUMENTS[i.type].defaults, ...i.params }, preset: i.name } }); if (x && isMidiTrack(x) && (x.type === 'drum') === drums) edit((q) => mapTrack(q, x.id, (y) => ({ ...y, instrument: { ...n.instrument!, pads: y.instrument?.pads } }))); else { edit((q) => addTrack(q, n)); S().set({ track: n.id }); } }}><span className="flex-1">{t(i.name)}</span><span className="text-[11px] text-faint">{t(INSTRUMENTS[i.type].name)}</span></button>)}<p className="label p-2">{t('Applies to the selected instrument track, or creates a new one.')}</p></div>}
        {tab === 'effects' && <div className="menu !static !shadow-none !border-0 !bg-transparent !p-0"><p className="label px-2 pb-1">{t('Adds to: {name}', { name: x?.name ?? t('Master') })}</p><FxPicker close={() => {}} onPick={(d) => setChain(owner, (c) => [...c, newFx(d.type)])} /></div>}
        {tab === 'presets' && <div className="menu !static !shadow-none !border-0 !bg-transparent !p-0">{(['vocal', 'guitar', 'mastering', 'cleanup'] as const).map((g) => <div key={g}><h3 className="px-2 pt-2 pb-1 text-dim">{t({ vocal: 'Vocal', guitar: 'Guitar', mastering: 'Mastering', cleanup: 'Clean-up' }[g])}</h3>{presetsFor(g).map((c) => <button key={c.id} type="button" title={t(c.note)} onClick={() => applyPreset(g === 'mastering' ? 'master' : owner, c)}>{t(c.name)}</button>)}</div>)}</div>}
      </div>
    </div>
  );
}

export function Inspector() {
  const p = useStudio((s) => s.project)!, id = useStudio((s) => s.track), sel = useStudio((s) => s.clips), x = p.tracks.find((q) => q.id === id);
  const c = sel.length === 1 && x ? x.clips.find((q) => q.id === sel[0]) : undefined;
  if (id === 'master') return <div className="p-3 space-y-3"><h2>{t('Master')}</h2><FxChain owner="master" group="mastering" /></div>;
  if (!x) return <p className="p-4 text-dim">{t('Select a track or clip to see its settings.')}</p>;
  const buses = p.tracks.filter((b) => b.type === 'bus' && b.id !== x.id && !wouldCycle(p, x.id, b.id));
  return (
    <div className="p-3 space-y-4">
      <div className="space-y-2"><div className="flex items-center gap-2"><input type="color" className="w-7 h-7 rounded bg-transparent" aria-label={t('Track color')} value={x.color} onChange={(e) => setTrack(x.id, { color: e.target.value }, `col${x.id}`)} /><h2 className="truncate flex-1" dir="auto">{x.name}</h2></div>
        <div className="flex items-center gap-2 flex-wrap"><label className="label">{t('Volume (dB)')}<NumField label={t('Volume (dB)')} value={x.volume} min={-100} max={12} d={1} onChange={(v) => setTrack(x.id, { volume: v }, `vol${x.id}`)} /></label><Knob p={PAN} value={x.pan} onChange={(v) => setTrack(x.id, { pan: v }, `pan${x.id}`)} /><label className="label flex-1">{t('Output')}<select className="field w-full" value={x.output} onChange={(e) => setTrack(x.id, { output: e.target.value })}><option value="master">{t('Master')}</option>{buses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label></div>
        {!isMidiTrack(x) && x.type !== 'bus' && <label className="flex items-center gap-2 label"><input type="checkbox" checked={x.monitor} onChange={(e) => { setTrack(x.id, { monitor: e.target.checked, armed: e.target.checked || x.armed }); if (e.target.checked) { toast(t('Use headphones while monitoring to avoid feedback.')); void engine.ensure().then(() => engine.inputStream ? undefined : engine.openInput(useSettings.getState().input)).catch((er) => toast(er instanceof Error ? er.message : String(er), 'error')); } }} />{t('Monitor input through this track')}</label>}
        {isMidiTrack(x) && <button type="button" className="btn btn-sm" onClick={() => newClipAt(x.id)}><Icon n="plus" size={13} />{x.type === 'drum' ? t('New drum pattern') : t('New MIDI clip')}</button>}</div>
      {c?.kind === 'audio' && <section className="space-y-2 border-t border-line pt-3"><h3 dir="auto">{t('Clip')}: {c.name}</h3><ClipTools key={c.id} c={c} /></section>}
      {x.instrument && <section className="space-y-2 border-t border-line pt-3"><h3>{t('Instrument')}</h3><InstrumentPanel x={x} /></section>}
      <section className="space-y-2 border-t border-line pt-3"><h3>{t('Effect chain')}</h3><FxChain owner={x.id} group={x.type === 'vocal' ? 'vocal' : x.type === 'guitar' ? 'guitar' : undefined} /></section>
    </div>
  );
}

export function Studio() {
  const bottom = useStudio((s) => s.bottom), track = useStudio((s) => s.project!.tracks.find((x) => x.id === s.track));
  const [L, setL] = useState(230), [R, setR] = useState(330), [B, setB] = useState(350), [show, setShow] = useState({ l: window.innerWidth > 1180, r: window.innerWidth > 900 });
  const H = clamp(B, 150, Math.max(150, window.innerHeight - 330));
  return (
    <div className="h-full flex flex-col min-h-0">
      <Toolbar />
      <div className="flex-1 min-h-0 flex" dir="ltr">
        {show.l && <><aside className="bg-panel shrink-0 max-md:hidden" style={{ width: L }} dir={document.documentElement.dir} aria-label={t('Browser')}><Browser /></aside><Splitter vertical value={L} label={t('Resize browser')} onDrag={(d) => setL((v) => clamp(v + d, 170, 420))} /></>}
        <main className="flex-1 min-w-0 flex flex-col">
          <Timeline />
          <div className="flex items-center gap-1 bg-panel border-t border-line px-2 py-1" dir={document.documentElement.dir}>
            <IconBtn n="sounds" sm label={t('Show browser')} on={show.l} className="max-md:hidden" onClick={() => setShow({ ...show, l: !show.l })} />
            {([['mixer', 'Mixer'], ['clip', 'Editor'], ['none', 'Hide']] as const).map(([k, n]) => <button key={k} type="button" aria-pressed={bottom === k} className={`btn btn-sm ${bottom === k ? 'on' : 'btn-ghost'}`} onClick={() => S().set({ bottom: k })}>{t(n)}</button>)}
            <div className="flex-1" /><IconBtn n="fx" sm label={t('Show inspector')} on={show.r} onClick={() => setShow({ ...show, r: !show.r })} />
          </div>
          {bottom !== 'none' && <><Splitter value={H} label={t('Resize bottom panel')} onDrag={(d) => setB(clamp(H - d, 150, 700))} /><section className="bg-panel max-md:max-h-[45vh] overflow-hidden" style={{ height: H }} dir={document.documentElement.dir}>{bottom === 'mixer' ? <Mixer h={H} /> : <div className="flex flex-col h-full">{track && isMidiTrack(track) && track.type === 'instrument' && H > 330 && <div className="p-2 border-b border-line"><Keyboard trackId={track.id} /></div>}<div className="flex-1 min-h-0"><ClipPanel h={track?.type === 'instrument' && H > 330 ? H - 146 : H} /></div></div>}</section></>}
        </main>
        {show.r && <><Splitter vertical value={R} label={t('Resize inspector')} onDrag={(d) => setR((v) => clamp(v - d, 260, 560))} /><aside className="bg-panel shrink-0 overflow-auto max-md:fixed max-md:inset-x-0 max-md:bottom-[58px] max-md:top-1/3 max-md:!w-full max-md:z-40 max-md:border-t" style={{ width: R }} dir={document.documentElement.dir} aria-label={t('Inspector')}><Inspector /></aside></>}
      </div>
    </div>
  );
}

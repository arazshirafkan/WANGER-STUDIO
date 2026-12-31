import { useRef } from 'react';
import { FX_BY_TYPE, type ParamDef } from '../dsp/effects.ts';
import { engine } from '../engine/client.ts';
import { addTrack, mapTrack, newTrack, wouldCycle } from '../model/project.ts';
import type { Track } from '../model/types.ts';
import { edit, S, useStudio } from '../state/studio.ts';
import { t } from '../i18n/index.ts';
import { dbText, Fader, Icon, Knob, Meter, NumField, useFrame } from './kit.tsx';

export const PAN: ParamDef = { id: 'pan', name: 'Pan', min: -1, max: 1, def: 0, unit: '' };
export const setTrack = (id: string, x: Partial<Track>, key?: string) => edit((p) => mapTrack(p, id, (q) => ({ ...q, ...x })), key);
export function addBus() { edit((p) => addTrack(p, newTrack('bus', p))); }
const zero: [number, number, number] = [0, 0, 0];

export function MuteSolo({ x, sm }: { x: Track; sm?: boolean }) {
  const c = `btn ${sm ? '!min-h-6 !w-6' : '!min-h-6 flex-1'} !p-0 font-bold text-[11px]`;
  return <><button type="button" className={`${c} ${x.mute ? '!bg-cool !text-[#08202e]' : ''}`} aria-pressed={x.mute} aria-label={t('Mute {name}', { name: x.name })} title={t('Mute')} onClick={() => setTrack(x.id, { mute: !x.mute })}>M</button><button type="button" className={`${c} ${x.solo ? 'on' : ''}`} aria-pressed={x.solo} aria-label={t('Solo {name}', { name: x.name })} title={t('Solo')} onClick={() => setTrack(x.id, { solo: !x.solo })}>S</button></>;
}

export function Strip({ x, h }: { x: Track; h: number }) {
  const p = useStudio((s) => s.project)!, sel = useStudio((s) => s.track === x.id);
  const buses = p.tracks.filter((b) => b.type === 'bus' && b.id !== x.id), sends = h > 200 ? buses.filter((b) => !wouldCycle(p, x.id, b.id)).slice(0, 4) : [], fh = Math.max(80, h - 216 - sends.length * 21);
  const setSend = (busId: string, level: number) => setTrack(x.id, { sends: level <= -60 ? x.sends.filter((q) => q.busId !== busId) : x.sends.some((q) => q.busId === busId) ? x.sends.map((q) => (q.busId === busId ? { ...q, level } : q)) : [...x.sends, { busId, level }] }, `send${x.id}${busId}`);
  return (
    <div className={`w-[92px] shrink-0 min-h-fit flex flex-col items-center gap-1.5 p-1.5 border-e border-line ${sel ? 'bg-raise' : ''}`} onPointerDown={() => S().set({ track: x.id })} role="group" aria-label={x.name}>
      <button type="button" className="w-full text-[11px] text-dim text-start truncate rounded bg-well px-1.5 py-0.5" title={x.fx.map((f) => t(FX_BY_TYPE[f.type].name)).join(' → ') || t('No effects')} onClick={() => S().set({ track: x.id })}>{x.fx.length ? `${x.fx.length} · ${t(FX_BY_TYPE[x.fx[0].type].name)}` : t('No effects')}</button>
      {sends.map((b) => { const v = Math.max(-60, x.sends.find((q) => q.busId === b.id)?.level ?? -60), n = t('Send {a} to {b}', { a: x.name, b: b.name }); return <label key={b.id} className="w-full flex items-center gap-1 text-[10px] text-dim" title={`${n}: ${v <= -60 ? t('Off') : `${v.toFixed(1)} dB`}`}><span className="truncate w-8">{b.name}</span><input type="range" aria-label={n} className="flex-1 min-w-0 h-3 accent-(--color-brass)" min={-60} max={6} step={0.5} value={v} onChange={(e) => setSend(b.id, +e.target.value)} /></label>; })}
      <Knob p={PAN} size={30} value={x.pan} label={false} name={t('Pan {name}', { name: x.name })} onChange={(v) => setTrack(x.id, { pan: Math.abs(v) < 0.03 ? 0 : v }, `pan${x.id}`)} />
      <div className="flex w-full gap-1"><MuteSolo x={x} /></div>
      <div className="flex gap-1.5 mt-auto" dir="ltr"><Fader value={x.volume} h={fh} label={t('Volume {name}', { name: x.name })} onChange={(v) => setTrack(x.id, { volume: v }, `vol${x.id}`)} /><Meter h={fh} read={() => engine.live.tracks[x.id] ?? zero} /></div>
      <span className="mono" dir="ltr">{dbText(x.volume)}</span>
      <select className="field !min-h-6 !py-0 w-full text-[11px]" aria-label={t('Output of {name}', { name: x.name })} value={x.output} onChange={(e) => setTrack(x.id, { output: e.target.value })}><option value="master">{t('Master')}</option>{buses.filter((b) => !wouldCycle(p, x.id, b.id)).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
      <div className="w-full truncate text-center text-[12px] font-semibold border-t-2 pt-0.5" style={{ borderColor: x.color }} title={x.name}>{x.name}</div>
    </div>
  );
}
export function LoudnessReadout({ compact }: { compact?: boolean }) {
  const m = useRef<HTMLSpanElement>(null), s = useRef<HTMLSpanElement>(null), c = useRef<HTMLDivElement>(null);
  const f = (v: number) => (v > -70 ? v.toFixed(1) : '−∞');
  useFrame(() => { const l = engine.live.master; if (m.current) m.current.textContent = f(l.momentary); if (s.current) s.current.textContent = f(l.shortTerm); if (c.current) c.current.style.left = `${50 + l.correlation * 48}%`; });
  return <div className={`mono ${compact ? 'text-[10.5px]' : ''} w-full space-y-0.5`} dir="ltr"><div className="flex justify-between" title={t('Momentary loudness (400 ms)')}><span className="text-faint">M</span><span ref={m} /></div><div className="flex justify-between" title={t('Short-term loudness (3 s)')}><span className="text-faint">S</span><span ref={s} /></div><div className="relative h-1.5 bg-well rounded" title={t('Stereo correlation: left −1, right +1')} role="img" aria-label={t('Stereo correlation meter')}><div className="absolute left-1/2 w-px h-full bg-line" /><div ref={c} className="absolute w-1 h-full bg-brass rounded" style={{ left: '50%' }} /></div></div>;
}
export function MasterStrip({ h }: { h: number }) {
  const m = useStudio((s) => s.project!.master), sel = useStudio((s) => s.track === 'master');
  const set = (v: number) => edit((p) => ({ ...p, master: { ...p.master, volume: v } }), 'mastervol');
  return (
    <div className={`w-[104px] shrink-0 flex flex-col items-center gap-1.5 p-1.5 border-s-2 border-line ${sel ? 'bg-raise' : ''}`} onPointerDown={() => S().set({ track: 'master' })} role="group" aria-label={t('Master')}>
      <div className="w-full text-[11px] text-dim truncate rounded bg-well px-1.5 py-0.5">{m.fx.length ? t('{n} effects', { n: m.fx.length }) : t('No effects')}</div>
      <LoudnessReadout compact />
      <div className="flex gap-1.5 mt-auto" dir="ltr"><Fader value={m.volume} h={Math.max(80, h - 172)} label={t('Master volume')} onChange={set} /><Meter w={18} h={Math.max(80, h - 172)} read={() => { const l = engine.live.master; return [l.peakL, l.peakR, l.rms]; }} /></div>
      <NumField label={t('Master volume in dB')} value={m.volume} min={-100} max={12} d={1} onChange={set} w={58} />
      <div className="w-full text-center text-[12px] font-semibold border-t-2 border-brass pt-0.5">{t('Master')}</div>
    </div>
  );
}
export function Mixer({ h }: { h: number }) {
  const tracks = useStudio((s) => s.project!.tracks);
  return <div className="flex overflow-auto" dir="ltr" style={{ height: h }}>{tracks.map((x) => <Strip key={x.id} x={x} h={h} />)}<button type="button" className="btn btn-ghost btn-sm self-center mx-2" onClick={addBus}><Icon n="plus" size={13} />{t('Bus')}</button><div className="flex-1" /><MasterStrip h={h} /></div>;
}

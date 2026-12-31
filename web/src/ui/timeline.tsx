import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FX_BY_TYPE } from '../dsp/effects.ts';
import { clamp, dbToGain } from '../dsp/util.ts';
import { engine } from '../engine/client.ts';
import { addTrack, barSec, beatSec, clearRange, clipEnd, clipMedia, compRange, expandMidi, findClip, isMidiTrack, laneValue, mapClip, mapTrack, moveClips, newTrack, projectEnd, splitClip, trimClip, uid, withGroup } from '../model/project.ts';
import type { AudioClip, AutoLane, AutoPoint, Clip, Project, Track, TrackType } from '../model/types.ts';
import { cachedPcm, cachedPeaks, getPcm, getPeaks, peakRange } from '../storage/media.ts';
import { edit, S, useStudio } from '../state/studio.ts';
import { importFiles, newClipAt, removeTrackSafe, seek, snapTime } from '../state/actions.ts';
import { clock, t } from '../i18n/index.ts';
import { setLanes } from './fx.tsx';
import { dbText, Icon, IconBtn, Menu, Meter, prep, useFrame, Slider } from './kit.tsx';
import { MuteSolo, setTrack } from './mixer.tsx';

const ROW = 78, LANE = 74, TAKE = 36, RULER = 46;
interface View { left: number; width: number }
const zero: [number, number, number] = [0, 0, 0];

function usePeaks(id: string) {
  const [, bump] = useState(0), [missing, setMissing] = useState(false);
  useEffect(() => { let on = true; setMissing(false); getPeaks(id).then(() => on && bump((n) => n + 1), () => on && setMissing(true)); return () => { on = false; }; }, [id]);
  return missing;
}
/** Draws real min/max sample peaks for the visible part of a source window. */
export function Wave({ mediaId, offset, duration, loop, gain = 0, zoom, view, x0, h, color, fadeIn = 0, fadeOut = 0 }: { mediaId: string; offset: number; duration: number; loop?: number; gain?: number; zoom: number; view: View; x0: number; h: number; color: string; fadeIn?: number; fadeOut?: number }) {
  const ref = useRef<HTMLCanvasElement>(null), missing = usePeaks(mediaId);
  const W = duration * zoom, a = clamp(view.left - x0 - 100, 0, W), b = clamp(view.left + view.width - x0 + 100, 0, W), w = Math.max(0, b - a);
  useLayoutEffect(() => {
    const c = prep(ref.current), k = cachedPeaks(mediaId), pcm = cachedPcm(mediaId);
    if (!c || !k || !pcm) return;
    const { g } = c, n = pcm.channels.length, H = c.h / n, sr = pcm.sampleRate, G = dbToGain(gain);
    for (let ch = 0; ch < n; ch++) {
      const mid = H * ch + H / 2;
      g.fillStyle = color;
      for (let x = 0; x < c.w; x++) {
        const t0 = (a + x) / zoom, t1 = (a + x + 1) / zoom;
        if (t0 >= duration) break;
        const s0 = offset + (loop ? t0 % loop : t0), s1 = s0 + (t1 - t0);
        let e = G; if (t0 < fadeIn) e *= Math.sin((Math.PI / 2) * (t0 / fadeIn)); if (duration - t0 < fadeOut) e *= Math.sin((Math.PI / 2) * ((duration - t0) / fadeOut));
        const [lo, hi] = peakRange(pcm, k, ch, s0 * sr, s1 * sr), y0 = mid - clamp(hi * e, -1, 1) * H * 0.48, y1 = mid - clamp(lo * e, -1, 1) * H * 0.48;
        g.fillRect(x, y0, 1, Math.max(0.7, y1 - y0));
      }
      if (n > 1 && ch) { g.fillStyle = '#0005'; g.fillRect(0, H * ch, c.w, 1); }
    }
  });
  if (missing) return <span className="absolute inset-0 grid place-items-center text-[11px] text-[#ffb9bb]">{t('Audio file missing on this device')}</span>;
  return <canvas ref={ref} aria-hidden className="absolute top-0 pointer-events-none" style={{ left: a, width: w, height: h }} />;
}

function MidiPreview({ c, zoom, p, h }: { c: Extract<Clip, { kind: 'midi' }>; zoom: number; p: Project; h: number }) {
  const b = beatSec(p), notes = useMemo(() => expandMidi(c, b).slice(0, 3000), [c, b]);
  if (!notes.length) return null;
  const lo = Math.min(...notes.map((n) => n.pitch)), hi = Math.max(...notes.map((n) => n.pitch)), k = (h - 6) / (hi - lo + 1);
  return <svg className="absolute inset-0 pointer-events-none" width="100%" height={h} aria-hidden>{notes.map((n) => <rect key={n.id} x={n.start * b * zoom} y={3 + (hi - n.pitch) * k} width={Math.max(1.5, n.dur * b * zoom - 1)} height={clamp(k - 0.5, 1.5, 7)} fill="#0f1214" opacity={0.35 + n.vel * 0.6} />)}</svg>;
}

function ClipView({ c, track, zoom, view, p }: { c: Clip; track: Track; zoom: number; view: View; p: Project }) {
  const selected = useStudio((s) => s.clips.includes(c.id)), tool = useStudio((s) => s.tool);
  const x0 = c.start * zoom, w = Math.max(3, c.duration * zoom), h = ROW - 8;
  const down = (e: React.PointerEvent, mode: 'move' | 'start' | 'end' | 'fi' | 'fo') => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const s = S();
    if (tool === 'split' && mode === 'move') { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); edit((q) => splitClip(q, c.id, snapTime(c.start + (e.clientX - r.left) / zoom, e.altKey))); return; }
    const ids = e.shiftKey || e.ctrlKey || e.metaKey ? (selected ? s.clips.filter((i) => i !== c.id) : [...s.clips, c.id]) : selected ? s.clips : [c.id];
    s.set({ clips: ids, track: track.id, editClip: c.id });
    const p0 = s.project!, sx = e.clientX, key = `g:${uid()}`, all = withGroup(p0, ids);
    const el = e.currentTarget as HTMLElement;
    let moved = false;
    const move = (ev: PointerEvent) => {
      const d = (ev.clientX - sx) / zoom;
      if (!moved && Math.abs(ev.clientX - sx) < 4 && Math.abs(ev.clientY - e.clientY) < 8) return;
      moved = true;
      if (mode === 'move') {
        const to = document.elementsFromPoint(ev.clientX, ev.clientY).map((q) => (q as HTMLElement).dataset?.track).find(Boolean);
        edit(() => moveClips(p0, all.includes(c.id) ? all : [c.id], snapTime(c.start + d, ev.altKey) - c.start, all.length === 1 ? to : undefined), key);
      } else if (mode === 'start' || mode === 'end') edit(() => trimClip(p0, c.id, mode, snapTime((mode === 'start' ? c.start : clipEnd(c)) + d, ev.altKey)), key);
      else edit(() => mapClip(p0, c.id, (q) => { const a = q as AudioClip; return mode === 'fi' ? { ...a, fadeIn: clamp((c as AudioClip).fadeIn + d, 0, a.duration - a.fadeOut) } : { ...a, fadeOut: clamp((c as AudioClip).fadeOut - d, 0, a.duration - a.fadeIn) }; }), key);
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    el.focus({ preventScroll: true });
  };
  const nudge = (e: React.KeyboardEvent) => {
    const g = (S().snap || 0.25) * beatSec(p), k = { ArrowLeft: -g, ArrowRight: g }[e.key];
    if (k) { e.preventDefault(); e.stopPropagation(); edit((q) => moveClips(q, withGroup(q, [c.id]), k), `nudge${c.id}`); }
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); S().set({ clips: [c.id], editClip: c.id, bottom: 'clip', track: track.id }); }
  };
  const a = c.kind === 'audio' ? c : null;
  return (
    <div tabIndex={0} role="button" aria-label={t('Clip {name}, starts {a}, length {b}', { name: c.name, a: clock(c.start, 1), b: clock(c.duration, 1) })} aria-pressed={selected} data-clip={c.id} onKeyDown={nudge} onPointerDown={(e) => down(e, 'move')} onFocus={() => { if (!S().clips.includes(c.id)) S().set({ clips: [c.id], track: track.id, editClip: c.id }); }} onDoubleClick={() => S().set({ editClip: c.id, bottom: 'clip' })}
      className={`group absolute top-1 rounded-[5px] overflow-hidden touch-none ${tool === 'split' ? 'cursor-col-resize' : 'cursor-grab active:cursor-grabbing'} ${selected ? 'outline-2 outline-white z-10' : ''} ${c.muted ? 'opacity-35' : ''}`} style={{ left: x0, width: w, height: h, background: `color-mix(in oklab, ${track.color} 58%, #1c2024)` }}>
      {a ? <Wave mediaId={clipMedia(a)} offset={a.offset} duration={a.duration} loop={a.loopLength} gain={a.gain} zoom={zoom} view={view} x0={x0} h={h} color="#12161a" fadeIn={a.fadeIn} fadeOut={a.fadeOut} /> : <MidiPreview c={c as never} zoom={zoom} p={p} h={h} />}
      {a && (a.fadeIn > 0 || a.fadeOut > 0) && <svg className="absolute inset-0 pointer-events-none" width="100%" height="100%" aria-hidden><path d={`M0 ${h}Q${(a.fadeIn * zoom) / 3} 0 ${a.fadeIn * zoom} 0`} stroke="#fff9" fill="none" /><path d={`M${w - a.fadeOut * zoom} 0Q${w - (a.fadeOut * zoom) / 3} 0 ${w} ${h}`} stroke="#fff9" fill="none" /></svg>}
      <span className="absolute top-0 inset-x-0 px-1.5 text-[11px] font-semibold text-[#0b0e10] bg-white/20 truncate pointer-events-none" dir="auto">{c.groupId ? '⛓ ' : ''}{c.name}{a?.derived ? ` · ${a.bypassProcessing ? t('original') : a.derived.steps.map((q) => t(q)).join(', ')}` : ''}</span>
      <div className="absolute inset-y-0 left-0 w-2 cursor-ew-resize hover:bg-white/40" onPointerDown={(e) => down(e, 'start')} /><div className="absolute inset-y-0 right-0 w-2 cursor-ew-resize hover:bg-white/40" onPointerDown={(e) => down(e, 'end')} />
      {a && w > 50 && <><div title={t('Fade in')} className="absolute top-[17px] w-2.5 h-2.5 rounded-full bg-white opacity-0 group-hover:opacity-100 cursor-ew-resize" style={{ left: clamp(a.fadeIn * zoom - 5, 8, w - 14) }} onPointerDown={(e) => down(e, 'fi')} /><div title={t('Fade out')} className="absolute top-[17px] w-2.5 h-2.5 rounded-full bg-white opacity-0 group-hover:opacity-100 cursor-ew-resize" style={{ left: clamp(w - a.fadeOut * zoom - 5, 8, w - 14) }} onPointerDown={(e) => down(e, 'fo')} /></>}
    </div>
  );
}

/* ---------- Automation ---------- */
export function laneInfo(p: Project, owner: string, target: string): { name: string; min: number; max: number; fmt: (v: number) => string; cur: number } {
  const x = p.tracks.find((q) => q.id === owner), fx = x?.fx ?? p.master.fx;
  if (target === 'pan') return { name: t('Pan'), min: -1, max: 1, fmt: (v) => v.toFixed(2), cur: x?.pan ?? 0 };
  if (target.startsWith('send:')) { const b = target.slice(5); return { name: t('Send to {name}', { name: p.tracks.find((q) => q.id === b)?.name ?? '?' }), min: -60, max: 12, fmt: dbText, cur: x?.sends.find((s) => s.busId === b)?.level ?? -60 }; }
  if (target.startsWith('fx:')) { const [, id, pid] = target.split(':'), f = fx.find((q) => q.id === id), d = f && FX_BY_TYPE[f.type], q = d?.params.find((z) => z.id === pid); if (f && d && q) return { name: `${t(d.name)}: ${t(q.name)}`, min: q.min, max: q.max, fmt: (v) => `${v.toFixed(Math.abs(q.max) > 50 ? 0 : 2)} ${q.unit}`, cur: f.params[pid] }; }
  return { name: t('Volume'), min: -60, max: 12, fmt: dbText, cur: x ? x.volume : p.master.volume };
}
export function LanePicker({ owner }: { owner: string }) {
  const p = useStudio((s) => s.project)!, x = p.tracks.find((q) => q.id === owner), lanes = x?.automation ?? p.master.automation, cur = useStudio((s) => s.automation[owner]) ?? 'volume';
  const opts = ['volume', ...(x ? ['pan', ...x.sends.map((s) => `send:${s.busId}`)] : []), ...lanes.map((l) => l.target).filter((l) => l.startsWith('fx:'))];
  return <select className="field !min-h-6 !py-0 text-[11px] w-full" aria-label={t('Automation parameter')} value={cur} onChange={(e) => S().set({ automation: { ...S().automation, [owner]: e.target.value } })}>{[...new Set(opts)].map((o) => <option key={o} value={o}>{laneInfo(p, owner, o).name}{lanes.some((l) => l.target === o && l.points.length) ? ' •' : ''}</option>)}</select>;
}
function LaneView({ owner, target, zoom, color, p, width }: { owner: string; target: string; zoom: number; color: string; p: Project; width: number }) {
  const lanes = p.tracks.find((q) => q.id === owner)?.automation ?? p.master.automation, lane = lanes.find((l) => l.target === target), pts = lane?.points ?? [];
  const info = laneInfo(p, owner, target), ref = useRef<SVGSVGElement>(null), H = LANE - 6;
  const vol = info.min === -60 && info.max === 12;
  const Y = (v: number) => { const n = clamp((v - info.min) / (info.max - info.min), 0, 1); return 3 + (1 - (vol ? n ** 1.6 : n)) * (H - 6); };
  const V = (y: number) => { const n = clamp(1 - (y - 3) / (H - 6), 0, 1); return info.min + (info.max - info.min) * (vol ? n ** (1 / 1.6) : n); };
  const write = (f: (q: AutoPoint[]) => AutoPoint[], key: string) => setLanes(owner, (l) => { const has = l.some((q) => q.target === target), base: AutoLane = l.find((q) => q.target === target) ?? { id: uid(), target, enabled: true, points: [] }, n = { ...base, points: f(base.points).sort((a, b) => a.t - b.t) }; return has ? l.map((q) => (q.target === target ? n : q)) : [...l, n]; }, key);
  const at = (e: { clientX: number; clientY: number; altKey: boolean }) => { const r = ref.current!.getBoundingClientRect(); return { t: snapTime((e.clientX - r.left) / zoom, e.altKey), v: V(e.clientY - r.top) }; };
  const start = (e: React.PointerEvent, i: number | null) => {
    if (e.button !== 0) return;
    e.stopPropagation(); e.preventDefault();
    if (i !== null && e.shiftKey) { const c = pts[i].c ?? 0; write((q) => q.map((z, k) => (k === i ? { ...z, c: c === 0 ? 0.5 : c > 0 ? -0.5 : 0 } : z)), ''); return; }
    const key = `g:${uid()}`, draw = S().tool === 'auto', q0 = at(e);
    let base = pts, cur = i;
    if (cur === null) { base = [...pts.filter((z) => z.t !== q0.t), q0].sort((a, b) => a.t - b.t); cur = base.indexOf(q0); const b = base; write(() => b, key); }
    let last = q0.t;
    const move = (ev: PointerEvent) => {
      const q = at(ev);
      if (draw && i === null) { const lo = Math.min(last, q.t), hi = Math.max(last, q.t); base = [...base.filter((z) => z.t < lo || z.t > hi || (z.t === last && z.t !== q.t)), q]; last = q.t; const b = base; write(() => b, key); }
      else { const l = base[cur! - 1]?.t ?? 0, r = base[cur! + 1]?.t ?? Infinity; write(() => base.map((z, k) => (k === cur ? { ...z, v: q.v, t: clamp(q.t, l, r) } : z)), key); }
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  let d = `M0 ${Y(pts.length ? pts[0].v : info.cur)}`;
  pts.forEach((q, i) => { const n = pts[i + 1]; if (i === 0) d += `L${q.t * zoom} ${Y(q.v)}`; if (!n) { d += `L${width} ${Y(q.v)}`; return; } for (let k = 1; k <= (q.c || vol ? 12 : 1); k++) { const tt = q.t + ((n.t - q.t) * k) / (q.c || vol ? 12 : 1); d += `L${tt * zoom} ${Y(laneValue({ points: [q, n] } as AutoLane, tt))}`; } });
  if (!pts.length) d += `L${width} ${Y(info.cur)}`;
  return (
    <svg ref={ref} width={width} height={H} className="block bg-well/70 touch-none cursor-crosshair" onPointerDown={(e) => start(e, null)} role="group" aria-label={t('Automation: {name}', { name: info.name })}>
      <path d={d} fill="none" stroke={color} strokeWidth={1.6} opacity={lane?.enabled === false ? 0.3 : 1} strokeDasharray={pts.length ? undefined : '4 4'} />
      {pts.map((q, i) => <circle key={i} tabIndex={0} cx={q.t * zoom} cy={Y(q.v)} r={4.5} fill={q.c ? '#fff' : color} stroke="#101214" className="cursor-move" role="slider" aria-label={`${info.name} ${clock(q.t, 2)}`} aria-valuenow={q.v} aria-valuetext={info.fmt(q.v)} aria-valuemin={info.min} aria-valuemax={info.max} onPointerDown={(e) => start(e, i)} onDoubleClick={(e) => { e.stopPropagation(); write((z) => z.filter((_, k) => k !== i), ''); }}
        onKeyDown={(e) => { const s = (info.max - info.min) / 100, k = { ArrowUp: s, ArrowDown: -s }[e.key]; if (k) { e.preventDefault(); e.stopPropagation(); write((z) => z.map((y, j) => (j === i ? { ...y, v: clamp(y.v + k, info.min, info.max) } : y)), `ak${i}`); } if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); write((z) => z.filter((_, j) => j !== i), ''); } }}><title>{`${info.fmt(q.v)} · ${t('Shift-click changes the curve, double-click deletes')}`}</title></circle>)}
    </svg>
  );
}

/* ---------- Takes ---------- */
function TakeLane({ x, zoom, view }: { x: Track; zoom: number; view: View }) {
  const range = useStudio((s) => s.range);
  return <>{x.takes.map((k) => <div key={k.id} className="relative border-t border-line/60 bg-well/40" style={{ height: TAKE }}>
    <button type="button" className="absolute inset-y-0.5 rounded overflow-hidden text-start hover:brightness-125" style={{ left: k.start * zoom, width: k.duration * zoom, background: `color-mix(in oklab, ${x.color} 26%, #1c2024)` }} title={range ? t('Use this take in the selected range') : t('Use the whole take')} onPointerDown={(e) => e.stopPropagation()} onClick={() => { const [a, b] = S().range ?? [k.start, k.start + k.duration]; edit((p) => compRange(p, x.id, k, a, b)); }}>
      <Wave mediaId={k.mediaId} offset={0} duration={k.duration} zoom={zoom} view={view} x0={k.start * zoom} h={TAKE - 4} color={x.color} /><span className="absolute left-1 top-0 text-[10.5px]">{k.name}</span></button></div>)}</>;
}

/* ---------- Track header ---------- */
const TYPE_ICON: Record<TrackType, string> = { audio: 'wave', vocal: 'vocal', guitar: 'guitar', instrument: 'sounds', drum: 'drum', bus: 'mixer' };
function Header({ x, w }: { x: Track; w: number }) {
  const sel = useStudio((s) => s.track === x.id), auto = useStudio((s) => s.automation[x.id]), takes = useStudio((s) => !!s.takesOpen[x.id]), narrow = w < 150;
  const arm = () => edit((p) => ({ ...p, tracks: p.tracks.map((q) => (q.id === x.id ? { ...q, armed: !q.armed } : isMidiTrack(q) === isMidiTrack(x) ? { ...q, armed: false } : q)) }));
  const reorder = (d: number) => edit((p) => { const a = [...p.tracks], i = a.findIndex((q) => q.id === x.id), j = clamp(i + d, 0, a.length - 1); a.splice(j, 0, ...a.splice(i, 1)); return { ...p, tracks: a }; });
  return (
    <div className={`${sel ? 'bg-raise' : 'bg-panel'} h-full border-e border-b border-line flex flex-col`} onPointerDown={() => S().set({ track: x.id })}>
      <div className="flex flex-col justify-between p-1.5 ps-2.5 relative" style={{ height: ROW - 1 }}><span className="absolute inset-y-0 start-0 w-1" style={{ background: x.color }} />
        <div className="flex items-center gap-1"><span style={{ color: x.color }}><Icon n={TYPE_ICON[x.type]} size={14} /></span>
          <input className="flex-1 min-w-0 bg-transparent font-semibold truncate rounded px-1 focus:bg-well" aria-label={t('Track name')} value={x.name} onChange={(e) => setTrack(x.id, { name: e.target.value }, `nm${x.id}`)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); }} />
          <Menu align="end" w={200} button={(o) => <IconBtn n="more" sm label={t('Track menu')} className="btn-ghost !w-6" onClick={o} />}>{(close) => <>
            <button type="button" onClick={() => { edit((p) => { const c = { ...structuredClone(x), id: uid(), name: `${x.name} 2`, clips: x.clips.map((q) => ({ ...q, id: uid() })) }; return addTrack(p, c, p.tracks.findIndex((q) => q.id === x.id) + 1); }); close(); }}>{t('Duplicate track')}</button>
            <button type="button" onClick={() => { reorder(-1); close(); }}>{t('Move up')}</button><button type="button" onClick={() => { reorder(1); close(); }}>{t('Move down')}</button>
            {isMidiTrack(x) && <button type="button" onClick={() => { newClipAt(x.id); close(); }}>{x.type === 'drum' ? t('New drum pattern') : t('New MIDI clip')}</button>}
            <button type="button" onClick={() => { setTrack(x.id, { reference: !x.reference }); close(); }}>{x.reference ? t('Mark as my own recording') : t('Mark as reference audio')}</button>
            <button type="button" className="btn-danger" onClick={() => { removeTrackSafe(x.id); close(); }}>{t('Delete track')}</button></>}</Menu></div>
        <div className="flex items-center gap-1">{x.type !== 'bus' && <button type="button" aria-pressed={x.armed} aria-label={t('Arm {name} for recording', { name: x.name })} title={t('Arm for recording')} className={`btn !min-h-6 !w-6 !p-0 ${x.armed ? 'on-rec' : 'text-rec'}`} onClick={arm}><Icon n="rec" size={10} /></button>}<MuteSolo x={x} sm />
          {!narrow && <><IconBtn n="auto" sm label={t('Automation')} on={!!auto} onClick={() => S().set({ automation: { ...S().automation, [x.id]: auto ? undefined : 'volume' } })} />{x.takes.length > 0 && <IconBtn n="takes" sm label={t('Takes ({n})', { n: x.takes.length })} on={takes} onClick={() => S().set({ takesOpen: { ...S().takesOpen, [x.id]: !takes } })} />}</>}</div>
        <Meter horizontal w={5} read={() => engine.live.tracks[x.id] ?? zero} />
        {x.reference && <span className="absolute end-1.5 bottom-3 text-[10px] text-brass">{t('REF')}</span>}
      </div>
      {auto && <div className="px-2 py-1 border-t border-line/60 space-y-1" style={{ height: LANE }}><LanePicker owner={x.id} /><LaneButtons owner={x.id} target={auto} /></div>}
      {takes && x.takes.map((k) => <div key={k.id} className="border-t border-line/60 flex items-center gap-1 ps-2.5 pe-1" style={{ height: TAKE }}><input className="bg-transparent flex-1 min-w-0 text-[11.5px]" aria-label={t('Take name')} value={k.name} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => setTrack(x.id, { takes: x.takes.map((q) => (q.id === k.id ? { ...q, name: e.target.value } : q)) }, `tk${k.id}`)} /><IconBtn n="play" sm label={t('Listen to {name}', { name: k.name })} className="btn-ghost !w-6" onClick={async () => engine.playPreview(await getPcm(k.mediaId))} /><IconBtn n="trash" sm label={t('Remove {name}', { name: k.name })} className="btn-ghost !w-6" onClick={() => setTrack(x.id, { takes: x.takes.filter((q) => q.id !== k.id) })} /></div>)}
    </div>
  );
}
const LaneButtons = ({ owner, target }: { owner: string; target: string }) => { const l = useStudio((s) => (s.project!.tracks.find((q) => q.id === owner)?.automation ?? s.project!.master.automation).find((q) => q.target === target)); return <div className="flex gap-1"><button type="button" className="btn btn-sm !min-h-6 text-[11px]" disabled={!l?.points.length} onClick={() => setLanes(owner, (a) => a.map((q) => (q.target === target ? { ...q, enabled: !q.enabled } : q)))}>{l?.enabled === false ? t('Enable') : t('Disable')}</button><button type="button" className="btn btn-sm !min-h-6 text-[11px]" disabled={!l?.points.length} onClick={() => setLanes(owner, (a) => a.filter((q) => q.target !== target))}>{t('Clear')}</button></div>; };

export const TRACK_KINDS: [TrackType, string][] = [['audio', 'Audio track'], ['vocal', 'Vocal track'], ['guitar', 'Guitar track'], ['instrument', 'Instrument track'], ['drum', 'Drum track'], ['bus', 'Bus / effect return']];
export function addTrackOf(type: TrackType) { const x = newTrack(type, S().project); edit((p) => addTrack(p, x)); S().set({ track: x.id }); return x.id; }
export const AddTrackMenu = () => <Menu button={(o) => <button type="button" className="btn btn-sm" onClick={o}><Icon n="plus" size={13} />{t('Add track')}</button>}>{(close) => TRACK_KINDS.map(([k, n]) => <button key={k} type="button" onClick={() => { addTrackOf(k); close(); }}><Icon n={TYPE_ICON[k]} size={15} />{t(n)}</button>)}</Menu>;

/* ---------- Timeline ---------- */
export function Timeline() {
  const p = useStudio((s) => s.project)!, zoom = useStudio((s) => s.zoom), ruler = useStudio((s) => s.ruler), range = useStudio((s) => s.range), auto = useStudio((s) => s.automation), takes = useStudio((s) => s.takesOpen);
  const box = useRef<HTMLDivElement>(null), head = useRef<HTMLDivElement>(null), play = useRef<HTMLDivElement>(null), rc = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState<View>({ left: 0, width: 1000 }), [drop, setDrop] = useState(false);
  const HW = typeof window !== 'undefined' && window.innerWidth < 720 ? 118 : 196;
  const len = Math.max(projectEnd(p) + barSec(p) * 8, 60, view.width / zoom), W = len * zoom;
  const onScroll = useCallback(() => { const b = box.current; if (b) setView({ left: b.scrollLeft, width: b.clientWidth - HW }); }, [HW]);
  useEffect(() => { const b = box.current!, ro = new ResizeObserver(onScroll); ro.observe(b); onScroll(); return () => ro.disconnect(); }, [onScroll]);
  // Keep the point under the cursor fixed while zooming.
  const anchor = useRef<{ t: number; x: number } | null>(null);
  useLayoutEffect(() => { const b = box.current!; if (anchor.current) { b.scrollLeft = anchor.current.t * zoom - anchor.current.x; anchor.current = null; } onScroll(); }, [zoom, onScroll]);
  useEffect(() => { const b = box.current!; const f = (e: WheelEvent) => { if (!(e.ctrlKey || e.metaKey)) return; e.preventDefault(); const x = e.clientX - b.getBoundingClientRect().left - HW, z = S().zoom; anchor.current = { t: (b.scrollLeft + x) / z, x }; S().set({ zoom: clamp(z * Math.exp(-e.deltaY * 0.0022), 4, 4000) }); }; b.addEventListener('wheel', f, { passive: false }); return () => b.removeEventListener('wheel', f); }, [HW]);
  useFrame(() => {
    const x = engine.displayPosition() * S().zoom, b = box.current;
    if (play.current) play.current.style.transform = `translateX(${x}px)`;
    if (b && S().playing && engine.live.playing && (x < b.scrollLeft || x > b.scrollLeft + b.clientWidth - HW - 40)) b.scrollLeft = Math.max(0, x - 60);
  });
  // Ruler
  useLayoutEffect(() => {
    const c = prep(rc.current);
    if (!c) return;
    const { g, w } = c;
    g.font = '10px JetBrains Mono Variable, monospace';
    const line = (x: number, h: number, col: string) => { g.fillStyle = col; g.fillRect(Math.round(x), RULER - h, 1, h); };
    if (ruler === 'bars') {
      const bar = barSec(p), bt = bar / p.timeSig[0]; let every = 1; while (bar * every * zoom < 46) every *= 2;
      for (let i = Math.max(0, Math.floor(view.left / zoom / bar)); i * bar * zoom < view.left + w; i++) { const x = i * bar * zoom - view.left; if (i % every === 0) { line(x, 18, '#5a656f'); g.fillStyle = '#b3bdc5'; g.fillText(`${i + 1}`, x + 4, RULER - 8); } if (bt * zoom > 12) for (let k = 1; k < p.timeSig[0]; k++) line(x + k * bt * zoom, 7, '#3f484f'); }
    } else {
      const s = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300].find((q) => q * zoom > 62) ?? 600;
      for (let i = Math.floor(view.left / zoom / s); i * s * zoom < view.left + w; i++) { const x = i * s * zoom - view.left; line(x, 18, '#5a656f'); g.fillStyle = '#b3bdc5'; g.fillText(clock(i * s, s < 1 ? 2 : 0), x + 4, RULER - 8); for (let k = 1; k < 5; k++) line(x + (k * s * zoom) / 5, 6, '#3f484f'); }
    }
  }, [view, zoom, p.tempo, p.timeSig, ruler]);
  const tAt = (e: { clientX: number }) => (e.clientX - box.current!.getBoundingClientRect().left - HW + box.current!.scrollLeft) / zoom;
  const rulerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const a = tAt(e), key = `g:${uid()}`; let moved = false;
    const move = (ev: PointerEvent) => { const b = tAt(ev); if (!moved && Math.abs(b - a) * zoom < 5) return; moved = true; const [x, y] = [snapTime(Math.min(a, b), ev.altKey), snapTime(Math.max(a, b), ev.altKey)]; if (y > x) edit((q) => ({ ...q, loop: { on: true, start: x, end: y } }), key); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); if (!moved) seek(snapTime(a, e.altKey)); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const laneDown = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return;
    const a = tAt(e); let moved = false;
    S().set({ track: id, clips: [], range: null });
    const move = (ev: PointerEvent) => { const b = tAt(ev); if (!moved && Math.abs(b - a) * zoom < 5) return; moved = true; const [x, y] = [snapTime(Math.min(a, b), ev.altKey), snapTime(Math.max(a, b), ev.altKey)]; S().set({ range: y > x ? [x, y] : null }); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); if (!moved) seek(snapTime(a, e.altKey)); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const grid = useMemo(() => { const b = beatSec(p) * (4 / p.timeSig[1]) * zoom, bar = barSec(p) * zoom; const k = b < 9 ? bar : b; return k < 6 ? undefined : { backgroundImage: `repeating-linear-gradient(90deg, #ffffff12 0 1px, transparent 1px ${bar}px)${b >= 9 ? `, repeating-linear-gradient(90deg, #ffffff08 0 1px, transparent 1px ${b}px)` : ''}` }; }, [p.tempo, p.timeSig, zoom]);
  const heightOf = (x: Track) => ROW + (auto[x.id] ? LANE : 0) + (takes[x.id] ? x.takes.length * TAKE : 0);
  return (
    <div dir="ltr" ref={box} onScroll={onScroll} className={`relative flex-1 min-h-0 overflow-auto bg-bg ${drop ? 'outline-2 outline-brass -outline-offset-2' : ''}`} data-testid="timeline"
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrop(true); } }} onDragLeave={() => setDrop(false)}
      onDrop={(e) => { e.preventDefault(); setDrop(false); const id = (e.target as HTMLElement).closest<HTMLElement>('[data-track]')?.dataset.track; void importFiles([...e.dataTransfer.files], snapTime(Math.max(0, tAt(e))), id); }}>
      <div style={{ width: W + HW, minHeight: '100%' }} className="relative">
        <div className="sticky top-0 z-30 flex bg-panel border-b border-line" style={{ height: RULER }}>
          <div ref={head} className="sticky left-0 z-10 bg-panel border-e border-line flex items-center gap-1 px-2" style={{ width: HW }}><AddTrackMenu /></div>
          <div className="relative flex-1 cursor-pointer touch-none" onPointerDown={rulerDown} data-testid="ruler">
            {p.loop.end > p.loop.start && <div className={`absolute bottom-0 h-[18px] ${p.loop.on ? 'bg-brass/35 border-x-2 border-brass' : 'bg-white/8 border-x border-faint'}`} style={{ left: p.loop.start * zoom, width: (p.loop.end - p.loop.start) * zoom }} />}
            <canvas ref={rc} className="sticky block pointer-events-none" style={{ left: HW, width: view.width, height: RULER }} aria-hidden />
            {p.markers.map((m) => <Menu key={m.id} w={230} button={(o) => <button type="button" className="absolute top-0.5 text-[11px] bg-cool text-[#08202e] rounded-sm px-1 max-w-32 truncate font-semibold" style={{ left: m.t * zoom, ...(m.length ? { width: m.length * zoom, maxWidth: 'none', textAlign: 'start' } : {}) }} onPointerDown={(e) => e.stopPropagation()} onClick={o}>{m.name}</button>}>{(close) => { const set = (x: Partial<typeof m>) => edit((q) => ({ ...q, markers: q.markers.map((k) => (k.id === m.id ? { ...k, ...x } : k)) }), `mk${m.id}`); return <div className="p-2 space-y-2" onPointerDown={(e) => e.stopPropagation()}><input className="field w-full" aria-label={t('Marker name')} value={m.name} onChange={(e) => set({ name: e.target.value })} onKeyDown={(e) => e.stopPropagation()} /><Slider label={t('Section length (bars)')} min={0} max={32} value={(m.length ?? 0) / barSec(p)} onChange={(v) => set({ length: v ? v * barSec(p) : undefined })} /><button type="button" onClick={() => { seek(m.t); close(); }}>{t('Go to marker')}</button><button type="button" className="btn-danger" onClick={() => { edit((q) => ({ ...q, markers: q.markers.filter((k) => k.id !== m.id) })); close(); }}>{t('Delete')}</button></div>; }}</Menu>)}
          </div>
        </div>
        {p.tracks.map((x) => (
          <div key={x.id} className="flex" style={{ height: heightOf(x) }} data-track-row={x.name}>
            <div className="sticky left-0 z-20 shrink-0" style={{ width: HW }}><Header x={x} w={HW} /></div>
            <div className="relative flex-1 border-b border-line" data-track={x.id}>
              <div className="relative touch-pan-x" style={{ height: ROW - 1, ...grid }} data-track={x.id} onPointerDown={(e) => laneDown(e, x.id)} onDoubleClick={(e) => { if (isMidiTrack(x) && !(e.target as HTMLElement).closest('[data-clip]')) newClipAt(x.id, tAt(e)); }}>
                {range && S().track === x.id && <div className="absolute inset-y-0 bg-cool/20 border-x border-cool pointer-events-none" style={{ left: range[0] * zoom, width: (range[1] - range[0]) * zoom }} />}
                {x.clips.filter((c) => clipEnd(c) * zoom > view.left - 200 && c.start * zoom < view.left + view.width + 200 || S().clips.includes(c.id)).map((c) => <ClipView key={c.id} c={c} track={x} zoom={zoom} view={view} p={p} />)}
              </div>
              {auto[x.id] && <div className="border-t border-line/60 pt-[2px]" style={{ height: LANE }}><LaneView owner={x.id} target={auto[x.id]!} zoom={zoom} color={x.color} p={p} width={W} /></div>}
              {takes[x.id] && <TakeLane x={x} zoom={zoom} view={view} />}
            </div>
          </div>
        ))}
        {!p.tracks.length && <div className="sticky left-0 w-fit mx-auto pt-16 px-8 text-center text-dim space-y-3"><p>{t('Drop audio or MIDI files here, or add a track to start recording.')}</p><AddTrackMenu /></div>}
        <div ref={play} className="absolute top-0 bottom-0 w-px bg-white z-20 pointer-events-none" style={{ left: HW }} data-testid="playhead"><div className="sticky top-[34px] w-0 h-0 -ml-[5px] border-x-[5.5px] border-x-transparent border-t-[9px] border-t-white" /></div>
      </div>
    </div>
  );
}
export { clearRange, findClip, mapTrack };

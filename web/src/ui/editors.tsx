import { useEffect, useMemo, useRef, useState } from 'react';
import { clamp } from '../dsp/util.ts';
import { noteName, NOTE_NAMES, SCALES } from '../dsp/pitch.ts';
import type { ParamDef } from '../dsp/effects.ts';
import type { PitchNote, PitchTrack } from '../dsp/pitch.ts';
import { hzToMidi } from '../dsp/util.ts';
import { engine } from '../engine/client.ts';
import { DRUM_PADS, INSTRUMENTS, INSTRUMENT_PRESETS } from '../engine/instruments.ts';
import { beatSec, findClip, mapClip, mapTrack, patternNotes, quantize, uid } from '../model/project.ts';
import type { AudioClip, DrumPattern, InstrumentType, MidiClip, MidiNote, PitchEdit, Track } from '../model/types.ts';
import { getPcm, importFile } from '../storage/media.ts';
import { runJob } from '../engine/jobs.ts';
import { applyPitch, canAB, declickClip, job, pitchSource, printFx, revertClip, spectralCut, stretchClip, transposeClip } from '../state/processing.ts';
import { edit, report, toast, useStudio } from '../state/studio.ts';
import { exportMidi } from '../state/actions.ts';
import { DRUM_PATTERNS } from '../content/patterns.ts';
import { t } from '../i18n/index.ts';
import { Icon, IconBtn, Menu, NumField, Param, prep, Slider, Switch, useFrame } from './kit.tsx';

const setClip = (id: string, f: (c: MidiClip) => MidiClip, key?: string) => edit((p) => mapClip(p, id, (c) => f(c as MidiClip)), key);
const GRIDS: [number, string][] = [[1, '1/4'], [0.5, '1/8'], [1 / 3, '1/8 T'], [0.25, '1/16'], [1 / 6, '1/16 T'], [0.125, '1/32']];

/* ---------- Piano roll ---------- */
export function PianoRoll({ c, track, h }: { c: MidiClip; track: Track; h: number }) {
  const p = useStudio((s) => s.project)!, b = beatSec(p);
  const [zx, setZx] = useState(64), [grid, setGrid] = useState(0.25), [sel, setSel] = useState<Set<string>>(new Set()), [strength, setStrength] = useState(100);
  const NH = 14, LO = 21, HI = 108, KW = 46, VH = 54, H = (HI - LO + 1) * NH, beats = c.duration / b, W = beats * zx;
  const box = useRef<HTMLDivElement>(null), svg = useRef<SVGSVGElement>(null), ph = useRef<HTMLDivElement>(null), lastDur = useRef(0.5);
  useEffect(() => { const m = c.notes.length ? c.notes.reduce((s, n) => s + n.pitch, 0) / c.notes.length : 60; box.current!.scrollTop = (HI - m) * NH - h / 2 + 40; }, [c.id]);
  useFrame(() => { if (ph.current) ph.current.style.transform = `translateX(${((engine.displayPosition() - c.start) / b) * zx}px)`; });
  const at = (e: { clientX: number; clientY: number }) => { const r = svg.current!.getBoundingClientRect(); return { b: (e.clientX - r.left) / zx, n: HI - Math.floor((e.clientY - r.top) / NH) }; };
  const snap = (v: number, alt = false) => (alt ? v : Math.round(v / grid) * grid);
  const preview = (n: number) => { void engine.noteOn(track.id, n, 0.7); setTimeout(() => engine.noteOff(track.id, n), 220); };
  const write = (f: (n: MidiNote[]) => MidiNote[], key?: string) => setClip(c.id, (q) => ({ ...q, notes: f(q.notes) }), key);
  const drag = (e: React.PointerEvent, move: (ev: PointerEvent) => void, end?: () => void) => { e.preventDefault(); e.stopPropagation(); const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); end?.(); }; window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); };
  const noteDown = (e: React.PointerEvent, n: MidiNote, size: boolean) => {
    if (e.button === 2) return;
    const s = e.shiftKey ? new Set([...sel, n.id]) : sel.has(n.id) ? sel : new Set([n.id]);
    setSel(s); preview(n.pitch); svg.current!.focus({ preventScroll: true });
    const base = c.notes, a = at(e), key = `g:${uid()}`; let lp = n.pitch;
    drag(e, (ev) => { const q = at(ev), db = q.b - a.b, dn = q.n - a.n;
      if (size) { const d = Math.max(grid / 2, snap(n.dur + db, ev.altKey)) - n.dur; lastDur.current = n.dur + d; write(() => base.map((x) => (s.has(x.id) ? { ...x, dur: Math.max(0.03, x.dur + d) } : x)), key); }
      else { const d = snap(n.start + db, ev.altKey) - n.start, lim = Math.min(...base.filter((x) => s.has(x.id)).map((x) => x.start)); if (n.pitch + dn !== lp) { lp = n.pitch + dn; preview(lp); } write(() => base.map((x) => (s.has(x.id) ? { ...x, start: x.start + Math.max(d, -lim), pitch: clamp(x.pitch + dn, 0, 127) } : x)), key); } });
  };
  const bgDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    svg.current!.focus({ preventScroll: true });
    const a = at(e);
    if (e.shiftKey) { drag(e, (ev) => { const q = at(ev), [x0, x1] = [Math.min(a.b, q.b), Math.max(a.b, q.b)], [n0, n1] = [Math.min(a.n, q.n), Math.max(a.n, q.n)]; setSel(new Set(c.notes.filter((n) => n.start < x1 && n.start + n.dur > x0 && n.pitch >= n0 && n.pitch <= n1).map((n) => n.id))); }); return; }
    const start = Math.max(0, Math.floor(a.b / grid + 1e-6) * grid);
    if (start >= beats) return;
    const n: MidiNote = { id: uid(), pitch: a.n, start, dur: lastDur.current, vel: 0.8 }, key = `g:${uid()}`;
    write((q) => [...q, n], key); setSel(new Set([n.id])); preview(n.pitch);
    drag(e, (ev) => { const d = Math.max(grid, snap(at(ev).b - start, ev.altKey)); if (Math.abs(ev.clientX - e.clientX) > 6) { lastDur.current = d; write((q) => q.map((x) => (x.id === n.id ? { ...x, dur: d } : x)), key); } });
  };
  const key = (e: React.KeyboardEvent) => {
    const mv = (db: number, dn: number) => write((q) => q.map((x) => (sel.has(x.id) ? { ...x, start: Math.max(0, x.start + db), pitch: clamp(x.pitch + dn, 0, 127) } : x)), `mv${c.id}`);
    const f: Record<string, () => void> = { Delete: () => { write((q) => q.filter((x) => !sel.has(x.id))); setSel(new Set()); }, Backspace: () => { write((q) => q.filter((x) => !sel.has(x.id))); setSel(new Set()); }, ArrowUp: () => mv(0, e.shiftKey ? 12 : 1), ArrowDown: () => mv(0, e.shiftKey ? -12 : -1), ArrowLeft: () => mv(-grid, 0), ArrowRight: () => mv(grid, 0) };
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyA') { e.preventDefault(); e.stopPropagation(); setSel(new Set(c.notes.map((n) => n.id))); } else if (f[e.key] && sel.size) { e.preventDefault(); e.stopPropagation(); f[e.key](); }
  };
  const white = (n: number) => ![1, 3, 6, 8, 10].includes(n % 12);
  const cur = c.notes.filter((n) => sel.has(n.id));
  return (
    <div className="flex flex-col min-h-0" style={{ height: h }}>
      <div className="flex flex-wrap items-center gap-2 px-2 py-1.5 border-b border-line">
        <label className="flex items-center gap-1.5 label">{t('Grid')}<select className="field !min-h-6 !py-0" value={grid} onChange={(e) => setGrid(+e.target.value)}>{GRIDS.map(([v, n]) => <option key={n} value={v}>{n}</option>)}</select></label>
        <button type="button" className="btn btn-sm" onClick={() => write((q) => quantize(q, grid, strength / 100, sel.size ? sel : undefined))}>{t('Quantize')}</button><NumField label={t('Quantize strength %')} value={strength} min={0} max={100} d={0} w={52} onChange={setStrength} /><span className="label">%</span>
        <label className="flex items-center gap-1.5 label">{t('Loop content')}<select className="field !min-h-6 !py-0" value={c.loopBeats ?? 0} onChange={(e) => setClip(c.id, (q) => ({ ...q, loopBeats: +e.target.value || undefined }))}><option value={0}>{t('Off')}</option>{[1, 2, 4, 8, 16].map((v) => <option key={v} value={v}>{t('{n} beats', { n: v })}</option>)}</select></label>
        {cur.length > 0 && <label className="flex items-center gap-1.5 label">{t('Velocity')}<input type="range" min={0.05} max={1} step={0.01} value={cur[0].vel} className="accent-(--color-brass) w-24" onChange={(e) => write((q) => q.map((x) => (sel.has(x.id) ? { ...x, vel: +e.target.value } : x)), `vel${c.id}`)} /></label>}
        <div className="flex-1" /><IconBtn n="plus" sm label={t('Zoom in')} onClick={() => setZx(Math.min(400, zx * 1.4))} /><button type="button" className="btn btn-sm btn-icon" aria-label={t('Zoom out')} onClick={() => setZx(Math.max(12, zx / 1.4))}>−</button>
        <span className="text-faint text-[11px] max-lg:hidden">{t('Click to add a note, drag to move, Shift-drag to select, right-click to delete')}</span>
      </div>
      <div ref={box} className="flex-1 min-h-0 overflow-auto relative" dir="ltr">
        <div className="flex relative" style={{ width: W + KW, height: H }}>
          <div className="sticky left-0 z-10 shrink-0 bg-panel" style={{ width: KW }}>{Array.from({ length: HI - LO + 1 }, (_, i) => HI - i).map((n) => <button type="button" tabIndex={-1} key={n} className={`block w-full text-end pe-1 text-[9.5px] border-b border-black/40 ${white(n) ? 'bg-[#cfd5da] text-[#30373d]' : 'bg-[#22272c] text-[#8b959e]'}`} style={{ height: NH }} onPointerDown={() => preview(n)}>{n % 12 === 0 || !white(n) ? (n % 12 === 0 ? noteName(n) : '') : ''}</button>)}</div>
          <svg ref={svg} width={W} height={H} tabIndex={0} role="application" aria-label={t('Piano roll with {n} notes. Arrow keys move the selection, Delete removes it.', { n: c.notes.length })} className="touch-none outline-none" onPointerDown={bgDown} onKeyDown={key} onContextMenu={(e) => e.preventDefault()}>
            <defs><pattern id={`k${c.id}`} width="10" height={NH * 12} patternUnits="userSpaceOnUse">{Array.from({ length: 12 }, (_, i) => { const n = (((HI - i) % 12) + 12) % 12; return <rect key={i} y={i * NH} width="10" height={NH - 0.6} fill={white(n) ? '#20252a' : '#191d21'} />; })}</pattern></defs>
            <rect width={W} height={H} fill={`url(#k${c.id})`} y={0} />
            {Array.from({ length: Math.min(4000, Math.floor(beats / grid) + 1) }, (_, i) => <line key={i} x1={i * grid * zx} x2={i * grid * zx} y1={0} y2={H} stroke={Math.abs((i * grid) % (p.timeSig[0] * (4 / p.timeSig[1]))) < 1e-6 ? '#55606a' : Math.abs((i * grid) % 1) < 1e-6 ? '#343c43' : '#272d32'} />)}
            {c.loopBeats && <rect x={c.loopBeats * zx} width={Math.max(0, W - c.loopBeats * zx)} height={H} fill="#0007" pointerEvents="none" />}
            {c.notes.map((n) => <g key={n.id} onContextMenu={(e) => { e.preventDefault(); write((q) => q.filter((x) => x.id !== n.id)); }}><rect x={n.start * zx} y={(HI - n.pitch) * NH + 1} width={Math.max(4, n.dur * zx - 1)} height={NH - 2} rx={2} fill={sel.has(n.id) ? '#fff' : track.color} opacity={0.45 + n.vel * 0.55} className="cursor-move" onPointerDown={(e) => noteDown(e, n, false)}><title>{noteName(n.pitch)}</title></rect><rect x={(n.start + n.dur) * zx - 7} y={(HI - n.pitch) * NH + 1} width={7} height={NH - 2} fill="transparent" className="cursor-ew-resize" onPointerDown={(e) => noteDown(e, n, true)} />{n.dur * zx > 28 && <text x={n.start * zx + 3} y={(HI - n.pitch) * NH + 11} fontSize={9.5} fill="#0d1012" pointerEvents="none">{noteName(n.pitch)}</text>}</g>)}
          </svg>
          <div ref={ph} className="absolute top-0 bottom-0 w-px bg-white/80 pointer-events-none" style={{ left: KW }} />
        </div>
        <div className="sticky bottom-0 bg-well border-t border-line z-10" style={{ width: W + KW, height: VH, paddingLeft: KW }}><span className="sticky left-1 text-[10px] text-faint">{t('Velocity')}</span><svg width={W} height={VH} className="absolute top-0 touch-none" style={{ left: KW }} aria-hidden>{c.notes.map((n) => <g key={n.id} className="cursor-ns-resize" onPointerDown={(e) => { const y0 = e.clientY, v0 = n.vel, key = `g:${uid()}`, ids = sel.has(n.id) ? sel : new Set([n.id]), base = c.notes; drag(e, (ev) => { const d = (y0 - ev.clientY) / (VH - 8); write(() => base.map((x) => (ids.has(x.id) ? { ...x, vel: clamp((x.id === n.id ? v0 : x.vel) + d, 0.02, 1) } : x)), key); }); }}><rect x={n.start * zx} width={9} y={0} height={VH} fill="transparent" /><rect x={n.start * zx + 1} width={3} y={(1 - n.vel) * (VH - 6) + 3} height={n.vel * (VH - 6)} fill={sel.has(n.id) ? '#fff' : track.color} /></g>)}</svg></div>
      </div>
    </div>
  );
}

/* ---------- Step sequencer ---------- */
export function StepSequencer({ c, track, h }: { c: MidiClip; track: Track; h?: number }) {
  const pt = c.pattern!, p = useStudio((s) => s.project)!, b = beatSec(p), cur = useRef<HTMLDivElement>(null), paint = useRef<number | null>(null);
  const set = (f: (q: DrumPattern) => DrumPattern, key?: string) => setClip(c.id, (q) => ({ ...q, pattern: f(q.pattern!) }), key);
  useEffect(() => { const u = () => { paint.current = null; }; window.addEventListener('pointerup', u); return () => window.removeEventListener('pointerup', u); }, []);
  const [step, setStep] = useState(-1);
  useFrame(() => { const t0 = engine.displayPosition() - c.start, s = engine.live.playing && t0 >= 0 && t0 < c.duration ? Math.floor((t0 / b) * pt.stepsPerBeat) % pt.steps : -1; if (s !== step) setStep(s); });
  const rows = Object.keys(pt.rows).map(Number), unused = DRUM_PADS.filter((d) => !rows.includes(d.pitch));
  const hit = (n: number, i: number, v: number) => { set((q) => ({ ...q, rows: { ...q.rows, [n]: Object.assign([...(q.rows[n] ?? [])], { [i]: v }) } }), `st${c.id}`); if (v) { void engine.noteOn(track.id, n, v); } };
  const custom = async (n: number, f?: File) => { if (!f) return; try { const m = await importFile(f, f.name); edit((q) => mapTrack({ ...q, media: { ...q.media, [m.id]: m } }, track.id, (x) => ({ ...x, instrument: { ...x.instrument!, pads: { ...x.instrument!.pads, [n]: m.id } } }))); } catch (e) { report(e); } };
  return (
    <div className="overflow-auto p-2 space-y-2" style={{ height: h }} ref={cur}>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1.5 label">{t('Steps')}<select className="field !min-h-7 !py-0" value={pt.steps} onChange={(e) => set((q) => { const n = +e.target.value; return { ...q, steps: n, rows: Object.fromEntries(Object.entries(q.rows).map(([k, r]) => [k, Array.from({ length: n }, (_, i) => r[i] ?? (n > q.steps ? r[i % q.steps] ?? 0 : 0))])) }; })}>{[8, 12, 16, 24, 32, 48, 64].map((n) => <option key={n}>{n}</option>)}</select></label>
        <label className="flex items-center gap-1.5 label">{t('Resolution')}<select className="field !min-h-7 !py-0" value={pt.stepsPerBeat} onChange={(e) => set((q) => ({ ...q, stepsPerBeat: +e.target.value }))}><option value={2}>1/8</option><option value={3}>1/8 T</option><option value={4}>1/16</option><option value={6}>1/16 T</option><option value={8}>1/32</option></select></label>
        <div className="w-32"><Slider label={t('Swing')} value={pt.swing} min={0} max={100} unit="%" onChange={(v) => set((q) => ({ ...q, swing: v }), `sw${c.id}`)} /></div>
        <Menu w={220} button={(o) => <button type="button" className="btn btn-sm" onClick={o}>{t('Pattern library')}</button>}>{(close) => DRUM_PATTERNS.map((d) => <button key={d.name} type="button" onClick={() => { set(() => d.pattern); close(); }}><span className="flex-1">{t(d.name)}</span><span className="mono text-faint">{d.bpm}</span></button>)}</Menu>
        <button type="button" className="btn btn-sm" onClick={() => set((q) => ({ ...q, rows: Object.fromEntries(Object.entries(q.rows).map(([k, r]) => [k, r.map((v, i) => (+k === 36 || +k === 38 ? (Math.random() < 0.08 ? (v ? 0 : 0.5) : v) : Math.random() < 0.18 ? (v ? 0 : 0.55) : v ? clamp(v + (Math.random() - 0.5) * 0.3, 0.3, 1) : 0))])) }))}>{t('Variation')}</button>
        <button type="button" className="btn btn-sm" onClick={() => set((q) => ({ ...q, rows: Object.fromEntries(Object.keys(q.rows).map((k) => [k, Array(q.steps).fill(0)])) }))}>{t('Clear')}</button>
        <button type="button" className="btn btn-sm" onClick={() => setClip(c.id, (q) => ({ ...q, notes: patternNotes(q.pattern!).map((n) => ({ ...n, id: uid() })), loopBeats: q.pattern!.steps / q.pattern!.stepsPerBeat, pattern: undefined }))}>{t('Convert to piano roll')}</button>
      </div>
      <div dir="ltr" className="w-fit space-y-1" role="grid" aria-label={t('Step sequencer')}>{rows.map((n) => { const nm = DRUM_PADS.find((d) => d.pitch === n)?.name ?? noteName(n), own = track.instrument?.pads?.[n]; return (
        <div key={n} className="flex gap-1 items-center" role="row"><div className="w-36 flex items-center gap-0.5 shrink-0"><button type="button" className="btn btn-sm flex-1 !justify-start truncate" onPointerDown={() => void engine.noteOn(track.id, n, 0.9)} title={own ? p.media[own]?.name : t(nm)}>{own ? p.media[own]?.name : t(nm)}</button>
          <Menu w={200} button={(o) => <IconBtn n="more" sm label={t('{name} options', { name: t(nm) })} className="btn-ghost !w-6" onClick={o} />}>{(close) => <><label className="flex px-2 py-1.5 cursor-pointer rounded hover:bg-hover">{t('Load custom sample')}<input type="file" accept="audio/*" className="sr-only" onChange={(e) => { void custom(n, e.target.files?.[0]); close(); }} /></label>{own && <button type="button" onClick={() => { edit((q) => mapTrack(q, track.id, (x) => { const { [n]: _, ...pads } = x.instrument!.pads!; return { ...x, instrument: { ...x.instrument!, pads } }; })); close(); }}>{t('Use built-in sound')}</button>}<button type="button" onClick={() => { set((q) => { const r = { ...q.rows }; delete r[n]; return { ...q, rows: r }; }); close(); }}>{t('Remove row')}</button></>}</Menu></div>
          {Array.from({ length: pt.steps }, (_, i) => { const v = pt.rows[n][i] ?? 0; return <button key={i} type="button" role="gridcell" aria-pressed={v > 0} aria-label={`${t(nm)} ${i + 1}`} className={`w-7 h-8 rounded-[4px] border touch-none ${i % pt.stepsPerBeat === 0 ? 'ms-1' : ''} ${step === i ? 'border-white' : 'border-transparent'}`} style={{ background: v ? `color-mix(in oklab, ${track.color} ${30 + v * 70}%, #20252a)` : Math.floor(i / pt.stepsPerBeat) % 2 ? '#252b30' : '#2e353b' }}
            onPointerDown={(e) => { if (e.button) return; (e.target as HTMLElement).releasePointerCapture?.(e.pointerId); const nv = e.shiftKey && v ? (v > 0.8 ? 0.35 : v > 0.5 ? 1 : 0.65) : v ? 0 : 0.85; paint.current = nv; hit(n, i, nv); }} onPointerEnter={(e) => { if (paint.current !== null && e.buttons) hit(n, i, paint.current); }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); hit(n, i, v ? 0 : 0.85); } }} />; })}
        </div>); })}</div>
      <div className="flex items-center gap-3">{unused.length > 0 && <Menu button={(o) => <button type="button" className="btn btn-sm" onClick={o}><Icon n="plus" size={13} />{t('Add row')}</button>}>{(close) => unused.map((d) => <button key={d.pitch} type="button" onClick={() => { set((q) => ({ ...q, rows: { ...q.rows, [d.pitch]: Array(q.steps).fill(0) } })); close(); }}>{t(d.name)}</button>)}</Menu>}<span className="text-faint text-[11.5px]">{t('Shift-click a step to change its velocity')}</span></div>
    </div>
  );
}

/* ---------- Instrument ---------- */
export function InstrumentPanel({ x }: { x: Track }) {
  const p = useStudio((s) => s.project)!, inst = x.instrument!, d = INSTRUMENTS[inst.type];
  const set = (f: (i: typeof inst) => typeof inst, key?: string) => edit((q) => mapTrack(q, x.id, (y) => ({ ...y, instrument: f(y.instrument!) })), key);
  const load = async (f?: File) => { if (!f) return; try { const m = await importFile(f, f.name); edit((q) => mapTrack({ ...q, media: { ...q.media, [m.id]: m } }, x.id, (y) => ({ ...y, instrument: { ...y.instrument!, mediaId: m.id } }))); } catch (e) { report(e); } };
  return (
    <div className="space-y-2.5">
      <div className="flex gap-2 flex-wrap">
        {x.type === 'instrument' && <select className="field" aria-label={t('Instrument')} value={inst.type} onChange={(e) => { const type = e.target.value as InstrumentType; set(() => ({ type, params: { ...INSTRUMENTS[type].defaults } })); }}>{(['synth', 'keys', 'piano', 'sampler'] as const).map((k) => <option key={k} value={k}>{t(INSTRUMENTS[k].name)}</option>)}</select>}
        <Menu button={(o) => <button type="button" className="btn" onClick={o}>{inst.preset ? t(inst.preset) : t('Presets')}</button>}>{(close) => INSTRUMENT_PRESETS.filter((q) => (q.type === 'drums') === (x.type === 'drum')).map((q) => <button key={q.name} type="button" onClick={() => { set((i) => ({ type: q.type, params: { ...INSTRUMENTS[q.type].defaults, ...q.params }, preset: q.name, pads: i.pads })); close(); }}>{t(q.name)}</button>)}</Menu>
        {inst.type === 'sampler' && <label className="btn cursor-pointer"><Icon n="folder" />{inst.mediaId ? (p.media[inst.mediaId]?.name ?? t('Sample')) : t('Load sample')}<input type="file" accept="audio/*" className="sr-only" onChange={(e) => void load(e.target.files?.[0])} /></label>}
      </div>
      {inst.type === 'sampler' && !inst.mediaId && <p className="label">{t('Load a sample to hear this instrument.')}</p>}
      <div className="flex flex-wrap gap-x-1 gap-y-2.5">{d.params.map((q: ParamDef) => <Param key={q.id} p={q} value={inst.params[q.id] ?? q.def} onChange={(v) => set((i) => ({ ...i, params: { ...i.params, [q.id]: v } }), `in${x.id}${q.id}`)} />)}</div>
    </div>
  );
}
const PC_KEYS = 'KeyA KeyW KeyS KeyE KeyD KeyF KeyT KeyG KeyY KeyH KeyU KeyJ KeyK KeyO KeyL KeyP Semicolon'.split(' ');
/** Playable keyboard: mouse, touch, computer keys, and Web MIDI where the browser supports it. */
export function Keyboard({ trackId }: { trackId: string }) {
  const [oct, setOct] = useState(4), [held, setHeld] = useState<Set<number>>(new Set()), [midi, setMidi] = useState(''), down = useRef(new Set<number>()), ref = useRef<HTMLDivElement>(null);
  const on = (n: number, v = 0.8) => { if (down.current.has(n)) return; down.current.add(n); setHeld(new Set(down.current)); void engine.noteOn(trackId, n, v).catch(report); };
  const off = (n: number) => { if (!down.current.delete(n)) return; setHeld(new Set(down.current)); engine.noteOff(trackId, n); };
  useEffect(() => () => { for (const n of down.current) engine.noteOff(trackId, n); down.current.clear(); }, [trackId]);
  const connect = async () => {
    if (!navigator.requestMIDIAccess) return toast(t('This browser does not support Web MIDI. Use the on-screen or computer keyboard, or try Chrome, Edge or Firefox.'), 'error');
    try { const a = await navigator.requestMIDIAccess(); const bind = () => { let n = 0; a.inputs.forEach((i) => { n++; i.onmidimessage = (e) => { const [st, k, v] = e.data ?? []; if (st >> 4 === 9 && v) on(k, v / 127); else if (st >> 4 === 8 || st >> 4 === 9) off(k); }; }); setMidi(n ? t('{n} MIDI inputs connected', { n }) : t('No MIDI device found')); }; a.onstatechange = bind; bind(); } catch { toast(t('MIDI access was denied'), 'error'); }
  };
  const base = (oct + 1) * 12, whites = Array.from({ length: 24 }, (_, i) => base + i).filter((n) => ![1, 3, 6, 8, 10].includes(n % 12));
  return (
    <div className="space-y-1.5">
      <div className="flex gap-2 items-center flex-wrap"><button type="button" className="btn btn-sm" onClick={() => setOct(Math.max(0, oct - 1))}>{t('Octave −')}</button><span className="mono">C{oct}</span><button type="button" className="btn btn-sm" onClick={() => setOct(Math.min(7, oct + 1))}>{t('Octave +')}</button><button type="button" className="btn btn-sm" onClick={connect}>{t('Connect MIDI keyboard')}</button><span className="label">{midi || t('Click here, then play with keys A–L')}</span></div>
      <div ref={ref} dir="ltr" tabIndex={0} role="application" aria-label={t('Musical keyboard. Press A to L on your computer keyboard to play.')} className="relative h-24 max-w-[720px] select-none touch-none rounded-md"
        onKeyDown={(e) => { const i = PC_KEYS.indexOf(e.code); if (i >= 0 && !e.ctrlKey && !e.metaKey) { e.preventDefault(); e.stopPropagation(); if (!e.repeat) on(base + i); } }} onKeyUp={(e) => { const i = PC_KEYS.indexOf(e.code); if (i >= 0) { e.stopPropagation(); off(base + i); } }} onBlur={() => [...down.current].forEach(off)}>
        <div className="flex h-full gap-px">{whites.map((n) => <button type="button" tabIndex={-1} key={n} aria-label={noteName(n)} className={`flex-1 rounded-b flex items-end justify-center pb-1 text-[10px] text-[#3d454c] ${held.has(n) ? 'bg-brass' : 'bg-[#dfe4e8]'}`} onPointerDown={(e) => { ref.current?.focus(); e.currentTarget.setPointerCapture(e.pointerId); on(n); }} onPointerUp={() => off(n)} onPointerCancel={() => off(n)}>{n % 12 === 0 ? noteName(n) : ''}</button>)}</div>
        {whites.map((w, i) => [1, 3, 6, 8, 10].includes((w + 1) % 12) && i < whites.length - 1 ? <button type="button" tabIndex={-1} key={w + 1} aria-label={noteName(w + 1)} className={`absolute top-0 h-[60%] rounded-b border border-black ${held.has(w + 1) ? 'bg-brass' : 'bg-[#181c20]'}`} style={{ left: `${((i + 1) / whites.length) * 100 - 1.9}%`, width: '3.8%' }} onPointerDown={(e) => { ref.current?.focus(); e.currentTarget.setPointerCapture(e.pointerId); on(w + 1); }} onPointerUp={() => off(w + 1)} onPointerCancel={() => off(w + 1)} /> : null)}
      </div>
    </div>
  );
}

/* ---------- Pitch editor ---------- */
const pitchCache = new Map<string, PitchTrack>();
export async function pitchOf(mediaId: string): Promise<PitchTrack | null> {
  const c = pitchCache.get(mediaId);
  if (c) return c;
  const r = await job(t('Analysing pitch'), 'pitchTrack', { pcm: await getPcm(mediaId) });
  if (r) pitchCache.set(mediaId, r);
  return r;
}
export const PITCH_DEFAULT = { key: 0, scale: 'Chromatic', amount: 100, retune: 60, humanize: 50, formant: true };
export function PitchEditor({ c, h = 300 }: { c: AudioClip; h?: number }) {
  const src = pitchSource(c), [tr, setTr] = useState<PitchTrack | null>(pitchCache.get(src) ?? null), [sel, setSel] = useState<string | null>(null);
  const saved = c.derived?.pitch, [e, setE] = useState<PitchEdit | null>(saved ?? null), [dirty, setDirty] = useState(false);
  const ref = useRef<HTMLCanvasElement>(null), drag = useRef<{ id: string; y: number; t0: number; moved: boolean } | null>(null);
  useEffect(() => { setTr(pitchCache.get(src) ?? null); setE(saved ?? null); setDirty(false); }, [c.id, src, saved]);
  const segment = async (track: PitchTrack, st = e?.settings ?? PITCH_DEFAULT) => { const { segmentNotes } = await import('../dsp/pitch.ts'); return segmentNotes(track, st.key, st.scale); };
  const analyse = async () => { try { const r = await pitchOf(src); if (!r) return; setTr(r); if (!e) { setE({ source: src, settings: PITCH_DEFAULT, notes: await segment(r) }); setDirty(true); } } catch (x) { report(x); } };
  const change = async (s: Partial<PitchEdit['settings']>) => {
    if (!e) return;
    const settings = { ...e.settings, ...s }; let notes = e.notes;
    if ('key' in s || 'scale' in s) { const { nearestScaleNote } = await import('../dsp/pitch.ts'); notes = notes.map((n) => (n.edited ? n : { ...n, target: nearestScaleNote(n.midi, settings.key, settings.scale) })); }
    setE({ ...e, settings, notes }); setDirty(true);
  };
  const setNote = (id: string, f: (n: PitchNote) => PitchNote) => { setE((q) => q && { ...q, notes: q.notes.map((n) => (n.id === id ? f(n) : n)) }); setDirty(true); };
  const notes = useMemo(() => (e?.notes ?? []).filter((n) => n.end > c.offset && n.start < c.offset + c.duration), [e, c.offset, c.duration]);
  const lo = notes.length ? Math.floor(Math.min(...notes.map((n) => Math.min(n.midi, n.target)))) - 3 : 55, hi = notes.length ? Math.ceil(Math.max(...notes.map((n) => Math.max(n.midi, n.target)))) + 3 : 72;
  useFrame(() => {
    const k = prep(ref.current);
    if (!k) return;
    const { g, w } = k, R = k.h / (hi - lo + 1), Y = (m: number) => (hi - m + 0.5) * R, X = (s: number) => ((s - c.offset) / c.duration) * w, sc = SCALES[e?.settings.scale ?? 'Chromatic'];
    for (let m = lo; m <= hi; m++) { const inS = sc.includes((((m - (e?.settings.key ?? 0)) % 12) + 12) % 12); g.fillStyle = inS ? '#20262b' : '#16191c'; g.fillRect(0, Y(m) - R / 2, w, R - 0.7); g.fillStyle = '#7d8892'; g.font = '10px JetBrains Mono Variable, monospace'; if (R > 9) g.fillText(noteName(m), 4, Y(m) + 3.5); }
    for (const n of notes) { g.fillStyle = n.id === sel ? '#ffffff55' : '#6fb0d840'; const x = X(n.start), nw = X(n.end) - x; g.fillRect(x, Y(n.midi) - R * 0.42, nw, R * 0.84); g.fillStyle = n.edited ? '#e0ac4c' : '#6cc18a'; g.fillRect(x, Y(n.target) - 2, nw, 4); }
    if (tr) { g.strokeStyle = '#a9d4ee'; g.lineWidth = 1.4; g.beginPath(); let pen = false; for (let i = Math.max(0, Math.floor(c.offset / tr.hop)), z = Math.min(tr.f0.length, Math.ceil((c.offset + c.duration) / tr.hop)); i < z; i++) { if (tr.f0[i] > 0 && tr.conf[i] > 0.6) { const x = X(i * tr.hop), y = Y(hzToMidi(tr.f0[i])); if (pen) g.lineTo(x, y); else g.moveTo(x, y); pen = true; } else pen = false; } g.stroke(); }
    const ph = engine.displayPosition() - c.start; if (ph >= 0 && ph <= c.duration) { g.fillStyle = '#fff'; g.fillRect((ph / c.duration) * w, 0, 1, k.h); }
  });
  const pick = (ev: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(), s = c.offset + ((ev.clientX - r.left) / r.width) * c.duration; return notes.find((n) => s >= n.start && s <= n.end) ?? null; };
  const cur = notes.find((n) => n.id === sel);
  if (!tr) return <div className="flex flex-col items-start gap-3 p-4"><p className="text-dim max-w-[60ch]">{t('Pitch analysis finds every sung note. Corrections are rendered to a new file; your original recording is never changed.')}</p><button type="button" className="btn btn-pri" onClick={analyse}>{saved ? t('Load pitch editor') : t('Analyse pitch')}</button></div>;
  const st = e?.settings ?? PITCH_DEFAULT;
  return (
    <div className="space-y-3">
      <canvas ref={ref} dir="ltr" className="w-full rounded-md touch-none cursor-ns-resize" style={{ height: h }} tabIndex={0} role="application" aria-label={t('Pitch editor with {n} notes. Left and right arrows select a note, up and down change its target.', { n: notes.length })}
        onPointerDown={(ev) => { const n = pick(ev); setSel(n?.id ?? null); if (n) { ev.currentTarget.setPointerCapture(ev.pointerId); drag.current = { id: n.id, y: ev.clientY, t0: n.target, moved: false }; } }}
        onPointerMove={(ev) => { const d = drag.current; if (!d) return; const R = ref.current!.clientHeight / (hi - lo + 1), v = d.t0 + (d.y - ev.clientY) / R; if (Math.abs(ev.clientY - d.y) > 3) d.moved = true; if (d.moved) setNote(d.id, (n) => ({ ...n, target: ev.shiftKey ? v : Math.round(v), edited: true })); }} onPointerUp={() => { drag.current = null; }}
        onKeyDown={(ev) => { const i = notes.findIndex((n) => n.id === sel); if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') { ev.preventDefault(); ev.stopPropagation(); setSel(notes[clamp(i + (ev.key === 'ArrowRight' ? 1 : -1), 0, notes.length - 1)]?.id ?? null); } if ((ev.key === 'ArrowUp' || ev.key === 'ArrowDown') && cur) { ev.preventDefault(); ev.stopPropagation(); setNote(cur.id, (n) => ({ ...n, target: Math.round(n.target) + (ev.key === 'ArrowUp' ? 1 : -1), edited: true })); } }} />
      <p className="label" aria-live="polite">{cur ? t('{a}: sung {c} cents off, target {b}', { a: noteName(cur.midi), b: noteName(cur.target), c: Math.round((cur.midi - Math.round(cur.midi)) * 100) }) : t('Drag a note up or down to change its target. Hold Shift for fine tuning.')}</p>
      <div className="flex flex-wrap gap-2">
        {([['Natural', { amount: 85, retune: 120, humanize: 80 }], ['Tight', { amount: 100, retune: 40, humanize: 40 }], ['Electronic', { amount: 100, retune: 0, humanize: 0 }]] as const).map(([n, s]) => <button key={n} type="button" className="btn btn-sm" onClick={() => change(s)}>{t(n)}</button>)}
        <label className="flex items-center gap-1.5 label">{t('Key')}<select className="field !min-h-7 !py-0" value={st.key} onChange={(x) => change({ key: +x.target.value })}>{NOTE_NAMES.map((n, i) => <option key={n} value={i}>{n}</option>)}</select></label>
        <label className="flex items-center gap-1.5 label">{t('Scale')}<select className="field !min-h-7 !py-0" value={st.scale} onChange={(x) => change({ scale: x.target.value })}>{Object.keys(SCALES).map((n) => <option key={n} value={n}>{t(n)}</option>)}</select></label>
        <label className="flex items-center gap-2 label"><Switch on={st.formant} label={t('Preserve formants')} onChange={(v) => change({ formant: v })} />{t('Preserve formants')}</label>
        {cur && <><button type="button" className="btn btn-sm" onClick={() => setNote(cur.id, (n) => ({ ...n, target: n.midi, edited: true }))}>{t('Leave note uncorrected')}</button><button type="button" className="btn btn-sm" onClick={async () => { const { nearestScaleNote } = await import('../dsp/pitch.ts'); setNote(cur.id, (n) => ({ ...n, target: nearestScaleNote(n.midi, st.key, st.scale), edited: false })); }}>{t('Reset note')}</button></>}
      </div>
      <div className="grid gap-4 sm:grid-cols-3 max-w-3xl"><Slider label={t('Correction amount')} value={st.amount} min={0} max={100} unit="%" onChange={(v) => change({ amount: v })} /><Slider label={t('Retune speed')} value={st.retune} min={0} max={400} step={5} unit=" ms" onChange={(v) => change({ retune: v })} /><Slider label={t('Humanize')} value={st.humanize} min={0} max={100} unit="%" onChange={(v) => change({ humanize: v })} /></div>
      <div className="flex gap-2 items-center flex-wrap"><button type="button" className="btn btn-pri" disabled={!e || !dirty} onClick={async () => { if (e) { await applyPitch(c.id, tr, { ...e, source: src }); setDirty(false); } }}>{t('Apply correction')}</button><ABButtons c={c} />{dirty && <span className="label">{t('Changes not applied yet')}</span>}</div>
    </div>
  );
}
export function ABButtons({ c }: { c: AudioClip }) {
  if (!c.derived) return null;
  const by = (v: boolean) => edit((p) => mapClip(p, c.id, (x) => ({ ...x, bypassProcessing: v } as AudioClip)));
  return <div className="flex gap-1 items-center flex-wrap">{canAB(c) && <><button type="button" aria-pressed={!!c.bypassProcessing} className={`btn btn-sm ${c.bypassProcessing ? 'on' : ''}`} onClick={() => by(true)}>{t('A: original')}</button><button type="button" aria-pressed={!c.bypassProcessing} className={`btn btn-sm ${!c.bypassProcessing ? 'on' : ''}`} onClick={() => by(false)}>{t('B: processed')}</button></>}<button type="button" className="btn btn-sm btn-ghost" onClick={() => revertClip(c.id)}>{t('Revert to original')}</button></div>;
}

/* ---------- Spectrogram ---------- */
export function Spectrogram({ c, h = 260 }: { c: AudioClip; h?: number }) {
  const [d, setD] = useState<{ data: Uint8Array; cols: number; bins: number; sr: number } | null>(null), [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null), [gain, setGain] = useState(-24), ref = useRef<HTMLCanvasElement>(null), st = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => { let on = true; setD(null); getPcm(c.mediaId).then((pcm) => { const a = Math.round(c.offset * pcm.sampleRate), b = Math.round((c.offset + Math.min(c.duration, c.loopLength ?? Infinity)) * pcm.sampleRate); return runJob('spectrogram', { pcm: { sampleRate: pcm.sampleRate, channels: pcm.channels.map((x) => x.slice(a, b)) }, cols: 700 }); }).then((r) => on && setD(r)).catch(report); return () => { on = false; }; }, [c.mediaId, c.offset, c.duration]);
  const FMAX = d ? d.sr / 2 : 24000, F = (y: number) => 40 * Math.pow(FMAX / 40, 1 - y);
  useEffect(() => {
    const cv = ref.current; if (!cv || !d) return;
    cv.width = d.cols; cv.height = 256; const g = cv.getContext('2d')!, im = g.createImageData(d.cols, 256);
    for (let y = 0; y < 256; y++) { const k = Math.min(d.bins - 1, Math.round((F(y / 255) / FMAX) * d.bins)); for (let x = 0; x < d.cols; x++) { const v = d.data[x * d.bins + k] / 255, i = (y * d.cols + x) * 4; im.data[i] = 255 * clamp(v * 2.1 - 0.5, 0, 1); im.data[i + 1] = 255 * clamp(v * 1.8 - 0.75, 0, 1); im.data[i + 2] = 255 * clamp(v < 0.45 ? v * 1.1 : 0.5 - (v - 0.45) * 1.2, 0.05, 1); im.data[i + 3] = 255; } }
    g.putImageData(im, 0, 0);
  }, [d]);
  const at = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) }; };
  const dur = Math.min(c.duration, c.loopLength ?? Infinity);
  return (
    <div className="space-y-2">
      <div className="relative" dir="ltr" style={{ height: h }}><canvas ref={ref} role="img" aria-label={t('Spectrogram of {name}', { name: c.name })} className="w-full h-full rounded-md bg-well touch-none cursor-crosshair" onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); st.current = at(e); setBox(null); }} onPointerMove={(e) => { if (!st.current) return; const q = at(e), a = st.current; setBox({ x0: Math.min(a.x, q.x), x1: Math.max(a.x, q.x), y0: Math.min(a.y, q.y), y1: Math.max(a.y, q.y) }); }} onPointerUp={() => { st.current = null; }} />
        {[100, 1000, 10000].map((f) => <span key={f} className="absolute left-1 mono text-[10px] text-white/70 pointer-events-none" style={{ top: `${(1 - Math.log(f / 40) / Math.log(FMAX / 40)) * 100}%` }}>{f >= 1000 ? `${f / 1000}k` : f}</span>)}{!d && <span className="absolute inset-0 grid place-items-center text-dim">{t('Computing spectrogram…')}</span>}
        {box && <div className="absolute border border-white bg-white/15 pointer-events-none" style={{ left: `${box.x0 * 100}%`, width: `${(box.x1 - box.x0) * 100}%`, top: `${box.y0 * 100}%`, height: `${(box.y1 - box.y0) * 100}%` }} />}</div>
      <div className="flex items-center gap-3 flex-wrap"><div className="w-44"><Slider label={t('Attenuation')} min={-60} max={-3} value={gain} unit=" dB" onChange={setGain} /></div><button type="button" className="btn" disabled={!box} onClick={async () => { if (box && await spectralCut(c.id, { t0: c.offset + box.x0 * dur, t1: c.offset + box.x1 * dur, f0: F(box.y1), f1: F(box.y0), gainDb: gain })) setBox(null); }}>{t('Attenuate selection')}</button><span className="label">{box ? `${(box.x0 * dur).toFixed(2)}–${(box.x1 * dur).toFixed(2)} s, ${Math.round(F(box.y1))}–${Math.round(F(box.y0))} Hz` : t('Drag a box around an unwanted sound')}</span></div>
    </div>
  );
}

/* ---------- Clip inspector ---------- */
export function ClipTools({ c }: { c: AudioClip }) {
  const p = useStudio((s) => s.project)!, m = p.media[c.mediaId], tr = findClip(p, c.id)?.track, [semi, setSemi] = useState(0), [ratio, setRatio] = useState(100);
  const set = (x: Partial<AudioClip>, key?: string) => edit((q) => mapClip(q, c.id, (y) => ({ ...y, ...x } as AudioClip)), key);
  const normalize = async () => { try { const pcm = await getPcm(c.mediaId), { peakDb } = await import('../dsp/restore.ts'), a = Math.round(c.offset * pcm.sampleRate), b = Math.round((c.offset + c.duration) * pcm.sampleRate), pk = peakDb(pcm.channels.map((x) => x.subarray(a, b))); if (pk < -100) return toast(t('The clip is silent')); set({ gain: clamp(-1 - pk, -60, 36) }); } catch (e) { report(e); } };
  return (
    <div className="space-y-3">
      {m && <p className="label mono" dir="ltr">{(m.sampleRate / 1000).toFixed(1)} kHz · {m.channels === 1 ? 'mono' : 'stereo'} · {m.duration.toFixed(2)} s{m.source === 'reference' ? ' · REF' : ''}</p>}
      <div className="grid grid-cols-3 gap-2">{([['Gain (dB)', 'gain', -60, 36], ['Fade in (s)', 'fadeIn', 0, c.duration - c.fadeOut], ['Fade out (s)', 'fadeOut', 0, c.duration - c.fadeIn]] as const).map(([n, k, a, b]) => <label key={k} className="label">{t(n)}<NumField label={t(n)} w={74} value={c[k]} min={a} max={b} onChange={(v) => set({ [k]: v }, `${k}${c.id}`)} /></label>)}</div>
      <div className="flex flex-wrap gap-1.5"><button type="button" className="btn btn-sm" onClick={normalize}>{t('Normalize to −1 dB')}</button><button type="button" className={`btn btn-sm ${c.muted ? 'on' : ''}`} aria-pressed={!!c.muted} onClick={() => set({ muted: !c.muted })}>{t('Mute clip')}</button><button type="button" aria-pressed={!!c.loopLength} className={`btn btn-sm ${c.loopLength ? 'on' : ''}`} onClick={() => set(c.loopLength ? { loopLength: undefined, duration: c.loopLength } : { loopLength: c.duration, duration: c.duration * 2 })}>{t('Loop clip')}</button><button type="button" className="btn btn-sm" onClick={() => void declickClip(c.id, 0.5)}>{t('Remove clicks')}</button>{tr && tr.fx.length > 0 && <button type="button" className="btn btn-sm" title={t('Render the track effects into this clip and bypass them on the track')} onClick={async () => { if (await printFx(c.id, tr.fx, 'Printed effects')) edit((q) => mapTrack(q, tr.id, (x) => ({ ...x, fx: x.fx.map((f) => ({ ...f, enabled: false })) })), 'print'); }}>{t('Print effects')}</button>}</div>
      <div className="flex items-end gap-2"><label className="label">{t('Transpose (semitones)')}<NumField label={t('Transpose (semitones)')} value={semi} min={-24} max={24} onChange={setSemi} /></label><button type="button" className="btn btn-sm" disabled={!semi} onClick={() => void transposeClip(c.id, semi)}>{t('Apply')}</button></div>
      <div className="flex items-end gap-2"><label className="label">{t('Speed (%)')}<NumField label={t('Speed (%)')} value={ratio} min={25} max={400} onChange={setRatio} /></label><button type="button" className="btn btn-sm" disabled={ratio === 100} onClick={() => { void stretchClip(c.id, 100 / ratio); setRatio(100); }}>{t('Apply')}</button><span className="label pb-1">{t('Pitch is kept')}</span></div>
      <ABButtons c={c} />
    </div>
  );
}
export function ClipPanel({ h }: { h: number }) {
  const p = useStudio((s) => s.project)!, id = useStudio((s) => s.editClip), f = id ? findClip(p, id) : null, [tab, setTab] = useState<'tools' | 'pitch' | 'spectrum'>('tools');
  if (!f) return <p className="p-6 text-dim">{t('Select a clip to edit it here.')}</p>;
  if (f.clip.kind === 'midi') return f.clip.pattern ? <StepSequencer c={f.clip} track={f.track} h={h} /> : <PianoRoll c={f.clip} track={f.track} h={h} />;
  const c = f.clip;
  return <div className="overflow-auto p-3" style={{ height: h }}><div className="flex gap-1 mb-3" role="tablist">{([['tools', 'Clip'], ['pitch', 'Pitch correction'], ['spectrum', 'Spectral edit']] as const).map(([k, n]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={`btn btn-sm ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{t(n)}</button>)}<span className="self-center px-2 font-semibold truncate" dir="auto">{c.name}</span></div>{tab === 'tools' ? <ClipTools key={c.id} c={c} /> : tab === 'pitch' ? <PitchEditor key={c.id} c={c} h={Math.max(160, h - 230)} /> : <Spectrogram key={c.id} c={c} h={Math.max(140, h - 130)} />}</div>;
}
export { exportMidi };

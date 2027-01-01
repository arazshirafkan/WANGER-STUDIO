import { useEffect, useId, useRef, useState, type ReactNode, type ButtonHTMLAttributes } from 'react';
import type { ParamDef } from '../dsp/effects.ts';
import { clamp, gainToDb } from '../dsp/util.ts';
import { t } from '../i18n/index.ts';

const PATHS: Record<string, string> = {
  play: 'M7 4l13 8-13 8z', pause: 'M6 4h4v16H6zM14 4h4v16h-4z', stop: 'M5 5h14v14H5z', rec: 'M12 5a7 7 0 100 14 7 7 0 000-14z', home: 'M5 5v14M19 5l-10 7 10 7z', loop: 'M4 12V9a3 3 0 013-3h11m0 0l-3-3m3 3l-3 3M20 12v3a3 3 0 01-3 3H6m0 0l3 3m-3-3l3-3',
  undo: 'M4 9h10a5 5 0 010 10h-3M4 9l4-4M4 9l4 4', redo: 'M20 9H10a5 5 0 000 10h3M20 9l-4-4M20 9l-4 4', plus: 'M12 5v14M5 12h14', x: 'M6 6l12 12M18 6L6 18', up: 'M6 15l6-6 6 6', down: 'M6 9l6 6 6-6', power: 'M12 4v8M7 7a7 7 0 1010 0', trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  metro: 'M8 3h8l4 18H4zM12 15l6-9', split: 'M12 3v18M4 7h5v10H4zM15 7h5v10h-5z', cursor: 'M6 3l12 10-6 1 3 6-3 1-3-6-3 4z', auto: 'M3 18l6-9 5 5 7-10', mic: 'M12 3a3 3 0 00-3 3v6a3 3 0 006 0V6a3 3 0 00-3-3zM6 11a6 6 0 0012 0M12 17v4', folder: 'M3 6h6l2 2h10v11H3z', wave: 'M3 12h2l2-7 4 15 4-18 3 13 1-3h2',
  vocal: 'M12 3a3 3 0 00-3 3v5a3 3 0 006 0V6a3 3 0 00-3-3zM7 11a5 5 0 0010 0M12 16v5M8 21h8', guitar: 'M20 4l-7 7M14 6l4 4M13 11c-2-2-4-1-5 0s-1 2-2 2.5C4 14 3 15 3.5 17.5S7 21 9 20s2-2 2.5-3S13 16 14 15s1-2-1-4z', drum: 'M4 9c0-2 4-3.5 8-3.5S20 7 20 9s-4 3.5-8 3.5S4 11 4 9zM4 9v7c0 2 4 3.5 8 3.5s8-1.5 8-3.5V9M15 6l5-4', fx: 'M4 6h10M18 6h2M4 12h3M11 12h9M4 18h8M16 18h4M16 4v4M9 10v4M14 16v4',
  mixer: 'M6 3v18M12 3v18M18 3v18M4 8h4M10 15h4M16 10h4', master: 'M3 17h4V9H3zM10 17h4V5h-4zM17 17h4v-6h-4zM3 21h18', ai: 'M4 5h16v11H10l-5 4v-4H4zM8 9h8M8 12h5', sounds: 'M9 18a3 3 0 11-3-3h3zm0-3V5l11-2v11M20 14a3 3 0 11-3 0h3', team: 'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20c0-4 3-6 6.5-6s6.5 2 6.5 6M16 4.5a3.5 3.5 0 010 6.5M18 14.5c2.5.7 3.5 2.7 3.5 5.5', export: 'M12 3v12M7 8l5-5 5 5M4 15v5h16v-5', learn: 'M3 5c4-1 7 0 9 2 2-2 5-3 9-2v13c-4-1-7 0-9 2-2-2-5-3-9-2zM12 7v13', gear: 'M12 9a3 3 0 100 6 3 3 0 000-6zM19 12l2-1-1-3-2.5.3-1.3-1.5.3-2.3-3-1-1.5 2-1.5-2-3 1 .3 2.3L6.5 8.3 4 8l-1 3 2 1-2 1 1 3 2.5-.3 1.3 1.5-.3 2.3 3 1 1.5-2 1.5 2 3-1-.3-2.3 1.3-1.5 2.5.3 1-3z',
  dash: 'M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z', star: 'M12 4l2.5 5.2 5.5.8-4 4 1 5.7-5-2.7-5 2.7 1-5.7-4-4 5.5-.8z', search: 'M10.5 4a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM15.5 15.5L21 21', more: 'M5 12h.01M12 12h.01M19 12h.01', head: 'M4 14v-2a8 8 0 0116 0v2M4 14h3v6H5a1 1 0 01-1-1zM20 14h-3v6h2a1 1 0 001-1z', copy: 'M8 8h12v12H8zM16 8V4H4v12h4', check: 'M5 12l5 5 9-11', takes: 'M3 6h18M3 12h12M3 18h15', dl: 'M12 4v11M7 10l5 5 5-5M4 20h16',
};
export function Icon({ n, size = 16, fill }: { n: string; size?: number; fill?: boolean }) {
  const solid = fill ?? ['play', 'pause', 'stop', 'rec'].includes(n);
  return <svg width={size} height={size} viewBox="0 0 24 24" fill={solid ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={n === 'more' ? 3 : 1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden className="shrink-0"><path d={PATHS[n]} /></svg>;
}
export function IconBtn({ n, label, on, rec, sm, className = '', ...p }: { n: string; label: string; on?: boolean; rec?: boolean; sm?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" title={label} aria-label={label} aria-pressed={on === undefined ? undefined : on} className={`btn btn-icon ${sm ? 'btn-sm' : ''} ${on ? (rec ? 'on-rec' : 'on') : ''} ${className}`} {...p}><Icon n={n} size={sm ? 14 : 16} /></button>;
}

/* ---------- Animation frame hub ---------- */
const frames = new Set<() => void>();
let running = false;
function loop() { frames.forEach((f) => f()); if (frames.size) requestAnimationFrame(loop); else running = false; }
export function useFrame(f: () => void) {
  const r = useRef(f);
  r.current = f;
  useEffect(() => { const g = () => r.current(); frames.add(g); if (!running) { running = true; requestAnimationFrame(loop); } return () => { frames.delete(g); }; }, []);
}
/** Size a canvas to its box at device resolution and return a cleared context. */
export function prep(c: HTMLCanvasElement | null): { g: CanvasRenderingContext2D; w: number; h: number } | null {
  if (!c) return null;
  const w = c.clientWidth, h = c.clientHeight, d = Math.min(2, window.devicePixelRatio || 1);
  if (!w || !h) return null;
  if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d); }
  const g = c.getContext('2d')!;
  g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, w, h);
  return { g, w, h };
}

/* ---------- Parameters ---------- */
export const toNorm = (p: ParamDef, v: number) => (p.log && p.min > 0 ? Math.log(v / p.min) / Math.log(p.max / p.min) : (v - p.min) / (p.max - p.min));
export const fromNorm = (p: ParamDef, n: number) => { n = clamp(n, 0, 1); const v = p.log && p.min > 0 ? p.min * Math.pow(p.max / p.min, n) : p.min + n * (p.max - p.min); return p.step ? Math.round(v / p.step) * p.step : v; };
export function fmtParam(p: ParamDef, v: number): string {
  if (p.options) return p.options[Math.round(v)] ?? '';
  if (p.unit === 'Hz') return v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 1 : 2)} kHz` : `${v.toFixed(v < 10 ? 2 : 0)} Hz`;
  const d = Math.abs(v) >= 100 || p.step === 1 ? 0 : Math.abs(v) >= 10 ? 1 : p.max <= 12 && p.unit !== 'dB' ? 2 : 1;
  return `${v.toFixed(d)}${p.unit === ':1' ? ':1' : p.unit ? ' ' + p.unit : ''}`;
}

export function Knob({ p, value, onChange, size = 38, label = true, name }: { p: ParamDef; value: number; onChange: (v: number) => void; size?: number; label?: boolean; name?: string }) {
  const [editing, setEditing] = useState(false);
  const st = useRef<{ y: number; n: number } | null>(null);
  const n = clamp(toNorm(p, value), 0, 1), a0 = -135, a = a0 + n * 270, r = size / 2 - 3, c = size / 2;
  const pt = (deg: number, rr = r) => [c + rr * Math.sin((deg * Math.PI) / 180), c - rr * Math.cos((deg * Math.PI) / 180)];
  const bip = p.min < 0 && p.max > 0, z = bip ? a0 + toNorm(p, 0) * 270 : a0, [f0, f1] = a < z ? [a, z] : [z, a];
  const arc = (x: number, y: number) => { const [sx, sy] = pt(x), [ex, ey] = pt(y); return `M${sx} ${sy}A${r} ${r} 0 ${y - x > 180 ? 1 : 0} 1 ${ex} ${ey}`; };
  const nm = name ?? t(p.name);
  const step = (k: number) => onChange(p.step ? clamp(value + Math.sign(k) * p.step, p.min, p.max) : fromNorm(p, n + k));
  return (
    <div className="flex flex-col items-center gap-0.5 select-none" style={{ width: Math.max(size + 22, 62) }} dir="ltr">
      <svg width={size} height={size} role="slider" tabIndex={0} aria-label={nm} aria-valuemin={p.min} aria-valuemax={p.max} aria-valuenow={value} aria-valuetext={fmtParam(p, value)} className="touch-none cursor-ns-resize rounded-full"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); st.current = { y: e.clientY, n }; }}
        onPointerMove={(e) => { if (st.current) { const d = (st.current.y - e.clientY) / (e.shiftKey ? 900 : 180); onChange(fromNorm(p, st.current.n + d)); } }}
        onPointerUp={() => { st.current = null; }} onPointerCancel={() => { st.current = null; }} onDoubleClick={() => onChange(p.def)}
        onKeyDown={(e) => { const k = { ArrowUp: 0.02, ArrowRight: 0.02, ArrowDown: -0.02, ArrowLeft: -0.02, PageUp: 0.1, PageDown: -0.1 }[e.key]; if (k) { e.preventDefault(); e.stopPropagation(); step(k); } else if (e.key === 'Home') { e.preventDefault(); e.stopPropagation(); onChange(p.def); } }}>
        <circle cx={c} cy={c} r={r - 4} fill="var(--color-raise)" stroke="var(--color-line)" />
        <path d={arc(a0, 135)} stroke="#3b444c" strokeWidth={3} fill="none" strokeLinecap="round" />
        {f1 - f0 > 0.5 && <path d={arc(f0, f1)} stroke="var(--color-brass)" strokeWidth={3} fill="none" strokeLinecap="round" />}
        <line x1={pt(a, r - 12)[0]} y1={pt(a, r - 12)[1]} x2={pt(a, r - 5)[0]} y2={pt(a, r - 5)[1]} stroke="var(--color-ink)" strokeWidth={2} strokeLinecap="round" />
      </svg>
      {editing ? <input autoFocus className="mono w-14 bg-well text-center rounded" defaultValue={Number(value.toFixed(2))} aria-label={nm} onBlur={() => setEditing(false)}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { const v = parseFloat(e.currentTarget.value); if (Number.isFinite(v)) onChange(clamp(v, p.min, p.max)); setEditing(false); } if (e.key === 'Escape') setEditing(false); }} />
        : <button type="button" className="mono text-ink hover:text-brass leading-tight" tabIndex={-1} onClick={() => setEditing(true)} title={t('Type a value')}>{fmtParam(p, value)}</button>}
      {label && <span className="text-[11px] leading-tight text-dim text-center" dir="auto">{nm}</span>}
    </div>
  );
}
export function Param({ p, value, onChange, size }: { p: ParamDef; value: number; onChange: (v: number) => void; size?: number }) {
  if (!p.options) return <Knob p={p} value={value} onChange={onChange} size={size} />;
  if (p.options.length === 2 && p.options[0] === 'Off') return <label className="flex flex-col items-center justify-center gap-1.5 text-[11px] text-dim text-center w-[62px] cursor-pointer"><Switch on={value >= 0.5} onChange={(v) => onChange(v ? 1 : 0)} label={t(p.name)} />{t(p.name)}</label>;
  return <label className="flex flex-col gap-1 text-[11px] text-dim self-center"><span>{t(p.name)}</span><select className="field !min-h-7" value={Math.round(value)} onChange={(e) => onChange(+e.target.value)}>{p.options.map((o, i) => <option key={o} value={i}>{t(o)}</option>)}</select></label>;
}
export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} className={`w-9 h-5 rounded-full border border-line relative shrink-0 ${on ? 'bg-brass' : 'bg-well'}`}><span className={`absolute top-0.5 w-3.5 h-3.5 rounded-full ${on ? 'bg-brass-ink' : 'bg-dim'}`} style={{ insetInlineStart: on ? 18 : 2 }} /></button>;
}
export function Slider({ label, value, min, max, step = 1, onChange, unit = '' }: { label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; unit?: string }) {
  return <label className="block"><span className="flex justify-between label"><span>{label}</span><span className="mono text-ink" dir="ltr">{Number(value.toFixed(2))}{unit}</span></span><input type="range" className="w-full accent-(--color-brass)" min={min} max={max} step={step} value={value} onChange={(e) => onChange(+e.target.value)} /></label>;
}
/** Numeric entry that commits on blur or Enter, so half-typed values never reach the project. */
export function NumField({ value, min, max, onChange, label, w = 64, d = 2 }: { value: number; min: number; max: number; onChange: (v: number) => void; label: string; w?: number; d?: number }) {
  const [s, setS] = useState<string | null>(null);
  const commit = (x: string) => { const v = parseFloat(x); setS(null); if (Number.isFinite(v)) onChange(clamp(v, min, max)); };
  return <input className="field mono" dir="ltr" style={{ width: w }} aria-label={label} title={label} inputMode="decimal" value={s ?? String(Number(value.toFixed(d)))} onChange={(e) => setS(e.target.value)} onBlur={(e) => s !== null && commit(e.target.value)}
    onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { commit(e.currentTarget.value); e.currentTarget.blur(); } if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); onChange(clamp(value + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 0.1 : 1), min, max)); setS(null); } }} />;
}

/* ---------- Fader and meters ---------- */
const FMIN = -60, FMAX = 12;
const faderPos = (db: number) => (db <= FMIN ? 0 : Math.pow((db - FMIN) / (FMAX - FMIN), 1.6));
const faderDb = (x: number) => (x <= 0.002 ? -100 : FMIN + (FMAX - FMIN) * Math.pow(x, 1 / 1.6));
export const dbText = (v: number) => (v <= -99 ? '−∞' : (v > 0 ? '+' : '') + v.toFixed(1));
export function Fader({ value, onChange, label, h = 150 }: { value: number; onChange: (v: number) => void; label: string; h?: number }) {
  const st = useRef<{ y: number; x: number } | null>(null), H = h - 22;
  const x = faderPos(value);
  return (
    <div role="slider" tabIndex={0} aria-label={label} aria-orientation="vertical" aria-valuemin={-100} aria-valuemax={12} aria-valuenow={value} aria-valuetext={`${dbText(value)} dB`} className="relative w-7 touch-none cursor-ns-resize" style={{ height: h }}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); st.current = { y: e.clientY, x }; }} onPointerMove={(e) => { if (st.current) onChange(faderDb(clamp(st.current.x + (st.current.y - e.clientY) / (e.shiftKey ? H * 5 : H), 0, 1))); }}
      onPointerUp={() => { st.current = null; }} onPointerCancel={() => { st.current = null; }} onDoubleClick={() => onChange(0)}
      onKeyDown={(e) => { const k = { ArrowUp: 0.5, ArrowDown: -0.5, PageUp: 3, PageDown: -3 }[e.key]; if (k) { e.preventDefault(); e.stopPropagation(); onChange(clamp(Math.max(value, -60) + k, -100, 12)); } if (e.key === 'Home') { e.preventDefault(); e.stopPropagation(); onChange(0); } }}>
      <div className="absolute left-1/2 -translate-x-1/2 top-2 bottom-2 w-1 rounded bg-well" />
      {[12, 6, 0, -6, -12, -24, -40].map((d) => <div key={d} className={`absolute h-px ${d === 0 ? 'w-3 bg-dim' : 'w-1.5 bg-line'}`} style={{ left: 0, top: 11 + (1 - faderPos(d)) * H }} />)}
      <div className="absolute left-0.5 right-0.5 h-[22px] rounded-[4px] bg-[#59646e] border border-[#76838f] shadow" style={{ top: (1 - x) * H }}><div className="absolute inset-x-1 top-1/2 h-0.5 -translate-y-1/2 bg-ink" /></div>
    </div>
  );
}
const meterY = (db: number) => clamp((db + 60) / 66, 0, 1) ** 1.4;
/** Peak meter with RMS body and peak hold, fed by real engine levels. */
export function Meter({ read, h = 150, w = 12, horizontal }: { read: () => [number, number, number]; h?: number; w?: number; horizontal?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const s = useRef({ v: [0, 0], hold: [0, 0], at: [0, 0], clip: false });
  useFrame(() => {
    const p = prep(ref.current);
    if (!p) return;
    const { g } = p, [l, r, rm] = read(), now = performance.now(), len = horizontal ? p.w : p.h, th = (horizontal ? p.h : p.w) / 2;
    [l, r].forEach((x, i) => {
      const q = s.current;
      q.v[i] = Math.max(x, q.v[i] * 0.9);
      if (x >= q.hold[i] || now - q.at[i] > 1200) { q.hold[i] = x; q.at[i] = now; }
      if (x > 1) q.clip = true;
      const y = meterY(gainToDb(q.v[i])) * len, o = i * th;
      const bar = (a: number, b: number, c: string) => { if (b <= a) return; g.fillStyle = c; if (horizontal) g.fillRect(a, o, b - a, th - 1); else g.fillRect(o, len - b, th - 1, b - a); };
      const w1 = meterY(-12) * len, w2 = meterY(-3) * len;
      bar(0, len, '#101214'); bar(0, Math.min(y, w1), '#4f9d6b'); bar(w1, Math.min(y, w2), '#d3b04a'); bar(w2, y, '#e8615f');
      const ry = meterY(gainToDb(rm)) * len; bar(Math.max(0, ry - 1), ry, '#dff5e6');
      const hy = meterY(gainToDb(q.hold[i])) * len; if (hy > 1) bar(hy - 1.5, hy, '#cfd6dc');
    });
    if (s.current.clip) { g.fillStyle = '#ff4d52'; if (horizontal) g.fillRect(len - 4, 0, 4, p.h); else g.fillRect(0, 0, p.w, 4); }
  });
  return <canvas ref={ref} onClick={() => { s.current.clip = false; }} title={t('Click to clear the clip light')} style={horizontal ? { width: '100%', height: w } : { width: w, height: h }} className="rounded-sm" aria-hidden />;
}

/* ---------- Overlays ---------- */
export function Modal({ title, onClose, children, w = 560 }: { title: string; onClose: () => void; children: ReactNode; w?: number }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }} onKeyDown={(e) => e.stopPropagation()} onClick={(e) => { if (e.target === ref.current) onClose(); }} className="m-auto bg-panel text-ink border border-line rounded-xl p-0 backdrop:bg-black/60 max-h-[88vh]" style={{ width: `min(${w}px, 94vw)` }}>
      <header className="flex items-center justify-between px-5 pt-4 pb-2"><h2 id={id}>{title}</h2><IconBtn n="x" label={t('Close')} className="btn-ghost" onClick={onClose} /></header>
      <div className="px-5 pb-5">{children}</div>
    </dialog>
  );
}
export function Menu({ button, children, align = 'start', w = 220 }: { button: (open: () => void, isOpen: boolean) => ReactNode; children: (close: () => void) => ReactNode; align?: 'start' | 'end'; w?: number }) {
  const [at, setAt] = useState<{ x: number; y: number; up: boolean } | null>(null);
  const ref = useRef<HTMLSpanElement>(null), pop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!at) return;
    const f = (e: Event) => { if (!pop.current?.contains(e.target as globalThis.Node)) setAt(null); };
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { setAt(null); ref.current?.querySelector('button')?.focus(); } };
    document.addEventListener('pointerdown', f, true); document.addEventListener('keydown', k, true);
    pop.current?.querySelector<HTMLElement>('button,input')?.focus();
    return () => { document.removeEventListener('pointerdown', f, true); document.removeEventListener('keydown', k, true); };
  }, [at]);
  const open = () => { if (at) return setAt(null); const r = ref.current!.getBoundingClientRect(), rtl = document.documentElement.dir === 'rtl', right = (align === 'end') !== rtl; const up = r.bottom > window.innerHeight * 0.6; setAt({ x: clamp(right ? r.right - w : r.left, 6, window.innerWidth - w - 6), y: up ? window.innerHeight - r.top + 4 : r.bottom + 4, up }); };
  return <span ref={ref} className="inline-flex">{button(open, !!at)}{at && <div ref={pop} className="menu overflow-auto" style={{ position: 'fixed', left: at.x, [at.up ? 'bottom' : 'top']: at.y, width: w, maxHeight: '56vh' }}>{children(() => setAt(null))}</div>}</span>;
}
export const Empty = ({ children, action }: { children: ReactNode; action?: ReactNode }) => <div className="py-10 text-center text-dim flex flex-col items-center gap-3"><p className="max-w-[52ch]">{children}</p>{action}</div>;
export const Head = ({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) => <header className="flex flex-wrap items-end justify-between gap-3 mb-5"><div><h1>{title}</h1>{sub && <p className="text-dim max-w-[70ch]">{sub}</p>}</div><div className="flex gap-2 flex-wrap items-center">{children}</div></header>;
export const Note = ({ children, warn }: { children: ReactNode; warn?: boolean }) => <p className={`rounded-md px-3 py-2 text-[12.5px] ${warn ? 'bg-[#3b2a16] text-[#f1cf94]' : 'bg-raise text-dim'}`}>{children}</p>;
export function Splitter({ onDrag, vertical, label, value }: { value: number; onDrag: (d: number) => void; vertical?: boolean; label: string }) {
  const last = useRef<number | null>(null);
  return <div role="separator" tabIndex={0} aria-valuenow={Math.round(value)} aria-valuemin={100} aria-valuemax={900} aria-label={label} aria-orientation={vertical ? 'vertical' : 'horizontal'} className={`${vertical ? 'w-1.5 cursor-col-resize' : 'h-1.5 cursor-row-resize'} shrink-0 touch-none bg-bg hover:bg-brass/50 max-md:hidden`}
    onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); last.current = vertical ? e.clientX : e.clientY; }} onPointerMove={(e) => { if (last.current === null) return; const v = vertical ? e.clientX : e.clientY; onDrag(v - last.current); last.current = v; }} onPointerUp={() => { last.current = null; }}
    onKeyDown={(e) => { const k = vertical ? { ArrowLeft: -16, ArrowRight: 16 }[e.key] : { ArrowUp: -16, ArrowDown: 16 }[e.key]; if (k) { e.preventDefault(); e.stopPropagation(); onDrag(k); } }} />;
}

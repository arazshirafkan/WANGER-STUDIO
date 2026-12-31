import { hermite, hzToMidi, lowpassFir, midiToHz } from './util.ts';

export interface PitchTrack { hop: number; f0: Float32Array; conf: Float32Array }
export interface PitchNote { id: string; start: number; end: number; midi: number; target: number; edited?: boolean }

function decimate(x: Float32Array, d: number) {
  if (d <= 1) return x;
  const h = lowpassFir(16 * d + 1, 0.42 / d, 6);
  const c = (h.length - 1) / 2;
  const out = new Float32Array(Math.floor(x.length / d));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    const p = i * d - c;
    for (let k = Math.max(0, -p); k < h.length && p + k < x.length; k++) s += h[k] * x[p + k];
    out[i] = s;
  }
  return out;
}

/** YIN difference function at one lag, over a window centred on `c`. */
function diff(x: Float32Array, c: number, W: number, tau: number) {
  let s = 0;
  const a = Math.round(c - (W + tau) / 2);
  const from = Math.max(0, -a);
  const to = Math.min(W, x.length - tau - a);
  for (let i = from; i < to; i++) { const d = x[a + i] - x[a + i + tau]; s += d * d; }
  return to > from ? (s * W) / (to - from) : 0;
}

export interface YinOptions { fmin: number; fmax: number; threshold?: number }
/** YIN (de Cheveigne & Kawahara 2002): coarse search on a decimated copy, refined at full rate. */
export class YinDetector {
  private D: number;
  private srD: number;
  private xd: Float32Array;
  private tMax: number;
  private tMin: number;
  private W: number;
  private cm: Float64Array;
  constructor(private x: Float32Array, private sr: number, private o: YinOptions) {
    this.D = Math.max(1, Math.floor(sr / Math.max(11000, o.fmax * 10)));
    this.srD = sr / this.D;
    this.xd = decimate(x, this.D);
    this.tMin = Math.max(2, Math.floor(this.srD / o.fmax));
    this.tMax = Math.ceil(this.srD / o.fmin);
    this.W = Math.round(Math.max(this.srD * 0.02, this.tMax * 1.2));
    this.cm = new Float64Array(this.tMax + 2);
  }
  /** Returns [f0, confidence]; f0 is 0 when unvoiced. */
  at(center: number): [number, number] {
    const c = center / this.D;
    const { cm, W, tMax, tMin, xd } = this;
    let e = 0;
    for (let i = Math.max(0, Math.round(c - W / 2)), b = Math.min(xd.length, Math.round(c + W / 2)); i < b; i++) e += xd[i] * xd[i];
    if (e / W < 1e-8) return [0, 0];
    let run = 0;
    cm[0] = 1;
    for (let t = 1; t <= tMax + 1; t++) {
      const d = diff(xd, c, W, t);
      run += d;
      cm[t] = run > 0 ? (d * t) / run : 1;
    }
    const th = this.o.threshold ?? 0.15;
    let best = -1;
    for (let t = tMin; t <= tMax; t++) {
      if (cm[t] < th) {
        while (t + 1 <= tMax && cm[t + 1] < cm[t]) t++;
        best = t;
        break;
      }
    }
    if (best < 0) {
      let m = Infinity;
      for (let t = tMin; t <= tMax; t++) if (cm[t] < m) { m = cm[t]; best = t; }
      if (m > 0.45) return [0, Math.max(0, 1 - m)];
    }
    const conf = Math.max(0, 1 - cm[best]);
    // Refine the lag at full rate with parabolic interpolation of the raw difference function.
    const Wf = this.W * this.D;
    let lo = Math.max(2, Math.round((best - 1) * this.D));
    let hi = Math.round((best + 1) * this.D);
    let bt = lo, bv = Infinity;
    const vals = new Map<number, number>();
    const f = (t: number) => { let v = vals.get(t); if (v === undefined) vals.set(t, (v = diff(this.x, center, Wf, t))); return v; };
    for (let t = lo; t <= hi; t++) if (f(t) < bv) { bv = f(t); bt = t; }
    const a = f(bt - 1), b = f(bt), d = f(bt + 1);
    const den = a - 2 * b + d;
    const tau = bt + (den > 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - d)) / den)) : 0);
    return [this.sr / tau, conf];
  }
}

export function detectPitchTrack(x: Float32Array, sr: number, o: Partial<YinOptions> = {}, progress?: (p: number) => void): PitchTrack {
  const hop = Math.round(sr * 0.005) / sr;
  const n = Math.floor(x.length / sr / hop);
  const y = new YinDetector(x, sr, { fmin: 65, fmax: 1000, ...o });
  const f0 = new Float32Array(n);
  const conf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    [f0[i], conf[i]] = y.at(i * hop * sr);
    if (progress && i % 200 === 0) progress(i / n);
  }
  // Remove isolated octave jumps with a 5-point median.
  const g = Float32Array.from(f0);
  for (let i = 2; i < n - 2; i++) {
    const w = [g[i - 2], g[i - 1], g[i], g[i + 1], g[i + 2]].filter((v) => v > 0).sort((a, b) => a - b);
    if (w.length < 3) { if (g[i] && w.length < 2) f0[i] = 0; continue; }
    const m = w[w.length >> 1];
    if (g[i] && Math.abs(12 * Math.log2(g[i] / m)) > 3) f0[i] = m;
  }
  return { hop, f0, conf };
}

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (m: number) => `${NOTE_NAMES[((Math.round(m) % 12) + 12) % 12]}${Math.floor(Math.round(m) / 12) - 1}`;
export const SCALES: Record<string, number[]> = {
  Chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  Major: [0, 2, 4, 5, 7, 9, 11],
  Minor: [0, 2, 3, 5, 7, 8, 10],
  'Harmonic Minor': [0, 2, 3, 5, 7, 8, 11],
  Dorian: [0, 2, 3, 5, 7, 9, 10],
  Phrygian: [0, 1, 3, 5, 7, 8, 10],
  Mixolydian: [0, 2, 4, 5, 7, 9, 10],
  'Major Pentatonic': [0, 2, 4, 7, 9],
  'Minor Pentatonic': [0, 3, 5, 7, 10],
  Blues: [0, 3, 5, 6, 7, 10],
};
export function nearestScaleNote(midi: number, key: number, scale: string) {
  const s = SCALES[scale] ?? SCALES.Chromatic;
  let best = Math.round(midi), bd = Infinity;
  for (let m = Math.floor(midi) - 6; m <= midi + 6; m++) {
    if (s.includes((((m - key) % 12) + 12) % 12) && Math.abs(m - midi) < bd) { bd = Math.abs(m - midi); best = m; }
  }
  return best;
}

const median = (a: number[]) => { const s = [...a].sort((p, q) => p - q); return s[s.length >> 1]; };

/** Group voiced frames into sung notes. */
export function segmentNotes(t: PitchTrack, key: number, scale: string, minConf = 0.6): PitchNote[] {
  const notes: PitchNote[] = [];
  let cur: { s: number; e: number; m: number[] } | null = null;
  let gap = 0, dev = 0;
  const flush = () => {
    if (cur && cur.m.length * t.hop >= 0.04) {
      const midi = median(cur.m);
      notes.push({ id: `n${cur.s}`, start: cur.s * t.hop, end: (cur.e + 1) * t.hop, midi, target: nearestScaleNote(midi, key, scale) });
    }
    cur = null; gap = 0; dev = 0;
  };
  for (let i = 0; i < t.f0.length; i++) {
    const v = t.f0[i] > 0 && t.conf[i] >= minConf;
    if (!v) { if (cur && ++gap > 4) flush(); continue; }
    const m = hzToMidi(t.f0[i]);
    if (!cur) { cur = { s: i, e: i, m: [m] }; gap = 0; dev = 0; continue; }
    gap = 0;
    const ref = median(cur.m.slice(-60));
    if (Math.abs(m - ref) > 0.75) {
      // A new note starts once the pitch has stayed away for 40 ms (vibrato returns sooner).
      if (++dev >= 8) { const at = i - dev + 1; cur.e = at - 1; flush(); cur = { s: at, e: i, m: [] }; for (let j = at; j <= i; j++) if (t.f0[j] > 0) cur.m.push(hzToMidi(t.f0[j])); }
      continue;
    }
    dev = 0;
    cur.e = i;
    cur.m.push(m);
  }
  flush();
  return notes;
}

export interface CorrectionSettings {
  key: number; scale: string;
  /** 0..100 % of the distance to the target that is corrected. */ amount: number;
  /** Time constant in ms. 0 = instant (electronic). */ retune: number;
  /** 0..100 %: how much natural movement inside a note is kept. */ humanize: number;
  /** Keep formants in place (PSOLA) or let them move with pitch. */ formant: boolean;
}

/** Per-frame pitch shift in semitones. NaN marks frames that must not be touched. */
export function correctionCurve(t: PitchTrack, notes: PitchNote[], s: CorrectionSettings): Float32Array {
  const out = new Float32Array(t.f0.length).fill(NaN);
  const a = s.retune <= 0 ? 0 : Math.exp((-t.hop * 1000) / s.retune);
  const h = s.humanize / 100;
  for (const n of notes) {
    let y = 0;
    let last = n.midi;
    const from = Math.max(0, Math.round(n.start / t.hop));
    const to = Math.min(out.length, Math.round(n.end / t.hop));
    for (let i = from; i < to; i++) {
      if (t.f0[i] > 0) last = hzToMidi(t.f0[i]);
      if (Math.abs(last - n.midi) > 7) last = n.midi;
      const want = (n.target - (h * n.midi + (1 - h) * last)) * (s.amount / 100);
      y = want + (y - want) * a;
      out[i] = y;
    }
  }
  return out;
}

/** TD-PSOLA. `shift` is in semitones per frame; NaN frames pass through untouched. */
export function psolaShift(x: Float32Array, sr: number, t: PitchTrack, shift: Float32Array, formant = true, progress?: (p: number) => void): Float32Array {
  const out = Float32Array.from(x);
  const hop = t.hop * sr;
  const at = (arr: Float32Array, s: number, fallback: number) => {
    const p = s / hop, i = Math.max(0, Math.min(arr.length - 1, Math.floor(p))), j = Math.min(arr.length - 1, i + 1);
    const a = arr[i], b = arr[j];
    if (!(a === a)) return b === b ? b : fallback;
    if (!(b === b)) return a;
    return a + (b - a) * Math.min(1, p - i);
  };
  let i = 0;
  while (i < shift.length) {
    if (!(shift[i] === shift[i])) { i++; continue; }
    let j = i;
    while (j < shift.length && shift[j] === shift[j]) j++;
    const s0 = Math.round(i * hop), s1 = Math.min(x.length, Math.round(j * hop));
    // Fill short pitch drop-outs inside the segment.
    const f0 = t.f0.slice(i, j);
    let prev = f0.find((v) => v > 0) ?? 0;
    for (let k = 0; k < f0.length; k++) { if (f0[k] > 0) prev = f0[k]; else f0[k] = prev; }
    if (prev > 0 && s1 - s0 > sr / 100) shiftSegment(x, out, sr, s0, s1, (s) => at(f0, s - s0, prev), (s) => at(shift, s, 0), formant);
    i = j;
    progress?.(i / shift.length);
  }
  return out;
}

function shiftSegment(x: Float32Array, out: Float32Array, sr: number, s0: number, s1: number, f0At: (s: number) => number, shAt: (s: number) => number, formant: boolean) {
  // 1. Pitch-synchronous analysis marks, chained by cross-correlation of neighbouring periods.
  const marks: number[] = [];
  let T = sr / f0At(s0);
  let m = s0, pk = 0;
  for (let k = s0; k < Math.min(s1, s0 + T); k++) if (Math.abs(x[k]) > pk) { pk = Math.abs(x[k]); m = k; }
  marks.push(m);
  while (m < s1) {
    T = sr / f0At(m);
    const half = Math.round(T / 2);
    const c0 = Math.round(m + T);
    const span = Math.max(2, Math.round(T * 0.12));
    const im = Math.round(m);
    const corr = (c: number) => {
      let s = 0, e = 1e-12;
      for (let k = -half; k <= half; k++) { const a = x[im + k] ?? 0, b = x[c + k] ?? 0; s += a * b; e += b * b; }
      return s / Math.sqrt(e);
    };
    let bv = -Infinity, bc = c0;
    for (let c = c0 - span; c <= c0 + span; c++) { const v = corr(c); if (v > bv) { bv = v; bc = c; } }
    const a = corr(bc - 1), d = corr(bc + 1), den = a - 2 * bv + d;
    const frac = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - d)) / den)) : 0;
    m = bc + frac + (m - im);
    marks.push(m);
  }
  // 2. Overlap-add two-period grains at the new spacing.
  const a0 = Math.max(0, s0 - Math.ceil(sr / 60)), len = s1 + Math.ceil(sr / 60) - a0;
  const y = new Float64Array(len), w = new Float64Array(len);
  let ts = marks[0], k = 0;
  while (ts < s1) {
    while (k + 1 < marks.length && Math.abs(marks[k + 1] - ts) <= Math.abs(marks[k] - ts)) k++;
    const P = sr / f0At(Math.min(ts, s1 - 1));
    const r = Math.pow(2, shAt(Math.min(ts, s1 - 1)) / 12);
    const rate = formant ? 1 : r;
    const half = formant ? Math.max(P, (0.6 * P) / r) : Math.max(P, P / r) / Math.max(1, r);
    for (let q = Math.ceil(ts - half); q <= ts + half; q++) {
      const o = q - a0;
      if (o < 0 || o >= len) continue;
      const u = (q - ts) / half;
      const g = 0.5 + 0.5 * Math.cos(Math.PI * u);
      y[o] += g * hermite(x, marks[k] + (q - ts) * rate);
      w[o] += g;
    }
    ts += P / r;
  }
  // 3. Crossfade into the untouched original at the segment edges.
  const fade = Math.min(Math.round(sr * 0.006), (s1 - s0) >> 2);
  for (let q = s0; q < s1; q++) {
    const o = q - a0;
    if (w[o] < 1e-3) continue;
    const g = Math.min(1, (q - s0) / fade, (s1 - q) / fade);
    out[q] = x[q] * (1 - g) + (y[o] / w[o]) * g;
  }
}

export function correctPitch(ch: Float32Array[], sr: number, track: PitchTrack, notes: PitchNote[], s: CorrectionSettings, progress?: (p: number) => void) {
  const curve = correctionCurve(track, notes, s);
  return ch.map((c, i) => psolaShift(c, sr, track, curve, s.formant, (p) => progress?.((i + p) / ch.length)));
}

export interface TunerReading { hz: number; midi: number; name: string; cents: number; confidence: number }
export function tunerRead(buf: Float32Array, sr: number, a4 = 440, fmin = 28): TunerReading | null {
  const [hz, confidence] = new YinDetector(buf, sr, { fmin, fmax: 1400, threshold: 0.12 }).at(buf.length / 2);
  if (!hz || confidence < 0.8) return null;
  const m = hzToMidi(hz, a4), midi = Math.round(m);
  return { hz, midi, name: noteName(midi), cents: (m - midi) * 100, confidence };
}
export { midiToHz };

import { Biquad, design, magnitudeDb, type Coefs } from './biquad.ts';
import { Convolver } from './convolver.ts';
import { TruePeak } from './loudness.ts';
import { SpectralDenoiser, type NoiseProfile } from './spectral.ts';
import { clamp, dbToGain, DelayLine, gainToDb, onePole, Oversampler4, Rng, Smooth } from './util.ts';

export type Unit = '' | 'dB' | 'Hz' | 'ms' | 's' | '%' | ':1' | 'st';
export interface ParamDef {
  id: string; name: string; min: number; max: number; def: number; unit: Unit;
  log?: boolean; options?: string[]; step?: number;
}
export interface FxContext { tempo: number; media(id: string): Float32Array[] | undefined }
export type FxData = { noiseProfile?: NoiseProfile; irMediaId?: string; irName?: string };
export type FxCategory = 'eq' | 'dynamics' | 'space' | 'modulation' | 'drive' | 'guitar' | 'restoration' | 'utility' | 'mastering';
export interface FxDef {
  type: string; name: string; category: FxCategory; params: ParamDef[]; cpu: 'low' | 'medium' | 'high';
  latencyNote?: string; version: string; create(sr: number, p: Record<string, number>): Fx;
}

export abstract class Fx {
  latency = 0;
  /** Current gain reduction in dB (>= 0) for dynamics processors, NaN otherwise. */
  gr = NaN;
  protected dirty = true;
  protected data: FxData = {};
  constructor(protected sr: number, protected p: Record<string, number>) {}
  set(id: string, v: number) {
    if (this.p[id] !== v) { this.p[id] = v; this.dirty = true; }
  }
  setData(d: FxData | undefined) { this.data = d ?? {}; this.dirty = true; }
  process(L: Float32Array, R: Float32Array, n: number, ctx: FxContext) {
    if (this.dirty) { this.dirty = false; this.update(ctx); }
    this.run(L, R, n, ctx);
  }
  protected update(_ctx: FxContext) {}
  protected abstract run(L: Float32Array, R: Float32Array, n: number, ctx: FxContext): void;
}

const P = (id: string, name: string, min: number, max: number, def: number, unit: Unit = '', x: Partial<ParamDef> = {}): ParamDef =>
  ({ id, name, min, max, def, unit, ...x });
const freq = (id: string, name: string, def: number, min = 20, max = 20000) => P(id, name, min, max, def, 'Hz', { log: true });
const mix = (def: number) => P('mix', 'Mix', 0, 100, def, '%');
const toggle = (id: string, name: string, def: number) => P(id, name, 0, 1, def, '', { options: ['Off', 'On'], step: 1 });

/* ---------- Utility ---------- */
class Gain extends Fx {
  private g = new Smooth(dbToGain(this.p.gain), this.sr);
  protected override update() { this.g.target = dbToGain(this.p.gain) * (this.p.invert ? -1 : 1); }
  protected run(L: Float32Array, R: Float32Array, n: number) {
    for (let i = 0; i < n; i++) { const g = this.g.next(); L[i] *= g; R[i] *= g; }
  }
}

class StereoTool extends Fx {
  private hp = new Biquad();
  private w = new Smooth(this.p.width / 100, this.sr);
  protected override update() {
    this.w.target = this.p.width / 100;
    this.hp.c = design('highpass', this.p.monoBelow, this.sr);
  }
  protected run(L: Float32Array, R: Float32Array, n: number) {
    for (let i = 0; i < n; i++) {
      const m = (L[i] + R[i]) / 2;
      let s = (L[i] - R[i]) / 2;
      const f = this.hp.tick(s);
      if (this.p.monoBelow > 20) s = f;
      s *= this.w.next();
      L[i] = m + s; R[i] = m - s;
    }
  }
}

/* ---------- Equaliser ---------- */
export function eqBands(p: Record<string, number>, sr: number): Coefs[] {
  const out: Coefs[] = [];
  if (p.hpOn) out.push(design('highpass', p.hpF, sr, p.hpQ));
  if (p.lsG) out.push(design('lowshelf', p.lsF, sr, Math.SQRT1_2, p.lsG));
  for (const b of ['b1', 'b2', 'b3']) if (p[b + 'G']) out.push(design('peak', p[b + 'F'], sr, p[b + 'Q'], p[b + 'G']));
  if (p.hsG) out.push(design('highshelf', p.hsF, sr, Math.SQRT1_2, p.hsG));
  if (p.lpOn) out.push(design('lowpass', p.lpF, sr, p.lpQ));
  return out;
}
export const eqResponseDb = (p: Record<string, number>, f: number, sr: number) =>
  eqBands(p, sr).reduce((s, c) => s + magnitudeDb(c, f, sr), p.out ?? 0);

/** Every slot always runs so that band state survives while parameters are automated. */
class ParametricEq extends Fx {
  private l = Array.from({ length: 7 }, () => new Biquad());
  private r = Array.from({ length: 7 }, () => new Biquad());
  private g = new Smooth(1, this.sr);
  private cur: Record<string, number> = { ...this.p };
  protected override update() { this.g.target = dbToGain(this.p.out); this.design(); }
  private settled = true;
  private design() {
    // Glide continuous parameters over a few blocks to avoid zipper noise.
    this.settled = true;
    for (const k in this.p) {
      const d = this.p[k] - this.cur[k];
      if (k.endsWith('On') || Math.abs(d) < 1e-3 * Math.max(1, Math.abs(this.p[k]))) this.cur[k] = this.p[k];
      else { this.cur[k] += d * 0.3; this.settled = false; }
    }
    const q = this.cur, sr = this.sr, off: Coefs = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
    const c = [
      q.hpOn ? design('highpass', q.hpF, sr, q.hpQ) : off, design('lowshelf', q.lsF, sr, Math.SQRT1_2, q.lsG),
      design('peak', q.b1F, sr, q.b1Q, q.b1G), design('peak', q.b2F, sr, q.b2Q, q.b2G), design('peak', q.b3F, sr, q.b3Q, q.b3G),
      design('highshelf', q.hsF, sr, Math.SQRT1_2, q.hsG), q.lpOn ? design('lowpass', q.lpF, sr, q.lpQ) : off,
    ];
    c.forEach((x, i) => { this.l[i].c = x; this.r[i].c = x; });
  }
  protected run(L: Float32Array, R: Float32Array, n: number) {
    if (!this.settled) this.design();
    for (const f of this.l) f.process(L, n);
    for (const f of this.r) f.process(R, n);
    for (let i = 0; i < n; i++) { const g = this.g.next(); L[i] *= g; R[i] *= g; }
  }
}

/* ---------- Dynamics ---------- */
/** Static curve with quadratic soft knee; returns gain change in dB (<= 0). */
export function compressorGain(levelDb: number, threshold: number, ratio: number, knee: number) {
  const o = levelDb - threshold;
  const slope = 1 / ratio - 1;
  if (2 * o < -knee) return 0;
  if (knee > 0 && 2 * Math.abs(o) <= knee) return (slope * (o + knee / 2) ** 2) / (2 * knee);
  return slope * o;
}

class Compressor extends Fx {
  override gr = 0;
  private env = 0;
  private at = 0;
  private rl = 0;
  protected override update() {
    this.at = onePole(this.p.attack / 1000, this.sr);
    this.rl = onePole(this.p.release / 1000, this.sr);
  }
  protected run(L: Float32Array, R: Float32Array, n: number) {
    const { threshold, ratio, knee, makeup } = this.p;
    const wet = this.p.mix / 100;
    const mk = dbToGain(makeup);
    let max = 0;
    for (let i = 0; i < n; i++) {
      const lvl = gainToDb(Math.max(Math.abs(L[i]), Math.abs(R[i])));
      const want = -compressorGain(lvl, threshold, ratio, knee);
      const a = want > this.env ? this.at : this.rl;
      this.env = want + (this.env - want) * a;
      if (this.env > max) max = this.env;
      const g = 1 - wet + wet * dbToGain(-this.env) * mk;
      L[i] *= g; R[i] *= g;
    }
    this.gr = max;
  }
}

/** Look-ahead limiter. Sliding minimum + release + moving average guarantees the ceiling is met. */
class Limiter extends Fx {
  override gr = 0;
  private L0 = Math.round(0.004 * this.sr);
  override latency = this.L0 + TruePeak.delay;
  private dl = new DelayLine(this.latency + 1);
  private dr = new DelayLine(this.latency + 1);
  private tl = new TruePeak();
  private tr = new TruePeak();
  private W = this.L0 + 4;
  private dqV = new Float64Array(this.W + 1);
  private dqT = new Float64Array(this.W + 1);
  private head = 0;
  private size = 0;
  private t = 0;
  private env = 1;
  private ma = new Float64Array(this.L0).fill(1);
  private mi = 0;
  private sum = this.L0;
  protected run(L: Float32Array, R: Float32Array, n: number) {
    const drive = dbToGain(this.p.drive), ceil = dbToGain(this.p.ceiling), out = dbToGain(this.p.output);
    const rel = 1 - onePole(this.p.release / 1000, this.sr);
    const cap = this.W + 1;
    const tp = this.p.truePeak >= 0.5;
    let min = 1;
    for (let i = 0; i < n; i++) {
      const l = L[i] * drive, r = R[i] * drive;
      this.dl.write(l); this.dr.write(r);
      let pk: number;
      if (tp) pk = Math.max(this.tl.tick(l), this.tr.tick(r));
      else pk = Math.max(Math.abs(this.dl.read(9)), Math.abs(this.dr.read(9)));
      const need = pk > ceil ? ceil / pk : 1;
      while (this.size && this.dqV[(this.head + this.size - 1) % cap] >= need) this.size--;
      const tail = (this.head + this.size) % cap;
      this.dqV[tail] = need; this.dqT[tail] = this.t; this.size++;
      while (this.dqT[this.head] <= this.t - this.W) { this.head = (this.head + 1) % cap; this.size--; }
      this.t++;
      const m = this.dqV[this.head];
      this.env = m < this.env ? m : this.env + (m - this.env) * rel;
      this.sum += this.env - this.ma[this.mi];
      this.ma[this.mi] = this.env;
      this.mi = (this.mi + 1) % this.L0;
      const g = Math.min(1, this.sum / this.L0);
      if (g < min) min = g;
      L[i] = clamp(this.dl.read(this.latency + 1) * g, -ceil, ceil) * out;
      R[i] = clamp(this.dr.read(this.latency + 1) * g, -ceil, ceil) * out;
    }
    this.gr = -gainToDb(min);
  }
}

class Gate extends Fx {
  override gr = 0;
  private env = 0;
  private g = 0;
  private open = false;
  private hold = 0;
  protected run(L: Float32Array, R: Float32Array, n: number) {
    const { threshold, range, attack, release, hold } = this.p;
    const floor = dbToGain(-range);
    const a = 1 - onePole(attack / 1000, this.sr), r = 1 - onePole(release / 1000, this.sr);
    const ed = onePole(0.01, this.sr);
    const on = dbToGain(threshold), off = dbToGain(threshold - 4);
    for (let i = 0; i < n; i++) {
      const x = Math.max(Math.abs(L[i]), Math.abs(R[i]));
      this.env = Math.max(x, this.env * ed);
      if (this.env > on) { this.open = true; this.hold = (hold / 1000) * this.sr; }
      else if (this.env < off && --this.hold <= 0) this.open = false;
      const target = this.open ? 1 : floor;
      this.g += (target - this.g) * (target > this.g ? a : r);
      L[i] *= this.g; R[i] *= this.g;
    }
    this.gr = Math.max(0, -gainToDb(Math.max(this.g, floor)));
  }
}

/** Split-band de-esser (4th-order Linkwitz-Riley crossover): only the band above `freq` is turned down. */
class DeEsser extends Fx {
  override gr = 0;
  private hp = Array.from({ length: 4 }, () => new Biquad());
  private lp = Array.from({ length: 4 }, () => new Biquad());
  private env = 0;
  private g = 0;
  protected override update() {
    for (const f of this.hp) f.c = design('highpass', this.p.freq, this.sr);
    for (const f of this.lp) f.c = design('lowpass', this.p.freq, this.sr);
  }
  protected run(L: Float32Array, R: Float32Array, n: number) {
    const { threshold, ratio, range } = this.p;
    const ed = onePole(0.003, this.sr), at = onePole(0.001, this.sr), rl = onePole(0.06, this.sr);
    let max = 0;
    for (let i = 0; i < n; i++) {
      const hl = this.hp[1].tick(this.hp[0].tick(L[i])), hr = this.hp[3].tick(this.hp[2].tick(R[i]));
      const ll = this.lp[1].tick(this.lp[0].tick(L[i])), lr = this.lp[3].tick(this.lp[2].tick(R[i]));
      this.env = Math.max(Math.abs(hl), Math.abs(hr), this.env * ed);
      const want = Math.min(range, -compressorGain(gainToDb(this.env), threshold, ratio, 6));
      this.g = want + (this.g - want) * (want > this.g ? at : rl);
      if (this.g > max) max = this.g;
      const g = dbToGain(-this.g);
      L[i] = ll + hl * g; R[i] = lr + hr * g;
    }
    this.gr = max;
  }
}

/* ---------- Drive ---------- */
type Shaper = (x: number) => number;
const cubicTanh = Math.tanh;
/** Shared chassis: pre high-pass, oversampled shaper, DC blocker, tone low-pass, level, dry mix. */
class Drive extends Fx {
  override latency = Oversampler4.latency;
  private os = [new Oversampler4(), new Oversampler4()];
  private pre = [new Biquad(), new Biquad()];
  private dc = [new Biquad(design('highpass', 12, this.sr)), new Biquad(design('highpass', 12, this.sr))];
  private tone = [new Biquad(), new Biquad()];
  private dry = [new DelayLine(32), new DelayLine(32)];
  private shape: Shaper = cubicTanh;
  private lvl = 1;
  constructor(sr: number, p: Record<string, number>, private kind: 'saturation' | 'overdrive' | 'distortion' | 'fuzz') { super(sr, p); }
  protected override update() {
    const g = dbToGain(this.p.drive);
    const tight = { saturation: 10, overdrive: 320, distortion: 120, fuzz: 40 }[this.kind];
    for (const f of this.pre) f.c = design('highpass', tight, this.sr, 0.6);
    for (const f of this.tone) f.c = design('lowpass', this.p.tone, this.sr, 0.6);
    this.lvl = dbToGain(this.p.level);
    if (this.kind === 'saturation') {
      const b = 0.15, o = Math.tanh(b), c = 1 / Math.tanh(1); // slight asymmetry gives even harmonics
      this.shape = (x) => ((Math.tanh(x * g + b) - o) * c) / Math.max(1, g * 0.5);
    } else if (this.kind === 'overdrive') this.shape = (x) => { const y = x * g; return y / Math.sqrt(1 + y * y); };
    else if (this.kind === 'distortion') this.shape = (x) => clamp(Math.tanh(x * g * 1.5) * 1.25, -0.9, 0.9);
    else this.shape = (x) => { const y = x * g * 2; return y > 0 ? Math.min(y, 0.85) : Math.max(y * 1.6, -0.6); };
  }
  protected run(L: Float32Array, R: Float32Array, n: number) {
    const wet = this.p.mix / 100;
    [L, R].forEach((b, c) => {
      const d = this.dry[c];
      const dry = scratch;
      for (let i = 0; i < n; i++) { d.write(b[i]); dry[i] = d.read(Oversampler4.latency + 1); }
      this.pre[c].process(b, n);
      this.os[c].process(b, n, this.shape);
      this.dc[c].process(b, n);
      this.tone[c].process(b, n);
      for (let i = 0; i < n; i++) b[i] = dry[i] * (1 - wet) + b[i] * wet * this.lvl;
    });
  }
}
const scratch = new Float32Array(4096);

export const AMP_MODELS = ['Clean', 'Crunch', 'High Gain', 'Bass'];
/** Original algorithmic amplifier: two gain stages, passive-style tone stack and a power stage. */
class Amp extends Fx {
  override latency = Oversampler4.latency * 2;
  private os = [new Oversampler4(), new Oversampler4()];
  private pw = [new Oversampler4(), new Oversampler4()];
  private f = Array.from({ length: 2 }, () => Array.from({ length: 7 }, () => new Biquad()));
  private s1: Shaper = Math.tanh;
  private s2: Shaper = Math.tanh;
  private out = 1;
  protected override update() {
    const m = Math.round(this.p.model);
    const spec = [
      { g: [0, 22], hp: 60, b: 0.05, mid: 550, q: 0.7, stages: 1, pre: 0 },
      { g: [10, 40], hp: 120, b: 0.18, mid: 700, q: 0.7, stages: 2, pre: 4 },
      { g: [24, 62], hp: 180, b: 0.12, mid: 650, q: 0.6, stages: 2, pre: 6 },
      { g: [0, 30], hp: 25, b: 0.1, mid: 400, q: 0.6, stages: 1, pre: 0 },
    ][m] ?? { g: [0, 22], hp: 60, b: 0.05, mid: 550, q: 0.7, stages: 1, pre: 0 };
    const g = dbToGain(spec.g[0] + (spec.g[1] - spec.g[0]) * (this.p.gain / 10));
    const off = Math.tanh(spec.b);
    this.s1 = spec.stages === 1
      ? (x) => Math.tanh(x * g + spec.b) - off
      : (x) => { const y = Math.tanh(x * g + spec.b) - off; return Math.tanh(y * 2.2 - spec.b) + off; };
    const pg = dbToGain((this.p.master - 5) * 2.4);
    this.s2 = (x) => Math.tanh(x * pg);
    const eq = (v: number) => (v - 5) * 2.4;
    for (const f of this.f) {
      f[0].c = design('highpass', spec.hp, this.sr);
      f[1].c = design('peak', 1500, this.sr, 0.6, spec.pre);
      f[2].c = design('highpass', 15, this.sr);
      f[3].c = design('lowshelf', m === 3 ? 90 : 130, this.sr, 0.7, eq(this.p.bass));
      f[4].c = design('peak', spec.mid, this.sr, spec.q, eq(this.p.mid));
      f[5].c = design('highshelf', 2400, this.sr, 0.7, eq(this.p.treble));
      f[6].c = design('highshelf', 4500, this.sr, 0.7, eq(this.p.presence) * 0.8);
    }
    this.out = dbToGain(this.p.level);
  }
  protected run(L: Float32Array, R: Float32Array, n: number) {
    [L, R].forEach((b, c) => {
      const f = this.f[c];
      f[0].process(b, n); f[1].process(b, n);
      this.os[c].process(b, n, this.s1);
      f[2].process(b, n); f[3].process(b, n); f[4].process(b, n); f[5].process(b, n);
      this.pw[c].process(b, n, this.s2);
      f[6].process(b, n);
      for (let i = 0; i < n; i++) b[i] *= this.out;
    });
  }
}

export const CAB_MODELS = ['1x12 Open', '2x12 Combo', '4x12 Closed', '8x10 Bass', 'User IR'];
/** Synthesises an original cabinet impulse response (no measured commercial cabinet is used). */
export function synthCabinetIr(model: number, micPos: number, micDist: number, sr: number): Float32Array {
  const s = [
    { hp: 95, res: 130, rg: 3, dip: 420, dg: -4, pk: 2600, pg: 5, lp: 5200 },
    { hp: 85, res: 120, rg: 4, dip: 480, dg: -4, pk: 2900, pg: 6, lp: 5000 },
    { hp: 70, res: 105, rg: 6, dip: 400, dg: -6, pk: 3100, pg: 7, lp: 4700 },
    { hp: 40, res: 75, rg: 4, dip: 500, dg: -3, pk: 1800, pg: 4, lp: 3800 },
  ][model] ?? { hp: 85, res: 120, rg: 4, dip: 480, dg: -4, pk: 2900, pg: 6, lp: 5000 };
  const n = Math.round(sr * 0.045);
  const ir = new Float32Array(n);
  const rng = new Rng(7919 * (model + 1));
  ir[0] = 1;
  // Early internal reflections; closer microphones hear fewer of them.
  for (let i = 0; i < 14; i++) {
    const t = Math.round(sr * (0.0004 + rng.next() * (0.002 + micDist * 0.012)));
    if (t < n) ir[t] += rng.bi() * (0.08 + 0.22 * micDist) * Math.exp(-i / 7);
  }
  const off = 1 - 0.45 * micPos; // moving off-axis darkens the cone
  const chain = [
    design('highpass', s.hp, sr, 0.8), design('peak', s.res, sr, 1.4, s.rg * (1 - 0.5 * micDist)),
    design('peak', s.dip, sr, 1, s.dg), design('peak', s.pk * off, sr, 1.1, s.pg * (1 - 0.6 * micPos)),
    design('lowpass', s.lp * off, sr, 0.9), design('lowpass', s.lp * off * 1.15, sr, 0.7),
  ];
  for (const c of chain) new Biquad(c).process(ir);
  for (let i = 0; i < n; i++) ir[i] *= Math.min(1, ((n - i) / n) * 4);
  return normalizeIr(ir);
}
/** Scale so white noise passes at roughly unity energy. */
function normalizeIr(ir: Float32Array) {
  let e = 0;
  for (const v of ir) e += v * v;
  const g = 1.6 / Math.sqrt(e || 1);
  return ir.map((v) => v * g);
}
class Cabinet extends Fx {
  private c: [Convolver, Convolver] | null = null;
  private key = '';
  private waiting = false;
  protected override update(ctx: FxContext) {
    const model = Math.round(this.p.model);
    let ir: Float32Array | undefined;
    if (model === 4) {
      const m = this.data.irMediaId ? ctx.media(this.data.irMediaId) : undefined;
      this.waiting = !!this.data.irMediaId && !m;
      const key = `u${this.data.irMediaId}${!!m}`;
      if (key === this.key) return;
      this.key = key;
      if (m) ir = normalizeIr(m[0].slice(0, Math.round(this.sr * 0.25)));
    } else {
      const key = `${model}|${this.p.micPos}|${this.p.micDist}`;
      if (key === this.key) return;
      this.key = key;
      ir = synthCabinetIr(model, this.p.micPos / 100, this.p.micDist / 100, this.sr);
    }
    this.c = ir ? [new Convolver(ir), new Convolver(ir)] : null;
  }
  protected run(L: Float32Array, R: Float32Array, n: number, ctx: FxContext) {
    if (this.waiting) this.update(ctx);
    if (!this.c || n !== 128) return;
    const w = this.p.mix / 100;
    [L, R].forEach((b, c) => {
      scratch.set(b);
      this.c![c].process(b);
      for (let i = 0; i < n; i++) b[i] = scratch[i] * (1 - w) + b[i] * w;
    });
  }
}

/* ---------- Space ---------- */
export const SYNC_NAMES = ['Free', '1/1', '1/2', '1/4 D', '1/4', '1/8 D', '1/4 T', '1/8', '1/8 T', '1/16'];
const SYNC_BEATS = [0, 4, 2, 1.5, 1, 0.75, 2 / 3, 0.5, 1 / 3, 0.25];
export const delaySeconds = (p: Record<string, number>, tempo: number) => {
  const s = Math.round(p.sync);
  return s > 0 ? (SYNC_BEATS[s] * 60) / tempo : p.time / 1000;
};
class Delay extends Fx {
  private static MAX = 4;
  private l = new DelayLine(Delay.MAX * this.sr);
  private r = new DelayLine(Delay.MAX * this.sr);
  private d = 0;
  private f = Array.from({ length: 4 }, () => new Biquad());
  protected override update() {
    this.f[0].c = this.f[1].c = design('highpass', this.p.lowCut, this.sr);
    this.f[2].c = this.f[3].c = design('lowpass', this.p.highCut, this.sr);
  }
  protected run(L: Float32Array, R: Float32Array, n: number, ctx: FxContext) {
    const want = clamp(delaySeconds(this.p, ctx.tempo), 0.001, Delay.MAX) * this.sr;
    if (!this.d) this.d = want;
    const slew = 1 - onePole(0.08, this.sr);
    const fb = this.p.feedback / 100, wet = this.p.mix / 100, w = this.p.width / 100, pp = this.p.pingpong >= 0.5;
    for (let i = 0; i < n; i++) {
      this.d += (want - this.d) * slew;
      if (Math.abs(want - this.d) < 1e-3) this.d = want;
      let a = this.l.readFrac(this.d), b = this.r.readFrac(this.d);
      a = this.f[2].tick(this.f[0].tick(a));
      b = this.f[3].tick(this.f[1].tick(b));
      if (pp) {
        this.l.write((L[i] + R[i]) * 0.5 + b * fb);
        this.r.write(a);
      } else {
        this.l.write(L[i] + a * fb);
        this.r.write(R[i] + b * fb);
      }
      const m = (a + b) / 2, s = ((a - b) / 2) * w;
      L[i] = L[i] * (1 - wet) + (m + s) * wet;
      R[i] = R[i] * (1 - wet) + (m - s) * wet;
    }
  }
}

export const REVERB_TYPES = ['Room', 'Hall', 'Plate'];
const FDN_MS = [
  [11.3, 13.7, 16.9, 19.1, 22.3, 25.1, 28.7, 31.9],
  [37.1, 43.3, 49.7, 56.3, 61.1, 67.9, 73.7, 81.1],
  [17.3, 21.1, 24.7, 29.3, 33.1, 37.9, 41.3, 47.7],
];
/** Eight-line feedback delay network with a Hadamard matrix, input diffusion and in-loop damping. */
class Reverb extends Fx {
  private pre = new DelayLine(0.3 * this.sr);
  private lines = Array.from({ length: 8 }, () => new DelayLine(0.18 * this.sr));
  private ap = Array.from({ length: 4 }, () => new DelayLine(0.02 * this.sr));
  private apLen = [4.7, 3.6, 12.7, 9.3].map((m) => Math.round((m / 1000) * this.sr));
  private lp = new Float64Array(8);
  private len = new Float64Array(8);
  private g = new Float64Array(8);
  private damp = 0;
  private ph = 0;
  private lc = [new Biquad(), new Biquad()];
  private v = new Float64Array(8);
  protected override update() {
    const t = clamp(Math.round(this.p.type), 0, 2);
    const size = 0.5 + this.p.size / 100;
    for (let i = 0; i < 8; i++) {
      this.len[i] = Math.round((FDN_MS[t][i] / 1000) * size * this.sr);
      this.g[i] = Math.pow(10, (-3 * this.len[i]) / (this.p.decay * this.sr));
    }
    this.damp = Math.exp((-2 * Math.PI * Math.min(this.p.damping, this.sr * 0.45)) / this.sr);
    for (const f of this.lc) f.c = design('highpass', this.p.lowCut, this.sr);
  }
  protected run(L: Float32Array, R: Float32Array, n: number) {
    const { v, lines, lp, len, g } = this;
    const wet = this.p.mix / 100, w = this.p.width / 100;
    const pd = Math.max(1, (this.p.predelay / 1000) * this.sr);
    const t = Math.round(this.p.type);
    const k = t === 2 ? 0.7 : 0.6;
    const inc = (2 * Math.PI * 0.7) / this.sr;
    for (let i = 0; i < n; i++) {
      this.pre.write((L[i] + R[i]) * 0.5);
      let x = this.pre.read(Math.round(pd));
      const early = t === 0 ? (this.pre.read(Math.round(pd + 0.007 * this.sr)) - this.pre.read(Math.round(pd + 0.0113 * this.sr))) * 0.35 : 0;
      for (let a = 0; a < 4; a++) {
        const z = this.ap[a].read(this.apLen[a]);
        const y = x + z * k;
        this.ap[a].write(y);
        x = z - y * k;
      }
      this.ph += inc;
      if (this.ph > 2 * Math.PI) this.ph -= 2 * Math.PI;
      const mod = (1 + Math.sin(this.ph)) * 4;
      for (let j = 0; j < 8; j++) {
        const o = j < 2 ? lines[j].readFrac(len[j] - (j ? mod : 8 - mod)) : lines[j].read(len[j]);
        lp[j] = o + (lp[j] - o) * this.damp;
        v[j] = lp[j] * g[j];
      }
      const ol = (v[0] + v[2] - v[4] + v[6]) * 0.6 + early, or = (v[1] - v[3] + v[5] + v[7]) * 0.6 - early;
      // Fast Walsh-Hadamard transform keeps the loop lossless apart from g and damping.
      for (let h = 1; h < 8; h <<= 1)
        for (let a = 0; a < 8; a += h * 2)
          for (let b = a; b < a + h; b++) { const p = v[b], q = v[b + h]; v[b] = p + q; v[b + h] = p - q; }
      for (let j = 0; j < 8; j++) lines[j].write(v[j] * 0.35355339 + (j & 1 ? -x : x) * 0.5 + 1e-20);
      const a = this.lc[0].tick(ol), b = this.lc[1].tick(or);
      const m = (a + b) / 2, s = ((a - b) / 2) * w;
      L[i] = L[i] * (1 - wet) + (m + s) * wet;
      R[i] = R[i] * (1 - wet) + (m - s) * wet;
    }
  }
}

/* ---------- Modulation ---------- */
class ModDelay extends Fx {
  private l = new DelayLine(0.06 * this.sr);
  private r = new DelayLine(0.06 * this.sr);
  private ph = 0;
  constructor(sr: number, p: Record<string, number>, private flange: boolean) { super(sr, p); }
  protected run(L: Float32Array, R: Float32Array, n: number) {
    const base = (this.flange ? 0.0012 : 0.012) * this.sr;
    const dep = (this.flange ? 0.004 : 0.006) * this.sr * (this.p.depth / 100);
    const fb = this.flange ? this.p.feedback / 100 : 0, wet = this.p.mix / 100;
    const inc = (2 * Math.PI * this.p.rate) / this.sr;
    for (let i = 0; i < n; i++) {
      this.ph = (this.ph + inc) % (2 * Math.PI);
      const lfo = (o: number) => base + dep * (0.5 + 0.5 * Math.sin(this.ph + o));
      let a: number, b: number;
      if (this.flange) { a = this.l.readFrac(lfo(0)); b = this.r.readFrac(lfo(Math.PI / 2)); }
      else {
        a = (this.l.readFrac(lfo(0)) + this.l.readFrac(lfo(2.1) * 1.4)) * 0.6;
        b = (this.r.readFrac(lfo(1.6)) + this.r.readFrac(lfo(3.7) * 1.4)) * 0.6;
      }
      this.l.write(L[i] + a * fb); this.r.write(R[i] + b * fb);
      L[i] = L[i] * (1 - wet) + a * wet; R[i] = R[i] * (1 - wet) + b * wet;
    }
  }
}
class Phaser extends Fx {
  private z = [new Float64Array(6), new Float64Array(6)];
  private last = [0, 0];
  private ph = 0;
  protected run(L: Float32Array, R: Float32Array, n: number) {
    const inc = (2 * Math.PI * this.p.rate) / this.sr, fb = this.p.feedback / 100, wet = this.p.mix / 100, d = this.p.depth / 100;
    for (let i = 0; i < n; i++) {
      this.ph = (this.ph + inc) % (2 * Math.PI);
      for (let c = 0; c < 2; c++) {
        const b = c ? R : L, z = this.z[c];
        const f = 300 * Math.pow(12, d * (0.5 + 0.5 * Math.sin(this.ph + c * 0.8)));
        const t = Math.tan((Math.PI * f) / this.sr), a = (t - 1) / (t + 1);
        let x = b[i] + this.last[c] * fb;
        for (let s = 0; s < 6; s++) { const y = a * x + z[s]; z[s] = x - a * y; x = y; }
        this.last[c] = x;
        b[i] = b[i] * (1 - wet) + x * wet;
      }
    }
  }
}
class Tremolo extends Fx {
  private ph = 0;
  protected run(L: Float32Array, R: Float32Array, n: number) {
    const inc = this.p.rate / this.sr, d = this.p.depth / 100, off = (this.p.stereo / 100) * 0.5, sq = this.p.shape / 100;
    const f = (p: number) => { const s = Math.sin(2 * Math.PI * p); const y = s * (1 - sq) + Math.tanh(s * 8) * sq; return 1 - d * (0.5 - 0.5 * y); };
    for (let i = 0; i < n; i++) { this.ph = (this.ph + inc) % 1; L[i] *= f(this.ph); R[i] *= f(this.ph + off); }
  }
}
class Wah extends Fx {
  private b = [0, 0, 0, 0];
  private env = 0;
  private ph = 0;
  protected run(L: Float32Array, R: Float32Array, n: number) {
    const m = Math.round(this.p.mode), wet = this.p.mix / 100, rl = onePole(0.12, this.sr), at = onePole(0.005, this.sr);
    const k = 1 / this.p.q;
    for (let i = 0; i < n; i++) {
      const x = Math.max(Math.abs(L[i]), Math.abs(R[i]));
      this.env = x + (this.env - x) * (x > this.env ? at : rl);
      this.ph = (this.ph + this.p.rate / this.sr) % 1;
      const pos = m === 0 ? Math.min(1, this.env * dbToGain(this.p.sens)) : m === 1 ? 0.5 - 0.5 * Math.cos(2 * Math.PI * this.ph) : this.p.position / 100;
      const g = Math.tan((Math.PI * 380 * Math.pow(6, pos)) / this.sr);
      const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
      for (let c = 0; c < 2; c++) { // zero-delay state-variable band-pass, stable under fast modulation
        const b = c ? R : L, j = c * 2;
        const v3 = b[i] - this.b[j + 1], v1 = a1 * this.b[j] + a2 * v3, v2 = this.b[j + 1] + a2 * this.b[j] + a3 * v3;
        this.b[j] = 2 * v1 - this.b[j]; this.b[j + 1] = 2 * v2 - this.b[j + 1];
        b[i] = b[i] * (1 - wet) + v1 * k * 2 * wet;
      }
    }
  }
}

/* ---------- Restoration ---------- */
class Denoise extends Fx {
  override latency = SpectralDenoiser.latency;
  private d = new SpectralDenoiser(this.sr);
  private ch: Float32Array[] = [];
  protected override update() {
    this.d.amountDb = this.p.amount; this.d.sensitivity = this.p.sensitivity; this.d.smoothing = this.p.smoothing / 100;
    this.d.setProfile(this.data.noiseProfile ?? null);
  }
  protected run(L: Float32Array, R: Float32Array, n: number) { this.ch[0] = L; this.ch[1] = R; this.d.process(this.ch, n); }
}
class Dehum extends Fx {
  private f: Biquad[][] = [[], []];
  protected override update() {
    const f0 = this.p.mains ? 60 : 50, h = Math.round(this.p.harmonics);
    for (const f of this.f) {
      while (f.length < h) f.push(new Biquad());
      f.length = h;
      f.forEach((b, i) => { b.c = design('notch', f0 * (i + 1), this.sr, this.p.q * Math.sqrt(i + 1)); });
    }
  }
  protected run(L: Float32Array, R: Float32Array, n: number) {
    for (const f of this.f[0]) f.process(L, n);
    for (const f of this.f[1]) f.process(R, n);
  }
}

/* ---------- Registry ---------- */
const driveParams = (d: number, tone: number, level: number, m = 100) =>
  [P('drive', 'Drive', 0, 48, d, 'dB'), freq('tone', 'Tone', tone, 500, 20000), P('level', 'Level', -36, 12, level, 'dB'), mix(m)];
const def = (type: string, name: string, category: FxCategory, cpu: FxDef['cpu'], params: ParamDef[], create: FxDef['create'], latencyNote?: string): FxDef =>
  ({ type, name, category, cpu, params, create, latencyNote, version: '1.0.0' });

export const FX: FxDef[] = [
  def('gain', 'Gain', 'utility', 'low', [P('gain', 'Gain', -36, 36, 0, 'dB'), toggle('invert', 'Invert phase', 0)], (s, p) => new Gain(s, p)),
  def('eq', 'Parametric EQ', 'eq', 'low', [
    toggle('hpOn', 'High-pass', 0), freq('hpF', 'HP frequency', 80), P('hpQ', 'HP Q', 0.3, 4, 0.71),
    freq('lsF', 'Low shelf frequency', 120), P('lsG', 'Low shelf gain', -18, 18, 0, 'dB'),
    freq('b1F', 'Bell 1 frequency', 300), P('b1G', 'Bell 1 gain', -18, 18, 0, 'dB'), P('b1Q', 'Bell 1 Q', 0.2, 12, 1),
    freq('b2F', 'Bell 2 frequency', 1200), P('b2G', 'Bell 2 gain', -18, 18, 0, 'dB'), P('b2Q', 'Bell 2 Q', 0.2, 12, 1),
    freq('b3F', 'Bell 3 frequency', 4000), P('b3G', 'Bell 3 gain', -18, 18, 0, 'dB'), P('b3Q', 'Bell 3 Q', 0.2, 12, 1),
    freq('hsF', 'High shelf frequency', 9000), P('hsG', 'High shelf gain', -18, 18, 0, 'dB'),
    toggle('lpOn', 'Low-pass', 0), freq('lpF', 'LP frequency', 18000), P('lpQ', 'LP Q', 0.3, 4, 0.71),
    P('out', 'Output', -18, 18, 0, 'dB'),
  ], (s, p) => new ParametricEq(s, p)),
  def('compressor', 'Compressor', 'dynamics', 'low', [
    P('threshold', 'Threshold', -60, 0, -18, 'dB'), P('ratio', 'Ratio', 1, 20, 3, ':1'), P('attack', 'Attack', 0.1, 200, 10, 'ms', { log: true }),
    P('release', 'Release', 5, 2000, 120, 'ms', { log: true }), P('knee', 'Knee', 0, 24, 6, 'dB'), P('makeup', 'Makeup gain', 0, 24, 0, 'dB'), mix(100),
  ], (s, p) => new Compressor(s, p)),
  def('limiter', 'Limiter', 'mastering', 'medium', [
    P('drive', 'Input drive', 0, 24, 0, 'dB'), P('ceiling', 'Ceiling', -18, 0, -1, 'dB'), P('release', 'Release', 5, 1000, 100, 'ms', { log: true }),
    P('output', 'Output', -24, 0, 0, 'dB'), toggle('truePeak', 'True-peak detection', 1),
  ], (s, p) => new Limiter(s, p), '4 ms look-ahead'),
  def('gate', 'Noise Gate', 'dynamics', 'low', [
    P('threshold', 'Threshold', -80, 0, -45, 'dB'), P('range', 'Range', 0, 80, 60, 'dB'), P('attack', 'Attack', 0.1, 50, 1, 'ms', { log: true }),
    P('hold', 'Hold', 0, 500, 40, 'ms'), P('release', 'Release', 5, 1000, 100, 'ms', { log: true }),
  ], (s, p) => new Gate(s, p)),
  def('deesser', 'De-esser', 'dynamics', 'low', [
    freq('freq', 'Frequency', 6000, 2000, 12000), P('threshold', 'Threshold', -60, 0, -28, 'dB'), P('ratio', 'Ratio', 1, 10, 4, ':1'), P('range', 'Range', 0, 24, 10, 'dB'),
  ], (s, p) => new DeEsser(s, p)),
  def('reverb', 'Reverb', 'space', 'medium', [
    P('type', 'Type', 0, 2, 1, '', { options: REVERB_TYPES, step: 1 }), P('decay', 'Decay', 0.1, 12, 1.8, 's', { log: true }), P('size', 'Size', 0, 100, 50, '%'),
    P('predelay', 'Pre-delay', 0, 200, 15, 'ms'), freq('damping', 'Damping', 6000, 500, 18000), freq('lowCut', 'Low cut', 120, 20, 1000), P('width', 'Width', 0, 150, 100, '%'), mix(25),
  ], (s, p) => new Reverb(s, p)),
  def('delay', 'Delay', 'space', 'low', [
    P('sync', 'Tempo sync', 0, 9, 7, '', { options: SYNC_NAMES, step: 1 }), P('time', 'Time', 1, 2000, 350, 'ms', { log: true }), P('feedback', 'Feedback', 0, 95, 35, '%'),
    toggle('pingpong', 'Ping-pong', 0), P('width', 'Width', 0, 150, 100, '%'), freq('lowCut', 'Low cut', 150, 20, 2000), freq('highCut', 'High cut', 7000, 500, 20000), mix(25),
  ], (s, p) => new Delay(s, p)),
  def('saturation', 'Saturation', 'drive', 'medium', driveParams(6, 18000, 0, 50), (s, p) => new Drive(s, p, 'saturation'), '16 samples'),
  def('overdrive', 'Overdrive', 'guitar', 'medium', driveParams(20, 5000, -8), (s, p) => new Drive(s, p, 'overdrive'), '16 samples'),
  def('distortion', 'Distortion', 'guitar', 'medium', driveParams(30, 5500, -12), (s, p) => new Drive(s, p, 'distortion'), '16 samples'),
  def('fuzz', 'Fuzz', 'guitar', 'medium', driveParams(36, 4000, -12), (s, p) => new Drive(s, p, 'fuzz'), '16 samples'),
  def('amp', 'Amp Simulator', 'guitar', 'high', [
    P('model', 'Model', 0, 3, 0, '', { options: AMP_MODELS, step: 1 }), P('gain', 'Gain', 0, 10, 4), P('bass', 'Bass', 0, 10, 5), P('mid', 'Middle', 0, 10, 5),
    P('treble', 'Treble', 0, 10, 5), P('presence', 'Presence', 0, 10, 5), P('master', 'Master', 0, 10, 5), P('level', 'Level', -36, 12, -6, 'dB'),
  ], (s, p) => new Amp(s, p), '32 samples'),
  def('cabinet', 'Cabinet', 'guitar', 'medium', [
    P('model', 'Model', 0, 4, 1, '', { options: CAB_MODELS, step: 1 }), P('micPos', 'Mic off-axis', 0, 100, 25, '%'), P('micDist', 'Mic distance', 0, 100, 15, '%'), mix(100),
  ], (s, p) => new Cabinet(s, p)),
  def('chorus', 'Chorus', 'modulation', 'low', [P('rate', 'Rate', 0.05, 8, 0.8, 'Hz', { log: true }), P('depth', 'Depth', 0, 100, 40, '%'), mix(45)], (s, p) => new ModDelay(s, p, false)),
  def('flanger', 'Flanger', 'modulation', 'low', [P('rate', 'Rate', 0.02, 5, 0.25, 'Hz', { log: true }), P('depth', 'Depth', 0, 100, 60, '%'), P('feedback', 'Feedback', -90, 90, 50, '%'), mix(50)], (s, p) => new ModDelay(s, p, true)),
  def('phaser', 'Phaser', 'modulation', 'medium', [P('rate', 'Rate', 0.02, 8, 0.4, 'Hz', { log: true }), P('depth', 'Depth', 0, 100, 70, '%'), P('feedback', 'Feedback', 0, 90, 35, '%'), mix(50)], (s, p) => new Phaser(s, p)),
  def('tremolo', 'Tremolo', 'modulation', 'low', [P('rate', 'Rate', 0.1, 20, 5, 'Hz', { log: true }), P('depth', 'Depth', 0, 100, 60, '%'), P('shape', 'Square shape', 0, 100, 0, '%'), P('stereo', 'Stereo pan', 0, 100, 0, '%')], (s, p) => new Tremolo(s, p)),
  def('wah', 'Wah', 'guitar', 'low', [
    P('mode', 'Mode', 0, 2, 0, '', { options: ['Envelope', 'LFO', 'Manual'], step: 1 }), P('position', 'Position', 0, 100, 50, '%'), P('sens', 'Sensitivity', -12, 36, 12, 'dB'),
    P('rate', 'Rate', 0.1, 10, 1.5, 'Hz', { log: true }), P('q', 'Resonance', 1, 12, 4), mix(100),
  ], (s, p) => new Wah(s, p)),
  def('denoise', 'Noise Reduction', 'restoration', 'high', [P('amount', 'Reduction', 0, 40, 12, 'dB'), P('sensitivity', 'Sensitivity', 0.5, 6, 1.5), P('smoothing', 'Smoothing', 0, 95, 60, '%')], (s, p) => new Denoise(s, p), '2048 samples'),
  def('dehum', 'Hum Removal', 'restoration', 'medium', [P('mains', 'Mains frequency', 0, 1, 0, '', { options: ['50 Hz', '60 Hz'], step: 1 }), P('harmonics', 'Harmonics', 1, 12, 6, '', { step: 1 }), P('q', 'Notch Q', 5, 80, 30)], (s, p) => new Dehum(s, p)),
  def('stereo', 'Stereo Imager', 'mastering', 'low', [P('width', 'Width', 0, 200, 100, '%'), freq('monoBelow', 'Mono below', 20, 20, 500)], (s, p) => new StereoTool(s, p)),
];
export const FX_BY_TYPE: Record<string, FxDef> = Object.fromEntries(FX.map((f) => [f.type, f]));
export const fxDefaults = (type: string): Record<string, number> => Object.fromEntries(FX_BY_TYPE[type].params.map((p) => [p.id, p.def]));
export function createFx(type: string, sr: number, params: Record<string, number>): Fx {
  const d = FX_BY_TYPE[type];
  if (!d) throw new Error(`Unknown effect "${type}"`);
  return d.create(sr, { ...fxDefaults(type), ...params });
}

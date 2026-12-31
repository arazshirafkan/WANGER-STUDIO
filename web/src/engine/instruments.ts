import { clamp, dbToGain, hermite, midiToHz, onePole, Rng } from '../dsp/util.ts';
import type { ParamDef } from '../dsp/effects.ts';
import type { Instrument, InstrumentType } from '../model/types.ts';

const P = (id: string, name: string, min: number, max: number, def: number, unit: ParamDef['unit'] = '', x: Partial<ParamDef> = {}): ParamDef => ({ id, name, min, max, def, unit, ...x });
const adsr = (a: number, d: number, s: number, r: number) => [
  P('attack', 'Attack', 0.001, 5, a, 's', { log: true }), P('decay', 'Decay', 0.005, 10, d, 's', { log: true }), P('sustain', 'Sustain', 0, 100, s, '%'), P('release', 'Release', 0.005, 10, r, 's', { log: true }),
];
export const WAVES = ['Saw', 'Square', 'Triangle', 'Sine'];
const defs: Record<InstrumentType, { name: string; params: ParamDef[] }> = {
  synth: { name: 'Synthesizer', params: [
    P('wave1', 'Osc 1 wave', 0, 3, 0, '', { options: WAVES, step: 1 }), P('wave2', 'Osc 2 wave', 0, 3, 0, '', { options: WAVES, step: 1 }), P('mix2', 'Osc 2 level', 0, 100, 60, '%'),
    P('semi2', 'Osc 2 pitch', -24, 24, 0, 'st', { step: 1 }), P('detune', 'Detune', 0, 50, 12), P('sub', 'Sub level', 0, 100, 0, '%'), P('noise', 'Noise', 0, 100, 0, '%'),
    P('cutoff', 'Filter cutoff', 40, 18000, 3000, 'Hz', { log: true }), P('reso', 'Resonance', 0, 100, 20, '%'), P('envAmt', 'Filter envelope', -48, 72, 24, 'st'), P('keyTrack', 'Key tracking', 0, 100, 30, '%'),
    ...adsr(0.005, 0.4, 70, 0.25), P('lfoRate', 'LFO rate', 0.05, 20, 5, 'Hz', { log: true }), P('lfoPitch', 'LFO to pitch', 0, 100, 0, '%'), P('lfoFilter', 'LFO to filter', 0, 100, 0, '%'),
    P('glide', 'Glide', 0, 500, 0, 'ms'), P('level', 'Level', -36, 12, -8, 'dB'),
  ] },
  keys: { name: 'Electric Keys', params: [P('ratio', 'Modulator ratio', 0.5, 14, 14, '', { step: 0.5 }), P('index', 'Brightness', 0, 100, 40, '%'), P('trem', 'Tremolo', 0, 100, 20, '%'), ...adsr(0.002, 2.5, 0, 0.3), P('level', 'Level', -36, 12, -6, 'dB')] },
  piano: { name: 'Piano (modelled)', params: [P('bright', 'Brightness', 0, 100, 50, '%'), P('decay', 'Decay', 0.2, 3, 1, '', { log: true }), P('release', 'Release', 0.02, 2, 0.18, 's', { log: true }), P('level', 'Level', -36, 12, -4, 'dB')] },
  sampler: { name: 'Sampler', params: [P('root', 'Root note', 0, 127, 60, '', { step: 1 }), P('tune', 'Fine tune', -100, 100, 0), P('loop', 'Loop', 0, 1, 0, '', { options: ['Off', 'On'], step: 1 }), ...adsr(0.002, 0.1, 100, 0.1), P('level', 'Level', -36, 12, -3, 'dB')] },
  drums: { name: 'Drum Kit', params: [P('tune', 'Tuning', -12, 12, 0, 'st'), P('decay', 'Decay', 0.3, 3, 1, '', { log: true }), P('snap', 'Snap', 0, 100, 50, '%'), P('level', 'Level', -36, 12, -3, 'dB')] },
};
export const INSTRUMENTS = Object.fromEntries(Object.entries(defs).map(([k, v]) => [k, { ...v, defaults: Object.fromEntries(v.params.map((p) => [p.id, p.def])) }])) as Record<InstrumentType, { name: string; params: ParamDef[]; defaults: Record<string, number> }>;

export const DRUM_PADS: { pitch: number; name: string }[] = [
  { pitch: 36, name: 'Kick' }, { pitch: 38, name: 'Snare' }, { pitch: 39, name: 'Clap' }, { pitch: 37, name: 'Rim' }, { pitch: 42, name: 'Closed hat' }, { pitch: 46, name: 'Open hat' },
  { pitch: 45, name: 'Low tom' }, { pitch: 50, name: 'High tom' }, { pitch: 49, name: 'Crash' }, { pitch: 51, name: 'Ride' }, { pitch: 56, name: 'Cowbell' }, { pitch: 70, name: 'Shaker' },
];

export const INSTRUMENT_PRESETS: { name: string; type: InstrumentType; params: Record<string, number> }[] = [
  { name: 'Warm Pad', type: 'synth', params: { wave1: 0, wave2: 0, detune: 18, cutoff: 900, reso: 10, envAmt: 12, attack: 0.6, decay: 1.5, sustain: 80, release: 1.4, lfoFilter: 12, lfoRate: 0.3, level: -12 } },
  { name: 'Bright Lead', type: 'synth', params: { wave1: 0, wave2: 1, detune: 9, cutoff: 5200, reso: 25, envAmt: 18, sustain: 85, glide: 40, lfoPitch: 6 } },
  { name: 'Pluck', type: 'synth', params: { wave1: 0, wave2: 1, semi2: 12, mix2: 30, cutoff: 500, envAmt: 52, reso: 30, attack: 0.002, decay: 0.22, sustain: 0, release: 0.2 } },
  { name: 'Sub Bass', type: 'synth', params: { wave1: 3, wave2: 2, mix2: 20, sub: 40, detune: 0, cutoff: 400, reso: 0, envAmt: 0, decay: 0.3, sustain: 90, release: 0.08, level: -5 } },
  { name: 'Round Bass', type: 'synth', params: { wave1: 0, wave2: 1, semi2: 0, detune: 5, sub: 60, cutoff: 260, reso: 25, envAmt: 30, decay: 0.28, sustain: 45, release: 0.09, level: -6 } },
  { name: 'Square Organ', type: 'synth', params: { wave1: 1, wave2: 3, semi2: 12, mix2: 70, detune: 2, cutoff: 6000, envAmt: 0, sustain: 100, attack: 0.004, release: 0.05, level: -13 } },
  { name: 'Electric Keys', type: 'keys', params: {} },
  { name: 'Bell Keys', type: 'keys', params: { ratio: 3.5, index: 75, decay: 4, release: 1.5, trem: 0 } },
  { name: 'Studio Piano', type: 'piano', params: {} },
  { name: 'Felt Piano', type: 'piano', params: { bright: 12, release: 0.35 } },
  { name: 'Standard Kit', type: 'drums', params: {} },
  { name: 'Tight Kit', type: 'drums', params: { decay: 0.55, tune: 2, snap: 70 } },
  { name: 'Boom Kit', type: 'drums', params: { decay: 2.2, tune: -4, snap: 30 } },
];

/** Exponential-ish ADSR evaluated per sample. */
class Env {
  v = 0; stage = 0;
  constructor(private a: number, private d: number, private s: number, private r: number) {}
  static make(sr: number, a: number, d: number, s: number, r: number) { return new Env(1 / Math.max(1, a * sr), 1 - onePole(d / 3, sr), s, 1 - onePole(r / 4, sr)); }
  release() { this.stage = 2; }
  next() {
    if (this.stage === 0) { this.v += this.a; if (this.v >= 1) { this.v = 1; this.stage = 1; } }
    else if (this.stage === 1) this.v += (this.s - this.v) * this.d;
    else { this.v += -this.v * this.r; if (this.v < 1e-4) { this.v = 0; this.stage = 3; } }
    return this.v;
  }
}

export abstract class Voice {
  /** Samples until automatic note-off; Infinity while held live. */
  left = Infinity;
  delay = 0;
  done = false;
  released = false;
  constructor(readonly pitch: number, protected g: number) {}
  off() { if (!this.released) { this.released = true; this.release(); } }
  protected abstract release(): void;
  protected abstract tick(): void;
  protected l = 0;
  protected r = 0;
  render(L: Float32Array, R: Float32Array, n: number) {
    for (let i = 0; i < n; i++) {
      if (this.delay > 0) { this.delay--; continue; }
      if (this.left-- <= 0) this.off();
      if (this.done) return;
      this.tick();
      L[i] += this.l * this.g; R[i] += this.r * this.g;
    }
  }
}

const blep = (t: number, dt: number) => (t < dt ? ((t /= dt), t + t - t * t - 1) : t > 1 - dt ? ((t = (t - 1) / dt), t * t + t + t + 1) : 0);
class SynthVoice extends Voice {
  private e: Env; private ph = [0, 0.37, 0.71]; private tri = [0, 0]; private z1 = 0; private z2 = 0; private f: number; private lfo = 0; private rng: Rng;
  constructor(pitch: number, vel: number, private p: Record<string, number>, private sr: number, from: number | null, seed: number) {
    super(pitch, dbToGain(p.level) * (0.25 + 0.75 * vel) * 0.5);
    this.e = Env.make(sr, p.attack, p.decay, p.sustain / 100, p.release);
    this.f = p.glide > 0 && from !== null ? midiToHz(from) : midiToHz(pitch);
    this.rng = new Rng(seed);
  }
  protected release() { this.e.release(); }
  private osc(i: number, w: number, dt: number) {
    let t = (this.ph[i] += dt);
    if (t >= 1) t = this.ph[i] -= 1;
    if (w === 3) return Math.sin(2 * Math.PI * t);
    if (w === 0) return 2 * t - 1 - blep(t, dt);
    const sq = (t < 0.5 ? 1 : -1) + blep(t, dt) - blep((t + 0.5) % 1, dt);
    if (w === 1) return sq * 0.8;
    this.tri[i] = this.tri[i] * 0.999 + sq * dt * 4;
    return this.tri[i];
  }
  protected tick() {
    const { p, sr } = this;
    const env = this.e.next();
    if (this.e.stage === 3) { this.done = true; this.l = this.r = 0; return; }
    const target = midiToHz(this.pitch);
    this.f = p.glide > 0 ? this.f + (target - this.f) * (1 - onePole(p.glide / 3000, sr)) : target;
    this.lfo = (this.lfo + p.lfoRate / sr) % 1;
    const lfo = Math.sin(2 * Math.PI * this.lfo);
    const f = this.f * (1 + (lfo * p.lfoPitch) / 100 * 0.06) / sr;
    const c = Math.pow(2, p.detune / 2400);
    let x = this.osc(0, p.wave1, Math.min(0.45, f / c)) + (this.osc(1, p.wave2, Math.min(0.45, f * c * Math.pow(2, p.semi2 / 12))) * p.mix2) / 100;
    if (p.sub) x += (this.osc(2, 3, f / 2) * p.sub) / 100;
    if (p.noise) x += (this.rng.bi() * p.noise) / 100;
    const fc = clamp(p.cutoff * Math.pow(2, (p.envAmt * env + (lfo * p.lfoFilter) / 100 * 24 + ((this.pitch - 60) * p.keyTrack) / 100) / 12), 20, sr * 0.45);
    const g = Math.tan((Math.PI * fc) / sr), k = 2 - (p.reso / 100) * 1.85;
    const a1 = 1 / (1 + g * (g + k)), v3 = x - this.z2, v1 = a1 * (this.z1 + g * v3), v2 = this.z2 + g * v1;
    this.z1 = 2 * v1 - this.z1; this.z2 = 2 * v2 - this.z2;
    this.l = this.r = v2 * env;
  }
}
class KeysVoice extends Voice {
  private e: Env; private m: Env; private a = 0; private b = 0; private lfo = 0; private vel: number;
  constructor(pitch: number, vel: number, private p: Record<string, number>, private sr: number) {
    super(pitch, dbToGain(p.level) * (0.2 + 0.8 * vel) * 0.45);
    this.vel = vel;
    this.e = Env.make(sr, p.attack, p.decay * 2 ** ((60 - pitch) / 24), p.sustain / 100, p.release);
    this.m = Env.make(sr, 0.001, Math.min(p.decay, 0.6), 0.1, p.release);
  }
  protected release() { this.e.release(); this.m.release(); }
  protected tick() {
    const e = this.e.next();
    if (this.e.stage === 3 || (this.e.stage === 1 && e < 1e-4)) { this.done = true; this.l = this.r = 0; return; }
    const f = midiToHz(this.pitch) / this.sr;
    const ratio = Math.min(this.p.ratio, 0.4 / f);
    this.a = (this.a + f) % 1; this.b = (this.b + f * ratio) % 1; this.lfo = (this.lfo + 5 / this.sr) % 1;
    const idx = (this.p.index / 100) * this.vel * this.m.next() * (ratio > 6 ? 1.2 : 4);
    const x = Math.sin(2 * Math.PI * this.a + idx * Math.sin(2 * Math.PI * this.b)) + 0.25 * Math.sin(2 * Math.PI * this.a + 0.6 * e * Math.sin(2 * Math.PI * this.a));
    const t = (Math.sin(2 * Math.PI * this.lfo) * this.p.trem) / 200;
    this.l = x * e * (1 + t); this.r = x * e * (1 - t);
  }
}
/** Additive string model: slightly inharmonic partials with frequency-dependent decay plus a hammer burst. */
class PianoVoice extends Voice {
  private c: Float64Array; private s: Float64Array; private cr: Float64Array; private ci: Float64Array; private amp: Float64Array; private dk: Float64Array;
  private rel = 1; private rk = 1; private n: number; private ham = 1; private hk: number; private rng: Rng; private pan: number; private t = 0;
  constructor(pitch: number, vel: number, p: Record<string, number>, sr: number, seed: number) {
    super(pitch, dbToGain(p.level) * Math.pow(vel, 1.3) * 0.5);
    const f0 = midiToHz(pitch), B = 0.0004 * 2 ** ((pitch - 60) / 16);
    const max = Math.max(3, Math.min(22, Math.floor((sr * 0.42) / f0)));
    this.n = max;
    const mk = () => new Float64Array(max);
    this.c = mk(); this.s = mk(); this.cr = mk(); this.ci = mk(); this.amp = mk(); this.dk = mk();
    const bright = 0.7 + (1 - p.bright / 100) * 1.6 + (1 - vel) * 0.8;
    for (let k = 0; k < max; k++) {
      const h = k + 1, f = Math.min(f0 * h * Math.sqrt(1 + B * h * h), sr * 0.47), w = (2 * Math.PI * f) / sr;
      this.cr[k] = Math.cos(w); this.ci[k] = Math.sin(w); this.c[k] = 0; this.s[k] = 1;
      this.amp[k] = (Math.pow(h, -bright) * Math.abs(Math.sin(Math.PI * h * 0.127)) * 1.9) || 0;
      const t60 = (p.decay * 9 * 2 ** ((48 - pitch) / 18)) / (1 + h * 0.32);
      this.dk[k] = Math.pow(10, -3 / (t60 * sr));
    }
    this.rk = 1;
    this.relK = Math.pow(10, -3 / (Math.max(0.02, p.release * 1.6) * sr));
    this.hk = onePole(0.004, sr); this.rng = new Rng(seed); this.pan = clamp((pitch - 60) / 100, -0.35, 0.35);
  }
  private relK: number;
  protected release() { this.rk = this.relK; }
  protected tick() {
    let x = 0, e = 0;
    for (let k = 0; k < this.n; k++) {
      const c = this.c[k] * this.cr[k] - this.s[k] * this.ci[k], s = this.c[k] * this.ci[k] + this.s[k] * this.cr[k];
      this.c[k] = c; this.s[k] = s;
      this.amp[k] *= this.dk[k];
      x += c * this.amp[k]; e += this.amp[k];
    }
    this.ham *= this.hk; this.rel *= this.rk;
    if (++this.t < 48) x *= this.t / 48;
    x = (x + this.rng.bi() * this.ham * 0.12) * this.rel;
    this.l = x * (1 - this.pan); this.r = x * (1 + this.pan);
    if (this.rel * e < 1e-4) this.done = true;
  }
}
class SampleVoice extends Voice {
  private pos = 0; private e: Env; private rate: number;
  constructor(pitch: number, vel: number, private m: Float32Array[], semis: number, sr: number, p: { attack: number; decay: number; sustain: number; release: number; level: number; loop?: number }, private oneShot: boolean) {
    super(pitch, dbToGain(p.level) * vel);
    this.rate = Math.pow(2, semis / 12);
    this.e = Env.make(sr, p.attack, p.decay, p.sustain / 100, p.release);
    this.loop = !!p.loop;
  }
  private loop: boolean;
  protected release() { if (!this.oneShot) this.e.release(); }
  protected tick() {
    const e = this.e.next();
    if (this.pos >= this.m[0].length) { if (this.loop) this.pos -= this.m[0].length; else this.done = true; }
    if (this.e.stage === 3) this.done = true;
    this.l = hermite(this.m[0], this.pos) * e;
    this.r = this.m[1] ? hermite(this.m[1], this.pos) * e : this.l;
    this.pos += this.rate;
  }
}

/** One-shot drum synthesis; every sound is generated from oscillators and noise (no samples). */
export function renderDrum(pitch: number, p: Record<string, number>, sr: number): Float32Array {
  const dec = p.decay, tune = Math.pow(2, p.tune / 12), snap = p.snap / 100;
  const len = ({ 36: 0.6, 38: 0.35, 39: 0.35, 37: 0.08, 42: 0.09, 46: 0.6, 45: 0.6, 50: 0.45, 49: 2, 51: 1.4, 56: 0.35, 70: 0.12 } as Record<number, number>)[pitch] ?? 0.3;
  const n = Math.round(len * dec * sr);
  const out = new Float32Array(n);
  const rng = new Rng(pitch * 7 + 1);
  let ph = 0, lp = 0, hp = 0, prev = 0;
  const metal = [205.3, 304.4, 369.6, 522.7, 540, 800], mph = metal.map((_, i) => i * 0.13);
  const ex = (t: number, tau: number) => Math.exp(-t / (tau * dec));
  const hpK = 1 - Math.exp((-2 * Math.PI * 7000) / sr);
  for (let i = 0; i < n; i++) {
    const t = i / sr, w = rng.bi();
    let x = 0;
    const body = (f0: number, f1: number, k: number, tau: number) => { ph += ((f1 + (f0 - f1) * Math.exp(-t / k)) * tune) / sr; return Math.sin(2 * Math.PI * ph) * ex(t, tau); };
    switch (pitch) {
      case 36: x = body(180 + 160 * snap, 48, 0.028, 0.17) * 1.05 + w * Math.exp(-t / 0.002) * snap * 0.5; x = Math.tanh(x * 1.6) * 0.95; break;
      case 38: hp = w - prev; prev = w; x = body(330, 185, 0.012, 0.07) * 0.65 + (w * 0.35 + hp * 0.3) * ex(t, 0.06 + 0.05 * snap); break;
      case 39: { lp += (w - lp) * 0.35; hp += (lp - hp) * 0.09; const b = lp - hp; const g = t < 0.03 ? Math.exp(-((t % 0.01) / 0.004)) : ex(t - 0.03, 0.07); x = b * g * 2.2; break; }
      case 37: x = (Math.sin(2 * Math.PI * 1700 * tune * t) * 0.5 + w * 0.3) * ex(t, 0.012); break;
      case 45: x = body(170, 95, 0.05, 0.18) * 0.9 + w * ex(t, 0.01) * 0.1; break;
      case 50: x = body(290, 165, 0.05, 0.13) * 0.9 + w * ex(t, 0.01) * 0.1; break;
      case 56: x = (Math.sign(Math.sin(2 * Math.PI * 540 * tune * t)) + Math.sign(Math.sin(2 * Math.PI * 800 * tune * t))) * 0.2 * ex(t, 0.08); break;
      case 70: hp = w - prev; prev = w; x = hp * 0.35 * Math.min(1, t / 0.02) * ex(Math.max(0, t - 0.02), 0.03); break;
      default: {
        let m = 0;
        for (let k = 0; k < 6; k++) { mph[k] += (metal[k] * 8 * tune) / sr; m += mph[k] % 1 < 0.5 ? 1 : -1; }
        const s = m / 6 * 0.5 + w * 0.5;
        lp += (s - lp) * hpK;
        const tau = pitch === 42 ? 0.018 : pitch === 46 ? 0.16 : pitch === 49 ? 0.55 : 0.4;
        x = (s - lp) * ex(t, tau) * (pitch === 51 ? 0.35 : 0.6);
        if (pitch === 51) x += Math.sin(2 * Math.PI * 3100 * tune * t) * 0.08 * ex(t, 0.3);
      }
    }
    out[i] = x * Math.min(1, (n - i) / 200);
  }
  return out;
}

const MAX_VOICES = 24;
export class InstrumentPlayer {
  voices: Voice[] = [];
  private last: number | null = null;
  private seed = 1;
  private drumCache = new Map<number, Float32Array[]>();
  private drumKey = '';
  constructor(private inst: Instrument, private sr: number, private media: (id: string) => Float32Array[] | undefined) {}
  update(i: Instrument) { this.inst = i; }
  reset() { this.seed = 1; this.last = null; this.voices = []; }
  noteOn(pitch: number, vel: number, delay: number, length: number) {
    const { inst, sr } = this, p = { ...INSTRUMENTS[inst.type].defaults, ...inst.params };
    let v: Voice | null = null;
    if (inst.type === 'synth') v = new SynthVoice(pitch, vel, p, sr, this.last, ++this.seed * 7919);
    else if (inst.type === 'keys') v = new KeysVoice(pitch, vel, p, sr);
    else if (inst.type === 'piano') v = new PianoVoice(pitch, vel, p, sr, ++this.seed * 104729);
    else if (inst.type === 'sampler') {
      const m = inst.mediaId ? this.media(inst.mediaId) : undefined;
      if (m) v = new SampleVoice(pitch, vel, m, pitch - p.root + p.tune / 100, sr, p as never, false);
    } else {
      const key = `${p.tune}|${p.decay}|${p.snap}`;
      if (key !== this.drumKey) { this.drumCache.clear(); this.drumKey = key; }
      const custom = inst.pads?.[pitch] ? this.media(inst.pads[pitch]) : undefined;
      let m = custom ?? this.drumCache.get(pitch);
      if (!m) this.drumCache.set(pitch, (m = [renderDrum(pitch, p, sr)]));
      if (pitch === 42) for (const o of this.voices) if (o.pitch === 46) { o.done = true; } // closed hat chokes open hat
      v = new SampleVoice(pitch, vel * vel * 0.7 + vel * 0.3, m, custom ? p.tune : 0, sr, { attack: 0.0005, decay: 1, sustain: 100, release: 0.05, level: p.level }, true);
    }
    if (!v) return;
    v.delay = delay; v.left = length;
    this.last = pitch;
    if (this.voices.length >= MAX_VOICES) { const i = this.voices.findIndex((x) => x.released); this.voices.splice(Math.max(0, i), 1); }
    this.voices.push(v);
  }
  noteOff(pitch: number) { for (const v of this.voices) if (v.pitch === pitch && v.left === Infinity) v.off(); }
  allOff() { for (const v of this.voices) { if (v.delay > 0) v.done = true; v.off(); } }
  render(L: Float32Array, R: Float32Array, n: number) {
    for (const v of this.voices) v.render(L, R, n);
    if (this.voices.some((v) => v.done)) this.voices = this.voices.filter((v) => !v.done);
  }
}

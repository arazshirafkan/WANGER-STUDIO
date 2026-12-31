import { Biquad, type Coefs } from './biquad.ts';
import { lowpassFir } from './util.ts';

/** ITU-R BS.1770 K-weighting, re-derived for any sample rate from the analogue prototype. */
export function kWeighting(sr: number): [Coefs, Coefs] {
  const shelf = () => {
    const f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
    const K = Math.tan((Math.PI * f0) / sr);
    const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
    const a0 = 1 + K / Q + K * K;
    return {
      b0: (Vh + (Vb * K) / Q + K * K) / a0, b1: (2 * (K * K - Vh)) / a0, b2: (Vh - (Vb * K) / Q + K * K) / a0,
      a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q + K * K) / a0,
    };
  };
  const hp = () => {
    const f0 = 38.13547087602444, Q = 0.5003270373238773;
    const K = Math.tan((Math.PI * f0) / sr);
    const a0 = 1 + K / Q + K * K;
    return { b0: 1, b1: -2, b2: 1, a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q + K * K) / a0 };
  };
  return [shelf(), hp()];
}

const TP_H = lowpassFir(65, 0.1225, 6);
/** 4x-oversampled inter-sample peak detector. Output refers to the input 8 samples earlier. */
export class TruePeak {
  static readonly delay = 8;
  private h = new Float64Array(32);
  private w = 0;
  tick(x: number) {
    const { h } = this;
    h[this.w] = x;
    let max = 0;
    for (let p = 0; p < 4; p++) {
      let s = 0;
      for (let k = p, j = 0; k < 65; k += 4, j++) s += TP_H[k] * h[(this.w - j) & 31];
      const a = Math.abs(s * 4);
      if (a > max) max = a;
    }
    const o = Math.abs(h[(this.w - 8) & 31]);
    this.w = (this.w + 1) & 31;
    return o > max ? o : max;
  }
}

const toLufs = (e: number) => (e > 1e-12 ? -0.691 + 10 * Math.log10(e) : -Infinity);

/** Streaming EBU R128 / BS.1770-4 meter: momentary (400 ms), short-term (3 s), gated integrated, LRA. */
export class LoudnessMeter {
  private fl: Biquad[];
  private fr: Biquad[];
  private hop: number;
  private acc = 0;
  private cnt = 0;
  private hops: number[] = []; // mean-square energy of every 100 ms hop
  momentary = -Infinity;
  shortTerm = -Infinity;
  maxMomentary = -Infinity;
  maxShortTerm = -Infinity;
  constructor(sr: number) {
    const k = kWeighting(sr);
    this.fl = k.map((c) => new Biquad(c));
    this.fr = k.map((c) => new Biquad(c));
    this.hop = Math.round(sr / 10);
  }
  process(L: Float32Array, R: Float32Array, n = L.length) {
    for (let i = 0; i < n; i++) {
      const l = this.fl[1].tick(this.fl[0].tick(L[i]));
      const r = this.fr[1].tick(this.fr[0].tick(R[i]));
      this.acc += l * l + r * r;
      if (++this.cnt === this.hop) {
        this.hops.push(this.acc / this.hop);
        this.acc = 0;
        this.cnt = 0;
        const N = this.hops.length;
        if (N >= 4) {
          this.momentary = toLufs(this.mean(N - 4, 4));
          this.maxMomentary = Math.max(this.maxMomentary, this.momentary);
        }
        if (N >= 30) {
          this.shortTerm = toLufs(this.mean(N - 30, 30));
          this.maxShortTerm = Math.max(this.maxShortTerm, this.shortTerm);
        }
      }
    }
  }
  private mean(a: number, len: number) {
    let s = 0;
    for (let i = a; i < a + len; i++) s += this.hops[i];
    return s / len;
  }
  integrated() {
    const blocks: number[] = [];
    for (let i = 0; i + 4 <= this.hops.length; i++) blocks.push(this.mean(i, 4));
    const abs = blocks.filter((e) => toLufs(e) > -70);
    if (!abs.length) return -Infinity;
    const avg = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
    const gate = toLufs(avg(abs)) - 10;
    const rel = abs.filter((e) => toLufs(e) > gate);
    return rel.length ? toLufs(avg(rel)) : -Infinity;
  }
  /** EBU Tech 3342 loudness range; null when there is under 3 s of audio. */
  range(): number | null {
    const st: number[] = [];
    for (let i = 0; i + 30 <= this.hops.length; i++) st.push(this.mean(i, 30));
    const abs = st.filter((e) => toLufs(e) > -70);
    if (!abs.length) return null;
    const gate = toLufs(abs.reduce((s, v) => s + v, 0) / abs.length) - 20;
    const v = abs.map(toLufs).filter((l) => l > gate).sort((a, b) => a - b);
    const at = (p: number) => v[Math.round((v.length - 1) * p)];
    return at(0.95) - at(0.1);
  }
}

export function integratedLoudness(ch: Float32Array[], sr: number) {
  const m = new LoudnessMeter(sr);
  // BS.1770 sums channels: a mono file played on both speakers is measured as dual mono here.
  m.process(ch[0], ch[1] ?? ch[0]);
  return m.integrated();
}

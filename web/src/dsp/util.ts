/** Shared DSP primitives. Everything in src/dsp is plain TypeScript with no DOM or Web Audio
 *  dependency so the same code runs in the AudioWorklet, in export workers and in Node tests. */

export const dbToGain = (db: number) => Math.pow(10, db / 20);
export const gainToDb = (g: number) => (g > 1e-10 ? 20 * Math.log10(g) : -200);
export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const midiToHz = (m: number, a4 = 440) => a4 * Math.pow(2, (m - 69) / 12);
export const hzToMidi = (f: number, a4 = 440) => 69 + 12 * Math.log2(f / a4);
/** One-pole coefficient reaching 1-1/e after `seconds`. */
export const onePole = (seconds: number, sr: number) => (seconds <= 0 ? 0 : Math.exp(-1 / (seconds * sr)));

/** Per-sample one-pole parameter smoother (avoids zipper noise). */
export class Smooth {
  private a: number;
  target: number;
  constructor(public v: number, sr: number, ms = 10) {
    this.target = v;
    this.a = 1 - onePole(ms / 1000, sr);
  }
  next() {
    return (this.v += (this.target - this.v) * this.a);
  }
}

/** Circular delay line with fractional (linear-interpolated) reads. */
export class DelayLine {
  readonly buf: Float32Array;
  private mask: number;
  w = 0;
  constructor(maxSamples: number) {
    let n = 1;
    while (n < maxSamples + 4) n <<= 1;
    this.buf = new Float32Array(n);
    this.mask = n - 1;
  }
  write(x: number) {
    this.buf[this.w] = x;
    this.w = (this.w + 1) & this.mask;
  }
  /** Value written `d` writes ago (d = 1 is the most recent). */
  read(d: number) {
    return this.buf[(this.w - d) & this.mask];
  }
  readFrac(d: number) {
    const i = Math.floor(d);
    const f = d - i;
    const a = this.buf[(this.w - i) & this.mask];
    const b = this.buf[(this.w - i - 1) & this.mask];
    return a + (b - a) * f;
  }
  clear() {
    this.buf.fill(0);
  }
}

/** Integer stereo delay used for plugin delay compensation. */
export class StereoDelay {
  private l: DelayLine;
  private r: DelayLine;
  constructor(readonly samples: number) {
    this.l = new DelayLine(samples + 1);
    this.r = new DelayLine(samples + 1);
  }
  process(L: Float32Array, R: Float32Array, n: number) {
    if (!this.samples) return;
    const d = this.samples + 1;
    for (let i = 0; i < n; i++) {
      this.l.write(L[i]);
      this.r.write(R[i]);
      L[i] = this.l.read(d);
      R[i] = this.r.read(d);
    }
  }
}

function besselI0(x: number) {
  let sum = 1;
  let t = 1;
  for (let k = 1; k < 40; k++) {
    t *= (x / (2 * k)) ** 2;
    sum += t;
    if (t < 1e-12 * sum) break;
  }
  return sum;
}
export function kaiser(x: number, beta: number) {
  // x in [-1, 1]
  return Math.abs(x) >= 1 ? 0 : besselI0(beta * Math.sqrt(1 - x * x)) / besselI0(beta);
}
export const sinc = (x: number) => (Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));

/** Linear-phase low-pass FIR. `fc` is a fraction of the sample rate. Unity DC gain. */
export function lowpassFir(taps: number, fc: number, beta = 8) {
  const h = new Float64Array(taps);
  const c = (taps - 1) / 2;
  let s = 0;
  for (let i = 0; i < taps; i++) {
    h[i] = 2 * fc * sinc(2 * fc * (i - c)) * kaiser((i - c) / (c + 1), beta);
    s += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= s;
  return h;
}

const OS_TAPS = 65;
const OS_H = lowpassFir(OS_TAPS, 0.115, 7);

/** 4x oversampling wrapper for memoryless nonlinearities; adds exactly 16 samples of latency. */
export class Oversampler4 {
  static readonly latency = 16;
  private hist = new Float64Array(32); // input history (ring of 32)
  private hw = 0;
  private dn = new Float64Array(128); // 4x-rate history (ring of 128)
  private dw = 0;
  private last = 0;
  process(buf: Float32Array, n: number, shape: (x: number) => number) {
    const { hist, dn } = this;
    for (let i = 0; i < n; i++) {
      hist[this.hw] = buf[i];
      for (let p = 0; p < 4; p++) {
        let s = 0;
        for (let k = p, j = 0; k < OS_TAPS; k += 4, j++) s += OS_H[k] * hist[(this.hw - j) & 31];
        // Average the curve along the segment since the last point (numerical antiderivative
        // anti-aliasing): suppresses harmonics that would otherwise fold around the 4x rate.
        const x = s * 4, d = (x - this.last) / 8;
        dn[this.dw] = d > -1e-7 && d < 1e-7 ? shape(x) : (shape(x - 7 * d) + shape(x - 5 * d) + shape(x - 3 * d) + shape(x - d)) / 4;
        this.last = x;
        if (p === 0) {
          // Decimate on phase 0 so total group delay is (32 + 32) / 4 = 16 input samples.
          let o = 0;
          for (let k = 0; k < OS_TAPS; k++) o += OS_H[k] * dn[(this.dw - k) & 127];
          buf[i] = o;
        }
        this.dw = (this.dw + 1) & 127;
      }
      this.hw = (this.hw + 1) & 31;
    }
  }
}

/** Deterministic PRNG so noise-based instruments render identically on playback and export. */
export class Rng {
  constructor(private s = 0x12345678) {}
  next() {
    let x = this.s;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.s = x;
    return (x >>> 0) / 4294967296;
  }
  bi() {
    return this.next() * 2 - 1;
  }
}

/** Cubic Hermite read from an array; zero outside its bounds. */
export function hermite(x: Float32Array, pos: number) {
  const i = Math.floor(pos);
  const f = pos - i;
  const n = x.length;
  const a = i >= 1 && i - 1 < n ? x[i - 1] : 0;
  const b = i >= 0 && i < n ? x[i] : 0;
  const c = i >= -1 && i + 1 < n ? x[i + 1] : 0;
  const d = i >= -2 && i + 2 < n ? x[i + 2] : 0;
  const c1 = 0.5 * (c - a);
  const c2 = a - 2.5 * b + 2 * c - 0.5 * d;
  const c3 = 0.5 * (d - a) + 1.5 * (b - c);
  return ((c3 * f + c2) * f + c1) * f + b;
}

export function mixToMono(ch: Float32Array[]): Float32Array {
  if (ch.length === 1) return ch[0];
  const out = new Float32Array(ch[0].length);
  for (const c of ch) for (let i = 0; i < out.length; i++) out[i] += c[i] / ch.length;
  return out;
}

import { FFT, hann } from './fft.ts';

export const NR_SIZE = 2048;
const HOP = NR_SIZE / 4;
const BINS = NR_SIZE / 2 + 1;

export interface NoiseProfile { sr: number; power: number[] }

/** Average power spectrum of a noise-only passage, used as the spectral-subtraction reference. */
export function learnNoiseProfile(x: Float32Array, sr: number, start = 0, end = x.length): NoiseProfile {
  const fft = new FFT(NR_SIZE);
  const win = hann(NR_SIZE).map(Math.sqrt);
  const pow = new Float64Array(BINS);
  let frames = 0;
  if (end - start < NR_SIZE) throw new Error('Noise sample is too short; select at least 50 ms');
  for (let p = start; p + NR_SIZE <= end; p += HOP) {
    const re = new Float64Array(NR_SIZE);
    const im = new Float64Array(NR_SIZE);
    for (let i = 0; i < NR_SIZE; i++) re[i] = x[p + i] * win[i];
    fft.transform(re, im);
    for (let k = 0; k < BINS; k++) pow[k] += re[k] * re[k] + im[k] * im[k];
    frames++;
  }
  return { sr, power: Array.from(pow, (v) => Number((v / frames).toPrecision(5))) };
}

/** Streaming STFT noise reducer with a decision-directed Wiener gain. Latency: NR_SIZE samples.
 *  Without a learned profile it tracks the noise floor with minimum statistics. */
export class SpectralDenoiser {
  static readonly latency = NR_SIZE;
  amountDb = 12;
  sensitivity = 1.5;
  smoothing = 0.6;
  private fft = new FFT(NR_SIZE);
  private win = hann(NR_SIZE).map(Math.sqrt);
  private inp: Float64Array[];
  private out: Float64Array[];
  private pos = 0;
  private fill = 0;
  private profile: Float64Array | null = null;
  private floor = new Float64Array(BINS).fill(-1);
  private smoothP = new Float64Array(BINS);
  private prevClean = new Float64Array(BINS);
  private gain = new Float64Array(BINS).fill(1);
  private re: Float64Array[];
  private im: Float64Array[];
  constructor(private sr: number, private channels = 2) {
    const mk = () => Array.from({ length: channels }, () => new Float64Array(NR_SIZE));
    this.inp = mk();
    this.out = mk();
    this.re = mk();
    this.im = mk();
  }
  setProfile(p: NoiseProfile | null) {
    if (!p || !p.power?.length) { this.profile = null; return; }
    this.profile = new Float64Array(BINS);
    for (let k = 0; k < BINS; k++) {
      // The profile may have been learned at another sample rate; map by frequency.
      const src = (k * this.sr) / p.sr;
      const i = Math.min(Math.floor(src), p.power.length - 1);
      const j = Math.min(i + 1, p.power.length - 1);
      this.profile[k] = p.power[i] + (p.power[j] - p.power[i]) * (src - Math.floor(src));
    }
  }
  process(ch: Float32Array[], n: number) {
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < this.channels; c++) {
        this.inp[c][this.pos] = ch[c][i];
        ch[c][i] = this.out[c][this.pos];
        this.out[c][this.pos] = 0;
      }
      this.pos = (this.pos + 1) % NR_SIZE;
      if (++this.fill === HOP) {
        this.fill = 0;
        this.frame();
      }
    }
  }
  private frame() {
    const { win, re, im } = this;
    for (let c = 0; c < this.channels; c++) {
      for (let i = 0; i < NR_SIZE; i++) re[c][i] = this.inp[c][(this.pos + i) % NR_SIZE] * win[i];
      im[c].fill(0);
      this.fft.transform(re[c], im[c]);
    }
    const minGain = Math.pow(10, -this.amountDb / 20);
    const decay = Math.pow(10, 3 / 10 / (this.sr / HOP)); // adaptive floor may rise 3 dB/s
    const raw = new Float64Array(BINS);
    for (let k = 0; k < BINS; k++) {
      let p = 0;
      for (let c = 0; c < this.channels; c++) p += re[c][k] ** 2 + im[c][k] ** 2;
      p /= this.channels;
      let noise: number;
      if (this.profile) noise = this.profile[k];
      else {
        this.smoothP[k] = this.floor[k] < 0 ? p : 0.85 * this.smoothP[k] + 0.15 * p;
        this.floor[k] = this.floor[k] < 0 ? this.smoothP[k] : Math.min(this.smoothP[k], this.floor[k] * decay + 1e-14);
        noise = this.floor[k] * 2.2; // bias compensation for tracking a minimum
      }
      noise = noise * this.sensitivity + 1e-14;
      const post = Math.max(p / noise - 1, 0);
      const prior = 0.94 * (this.prevClean[k] / noise) + 0.06 * post;
      raw[k] = Math.max(minGain, prior / (1 + prior));
      this.prevClean[k] = raw[k] * raw[k] * p;
    }
    for (let k = 0; k < BINS; k++) {
      const a = raw[Math.max(0, k - 1)];
      const b = raw[Math.min(BINS - 1, k + 1)];
      const g = (a + 2 * raw[k] + b) / 4;
      // Opens instantly (keeps transients), closes smoothly (hides musical noise).
      this.gain[k] = g > this.gain[k] ? g : this.gain[k] * this.smoothing + g * (1 - this.smoothing);
    }
    for (let c = 0; c < this.channels; c++) {
      for (let k = 0; k < BINS; k++) {
        const g = this.gain[k];
        re[c][k] *= g;
        im[c][k] *= g;
        if (k > 0 && k < BINS - 1) {
          re[c][NR_SIZE - k] *= g;
          im[c][NR_SIZE - k] *= g;
        }
      }
      this.fft.transform(re[c], im[c], true);
      // sqrt-Hann twice at 75% overlap sums to 2.
      for (let i = 0; i < NR_SIZE; i++) this.out[c][(this.pos + i) % NR_SIZE] += re[c][i] * win[i] * 0.5;
    }
  }
}

/** Attenuate a time/frequency rectangle (spectral repair). Returns a new buffer. */
export function spectralAttenuate(x: Float32Array, sr: number, t0: number, t1: number, f0: number, f1: number, gainDb: number) {
  const fft = new FFT(NR_SIZE);
  const win = hann(NR_SIZE).map(Math.sqrt);
  const out = Float32Array.from(x);
  const g = Math.pow(10, gainDb / 20);
  const a = Math.max(0, Math.round(t0 * sr));
  const b = Math.min(x.length, Math.round(t1 * sr));
  const k0 = Math.floor((f0 * NR_SIZE) / sr);
  const k1 = Math.ceil((f1 * NR_SIZE) / sr);
  const re = new Float64Array(NR_SIZE);
  const im = new Float64Array(NR_SIZE);
  // Only the removed component is resynthesised and subtracted, so audio outside is bit-identical.
  for (let p = a - NR_SIZE + HOP; p < b; p += HOP) {
    const mid = p + NR_SIZE / 2;
    if (mid < a || mid >= b) continue;
    for (let i = 0; i < NR_SIZE; i++) re[i] = (x[p + i] ?? 0) * win[i];
    im.fill(0);
    fft.transform(re, im);
    for (let k = 0; k <= NR_SIZE / 2; k++) {
      const m = k >= k0 && k <= k1 ? 1 - g : 0;
      re[k] *= m; im[k] *= m;
      if (k > 0 && k < NR_SIZE / 2) { re[NR_SIZE - k] *= m; im[NR_SIZE - k] *= m; }
    }
    fft.transform(re, im, true);
    for (let i = 0; i < NR_SIZE; i++) if (p + i >= 0 && p + i < out.length) out[p + i] -= re[i] * win[i] * 0.5;
  }
  return out;
}

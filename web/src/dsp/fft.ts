/** In-place radix-2 complex FFT with precomputed twiddles. */
export class FFT {
  private cos: Float64Array;
  private sin: Float64Array;
  private rev: Uint32Array;
  constructor(readonly n: number) {
    if (n < 2 || n & (n - 1)) throw new Error('FFT size must be a power of two');
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      this.rev[i] = r;
    }
  }
  /** Forward by default. The inverse is scaled by 1/n. */
  transform(re: Float64Array, im: Float64Array, inverse = false) {
    const { n, rev, cos, sin } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    const sgn = inverse ? 1 : -1;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const wr = cos[k];
          const wi = sgn * sin[k];
          const q = j + half;
          const tr = re[q] * wr - im[q] * wi;
          const ti = re[q] * wi + im[q] * wr;
          re[q] = re[j] - tr;
          im[q] = im[j] - ti;
          re[j] += tr;
          im[j] += ti;
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }
}

export function hann(n: number) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

/** Hann-windowed amplitude spectrum in dBFS (a full-scale sine reads about 0 dB). */
export function spectrumDb(x: Float32Array, start: number, fft: FFT, win: Float64Array, out: Float32Array) {
  const n = fft.n;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = (x[start + i] ?? 0) * win[i];
  fft.transform(re, im);
  for (let k = 0; k < n / 2; k++) {
    const m = (Math.hypot(re[k], im[k]) * 4) / n;
    out[k] = m > 1e-10 ? 20 * Math.log10(m) : -200;
  }
}

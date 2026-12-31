import { FFT } from './fft.ts';

/** Uniformly partitioned overlap-save convolution. With a fixed 128-sample block it adds no latency. */
export class Convolver {
  private fft: FFT;
  private parts: { re: Float64Array; im: Float64Array }[] = [];
  private hist: { re: Float64Array; im: Float64Array }[] = [];
  private pos = 0;
  private prev: Float64Array;
  private re: Float64Array;
  private im: Float64Array;
  constructor(ir: Float32Array, private block = 128) {
    const n = block * 2;
    this.fft = new FFT(n);
    this.prev = new Float64Array(block);
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
    const count = Math.max(1, Math.ceil(ir.length / block));
    for (let p = 0; p < count; p++) {
      const re = new Float64Array(n);
      const im = new Float64Array(n);
      for (let i = 0; i < block; i++) re[i] = ir[p * block + i] ?? 0;
      this.fft.transform(re, im);
      this.parts.push({ re, im });
      this.hist.push({ re: new Float64Array(n), im: new Float64Array(n) });
    }
  }
  process(b: Float32Array) {
    const { block, parts, hist, re, im, prev } = this;
    const cur = hist[this.pos];
    for (let i = 0; i < block; i++) {
      cur.re[i] = prev[i];
      cur.re[block + i] = prev[i] = b[i];
    }
    cur.im.fill(0);
    this.fft.transform(cur.re, cur.im);
    re.fill(0);
    im.fill(0);
    const P = parts.length;
    // Spectra of real signals are conjugate-symmetric: accumulate half, mirror the rest.
    for (let p = 0; p < P; p++) {
      const h = hist[(this.pos - p + P) % P];
      const q = parts[p];
      for (let k = 0; k <= block; k++) {
        re[k] += h.re[k] * q.re[k] - h.im[k] * q.im[k];
        im[k] += h.re[k] * q.im[k] + h.im[k] * q.re[k];
      }
    }
    for (let k = 1; k < block; k++) {
      re[2 * block - k] = re[k];
      im[2 * block - k] = -im[k];
    }
    this.fft.transform(re, im, true);
    for (let i = 0; i < block; i++) b[i] = re[block + i];
    this.pos = (this.pos + 1) % P;
  }
}

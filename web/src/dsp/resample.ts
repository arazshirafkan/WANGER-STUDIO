import { kaiser, sinc } from './util.ts';

const ZEROS = 48;
const RES = 512;
let table: Float32Array | null = null;
function kernel() {
  if (table) return table;
  table = new Float32Array(ZEROS * RES + 2);
  for (let i = 0; i <= ZEROS * RES; i++) table[i] = sinc(i / RES) * kaiser(i / (ZEROS * RES), 9);
  return table;
}

/** Band-limited windowed-sinc resampling. Offline quality: 96 taps, pass band to 95% of Nyquist. */
export function resample(x: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return x;
  return resampleRatio(x, to / from);
}

/** ratio = output length / input length. */
export function resampleRatio(x: Float32Array, ratio: number): Float32Array {
  const k = kernel();
  const n = Math.round(x.length * ratio);
  const out = new Float32Array(n);
  const cut = Math.min(1, ratio) * 0.95;
  const half = ZEROS / cut;
  for (let i = 0; i < n; i++) {
    const c = i / ratio;
    const a = Math.max(0, Math.ceil(c - half));
    const b = Math.min(x.length - 1, Math.floor(c + half));
    let s = 0;
    for (let j = a; j <= b; j++) {
      const p = Math.abs(j - c) * cut * RES;
      const pi = p | 0;
      s += x[j] * (k[pi] + (k[pi + 1] - k[pi]) * (p - pi));
    }
    out[i] = s * cut;
  }
  return out;
}

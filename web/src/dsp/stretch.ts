import { hann } from './fft.ts';
import { resampleRatio } from './resample.ts';
import { mixToMono } from './util.ts';

/** WSOLA time-stretch. ratio > 1 makes audio longer (slower); pitch is unchanged. Channels stay phase-locked. */
export function timeStretch(ch: Float32Array[], sr: number, ratio: number, progress?: (p: number) => void): Float32Array[] {
  if (Math.abs(ratio - 1) < 1e-6) return ch.map((c) => c.slice());
  const N = Math.round((sr * 0.05) / 2) * 2;
  const Hs = N / 2;
  const S = Math.round(sr * 0.012);
  const mono = mixToMono(ch);
  const len = mono.length;
  const outLen = Math.round(len * ratio);
  const win = hann(N);
  const out = ch.map(() => new Float32Array(outLen + N));
  let prev = 0;
  for (let k = 0; k * Hs < outLen + Hs; k++) {
    const os = k * Hs - Hs;
    const nominal = Math.round((k * Hs) / ratio) - Hs;
    let pos = nominal;
    if (k > 0) {
      const ref = prev + Hs; // natural continuation of the previous segment
      let best = -Infinity;
      const score = (c: number, step: number) => {
        let s = 0, e = 1e-9;
        for (let i = 0; i < Hs; i += step) { const a = mono[ref + i] ?? 0, b = mono[c + i] ?? 0; s += a * b; e += b * b; }
        return s / Math.sqrt(e);
      };
      let coarse = nominal;
      for (let c = nominal - S; c <= nominal + S; c += 4) { const v = score(c, 4); if (v > best) { best = v; coarse = c; } }
      best = -Infinity;
      for (let c = coarse - 4; c <= coarse + 4; c++) { const v = score(c, 1); if (v > best) { best = v; pos = c; } }
    }
    for (let c = 0; c < ch.length; c++)
      for (let i = 0; i < N; i++) {
        const o = os + i;
        if (o >= 0 && o < out[c].length) out[c][o] += (ch[c][pos + i] ?? 0) * win[i];
      }
    prev = pos;
    if (progress && k % 50 === 0) progress((k * Hs) / outLen);
  }
  return out.map((o) => o.slice(0, outLen));
}

/** Constant transposition: stretch then resample back to the original duration. */
export function transpose(ch: Float32Array[], sr: number, semitones: number, progress?: (p: number) => void): Float32Array[] {
  const r = Math.pow(2, semitones / 12);
  const st = timeStretch(ch, sr, r, progress);
  return st.map((c) => {
    const o = resampleRatio(c, 1 / r);
    const out = new Float32Array(ch[0].length);
    out.set(o.subarray(0, out.length));
    return out;
  });
}

import { FFT, hann, spectrumDb } from '../src/dsp/fft.ts';
import { createFx } from '../src/dsp/effects.ts';
import { gainToDb, Rng } from '../src/dsp/util.ts';

export const SR = 48000;
export const sine = (f: number, sec: number, amp = 0.5, sr = SR) => Float32Array.from({ length: Math.round(sec * sr) }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / sr));
export const noise = (sec: number, amp = 0.5, sr = SR, seed = 99) => { const r = new Rng(seed); return Float32Array.from({ length: Math.round(sec * sr) }, () => amp * r.bi()); };
export const rms = (x: Float32Array, a = 0, b = x.length) => { a = Math.round(a); b = Math.round(b); let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / (b - a)); };
export const rmsDb = (x: Float32Array, a = 0, b = x.length) => gainToDb(rms(x, a, b));
export const peak = (x: Float32Array, a = 0, b = x.length) => { let p = 0; for (let i = a; i < b; i++) p = Math.max(p, Math.abs(x[i])); return p; };
export const ctx = (tempo = 120) => ({ tempo, media: () => undefined });

/** Run a stereo signal through an effect in 128-sample blocks; output keeps the effect's latency. */
export function runFx(type: string, params: Record<string, number>, L: Float32Array, R = L, sr = SR, data?: object) {
  const fx = createFx(type, sr, params);
  if (data) fx.setData(data);
  const n = Math.ceil(L.length / 128) * 128;
  const l = new Float32Array(n), r = new Float32Array(n);
  l.set(L); r.set(R);
  for (let i = 0; i < n; i += 128) fx.process(l.subarray(i, i + 128), r.subarray(i, i + 128), 128, ctx());
  return { L: l, R: r, fx };
}
/** Steady-state gain in dB of a sine through an effect. */
export function gainAt(type: string, params: Record<string, number>, f: number, amp = 0.1) {
  const x = sine(f, 1, amp);
  const { L } = runFx(type, params, x);
  return rmsDb(L, SR / 2, SR) - rmsDb(x, SR / 2, SR);
}
export function levelAt(x: Float32Array, f: number, start = 0, size = 16384, sr = SR) {
  const db = new Float32Array(size / 2);
  spectrumDb(x, start, new FFT(size), hann(size), db);
  const k = Math.round((f * size) / sr);
  return Math.max(...db.slice(Math.max(0, k - 2), k + 3));
}
/** Harmonic-rich voice-like tone: saw through two formants, with optional vibrato (cents). */
export function voice(midiAt: (t: number) => number, sec: number, sr = SR) {
  const n = Math.round(sec * sr), out = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const f = 440 * 2 ** ((midiAt(i / sr) - 69) / 12);
    ph += f / sr;
    let s = 0;
    for (let h = 1; h * f < 7000; h++) {
      const hf = h * f;
      const a = 1 / (1 + ((hf - 650) / 150) ** 2) + 0.5 / (1 + ((hf - 1500) / 200) ** 2) + 0.05;
      s += (a / Math.sqrt(h)) * Math.sin(2 * Math.PI * h * ph);
    }
    out[i] = s * 0.15;
  }
  return out;
}

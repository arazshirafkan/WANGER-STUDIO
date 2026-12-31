import { Biquad, design } from './biquad.ts';
import { dbToGain, gainToDb } from './util.ts';

export interface Region { start: number; end: number }

function rmsEnvelope(x: Float32Array, sr: number, ms = 10) {
  const n = Math.round((sr * ms) / 1000);
  const out = new Float32Array(Math.ceil(x.length / n));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    const b = Math.min(x.length, (i + 1) * n);
    for (let j = i * n; j < b; j++) s += x[j] * x[j];
    out[i] = Math.sqrt(s / Math.max(1, b - i * n));
  }
  return { env: out, dt: n / sr };
}

export function detectSilence(x: Float32Array, sr: number, thresholdDb = -50, minSec = 0.3): Region[] {
  const { env, dt } = rmsEnvelope(x, sr);
  const th = dbToGain(thresholdDb);
  const out: Region[] = [];
  let s = -1;
  for (let i = 0; i <= env.length; i++) {
    const q = i < env.length && env[i] < th;
    if (q && s < 0) s = i;
    if (!q && s >= 0) {
      if ((i - s) * dt >= minSec) out.push({ start: s * dt, end: Math.min(x.length / sr, i * dt) });
      s = -1;
    }
  }
  return out;
}

/** Runs of consecutive samples pinned at the signal's own maximum. */
export function detectClipping(ch: Float32Array[], sr: number, minRun = 3) {
  let peak = 0;
  for (const c of ch) for (const v of c) if (Math.abs(v) > peak) peak = Math.abs(v);
  const regions: Region[] = [];
  let samples = 0;
  if (peak < 0.5) return { samples, regions };
  const lim = peak * 0.9995;
  for (const c of ch) {
    let run = 0;
    for (let i = 0; i <= c.length; i++) {
      if (i < c.length && Math.abs(c[i]) >= lim) { run++; continue; }
      if (run >= minRun) {
        samples += run;
        const s = (i - run) / sr, last = regions[regions.length - 1];
        if (last && s - last.end < 0.05 && s >= last.start) last.end = i / sr;
        else regions.push({ start: s, end: i / sr });
      }
      run = 0;
    }
  }
  return { samples, regions: regions.sort((a, b) => a.start - b.start) };
}

/** Breath candidates: quiet, noisy (high zero-crossing) passages between louder phrases. */
export function detectBreaths(x: Float32Array, sr: number): Region[] {
  const { env, dt } = rmsEnvelope(x, sr);
  const n = Math.round(dt * sr);
  const loud = [...env].sort((a, b) => a - b)[Math.floor(env.length * 0.9)] || 0;
  const out: Region[] = [];
  let s = -1;
  for (let i = 0; i <= env.length; i++) {
    let hit = false;
    if (i < env.length && env[i] > loud * 0.01 && env[i] < loud * 0.2) {
      let zc = 0;
      for (let j = i * n + 1; j < Math.min(x.length, (i + 1) * n); j++) if (x[j] >= 0 !== x[j - 1] >= 0) zc++;
      hit = (zc / n) * sr > 3000;
    }
    if (hit && s < 0) s = i;
    if (!hit && s >= 0) {
      const d = (i - s) * dt;
      if (d >= 0.08 && d <= 0.9) out.push({ start: s * dt, end: i * dt });
      s = -1;
    }
  }
  return out;
}

/** Plosive candidates: sudden bursts dominated by energy under 120 Hz. */
export function detectPlosives(x: Float32Array, sr: number): Region[] {
  const low = Float32Array.from(x);
  new Biquad(design('lowpass', 120, sr)).process(low);
  new Biquad(design('lowpass', 120, sr)).process(low);
  const a = rmsEnvelope(low, sr), b = rmsEnvelope(x, sr);
  const out: Region[] = [];
  for (let i = 3; i < a.env.length; i++) {
    const before = (a.env[i - 3] + a.env[i - 2]) / 2;
    if (a.env[i] > dbToGain(-30) && a.env[i] > before * 4 && a.env[i] > b.env[i] * 0.7) {
      const start = i * a.dt, last = out[out.length - 1];
      if (last && start - last.end < 0.05) last.end = start + 0.06;
      else out.push({ start: Math.max(0, start - 0.01), end: start + 0.06 });
    }
  }
  return out;
}

/** Detects impulsive clicks in the second-difference residual and repairs them by cubic interpolation. */
export function declick(x: Float32Array, sr: number, sensitivity = 0.5): { out: Float32Array; clicks: number[] } {
  const out = Float32Array.from(x);
  const clicks: number[] = [];
  const W = Math.round(sr * 0.01);
  const k = 30 - sensitivity * 20;
  const n = x.length;
  const res = new Float32Array(n);
  for (let i = 2; i < n - 2; i++) res[i] = Math.abs(x[i] - (4 * (x[i - 1] + x[i + 1]) - (x[i - 2] + x[i + 2])) / 6);
  let i = 2;
  const pre = new Float64Array(n + 1);
  for (let j = 0; j < n; j++) pre[j + 1] = pre[j] + res[j];
  while (i < n - 2) {
    const a = Math.max(0, i - W), b = Math.min(n, i + W);
    const g0 = Math.max(a, i - 24), g1 = Math.min(b, i + 24); // exclude the click itself from the reference
    const ref = (pre[b] - pre[a] - (pre[g1] - pre[g0])) / Math.max(1, b - a - (g1 - g0));
    const th = Math.max(ref * k, 0.004);
    if (res[i] > th) {
      let e = i, q = 0;
      while (e < n - 3 && q < 6 && e - i < sr * 0.002) { e++; q = res[e] > th * 0.4 ? 0 : q + 1; }
      const s = Math.max(2, i - 3), t = Math.min(n - 3, e);
      const m0 = (out[s] - out[s - 1]) * (t - s), m1 = (x[t + 1] - x[t]) * (t - s);
      for (let j = s + 1; j < t; j++) {
        const u = (j - s) / (t - s), u2 = u * u, u3 = u2 * u;
        out[j] = (2 * u3 - 3 * u2 + 1) * x[s] + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * x[t] + (u3 - u2) * m1;
      }
      clicks.push(i / sr);
      i = t + 1;
    } else i++;
  }
  return { out, clicks };
}

export function peakDb(ch: Float32Array[]) {
  let p = 0;
  for (const c of ch) for (const v of c) { const a = Math.abs(v); if (a > p) p = a; }
  return gainToDb(p);
}

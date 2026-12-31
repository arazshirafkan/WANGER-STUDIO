import { FFT, hann, spectrumDb } from './fft.ts';
import { LoudnessMeter, TruePeak } from './loudness.ts';
import { NOTE_NAMES } from './pitch.ts';
import { detectClipping, type Region } from './restore.ts';
import { gainToDb, mixToMono } from './util.ts';
import { resample } from './resample.ts';

export interface AnalysisReport {
  duration: number; sampleRate: number; channels: number;
  integratedLufs: number; maxShortTerm: number; maxMomentary: number; loudnessRange: number | null;
  truePeakDb: number; samplePeakDb: number; rmsDb: number; crestDb: number; plr: number;
  correlation: number; width: number; dcOffset: number;
  clippedSamples: number; clipRegions: Region[];
  /** Average level per band relative to the mean, dB. */ bands: { name: string; lo: number; hi: number; db: number }[];
  spectrum: { f: number; db: number }[];
}
const BANDS: [string, number, number][] = [['Sub', 20, 60], ['Bass', 60, 250], ['Low mid', 250, 500], ['Mid', 500, 2000], ['High mid', 2000, 6000], ['High', 6000, 12000], ['Air', 12000, 20000]];

export function averageSpectrum(x: Float32Array, sr: number, size = 4096) {
  const fft = new FFT(size), win = hann(size);
  const acc = new Float64Array(size / 2), db = new Float32Array(size / 2);
  const hop = Math.max(size / 2, Math.floor((x.length - size) / 1500));
  let n = 0;
  for (let p = 0; p === 0 || p + size <= x.length; p += hop) {
    spectrumDb(x, p, fft, win, db);
    for (let k = 0; k < db.length; k++) acc[k] += Math.pow(10, db[k] / 10);
    n++;
  }
  return { power: acc.map((v) => v / n), binHz: sr / size };
}

export function analyze(ch: Float32Array[], sr: number, progress?: (p: number) => void): AnalysisReport {
  const L = ch[0], R = ch[1] ?? ch[0], n = L.length;
  const meter = new LoudnessMeter(sr);
  const tl = new TruePeak(), tr = new TruePeak();
  let tp = 0, sp = 0, sq = 0, lr = 0, ll = 0, rr = 0, mm = 0, ss = 0, dc = 0;
  const step = sr;
  for (let p = 0; p < n; p += step) {
    const e = Math.min(n, p + step);
    meter.process(L.subarray(p, e), R.subarray(p, e), e - p);
    for (let i = p; i < e; i++) {
      const l = L[i], r = R[i];
      tp = Math.max(tp, tl.tick(l), tr.tick(r));
      sp = Math.max(sp, Math.abs(l), Math.abs(r));
      ll += l * l; rr += r * r; lr += l * r;
      mm += (l + r) ** 2 / 4; ss += (l - r) ** 2 / 4; dc += (l + r) / 2;
    }
    progress?.(p / n);
  }
  for (let i = 0; i < 16; i++) tp = Math.max(tp, tl.tick(0), tr.tick(0));
  sq = (ll + rr) / 2;
  const clip = detectClipping(ch, sr);
  const { power, binHz } = averageSpectrum(mixToMono(ch), sr);
  const band = (lo: number, hi: number) => { let s = 0; for (let k = Math.ceil(lo / binHz); k * binHz < hi && k < power.length; k++) s += power[k]; return 10 * Math.log10(s + 1e-20); };
  const b = BANDS.filter(([, lo]) => lo < sr / 2).map(([name, lo, hi]) => ({ name, lo, hi, db: band(lo, hi) }));
  const mean = b.reduce((s, v) => s + v.db, 0) / b.length;
  const spectrum: { f: number; db: number }[] = [];
  for (let f = 25; f < Math.min(20000, sr / 2); f *= Math.pow(2, 1 / 6)) spectrum.push({ f, db: Math.max(-140, band(f / 1.06, Math.max(f * 1.06, f / 1.06 + binHz * 1.01))) });
  const rmsDb = gainToDb(Math.sqrt(sq / n)), integ = meter.integrated(), tpDb = gainToDb(tp);
  return {
    duration: n / sr, sampleRate: sr, channels: ch.length,
    integratedLufs: integ, maxShortTerm: meter.maxShortTerm, maxMomentary: meter.maxMomentary, loudnessRange: meter.range(),
    truePeakDb: tpDb, samplePeakDb: gainToDb(sp), rmsDb, crestDb: gainToDb(sp) - rmsDb, plr: tpDb - integ,
    correlation: ll * rr > 0 ? lr / Math.sqrt(ll * rr) : 0, width: mm > 0 ? Math.sqrt(ss / mm) : 0, dcOffset: dc / n,
    clippedSamples: clip.samples, clipRegions: clip.regions.slice(0, 200),
    bands: b.map((v) => ({ ...v, db: v.db - mean })), spectrum,
  };
}

export interface Estimate<T> { value: T; confidence: number; alternatives: { value: T; score: number }[] }

export function estimateTempo(ch: Float32Array[], sr: number): Estimate<number> | null {
  const SR = 11025;
  const x = resample(mixToMono(ch), sr, SR);
  const size = 512, hop = 64;
  const frames = Math.floor((x.length - size) / hop);
  if (frames * hop < SR * 4) return null;
  const fft = new FFT(size), win = hann(size), db = new Float32Array(size / 2);
  let prev = new Float64Array(size / 2);
  const on = new Float64Array(frames);
  for (let i = 0; i < frames; i++) {
    spectrumDb(x, i * hop, fft, win, db);
    const cur = new Float64Array(size / 2);
    for (let k = 1; k < size / 2; k++) { cur[k] = Math.log1p(1000 * Math.pow(10, db[k] / 20)); if (i) on[i] += Math.max(0, cur[k] - prev[k]); }
    prev = cur;
  }
  const W = Math.round((0.4 * SR) / hop);
  let s = 0;
  const pre = new Float64Array(frames + 1);
  for (let i = 0; i < frames; i++) pre[i + 1] = s += on[i];
  const o = on.map((v, i) => { const a = Math.max(0, i - W), b = Math.min(frames, i + W); return Math.max(0, v - (pre[b] - pre[a]) / (b - a)); });
  const fr = SR / hop;
  const ac = (lag: number) => { let t = 0; for (let i = 0; i + lag < frames; i++) t += o[i] * o[i + lag]; return t / (frames - lag); };
  const maxLag = Math.min(frames - 2, Math.ceil((60 / 50) * fr) * 2 + 2);
  const A = new Float64Array(maxLag + 1);
  for (let l = 0; l <= maxLag; l++) A[l] = ac(l);
  if (A[0] <= 0) return null;
  const at = (l: number) => { const i = Math.floor(l); return i + 1 <= maxLag ? A[i] + (A[i + 1] - A[i]) * (l - i) : 0; };
  const cand: { value: number; score: number }[] = [];
  for (let bpm = 55; bpm <= 210; bpm += 0.25) {
    const l = (60 / bpm) * fr;
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 115) / 0.9) ** 2);
    cand.push({ value: bpm, score: ((at(l) + 0.5 * at(2 * l)) / (1.5 * A[0])) * prior });
  }
  const pk = cand.filter((c, i) => i && i < cand.length - 1 && c.score >= cand[i - 1].score && c.score > cand[i + 1].score).sort((a, b) => b.score - a.score);
  if (!pk.length) return null;
  // Refine with a long lag (up to 8 beats) for sub-BPM resolution.
  let best = pk[0].value, bs = -1;
  const beats = Math.min(8, Math.floor((frames * 0.6) / ((60 / best) * fr)));
  for (let b = best - 1.5; b <= best + 1.5; b += 0.05) {
    const l = (60 / b) * fr * beats, i = Math.floor(l);
    const v = ac(i) * (1 - (l - i)) + ac(i + 1) * (l - i);
    if (v > bs) { bs = v; best = b; }
  }
  const rival = pk.find((p) => Math.abs(p.value - pk[0].value) > 4);
  return {
    value: Math.round(best * 10) / 10,
    confidence: Math.max(0, Math.min(1, pk[0].score * 1.4 * (rival ? 1 - 0.5 * (rival.score / pk[0].score) : 1))),
    alternatives: pk.slice(1, 4).map((p) => ({ value: Math.round(p.value * 10) / 10, score: p.score / pk[0].score })),
  };
}

const KS_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
export function estimateKey(ch: Float32Array[], sr: number): Estimate<string> | null {
  const SR = 11025;
  const x = resample(mixToMono(ch), sr, SR);
  if (x.length < SR) return null;
  const { power, binHz } = averageSpectrum(x, SR, 8192);
  const chroma = new Float64Array(12);
  for (let k = 2; k < power.length - 1; k++) {
    const f = k * binHz;
    if (f < 60 || f > 2200 || power[k] < power[k - 1] || power[k] < power[k + 1]) continue;
    chroma[(((Math.round(69 + 12 * Math.log2(f / 440)) % 12) + 12) % 12)] += Math.sqrt(power[k]);
  }
  if (!chroma.some((v) => v > 1e-6)) return null;
  const corr = (p: number[], r: number) => {
    const mc = chroma.reduce((a, b) => a + b) / 12, mp = p.reduce((a, b) => a + b) / 12;
    let s = 0, a = 0, b = 0;
    for (let i = 0; i < 12; i++) { const u = chroma[(i + r) % 12] - mc, v = p[i] - mp; s += u * v; a += u * u; b += v * v; }
    return s / Math.sqrt(a * b);
  };
  const all: { value: string; score: number }[] = [];
  for (let r = 0; r < 12; r++) { all.push({ value: `${NOTE_NAMES[r]} major`, score: corr(KS_MAJ, r) }, { value: `${NOTE_NAMES[r]} minor`, score: corr(KS_MIN, r) }); }
  all.sort((a, b) => b.score - a.score);
  return { value: all[0].value, confidence: Math.max(0, Math.min(1, all[0].score * 0.6 + (all[0].score - all[1].score) * 3)), alternatives: all.slice(1, 4) };
}

/** Column-major log-magnitude spectrogram, quantised to 0..255 over -110..0 dB. */
export function spectrogram(x: Float32Array, sr: number, cols: number, size = 2048) {
  const fft = new FFT(size), win = hann(size), db = new Float32Array(size / 2);
  const bins = size / 2;
  const data = new Uint8Array(cols * bins);
  for (let c = 0; c < cols; c++) {
    spectrumDb(x, Math.round((c / cols) * x.length - size / 2), fft, win, db);
    for (let k = 0; k < bins; k++) data[c * bins + k] = Math.max(0, Math.min(255, ((db[k] + 110) / 110) * 255));
  }
  return { data, cols, bins, sr };
}

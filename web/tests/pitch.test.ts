import { describe, expect, it } from 'vitest';
import { correctPitch, detectPitchTrack, nearestScaleNote, segmentNotes, tunerRead, type CorrectionSettings } from '../src/dsp/pitch.ts';
import { timeStretch, transpose } from '../src/dsp/stretch.ts';
import { declick, detectClipping, detectPlosives, detectSilence, detectBreaths } from '../src/dsp/restore.ts';
import { analyze, estimateKey, estimateTempo } from '../src/dsp/analysis.ts';
import { hzToMidi } from '../src/dsp/util.ts';
import { levelAt, noise, rmsDb, sine, SR, voice } from './helpers.ts';

const base: CorrectionSettings = { key: 0, scale: 'Major', amount: 100, retune: 0, humanize: 0, formant: true };
const centsErr = (x: Float32Array, target: number, a: number, b: number, sr = SR) => {
  const t = detectPitchTrack(x, sr), v: number[] = [];
  for (let i = Math.round(a / t.hop); i < b / t.hop; i++) if (t.f0[i]) v.push((hzToMidi(t.f0[i]) - target) * 100);
  const mean = v.reduce((s, q) => s + q, 0) / v.length;
  return { mean, max: Math.max(...v.map(Math.abs)), sd: Math.sqrt(v.reduce((s, q) => s + (q - mean) ** 2, 0) / v.length), n: v.length };
};

describe('pitch detection', () => {
  it.each([82.41, 110, 196, 329.63, 440, 659.26, 880])('tracks a %f Hz voice-like tone within 3 cents', (f) => {
    const m = hzToMidi(f), r = centsErr(voice(() => m, 0.6), m, 0.1, 0.5);
    expect(r.max).toBeLessThan(3); expect(r.n).toBeGreaterThan(70);
  });
  it('reports noise and silence as unvoiced', () => {
    const n = detectPitchTrack(noise(0.5, 0.3), SR); let v = 0;
    n.f0.forEach((f, i) => { if (f && n.conf[i] > 0.6) v++; });
    expect(v / n.f0.length).toBeLessThan(0.05);
    expect(detectPitchTrack(new Float32Array(SR / 2), SR).f0.every((f) => f === 0)).toBe(true);
  });
  it.each([['E2', 82.41], ['A2', 110], ['D3', 146.83], ['G3', 196], ['B3', 246.94], ['E4', 329.63], ['B0', 30.87]])('tuner reads %s within 2 cents', (name, f) => {
    const r = tunerRead(voice(() => hzToMidi(f), 0.4).slice(0, 16384), SR)!;
    expect(r.name).toBe(name); expect(Math.abs(r.cents)).toBeLessThan(2);
  });
  it('tuner honours calibration', () => { expect(tunerRead(sine(432, 0.3), SR, 432)!.cents).toBeCloseTo(0, 0); });
  it('snaps to scale notes', () => { expect(nearestScaleNote(61.2, 0, 'Major')).toBe(62); expect(nearestScaleNote(61.2, 0, 'Chromatic')).toBe(61); });
});

describe('pitch correction', () => {
  // A4 sung 40 cents flat, then B4 35 cents sharp.
  const sung = voice((t) => (t < 1 ? 68.6 : 71.35) + 0.15 * Math.sin(2 * Math.PI * 5.5 * t), 2);
  const track = detectPitchTrack(sung, SR);
  const notes = segmentNotes(track, 0, 'Major');
  it('segments the performance into its two notes', () => {
    expect(notes.map((n) => n.target)).toEqual([69, 71]);
    expect(notes[0].midi).toBeCloseTo(68.6, 1); expect(notes[1].start).toBeCloseTo(1, 1);
  });
  it('hard tune lands each note on pitch and flattens vibrato', () => {
    const [y] = correctPitch([sung], SR, track, notes, base);
    expect(y.length).toBe(sung.length);
    const a = centsErr(y, 69, 0.15, 0.9), b = centsErr(y, 71, 1.15, 1.85);
    expect(Math.abs(a.mean)).toBeLessThan(3); expect(a.sd).toBeLessThan(4);
    expect(Math.abs(b.mean)).toBeLessThan(3); expect(b.sd).toBeLessThan(4);
    expect(Math.abs(rmsDb(y, 9600, 40000) - rmsDb(sung, 9600, 40000))).toBeLessThan(1.5);
  });
  it('humanised correction moves the note but keeps the vibrato', () => {
    const [y] = correctPitch([sung], SR, track, notes, { ...base, humanize: 100 });
    const r = centsErr(y, 69, 0.15, 0.9);
    expect(Math.abs(r.mean)).toBeLessThan(5); expect(r.sd).toBeGreaterThan(8);
  });
  it('slow retune is gradual; amount scales the correction', () => {
    const [slow] = correctPitch([sung], SR, track, notes, { ...base, retune: 300, humanize: 100 });
    expect(centsErr(slow, 69, 0.08, 0.14).mean).toBeLessThan(-15);
    const [half] = correctPitch([sung], SR, track, notes, { ...base, amount: 50, humanize: 100 });
    expect(centsErr(half, 69, 0.15, 0.9).mean).toBeCloseTo(-20, -1);
  });
  it('manual targets move single notes and leave other audio bit-identical', () => {
    const only = [{ ...notes[0], target: 72 }];
    const [y] = correctPitch([sung], SR, track, only, base);
    expect(Math.abs(centsErr(y, 72, 0.15, 0.9).mean)).toBeLessThan(5);
    expect(y.slice(SR * 1.1)).toEqual(sung.slice(SR * 1.1));
  });
  it('formant preservation keeps the spectral envelope while pitch moves up a fourth', () => {
    const src = voice(() => 50, 1.2), t = detectPitchTrack(src, SR), n = [{ id: 'a', start: 0, end: 1.2, midi: 50, target: 55 }];
    const env = (x: Float32Array, lo: number, hi: number) => { let m = -200; for (let f = lo; f < hi; f += 10) m = Math.max(m, levelAt(x, f, 12000)); return m; };
    const centroidish = (x: Float32Array) => env(x, 560, 760) - env(x, 860, 1060);
    const kept = correctPitch([src], SR, t, n, base)[0], moved = correctPitch([src], SR, t, n, { ...base, formant: false })[0];
    expect(Math.abs(centsErr(moved, 55, 0.2, 1).mean)).toBeLessThan(5);
    expect(centroidish(kept)).toBeGreaterThan(3);
    expect(centroidish(moved)).toBeLessThan(centroidish(kept) - 3);
  });
  it('does not alter unvoiced audio', () => {
    const n = noise(0.5, 0.2), t = detectPitchTrack(n, SR);
    expect(correctPitch([n], SR, t, segmentNotes(t, 0, 'Major'), base)[0]).toEqual(n);
  });
});

describe('time stretch and transpose', () => {
  it.each([0.75, 1.5, 2])('stretch x%f changes duration, not pitch', (r) => {
    const x = voice(() => 57, 1), [y] = timeStretch([x], SR, r);
    expect(y.length).toBe(Math.round(SR * r));
    expect(Math.abs(centsErr(y, 57, 0.15 * r, 0.85 * r).mean)).toBeLessThan(4);
    expect(Math.abs(rmsDb(y, 5000, y.length - 5000) - rmsDb(x, 5000, 43000))).toBeLessThan(1);
  });
  it('transpose changes pitch, not duration', () => {
    const x = voice(() => 57, 1), [y] = transpose([x], SR, 5);
    expect(y.length).toBe(x.length); expect(Math.abs(centsErr(y, 62, 0.15, 0.85).mean)).toBeLessThan(4);
  });
});

describe('restoration detectors', () => {
  it('finds silence, clipping, plosives and breaths', () => {
    const x = new Float32Array(SR * 3); x.set(sine(300, 1, 0.4)); x.set(sine(300, 1, 0.4), SR * 2);
    const s = detectSilence(x, SR); expect(s).toHaveLength(1); expect(s[0].start).toBeCloseTo(1, 1); expect(s[0].end).toBeCloseTo(2, 1);
    const br = x.slice(); br.set(noise(0.3, 0.05), SR * 1.3);
    const b = detectBreaths(br, SR); expect(b.length).toBeGreaterThan(0); expect(b[0].start).toBeCloseTo(1.3, 1);
    const c = sine(200, 0.5, 1.6).map((v) => Math.max(-0.9, Math.min(0.9, v)));
    expect(detectClipping([c], SR).samples).toBeGreaterThan(5000); expect(detectClipping([sine(200, 0.5, 0.9)], SR).samples).toBeLessThan(700);
    const p = noise(1, 0.01); for (let i = 0; i < 3000; i++) p[SR / 2 + i] += 0.6 * Math.sin((2 * Math.PI * 50 * i) / SR) * Math.exp(-i / 1200);
    const pl = detectPlosives(p, SR); expect(pl).toHaveLength(1); expect(pl[0].start).toBeCloseTo(0.5, 1);
  });
  it('repairs clicks without touching the rest', () => {
    const clean = sine(440, 1, 0.4), x = clean.slice(); for (const i of [10000, 20000, 33333]) x[i] += 0.6;
    const { out, clicks } = declick(x, SR);
    expect(clicks).toHaveLength(3);
    for (const i of [10000, 20000, 33333]) expect(Math.abs(out[i] - clean[i])).toBeLessThan(0.01);
    expect(out.slice(0, 9000)).toEqual(clean.slice(0, 9000));
    expect(declick(clean, SR).clicks).toHaveLength(0);
  });
});

describe('analysis', () => {
  it.each([90, 120, 140])('estimates %i BPM from a drum-like pattern', (bpm) => {
    const x = noise(16, 0.001), beat = (60 / bpm) * SR;
    for (let b = 0; b * beat < x.length - 6000; b++) { const n = noise(0.05, b % 2 ? 0.4 : 0.7, SR, b + 1); for (let i = 0; i < n.length; i++) x[Math.round(b * beat) + i] += n[i] * Math.exp(-i / 500); }
    const e = estimateTempo([x], SR)!; expect(Math.abs(e.value - bpm)).toBeLessThan(0.5); expect(e.confidence).toBeGreaterThan(0.3);
  });
  it('estimates key from a chord progression', () => {
    const x = new Float32Array(SR * 8);
    [[55, 59, 62], [60, 64, 67], [62, 66, 69], [55, 59, 62]].forEach((c, i) => c.forEach((m) => x.set(sine(440 * 2 ** ((m - 69) / 12), 2, 0.2).map((v, k) => v + x[i * 2 * SR + k]), i * 2 * SR)));
    expect(estimateKey([x], SR)!.value).toBe('G major');
  });
  it('reports level, correlation and width', () => {
    const l = sine(1000, 4, 0.5), a = analyze([l, l], SR), b = analyze([l, l.map((v) => -v)], SR);
    expect(a.samplePeakDb).toBeCloseTo(-6.02, 1); expect(a.rmsDb).toBeCloseTo(-9.03, 1); expect(a.correlation).toBeCloseTo(1, 5); expect(a.width).toBe(0);
    expect(b.correlation).toBeCloseTo(-1, 5); expect(a.clippedSamples).toBe(0);
  });
});

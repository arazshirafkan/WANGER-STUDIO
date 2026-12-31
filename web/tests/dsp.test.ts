import { describe, expect, it } from 'vitest';
import { FFT } from '../src/dsp/fft.ts';
import { Convolver } from '../src/dsp/convolver.ts';
import { compressorGain, eqResponseDb, fxDefaults, FX, createFx } from '../src/dsp/effects.ts';
import { integratedLoudness, LoudnessMeter, TruePeak } from '../src/dsp/loudness.ts';
import { resample } from '../src/dsp/resample.ts';
import { decodeWav, encodeWav } from '../src/dsp/wav.ts';
import { learnNoiseProfile, spectralAttenuate } from '../src/dsp/spectral.ts';
import { dbToGain, gainToDb, Oversampler4, Rng } from '../src/dsp/util.ts';
import { gainAt, levelAt, noise, peak, rms, rmsDb, runFx, sine, SR } from './helpers.ts';

describe('primitives', () => {
  it('FFT round-trips and locates a bin', () => {
    const n = 256, f = new FFT(n), re = new Float64Array(n), im = new Float64Array(n);
    for (let i = 0; i < n; i++) re[i] = Math.cos((2 * Math.PI * 10 * i) / n);
    const orig = re.slice();
    f.transform(re, im);
    expect(re[10]).toBeCloseTo(n / 2, 6);
    f.transform(re, im, true);
    re.forEach((v, i) => expect(v).toBeCloseTo(orig[i], 9));
  });
  it('partitioned convolution equals direct convolution with zero latency', () => {
    const r = new Rng(5), ir = Float32Array.from({ length: 500 }, () => r.bi() * 0.1), x = noise(0.05);
    const c = new Convolver(ir), y = Float32Array.from(x);
    for (let i = 0; i + 128 <= y.length; i += 128) c.process(y.subarray(i, i + 128));
    for (const n of [0, 77, 640, 1999]) { let s = 0; for (let k = 0; k < 500 && k <= n; k++) s += ir[k] * x[n - k]; expect(y[n]).toBeCloseTo(s, 5); }
  });
  it('oversampler is transparent with exactly 16 samples of delay', () => {
    const x = sine(1000, 0.2), y = Float32Array.from(x);
    new Oversampler4().process(y, y.length, (v) => v);
    let e = 0;
    for (let i = 2000; i < 9000; i++) e = Math.max(e, Math.abs(y[i] - x[i - Oversampler4.latency]));
    expect(e).toBeLessThan(0.01); // includes the 1/8-sample offset of segment averaging
  });
  it('resampler keeps level and pitch and rejects aliases', () => {
    const y = resample(sine(1000, 1, 0.5, 44100), 44100, 48000);
    expect(y.length).toBe(48000);
    const ref = sine(1000, 1);
    let e = 0;
    for (let i = 5000; i < 40000; i++) e = Math.max(e, Math.abs(y[i] - ref[i]));
    expect(gainToDb(e / 0.5)).toBeLessThan(-70);
    expect(rmsDb(resample(sine(23000, 0.5), 48000, 44100), 4000, 18000)).toBeLessThan(-70);
  });
});

describe('WAV codec', () => {
  const ch = [sine(440, 0.1, 0.8), sine(660, 0.1, 0.4)];
  it.each([[16, 1.6 / 32768], [24, 1.6 / 8388608], [32, 0]] as const)('%i-bit round-trips within its quantisation step', (bits, tol) => {
    const { buffer, clipped } = encodeWav({ sampleRate: 44100, channels: ch }, bits, { meta: { title: 'سلام', artist: 'X' } });
    const d = decodeWav(buffer);
    expect([d.sampleRate, d.channels.length, d.bitDepth, d.frames, clipped]).toEqual([44100, 2, bits, 4800, 0]);
    for (let c = 0; c < 2; c++) for (let i = 0; i < 4800; i += 7) expect(Math.abs(d.channels[c][i] - ch[c][i])).toBeLessThanOrEqual(tol);
  });
  it('reports clipping and keeps silence digitally silent', () => {
    expect(encodeWav({ sampleRate: 48000, channels: [new Float32Array([1.2, 0, -1.5])] }, 16).clipped).toBe(2);
    expect(decodeWav(encodeWav({ sampleRate: 48000, channels: [new Float32Array(100)] }, 16).buffer).channels[0].every((v) => v === 0)).toBe(true);
  });
  it('rejects garbage', () => { expect(() => decodeWav(new ArrayBuffer(100))).toThrow(); });
});

describe('every registered effect', () => {
  it.each(FX.map((f) => f.type))('%s stays finite, honours defaults and decays to silence', (type) => {
    const x = new Float32Array(SR * 6);
    x.set(noise(1, 0.5));
    const { L, R } = runFx(type, {}, x);
    expect(L.every(Number.isFinite) && R.every(Number.isFinite)).toBe(true);
    expect(peak(L)).toBeGreaterThan(type === 'gate' ? 0 : 0.01);
    expect(peak(L)).toBeLessThan(8);
    expect(rmsDb(L, SR * 5.5)).toBeLessThan(-60);
  });
  it.each(FX.map((f) => f.type))('%s survives extreme parameter values', (type) => {
    const def = FX.find((f) => f.type === type)!;
    for (const side of ['min', 'max'] as const) {
      const p = Object.fromEntries(def.params.map((d) => [d.id, d[side]]));
      const { L } = runFx(type, p, noise(0.5, 0.9));
      expect(L.every(Number.isFinite)).toBe(true);
      expect(peak(L)).toBeLessThan(type === 'eq' ? 1e6 : 300); // six stacked +18 dB bands are legitimately loud
    }
  });
});

describe('equaliser', () => {
  it('measured response matches the displayed response', () => {
    const p = { ...fxDefaults('eq'), hpOn: 1, hpF: 100, b2F: 1000, b2G: 9, b2Q: 2, hsF: 8000, hsG: -6, lsG: 4, lpOn: 1, lpF: 15000 };
    for (const f of [40, 100, 400, 1000, 3000, 10000]) expect(gainAt('eq', p, f)).toBeCloseTo(eqResponseDb(p, f, SR), 1);
    expect(eqResponseDb({ ...fxDefaults('eq'), b2F: 1000, b2G: 9, b2Q: 2 }, 1000, SR)).toBeCloseTo(9, 3);
  });
  it('is transparent when flat', () => { expect(gainAt('eq', {}, 1000)).toBeCloseTo(0, 4); });
});

describe('dynamics', () => {
  it('compressor static curve', () => {
    expect(compressorGain(-30, -20, 4, 0)).toBeCloseTo(0);
    expect(compressorGain(-8, -20, 4, 0)).toBeCloseTo(-9);
    expect(compressorGain(-20, -20, 4, 6)).toBeCloseTo(-0.5625, 4);
  });
  it('compressor reaches the expected gain reduction and respects attack', () => {
    const p = { threshold: -20, ratio: 4, knee: 0, attack: 10, release: 500 };
    const x = sine(1000, 1, dbToGain(-8));
    const { L, fx } = runFx('compressor', p, x);
    const red = rmsDb(x, SR / 2) - rmsDb(L, SR / 2, SR);
    expect(red).toBeGreaterThan(7.5);
    expect(red).toBeLessThanOrEqual(9.05);
    expect(fx.gr).toBeGreaterThan(7.5);
    expect(peak(L, 0, 100)).toBeGreaterThan(peak(L, SR / 2) * 1.5); // transient passes before the attack completes
    expect(gainAt('compressor', p, 1000, dbToGain(-30))).toBeCloseTo(0, 2);
  });
  it('limiter never exceeds its true-peak ceiling and is transparent below it', () => {
    const x = noise(1, 1), y = sine(997, 1, 1);
    for (let i = 0; i < x.length; i++) x[i] = x[i] * 0.6 + y[i];
    const { L } = runFx('limiter', { drive: 12, ceiling: -1 }, x);
    expect(peak(L)).toBeLessThanOrEqual(dbToGain(-1) + 1e-6);
    const tp = new TruePeak();
    let m = 0;
    for (const v of L) m = Math.max(m, tp.tick(v));
    expect(gainToDb(m)).toBeLessThan(-0.7);
    const q = sine(500, 0.5, 0.3), { L: o, fx } = runFx('limiter', {}, q);
    let e = 0;
    for (let i = 3000; i < 20000; i++) e = Math.max(e, Math.abs(o[i] - q[i - fx.latency]));
    expect(e).toBeLessThan(1e-6);
  });
  it('gate closes on low-level noise and opens on signal', () => {
    expect(rmsDb(runFx('gate', { threshold: -40, range: 60 }, noise(1, 0.002)).L, SR / 2)).toBeLessThan(-110);
    expect(gainAt('gate', { threshold: -40 }, 1000, 0.3)).toBeCloseTo(0, 1);
  });
  it('de-esser cuts sibilance only when it is present', () => {
    expect(gainAt('deesser', {}, 9000, 0.3)).toBeLessThan(-6);
    expect(Math.abs(gainAt('deesser', {}, 300, 0.3))).toBeLessThan(0.2);
    expect(gainAt('deesser', {}, 9000, 0.005)).toBeCloseTo(0, 1);
  });
});

describe('drive, amp and cabinet', () => {
  it('distortion adds odd harmonics; asymmetry adds even harmonics', () => {
    const x = sine(1000, 1, 0.5);
    const od = runFx('overdrive', { drive: 20 }, x).L, sat = runFx('saturation', { drive: 12, mix: 100 }, x).L;
    expect(levelAt(od, 3000, 20000) - levelAt(od, 1000, 20000)).toBeGreaterThan(-25);
    expect(levelAt(sat, 2000, 20000) - levelAt(sat, 1000, 20000)).toBeGreaterThan(-45);
  });
  it('oversampling keeps aliasing at least 60 dB down', () => {
    const y = runFx('distortion', { drive: 30, tone: 20000 }, sine(5000, 1, 0.5)).L;
    // 11th harmonic (55 kHz) would fold to 7 kHz at 48 kHz without oversampling.
    expect(levelAt(y, 7000, 20000) - levelAt(y, 5000, 20000)).toBeLessThan(-60);
  });
  it('high-gain amp compresses more than clean', () => {
    const d = (m: number) => gainAt('amp', { model: m, gain: 6 }, 400, 0.5) - gainAt('amp', { model: m, gain: 6 }, 400, 0.02);
    expect(d(2)).toBeLessThan(d(0) - 8);
  });
  it('cabinet rolls off highs and responds to microphone position', () => {
    expect(gainAt('cabinet', { model: 2 }, 12000) - gainAt('cabinet', { model: 2 }, 1000)).toBeLessThan(-20);
    expect(gainAt('cabinet', { micPos: 100, micDist: 0 }, 4500)).toBeLessThan(gainAt('cabinet', { micPos: 0, micDist: 0 }, 4500) - 3);
  });
  it('cabinet loads a user impulse response', () => {
    const fx = createFx('cabinet', SR, { model: 4 });
    const ir = new Float32Array(400); ir[200] = 1;
    fx.setData({ irMediaId: 'a' });
    const L = new Float32Array(1280); L[0] = 1; const R = L.slice();
    for (let i = 0; i < 1280; i += 128) fx.process(L.subarray(i, i + 128), R.subarray(i, i + 128), 128, { tempo: 120, media: () => [ir] });
    expect(L[200]).toBeCloseTo(1.6, 3); expect(Math.abs(L[0])).toBeLessThan(1e-6);
  });
});

describe('space and modulation', () => {
  it('delay places echoes at the synced time with the right feedback ratio', () => {
    const x = new Float32Array(SR * 2); x[0] = 1;
    const y = runFx('delay', { sync: 7, feedback: 50, mix: 100, lowCut: 20, highCut: 20000 }, x).L; // 1/8 at 120 BPM = 250 ms
    const at = (c: number) => { let b = 0, bi = 0; for (let i = c - 300; i < c + 300; i++) if (Math.abs(y[i]) > b) { b = Math.abs(y[i]); bi = i; } return [bi, b]; };
    expect(Math.abs(at(12000)[0] - 12000)).toBeLessThan(3);
    expect(Math.abs(at(24000)[0] - 24000)).toBeLessThan(5);
    const e = (c: number) => { let s = 0; for (let i = c - 200; i < c + 600; i++) s += y[i] ** 2; return Math.sqrt(s); };
    expect(e(24000) / e(12000)).toBeCloseTo(0.5, 1);
  });
  it.each([[0, 0.6], [1, 2], [2, 1.2]])('reverb type %i decays with the requested RT60', (type, rt) => {
    const x = new Float32Array(SR * 4); x.set(noise(0.05, 0.8));
    const y = runFx('reverb', { type, decay: rt, damping: 18000, mix: 100, predelay: 0 }, x).L;
    const a = Math.round(0.25 * SR), w = Math.round(0.1 * SR), gap = Math.round(rt * 0.4 * SR);
    const slope = (rmsDb(y, a, a + w) - rmsDb(y, a + gap, a + gap + w)) / (rt * 0.4);
    expect(60 / slope / rt).toBeGreaterThan(0.75);
    expect(60 / slope / rt).toBeLessThan(1.25);
  });
  it('stereo width 0 collapses to mono', () => {
    const { L, R } = runFx('stereo', { width: 0 }, sine(300, 1), sine(500, 1));
    expect(rms(L.map((v, i) => v - R[i]), SR / 2)).toBeLessThan(1e-4);
  });
});

describe('loudness (BS.1770)', () => {
  it.each([44100, 48000, 96000])('997 Hz stereo sine at -23 dBFS reads -23 LUFS at %i Hz', (sr) => {
    const x = sine(997, 5, dbToGain(-23), sr);
    expect(integratedLoudness([x, x], sr)).toBeCloseTo(-23, 1);
  });
  it('gates silence and measures loudness range (EBU Tech 3342 case 1)', () => {
    const a = sine(1000, 20, dbToGain(-20)), b = sine(1000, 20, dbToGain(-30)), x = new Float32Array(SR * 60);
    x.set(a); x.set(b, SR * 20);
    const m = new LoudnessMeter(SR); m.process(x, x);
    expect(m.range()!).toBeGreaterThan(9); expect(m.range()!).toBeLessThan(11);
    const y = new Float32Array(SR * 20); y.set(sine(997, 10, dbToGain(-23)));
    expect(integratedLoudness([y, y], SR)).toBeCloseTo(-23, 0);
  });
  it('finds inter-sample peaks that sample peak misses', () => {
    const x = Float32Array.from({ length: 4800 }, (_, i) => Math.sin((Math.PI / 2) * i + Math.PI / 4));
    const tp = new TruePeak(); let m = 0;
    x.forEach((v, i) => { const t = tp.tick(v); if (i > 100) m = Math.max(m, t); });
    expect(gainToDb(peak(x))).toBeCloseTo(-3.01, 1);
    expect(gainToDb(m)).toBeCloseTo(0, 1);
  });
});

describe('noise reduction', () => {
  const mk = () => { const n = noise(4, 0.02), x = n.slice(), t = sine(880, 2, 0.3); for (let i = 0; i < t.length; i++) x[i + SR * 2] += t[i]; return { x, n }; };
  it('a learned profile removes noise and preserves the tone', () => {
    const { x, n } = mk();
    const { L } = runFx('denoise', { amount: 24, sensitivity: 2 }, x, x, SR, { noiseProfile: learnNoiseProfile(n, SR, 0, SR) });
    expect(rmsDb(x, SR, SR * 1.8) - rmsDb(L, SR, SR * 1.8)).toBeGreaterThan(18);
    expect(Math.abs(levelAt(L, 880, SR * 3) - levelAt(x, 880, SR * 3))).toBeLessThan(0.5);
  });
  it('adaptive mode reduces stationary noise', () => {
    const { x } = mk();
    const { L } = runFx('denoise', { amount: 20, sensitivity: 2 }, x);
    expect(rmsDb(x, SR, SR * 1.8) - rmsDb(L, SR, SR * 1.8)).toBeGreaterThan(8);
  });
  it('0 dB reduction reconstructs the input', () => {
    const { x } = mk(), { L } = runFx('denoise', { amount: 0 }, x);
    let e = 0; for (let i = 10000; i < 90000; i++) e = Math.max(e, Math.abs(L[i] - x[i - 2048]));
    expect(e).toBeLessThan(1e-5);
  });
  it('hum removal notches harmonics only', () => {
    expect(gainAt('dehum', {}, 50)).toBeLessThan(-28); expect(gainAt('dehum', {}, 150)).toBeLessThan(-30);
    expect(Math.abs(gainAt('dehum', {}, 1000))).toBeLessThan(0.2);
  });
  it('spectral attenuation is confined to its time/frequency box', () => {
    const x = sine(1000, 2, 0.3), t = sine(5000, 2, 0.1); for (let i = 0; i < x.length; i++) x[i] += t[i];
    const y = spectralAttenuate(x, SR, 0.5, 1.5, 4500, 5500, -40);
    expect(levelAt(y, 5000, 36000) - levelAt(x, 5000, 36000)).toBeLessThan(-35);
    expect(Math.abs(levelAt(y, 1000, 36000) - levelAt(x, 1000, 36000))).toBeLessThan(0.1);
    expect(y.slice(0, 20000)).toEqual(x.slice(0, 20000));
  });
});


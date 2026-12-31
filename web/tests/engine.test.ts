import { describe, expect, it } from 'vitest';
import { BLOCK, Engine, renderProject, type RecChunk } from '../src/engine/engine.ts';
import { DRUM_PADS, INSTRUMENT_PRESETS } from '../src/engine/instruments.ts';
import { mapTrack, newAudioClip, newFx, newMidiClip, newProject, newTrack } from '../src/model/project.ts';
import type { AudioClip, MediaRef, Project, Track } from '../src/model/types.ts';
import { detectPitchTrack } from '../src/dsp/pitch.ts';
import { dbToGain, gainToDb, hzToMidi } from '../src/dsp/util.ts';
import { noise, peak, rms, rmsDb, sine, SR } from './helpers.ts';

const ref = (id: string, x: Float32Array): MediaRef => ({ id, name: id, duration: x.length / SR, sampleRate: SR, channels: 1, source: 'import' });
function setup(...specs: { x: Float32Array; clip?: Partial<AudioClip>; start?: number; track?: Partial<Track> }[]) {
  const media = new Map<string, Float32Array[]>();
  const p = newProject();
  specs.forEach((s, i) => {
    const m = ref(`m${i}`, s.x); media.set(m.id, [s.x]); p.media[m.id] = m;
    p.tracks.push(newTrack('audio', p, { id: `t${i}`, clips: [newAudioClip(m, s.start ?? 0, s.clip)], ...s.track }));
  });
  return { p, media };
}
const render = (s: { p: Project; media: Map<string, Float32Array[]> }, end = 1, o = {}) => renderProject(s.p, s.media, SR, { start: 0, end, ...o });
const diff = (a: Float32Array, b: Float32Array, off = 0, from = 0, to = b.length) => { let e = 0; for (let i = from; i < to; i++) e = Math.max(e, Math.abs((a[i + off] ?? 0) - b[i])); return e; };

describe('clips and timeline', () => {
  const x = sine(440, 1);
  it('places a clip sample-accurately', () => {
    const [L, R] = render(setup({ x, start: 0.123 }), 2);
    const at = Math.round(0.123 * SR);
    expect(peak(L, 0, at)).toBe(0); expect(diff(L, x, at)).toBeLessThan(1e-6); expect(diff(R, x, at)).toBeLessThan(1e-6); expect(peak(L, at + SR)).toBe(0);
  });
  it('honours offset, duration, gain, fades, loop and mute', () => {
    const [a] = render(setup({ x, clip: { offset: 0.25, duration: 0.5, gain: -6 } }));
    expect(diff(a, x.slice(12000, 36000).map((v) => v * dbToGain(-6)))).toBeLessThan(1e-6); expect(peak(a, 24000)).toBe(0);
    const [f] = render(setup({ x, clip: { fadeIn: 0.2, fadeOut: 0.2 } }));
    expect(rms(f, 0, 1000)).toBeLessThan(0.04); expect(rms(f, 4500, 5100) / rms(x, 4500, 5100)).toBeCloseTo(Math.SQRT1_2, 1); expect(rms(f, 47000, 48000)).toBeLessThan(0.04);
    const [l] = render(setup({ x, clip: { loopLength: 0.1, duration: 1 } }));
    expect(diff(l, x.slice(0, 4800), 4800 * 7)).toBeLessThan(1e-6);
    expect(peak(render(setup({ x, clip: { muted: true } }))[0])).toBe(0);
  });
  it('split clips play back bit-identically', async () => {
    const { splitClip } = await import('../src/model/project.ts');
    const s = setup({ x, clip: { fadeIn: 0.1, fadeOut: 0.1 } }), before = render(s);
    const p = splitClip(splitClip(s.p, s.p.tracks[0].clips[0].id, 0.4), s.p.tracks[0].clips[0].id, 0.2);
    expect(p.tracks[0].clips).toHaveLength(3); expect(render({ ...s, p })[0]).toEqual(before[0]);
  });
});

describe('mixer', () => {
  const a = sine(300, 1, 0.3), b = sine(700, 1, 0.3);
  it('volume, pan law and summing', () => {
    const [L, R] = render(setup({ x: a, track: { volume: -6, pan: -1 } }));
    expect(rmsDb(L) - rmsDb(a)).toBeCloseTo(-6 + 3.01, 1); expect(peak(R)).toBeLessThan(1e-6);
    expect(diff(render(setup({ x: a }, { x: b }))[0], a.map((v, i) => v + b[i]))).toBeLessThan(1e-6);
  });
  it('mute and solo', () => {
    expect(diff(render(setup({ x: a, track: { mute: true } }, { x: b }))[0], b)).toBeLessThan(1e-6);
    expect(diff(render(setup({ x: a, track: { solo: true } }, { x: b }))[0], a)).toBeLessThan(1e-6);
  });
  it('bus routing, sends and solo through a bus', () => {
    const s = setup({ x: a, track: { output: 'bus' } }, { x: b, track: { sends: [{ busId: 'bus', level: 0 }] } });
    s.p.tracks.push(newTrack('bus', s.p, { id: 'bus', volume: -6 }));
    const g = dbToGain(-6);
    expect(diff(render(s)[0], a.map((v, i) => v * g + b[i] * (1 + g)), 0, 256)).toBeLessThan(1e-4);
    const q = { ...s, p: mapTrack(s.p, 't0', (t) => ({ ...t, solo: true })) };
    expect(diff(render(q)[0], a.map((v) => v * g))).toBeLessThan(1e-6);
  });
  it('a routing loop is silenced instead of feeding back', () => {
    const s = setup({ x: a, track: { output: 'b1' } });
    s.p.tracks.push(newTrack('bus', s.p, { id: 'b1', output: 'b2' }), newTrack('bus', s.p, { id: 'b2', output: 'b1' }));
    expect(peak(render(s)[0])).toBe(0);
  });
  it('compensates latency so parallel paths stay phase-aligned and exports start on time', () => {
    const s = setup({ x: a, track: { fx: [newFx('limiter'), newFx('denoise', { amount: 0 })] } }, { x: a.map((v) => -v) });
    expect(rmsDb(render(s, 0.9)[0], 5000, 40000)).toBeLessThan(-90);
    const one = setup({ x: a, track: { fx: [newFx('limiter')] } });
    expect(diff(render(one)[0], a, 0, 200, 40000)).toBeLessThan(1e-5);
    const byp = setup({ x: a, track: { fx: [newFx('limiter', {}, false)] } });
    expect(diff(render(byp)[0], a)).toBeLessThan(1e-6);
  });
  it('automation follows the timeline with linear interpolation, for volume and effect parameters', () => {
    const x = sine(1000, 2, 0.5);
    const s = setup({ x, track: { automation: [{ id: 'l', target: 'volume', enabled: true, points: [{ t: 0, v: -40 }, { t: 2, v: 0 }] }] } });
    const [L] = render(s, 2), at = (t: number) => rmsDb(L, t * SR - 480, t * SR + 480) - rmsDb(x);
    expect(at(0.5)).toBeCloseTo(-30, 0); expect(at(1)).toBeCloseTo(-20, 0); expect(at(1.5)).toBeCloseTo(-10, 0);
    const fx = newFx('gain'), q = setup({ x, track: { fx: [fx], automation: [{ id: 'l', target: `fx:${fx.id}:gain`, enabled: true, points: [{ t: 0.99, v: 0 }, { t: 1, v: -20 }] }] } });
    const [M] = render(q, 2);
    expect(rmsDb(M, SR * 1.5, SR * 1.9) - rmsDb(M, 0, SR * 0.9)).toBeCloseTo(-20, 0);
  });
  it('effects can be inserted and removed while running', () => {
    const s = setup({ x: sine(8000, 2, 0.3) }), e = new Engine(SR); e.media.set('m0', s.media.get('m0')!);
    e.setProject(s.p); e.play(0);
    const l = new Float32Array(BLOCK), r = new Float32Array(BLOCK), run = (n: number) => { let q = 0; for (let i = 0; i < n; i++) { e.process(l, r); q = rms(l); } return q; };
    const dry = run(50);
    e.setProject(mapTrack(s.p, 't0', (t) => ({ ...t, fx: [newFx('eq', { lpOn: 1, lpF: 500 })] }))); expect(run(100)).toBeLessThan(dry / 50);
    e.setProject(s.p); expect(run(50)).toBeCloseTo(dry, 2);
  });
  it('meters report real levels and gain reduction', () => {
    const c = newFx('compressor', { threshold: -30, ratio: 10 }), s = setup({ x: sine(1000, 1, 0.5), track: { fx: [c] } }), e = new Engine(SR);
    e.media.set('m0', s.media.get('m0')!); e.setProject(s.p); e.play(0);
    const l = new Float32Array(BLOCK); for (let i = 0; i < 300; i++) e.process(l, l.slice());
    const m = e.takeMeters();
    expect(m.gr[c.id]).toBeGreaterThan(15); expect(m.tracks.t0[0]).toBeGreaterThan(0.01); expect(m.playing).toBe(true); expect(e.takeMeters().tracks.t0[0]).toBe(0);
  });
});

describe('transport', () => {
  const l = new Float32Array(BLOCK), r = new Float32Array(BLOCK);
  it('loops sample-accurately', () => {
    const x = noise(1), s = setup({ x }), e = new Engine(SR); s.p.loop = { on: true, start: 0.1, end: 0.2 };
    e.media.set('m0', [x]); e.setProject(s.p); e.play(4800);
    const out: number[] = []; for (let i = 0; i < 200; i++) { e.process(l, r); out.push(...l); }
    for (const k of [0, 4799, 4800, 9601, 20000]) expect(out[k]).toBeCloseTo(x[4800 + (k % 4800)], 5);
  });
  it('metronome clicks land on beats, count-in delays the start, and exports never contain clicks', () => {
    const p = newProject(); p.metronome = { ...p.metronome, on: true, volume: 0 };
    const e = new Engine(SR); e.setProject(p); e.play(0, 1);
    const out: number[] = []; for (let i = 0; i < 1400; i++) { e.process(l, r); out.push(...l); }
    const hits: number[] = []; out.forEach((v, i) => { if (Math.abs(v) > 0.05 && (!hits.length || i - hits[hits.length - 1] > 12000)) hits.push(i); });
    hits.forEach((h, i) => expect(Math.abs(h - i * 24000)).toBeLessThan(10)); expect(hits.length).toBe(8);
    expect(e.position).toBe(1400 * BLOCK - 96000);
    expect(peak(renderProject(p, new Map(), SR, { start: 0, end: 1 })[0])).toBe(0);
  });
  it('captures input with timeline stamps and one take per loop pass', () => {
    const p = newProject(); p.loop = { on: true, start: 0, end: 0.5 };
    const e = new Engine(SR), got: RecChunk[] = []; e.setProject(p); e.onRecord = (c) => got.push(c); e.play(0); e.recording = true;
    let ph = 0; const inp = new Float32Array(BLOCK);
    for (let i = 0; i < 500; i++) { for (let j = 0; j < BLOCK; j++) inp[j] = (ph++ % 24000) / 24000; e.process(l, r, inp, inp); }
    e.stop();
    expect(new Set(got.map((c) => c.take)).size).toBe(3);
    expect(got.reduce((s, c) => s + c.L.length, 0)).toBe(500 * BLOCK);
    for (const c of got) expect(c.L[0]).toBeCloseTo(c.pos / 24000, 5);
  });
  it('monitoring runs input through the armed track', () => {
    const p = newProject(); p.tracks = [newTrack('vocal', p, { id: 'v', armed: true, monitor: true, volume: -6 })];
    const e = new Engine(SR); e.setProject(p); const i = sine(500, 0.1).slice(0, BLOCK); e.process(l, r, i, i); e.process(l, r, i, i);
    expect(peak(l) / peak(i)).toBeCloseTo(dbToGain(-6), 2);
  });
  it('reference switches to the level-matched track', () => {
    const s = setup({ x: sine(300, 1, 0.3) }), y = sine(900, 1, 0.5); s.p.reference = { mediaId: 'ref', gainDb: -12 };
    const e = new Engine(SR); e.media.set('m0', s.media.get('m0')!); e.media.set('ref', [y]); e.setProject(s.p); e.play(0); e.referenceOn = true;
    e.process(l, r); e.process(l, r); for (let i = 0; i < BLOCK; i++) expect(l[i]).toBeCloseTo(y[BLOCK + i] * dbToGain(-12), 5);
  });
});

describe('export rendering', () => {
  it('has exact length, includes effect tails, renders ranges and stems', () => {
    const s = setup({ x: sine(440, 1), track: { fx: [newFx('reverb', { mix: 50, decay: 2 })] } }, { x: sine(900, 1) });
    const [L] = render(s, 1, { tail: 1 });
    expect(L.length).toBe(2 * SR); expect(rmsDb(L, SR * 1.1, SR * 1.3)).toBeGreaterThan(-50);
    const plain = setup({ x: noise(1) }); expect(renderProject(plain.p, plain.media, SR, { start: 0.5, end: 1 })[0]).toEqual(render(plain)[0].slice(24000));
    const t = renderProject(plain.p, plain.media, SR, { start: 0, end: 0.5, tail: 0.2 })[0]; expect(peak(t, 24000)).toBe(0);
    const stem = render(s, 1, { stemTrackId: 't1' })[0]; expect(diff(stem, sine(900, 1))).toBeLessThan(1e-6);
  });
  it('is deterministic', () => {
    const p = newProject(); p.tracks = [newTrack('drum', p, { clips: [newMidiClip(0, 2, { pattern: { steps: 8, stepsPerBeat: 2, swing: 20, rows: { 36: [1, 0, 0, 0, 1, 0, 0, 0], 42: [1, 1, 1, 1, 1, 1, 1, 1], 38: [0, 0, 1, 0, 0, 0, 1, 0] } } })] })];
    const a = renderProject(p, new Map(), SR, { start: 0, end: 2 }), b = renderProject(p, new Map(), SR, { start: 0, end: 2 });
    expect(a[0]).toEqual(b[0]); expect(peak(a[0])).toBeGreaterThan(0.2);
  });
});

describe('instruments', () => {
  const play = (preset: (typeof INSTRUMENT_PRESETS)[number], pitch: number) => {
    const p = newProject(); p.tracks = [newTrack('instrument', p, { instrument: { type: preset.type, params: preset.params }, clips: [newMidiClip(0, 1, { notes: [{ id: 'a', pitch, start: 0.5, dur: 1.5, vel: 0.9 }] })] })];
    return renderProject(p, new Map(), SR, { start: 0, end: 1, tail: 5 })[0];
  };
  it.each(INSTRUMENT_PRESETS.filter((p) => p.type !== 'drums' && p.name !== 'Bell Keys').map((p) => [p.name, p] as const))('%s plays in tune, on time and stops', (_n, p) => {
    const x = play(p, 57);
    expect(peak(x, 0, 11990)).toBe(0); expect(peak(x)).toBeGreaterThan(0.03); expect(peak(x)).toBeLessThan(1.5); expect(rmsDb(x, SR * 5.5)).toBeLessThan(-80);
    const t = detectPitchTrack(x.slice(14000, 40000), SR), v = [...t.f0].filter((f) => f > 0).map((f) => (((hzToMidi(f) - 57) % 12) + 18) % 12 - 6).sort((a, b) => a - b);
    expect(Math.abs(v[v.length >> 1])).toBeLessThan(0.12);
  });
  it.each(DRUM_PADS)('drum pad $name makes a sound', ({ pitch }) => {
    const x = play({ name: '', type: 'drums', params: {} }, pitch); expect(gainToDb(peak(x))).toBeGreaterThan(-24); expect(peak(x)).toBeLessThan(1.2);
  });
});

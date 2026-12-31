import { Biquad, design } from '../dsp/biquad.ts';
import { DRUM_PADS, INSTRUMENT_PRESETS, INSTRUMENTS, renderDrum } from '../engine/instruments.ts';
import { renderProject } from '../engine/engine.ts';
import { newFx, newMidiClip, newProject, newTrack } from '../model/project.ts';
import type { FxInstance } from '../model/types.ts';
import { midiToHz, Rng } from '../dsp/util.ts';
import type { Pcm } from '../dsp/wav.ts';

/** Factory sounds are synthesised by this file when first used. No recordings are bundled. */
export const FACTORY_LICENSE = 'Wanger Studio original – free for commercial use';
export const SOUND_CATS = ['Drums', 'Percussion', 'Bass', 'Synth', 'Keys', 'Guitar', 'Vocal', 'Effects', 'Ambient', 'User uploads'] as const;
export interface Sound { id: string; name: string; category: (typeof SOUND_CATS)[number]; tags: string[]; make: () => Pcm }
const SR = 48000;
const mono = (f: (t: number, i: number) => number, sec: number): Pcm => { const n = Math.round(sec * SR), x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = f(i / SR, i) * Math.min(1, (n - i) / 400); return norm({ sampleRate: SR, channels: [x] }); };
function norm(p: Pcm): Pcm { let k = 0; for (const c of p.channels) for (const v of c) k = Math.max(k, Math.abs(v)); const g = k ? 0.7 / k : 1; return { ...p, channels: p.channels.map((c) => c.map((v) => v * g)) }; }
const drum = (pitch: number, p: Partial<Record<string, number>> = {}) => () => norm({ sampleRate: SR, channels: [renderDrum(pitch, { ...INSTRUMENTS.drums.defaults, ...p } as Record<string, number>, SR)] });
const phrase = (preset: string, notes: [number, number, number][], bpm: number, beats: number, fx: FxInstance[] = [], tail = 0) => () => {
  const p = newProject('', { tempo: bpm }), i = INSTRUMENT_PRESETS.find((x) => x.name === preset)!;
  p.tracks = [newTrack('instrument', p, { instrument: { type: i.type, params: i.params }, fx, clips: [newMidiClip(0, (beats * 60) / bpm, { notes: notes.map(([pitch, start, dur], k) => ({ id: `${k}`, pitch, start, dur, vel: 0.8 })) })] })];
  return norm({ sampleRate: SR, channels: renderProject(p, new Map(), SR, { start: 0, end: (beats * 60) / bpm, tail }) });
};
/** Karplus-Strong plucked string. */
function pluck(pitches: number[], sec: number, strum = 0.018, bright = 0.5): Pcm {
  const n = Math.round(sec * SR), out = new Float32Array(n);
  pitches.forEach((m, k) => {
    const T = SR / midiToHz(m) - 0.5, N = Math.floor(T), fr = T - N, line = new Float32Array(N + 1), r = new Rng(m * 31 + 7), at = Math.round(k * strum * SR);
    let lp = 0; for (let i = 0; i <= N; i++) { lp += (r.bi() - lp) * (0.25 + bright * 0.7); line[i] = lp; }
    let i0 = 0, prev = 0, ap = 0, lastIn = 0;
    for (let i = at; i < n; i++) { const v = line[i0], f = (v + prev) * 0.4985; prev = v; const c = (1 - fr) / (1 + fr), y = c * f + lastIn - c * ap; lastIn = f; ap = y; line[i0] = y; i0 = (i0 + 1) % (N + 1 - 1 || 1); out[i] += v * 0.5; }
  });
  new Biquad(design('peak', 220, SR, 1, 4)).process(out); new Biquad(design('highpass', 70, SR)).process(out);
  return norm({ sampleRate: SR, channels: [out.map((v, i) => v * Math.min(1, (n - i) / 3000))] });
}
/** Formant-synthesised vowel. Not derived from any person's voice. */
function vowel(formants: [number, number, number][], pitch: number, sec: number): Pcm {
  const n = Math.round(sec * SR), src = new Float32Array(n), out = new Float32Array(n), r = new Rng(3); let ph = 0;
  for (let i = 0; i < n; i++) { const t = i / SR; ph += (midiToHz(pitch) * (1 + 0.006 * Math.sin(2 * Math.PI * 5.2 * t) * Math.min(1, t * 2))) / SR; ph %= 1; src[i] = (ph < 0.6 ? Math.sin(Math.PI * ph / 0.6) ** 2 : 0) - 0.3 + r.bi() * 0.02; }
  for (const [f, bw, g] of formants) { const b = src.slice(); new Biquad(design('bandpass', f, SR, f / bw)).process(b); for (let i = 0; i < n; i++) out[i] += b[i] * g; }
  return norm({ sampleRate: SR, channels: [out.map((v, i) => v * Math.min(1, i / 3000, (n - i) / 9000))] });
}
const sweep = (sec: number, up: boolean): Pcm => { const r = new Rng(11); let z1 = 0, z2 = 0; return mono((t) => { const u = up ? t / sec : 1 - t / sec, f = 200 * Math.pow(50, u), g = Math.tan((Math.PI * f) / SR), k = 0.5, x = r.bi(), a = 1 / (1 + g * (g + k)), v3 = x - z2, v1 = a * (z1 + g * v3), v2 = z2 + g * v1; z1 = 2 * v1 - z1; z2 = 2 * v2 - z2; return v1 * (up ? u * u : u * u); }, sec); };

export const FACTORY_SOUNDS: Sound[] = [
  ...DRUM_PADS.filter((d) => [36, 38, 39, 42, 46, 49].includes(d.pitch)).map((d): Sound => ({ id: `f-d${d.pitch}`, name: d.name, category: 'Drums', tags: ['one-shot'], make: drum(d.pitch) })),
  { id: 'f-kdeep', name: 'Deep Kick', category: 'Drums', tags: ['one-shot', '808'], make: drum(36, { tune: -5, decay: 2.8, snap: 20 }) },
  { id: 'f-sntight', name: 'Tight Snare', category: 'Drums', tags: ['one-shot'], make: drum(38, { tune: 3, decay: 0.6, snap: 85 }) },
  ...[45, 50, 56, 70, 37].map((n): Sound => ({ id: `f-p${n}`, name: DRUM_PADS.find((d) => d.pitch === n)!.name, category: 'Percussion', tags: ['one-shot'], make: drum(n) })),
  { id: 'f-bsub', name: 'Sub Bass C1', category: 'Bass', tags: ['one-shot', 'C'], make: phrase('Sub Bass', [[36, 0, 1.8]], 120, 2, [], 0.3) },
  { id: 'f-bline', name: 'Round Bass Line 110', category: 'Bass', tags: ['loop', '110 BPM', 'A minor'], make: phrase('Round Bass', [[33, 0, 0.7], [33, 0.75, 0.2], [40, 1.5, 0.4], [31, 2, 0.7], [31, 2.75, 0.2], [36, 3.5, 0.45]], 110, 4) },
  { id: 'f-spluck', name: 'Pluck Arp 120', category: 'Synth', tags: ['loop', '120 BPM', 'A minor'], make: phrase('Pluck', [57, 60, 64, 69, 64, 60, 72, 64].map((n, i) => [n, i * 0.5, 0.4]), 120, 4, [newFx('delay', { mix: 20 })]) },
  { id: 'f-slead', name: 'Bright Lead A4', category: 'Synth', tags: ['one-shot', 'A'], make: phrase('Bright Lead', [[69, 0, 1.6]], 120, 2, [], 0.5) },
  { id: 'f-spad', name: 'Warm Pad Am', category: 'Synth', tags: ['chord', 'A minor'], make: phrase('Warm Pad', [[45, 0, 7], [57, 0, 7], [60, 0, 7], [64, 0, 7]], 120, 8, [newFx('reverb')], 1.5) },
  { id: 'f-kchord', name: 'Electric Keys Chords 90', category: 'Keys', tags: ['loop', '90 BPM', 'D minor'], make: phrase('Electric Keys', [50, 57, 60, 65].map((n): [number, number, number] => [n, 0, 1.8]).concat([48, 55, 58, 64].map((n): [number, number, number] => [n, 2, 1.8])), 90, 4) },
  { id: 'f-kpiano', name: 'Piano Chord C', category: 'Keys', tags: ['one-shot', 'C major'], make: phrase('Studio Piano', [[48, 0, 5], [60, 0, 5], [64, 0, 5], [67, 0, 5]], 120, 6, [], 0.5) },
  { id: 'f-gem', name: 'Plucked String Em', category: 'Guitar', tags: ['chord', 'E minor', 'clean'], make: () => pluck([40, 47, 52, 55, 59, 64], 4) },
  { id: 'f-gg', name: 'Plucked String G', category: 'Guitar', tags: ['chord', 'G major', 'clean'], make: () => pluck([43, 47, 50, 55, 59, 67], 4) },
  { id: 'f-gmute', name: 'Muted Pluck A2', category: 'Guitar', tags: ['one-shot', 'A', 'DI'], make: () => { const p = pluck([45], 0.5, 0, 0.3); p.channels[0] = p.channels[0].map((v, i) => v * Math.exp(-i / 5000)); return norm(p); } },
  { id: 'f-vah', name: 'Synth Choir Ah', category: 'Vocal', tags: ['one-shot', 'A', 'synthetic'], make: () => vowel([[730, 90, 1], [1090, 110, 0.5], [2440, 160, 0.25]], 57, 2.5) },
  { id: 'f-voo', name: 'Synth Choir Oo', category: 'Vocal', tags: ['one-shot', 'A', 'synthetic'], make: () => vowel([[300, 70, 1], [870, 100, 0.35], [2240, 160, 0.08]], 57, 2.5) },
  { id: 'f-riser', name: 'Noise Riser', category: 'Effects', tags: ['transition'], make: () => sweep(3, true) },
  { id: 'f-fall', name: 'Noise Fall', category: 'Effects', tags: ['transition'], make: () => sweep(2.5, false) },
  { id: 'f-impact', name: 'Impact', category: 'Effects', tags: ['transition', 'one-shot'], make: () => { const r = new Rng(5); let l = 0; return mono((t) => { l += (r.bi() - l) * Math.exp(-t * 4) * 0.6; return Math.sin(2 * Math.PI * (38 * t + 6 * (1 - Math.exp(-t * 14)))) * Math.exp(-t * 1.8) + l * Math.exp(-t * 3); }, 3); } },
  { id: 'f-drone', name: 'Low Drone', category: 'Ambient', tags: ['texture', 'D'], make: phrase('Warm Pad', [[38, 0, 15], [45, 0, 15], [50, 2, 13]], 120, 16, [newFx('phaser', { rate: 0.06 }), newFx('reverb', { decay: 7, mix: 50 })], 3) },
  { id: 'f-air', name: 'Soft Wind', category: 'Ambient', tags: ['texture', 'noise'], make: () => { const r = new Rng(21); let a = 0, b = 0; return mono((t) => { const k = 0.02 + 0.03 * (0.5 + 0.5 * Math.sin(t * 0.9)); a += (r.bi() - a) * k; b += (a - b) * 0.004; return (a - b) * Math.min(1, t, 8 - t); }, 8); } },
];

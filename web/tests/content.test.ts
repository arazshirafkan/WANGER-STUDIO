import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { adviseMix, aiContext } from '../src/content/advisor.ts';
import { demoProject } from '../src/content/demo.ts';
import { CHORD_TYPES, pluck, TUNINGS, voicings } from '../src/content/guitar.ts';
import { analyze } from '../src/dsp/analysis.ts';
import { FX_BY_TYPE } from '../src/dsp/effects.ts';
import { decodeWav, encodeWav } from '../src/dsp/wav.ts';
import { encodeMp3 } from '../src/engine/export.ts';
import { addTrack, newProject, newTrack } from '../src/model/project.ts';
import { assembleTakes } from '../src/state/transport.ts';
import { levelAt, sine, SR } from './helpers.ts';

describe('guitar reference', () => {
  it('every chord shape contains exactly the chord, in every tuning', () => {
    for (const [tn, tun] of Object.entries(TUNINGS)) for (let root = 0; root < 12; root++) for (const [k, iv] of Object.entries(CHORD_TYPES)) for (const s of voicings(tun, root, k)) {
      const pcs = new Set(s.flatMap((f, i) => (f === null ? [] : [(tun[i] + f) % 12]))), want = iv.map((x) => (root + x) % 12);
      for (const q of pcs) expect(want, `${tn} ${root} ${k} ${s}`).toContain(q);
      expect(pcs.has(root)).toBe(true);
      const fr = s.filter((f): f is number => !!f); if (fr.length) expect(Math.max(...fr) - Math.min(...fr)).toBeLessThanOrEqual(4);
    }
  });
  it('finds shapes for common chords in standard tuning', () => { for (let r = 0; r < 12; r++) for (const k of ['Major', 'Minor', '7']) expect(voicings(TUNINGS.Standard, r, k).length, `${r} ${k}`).toBeGreaterThan(0); });
  it('reference tones sound at the requested pitch', () => { const x = pluck([45], SR, 440, 0, 1); expect(levelAt(x, 110, 4800) - levelAt(x, 150, 4800)).toBeGreaterThan(25); });
});
describe('mix advice', () => {
  const a = analyze([sine(100, 4, 0.9), sine(100, 4, 0.99)], SR);
  it('only suggests parameters that exist, within range, with the measured number in the reason', () => {
    const p = addTrack(newProject('x'), newTrack('vocal', newProject('x'), { name: 'Lead' })), l = adviseMix(a, p);
    expect(l.length).toBeGreaterThan(0);
    for (const s of l) for (const q of s.parameters) { const d = FX_BY_TYPE[s.effect].params.find((z) => z.id === q.id)!; expect(d, `${s.effect}.${q.id}`).toBeTruthy(); expect(q.value).toBeGreaterThanOrEqual(d.min); expect(q.value).toBeLessThanOrEqual(d.max); }
    expect(l.find((s) => s.effect === 'gain')!.reason).toMatch(/-?\d/);
  });
  it('the AI context carries no names and matches the format the API tests accept', () => {
    const p = { ...demoProject('Secret title'), artist: 'Secret artist', description: 'Secret notes' }; p.tracks.forEach((x) => { x.name = 'Secret track'; });
    const c = aiContext(p, a), f = new URL('../../api/tests/context.json', import.meta.url), stable = { ...c, tracks: c.tracks.map((x, i) => ({ ...x, id: `t${i}` })) };
    expect(JSON.stringify(c)).not.toContain('Secret');
    if (process.env.UPDATE_CATALOG || !existsSync(f)) writeFileSync(f, JSON.stringify(stable, null, 1) + '\n');
    expect(JSON.parse(readFileSync(f, 'utf8'))).toEqual(stable);
  });
});
describe('recording assembly', () => {
  const part = (seq: number, take: number, pos: number, v: number) => ({ session: 's', seq, take, pos, L: new Float32Array(4096).fill(v), R: null });
  it('joins chunks in order, splits loop passes into takes and moves them earlier by the latency', () => {
    const t = assembleTakes([part(1, 0, 52096, 0.2), part(0, 0, 48000, 0.1), part(2, 1, 48000, 0.3)], { sampleRate: SR, latency: 0.02, stereo: false });
    expect(t).toHaveLength(2); expect(t[0].pcm.channels[0].length).toBe(8192); expect(t[0].pcm.channels[0][0]).toBeCloseTo(0.1); expect(t[0].pcm.channels[0][5000]).toBeCloseTo(0.2); expect(t[0].start).toBeCloseTo(1 - 0.02, 4);
  });
});
describe('file encoders', () => {
  it('16-bit and 24-bit files hold the signal to within one step', () => { const x = sine(440, 0.5, 0.8); for (const b of [16, 24] as const) { const y = decodeWav(encodeWav({ sampleRate: SR, channels: [x] }, b, { dither: false }).buffer).channels[0]; expect(Math.max(...y.map((v, i) => Math.abs(v - x[i])))).toBeLessThan(1.01 / 2 ** (b - 1)); } });
  it('MP3 output starts with an MPEG frame and has the requested size', async () => { const { data } = await encodeMp3({ sampleRate: SR, channels: [sine(440, 2), sine(440, 2)] }, 192), b = new Uint8Array(data); const i = b[0] === 0x49 ? 0 : b.findIndex((v, k) => v === 0xff && (b[k + 1] & 0xe0) === 0xe0); expect(i).toBe(0); expect(Math.abs(data.byteLength / 48000 - 1)).toBeLessThan(0.05); });
});

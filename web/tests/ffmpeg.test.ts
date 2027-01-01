import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { integratedLoudness } from '../src/dsp/loudness.ts';
import { encodeWav } from '../src/dsp/wav.ts';
import { truePeakDb } from '../src/engine/export.ts';
import { noise, sine, SR } from './helpers.ts';

/** Independent check of our meter against ffmpeg's EBU R128 implementation. */
const has = spawnSync('ffmpeg', ['-version']).status === 0;
describe.skipIf(!has)('against ffmpeg', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wanger-'));
  const gated = () => { const a = sine(220, 12, 0.4), n = noise(12, 0.2); return a.map((v, i) => (i < SR * 6 ? v + n[i] : (v + n[i]) * (i < SR * 9 ? 0.05 : 0.5))); };
  const fade = (x: Float32Array) => x.map((v, i) => v * Math.min(1, i / 4800, (x.length - i) / 4800));
  // Full-band white noise is the worst case: our 16-tap-per-phase interpolator rolls off just below Nyquist and reads up to 0.5 dB low.
  const cases: [string, Float32Array, Float32Array, number?][] = [['sine', sine(997, 8, 0.1), sine(997, 8, 0.1)], ['noise, unequal channels', noise(8, 0.3), noise(8, 0.1, SR, 5), 0.5], ['loud, quiet, medium sections', gated(), gated()], ['inter-sample peaks', fade(Float32Array.from({ length: SR * 6 }, (_, i) => 0.9 * Math.sin((Math.PI / 2) * i + Math.PI / 4))), sine(300, 6, 0.3)]];
  it.each(cases)('%s: loudness within 0.1 LU and true peak agree', (name, L, R, tol = 0.3) => {
    const f = join(dir, `${name.replace(/\W/g, '')}.wav`); writeFileSync(f, Buffer.from(encodeWav({ sampleRate: SR, channels: [L, R] }, 32).buffer));
    const o = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', f, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf8' }).stderr.split('Summary:')[1];
    const I = Number(/I:\s+(-?[\d.]+) LUFS/.exec(o)![1]), P = Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(o)![1]);
    expect(Math.abs(integratedLoudness([L, R], SR) - I)).toBeLessThan(0.1); expect(Math.abs(truePeakDb([L, R]) - P)).toBeLessThan(tol);
  });
  it('our WAV files are readable by other software at every depth', () => {
    for (const b of [16, 24, 32] as const) { const f = join(dir, `d${b}.wav`); writeFileSync(f, Buffer.from(encodeWav({ sampleRate: SR, channels: [sine(440, 1, 0.5)] }, b, { meta: { title: 'T', artist: 'A' } }).buffer)); const o = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,sample_rate,duration:format_tags=title', '-of', 'csv=p=0', f], { encoding: 'utf8' }); expect(o).toContain(b === 32 ? 'pcm_f32le' : `pcm_s${b}le`); expect(o).toContain('1.0000'); expect(o).toContain('T'); }
  });
});

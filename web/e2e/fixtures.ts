import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeWav, type WavFormat } from '../src/dsp/wav.ts';

/** All test audio is synthesised here, so there is nothing to license. */
export const TMP = join(import.meta.dirname, '.tmp');
export const MIC = join(TMP, 'mic.wav'), VOCAL = join(TMP, 'vocal.wav'), BEAT = join(TMP, 'beat.wav'), GUITAR = join(TMP, 'guitar.wav');
const SR = 48000;
/** Notes the synthetic singer aims for (A3 C4 E4 D4) and how far off it lands, in cents. */
export const SUNG = [57, 60, 64, 62], OFF = [-38, 34, -36, 40], NOTE = 1;

function singer() {
  const out = new Float32Array(SR * SUNG.length * NOTE), at = (i: number, f: number) => Math.sin(f * i); let ph = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / SR, k = Math.min(SUNG.length - 1, Math.floor(t / NOTE)), u = t - k * NOTE, f = 440 * 2 ** ((SUNG[k] + OFF[k] / 100 - 69) / 12);
    ph += (2 * Math.PI * f) / SR; let v = 0;
    for (let h = 1; h * f < 5000; h++) { const q = h * f, form = Math.exp(-(((q - 650) / 300) ** 2)) + 0.6 * Math.exp(-(((q - 1150) / 350) ** 2)) + 0.25 * Math.exp(-(((q - 2600) / 500) ** 2)) + 0.12; v += (form / h ** 0.4) * at(h, ph); }
    out[i] = v * 0.1 * Math.min(1, u / 0.03, (NOTE * 0.92 - u) / 0.05 > 0 ? (NOTE * 0.92 - u) / 0.05 : 0);
  }
  return out;
}
function beat() { const x = new Float32Array(SR * 4); let n = 1; for (let i = 0; i < x.length; i++) { const u = (i % 24000) / SR; n = (n * 16807) % 2147483647; x[i] = 0.7 * Math.exp(-u * 12) * Math.sin(2 * Math.PI * (50 + 90 * Math.exp(-u * 40)) * u) + 0.15 * (n / 1073741823 - 1) * Math.exp(-((i % 12000) / SR) * 60); } return x; }
function guitar() { const x = new Float32Array(SR * 4); for (let i = 0; i < x.length; i++) { const u = i / SR; for (const [k, f] of [82.41, 123.47, 164.81].entries()) for (let h = 1; h < 9; h++) x[i] += (0.16 / h) * Math.exp(-u * (0.6 + 0.3 * h)) * Math.sin(2 * Math.PI * f * h * u + k); } return x; }

export function makeFixtures() {
  mkdirSync(TMP, { recursive: true });
  const save = (f: string, ch: Float32Array[], b: WavFormat = 16) => writeFileSync(f, Buffer.from(encodeWav({ sampleRate: SR, channels: ch }, b).buffer));
  save(VOCAL, [singer()]); const b = beat(); save(BEAT, [b, b], 24); save(GUITAR, [guitar()]);
  // The fake microphone: a steady 440 Hz tone, easy to recognise in a take. Chrome loops the file.
  save(MIC, [Float32Array.from({ length: SR * 4 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / SR))]);
}

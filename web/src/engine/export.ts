import { integratedLoudness, TruePeak } from '../dsp/loudness.ts';
import { resample } from '../dsp/resample.ts';
import { dbToGain, gainToDb } from '../dsp/util.ts';
import { encodeWav, type Pcm } from '../dsp/wav.ts';
import type { Project } from '../model/types.ts';
import { renderProject } from './engine.ts';
import type { ExportResult, ExportSettings } from './jobs.ts';

export function mediaAt(media: Record<string, Pcm>, sr: number) {
  return new Map(Object.entries(media).map(([id, m]) => [id, m.channels.map((c) => resample(c, m.sampleRate, sr))]));
}
export function truePeakDb(ch: Float32Array[]) {
  let m = 0;
  for (const c of ch) { const t = new TruePeak(); for (const v of c) { const p = t.tick(v); if (p > m) m = p; } for (let i = 0; i < 16; i++) m = Math.max(m, t.tick(0)); }
  return gainToDb(m);
}

/** Offline export: render, optional normalisation, measurement and encoding. Runs in a worker and in tests. */
export async function exportProject(project: Project, media: Record<string, Pcm>, s: ExportSettings, onProgress?: (p: number) => void): Promise<ExportResult> {
  if (!(s.end > s.start)) throw new Error('The export range is empty');
  const [L, R] = renderProject(project, mediaAt(media, s.sampleRate), s.sampleRate, {
    start: s.start, end: s.end, tail: s.tail, stemTrackId: s.stemTrackId, bypassMaster: s.bypassMaster, onProgress: (p) => onProgress?.(p * 0.8),
  });
  let ch = s.channels === 2 ? [L, R] : [L.map((v, i) => (v + R[i]) / 2)];
  let gainDb = 0;
  if (s.normalize !== 'none') {
    const tp = truePeakDb(ch);
    if (tp > -120) {
      if (s.normalize === 'peak') gainDb = s.target - tp;
      // Loudness targets are capped so gain alone can never push true peaks above -1 dBTP.
      else { const l = integratedLoudness(ch, s.sampleRate); if (Number.isFinite(l)) gainDb = Math.min(s.target - l, -1 - tp); }
      const g = dbToGain(gainDb);
      ch = ch.map((c) => c.map((v) => v * g));
    }
  }
  onProgress?.(0.85);
  let peak = 0;
  for (const c of ch) for (const v of c) { const a = Math.abs(v); if (a > peak) peak = a; }
  const base = { frames: ch[0].length, peakDb: gainToDb(peak), truePeakDb: truePeakDb(ch), lufs: integratedLoudness(ch, s.sampleRate), gainDb };
  onProgress?.(0.92);
  if (s.format === 'wav') { const { buffer, clipped } = encodeWav({ sampleRate: s.sampleRate, channels: ch }, s.bits, { meta: s.meta }); return { ...base, data: buffer, clipped }; }
  const { data, clipped } = await encodeMp3({ sampleRate: s.sampleRate, channels: ch }, s.kbps);
  return { ...base, data, clipped };
}

export const MP3_RATES = [32000, 44100, 48000];
/** MP3 through LAME (lamejs, LGPL-3.0), loaded as a separate chunk only when an MP3 is requested. */
export async function encodeMp3(pcm: Pcm, kbps: number): Promise<{ data: ArrayBuffer; clipped: number }> {
  if (!MP3_RATES.includes(pcm.sampleRate)) throw new Error('MP3 supports 32, 44.1 and 48 kHz');
  const { Mp3Encoder } = await import('@breezystack/lamejs');
  const enc = new Mp3Encoder(pcm.channels.length, pcm.sampleRate, kbps);
  let clipped = 0;
  const i16 = pcm.channels.map((c) => { const o = new Int16Array(c.length); for (let i = 0; i < c.length; i++) { if (Math.abs(c[i]) > 1) clipped++; o[i] = Math.max(-32768, Math.min(32767, Math.round(c[i] * 32767))); } return o; });
  const parts: Uint8Array[] = [];
  for (let i = 0; i < i16[0].length; i += 1152) parts.push(new Uint8Array(enc.encodeBuffer(i16[0].subarray(i, i + 1152), i16[1]?.subarray(i, i + 1152))));
  parts.push(new Uint8Array(enc.flush()));
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return { data: out.buffer, clipped };
}

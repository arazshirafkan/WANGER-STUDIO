import { decodeWav, encodeWav, isWav, type Pcm } from '../dsp/wav.ts';
import { runJob } from '../engine/jobs.ts';
import { uid } from '../model/project.ts';
import type { MediaRef } from '../model/types.ts';
import { db } from './db.ts';

export async function sha256(b: ArrayBuffer): Promise<string> {
  if (!crypto.subtle) return ''; // only available in secure contexts
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (v) => v.toString(16).padStart(2, '0')).join('');
}

/** Read the native sample rate from the container so compressed files are not resampled needlessly. */
export function sniffRate(b: ArrayBuffer): number | null {
  const v = new Uint8Array(b, 0, Math.min(b.byteLength, 65536));
  const tag = (o: number) => String.fromCharCode(v[o], v[o + 1], v[o + 2], v[o + 3]);
  if (tag(0) === 'fLaC') return (v[18] << 12) | (v[19] << 4) | (v[20] >> 4);
  if (tag(0) === 'OggS') return tag(28) === 'Opus' ? 48000 : v[28] === 1 ? v[40] | (v[41] << 8) | (v[42] << 16) : null;
  let o = 0;
  if (tag(0).startsWith('ID3')) o = 10 + ((v[6] << 21) | (v[7] << 14) | (v[8] << 7) | v[9]);
  if (o + 4 > b.byteLength) return null;
  const h = new Uint8Array(b, o, Math.min(4096, b.byteLength - o));
  for (let i = 0; i + 3 < h.length; i++)
    if (h[i] === 0xff && (h[i + 1] & 0xe0) === 0xe0) {
      const ver = (h[i + 1] >> 3) & 3, layer = (h[i + 1] >> 1) & 3, sr = (h[i + 2] >> 2) & 3, br = h[i + 2] >> 4;
      if (ver === 1 || layer !== 1 || sr === 3 || br === 15 || br === 0) continue;
      return [44100, 48000, 32000][sr] / (ver === 3 ? 1 : ver === 2 ? 2 : 4);
    }
  return null;
}

export async function decodeAudio(buf: ArrayBuffer): Promise<Pcm> {
  if (isWav(buf)) { const { sampleRate, channels } = decodeWav(buf); return { sampleRate, channels: channels.slice(0, 2) }; }
  const sr = sniffRate(buf) ?? 48000;
  const ctx = new OfflineAudioContext(1, 1, sr);
  let a: AudioBuffer;
  try { a = await ctx.decodeAudioData(buf.slice(0)); } catch { throw new Error('This browser cannot decode this audio format. Try WAV, MP3, FLAC or OGG.'); }
  return { sampleRate: a.sampleRate, channels: Array.from({ length: Math.min(2, a.numberOfChannels) }, (_, i) => a.getChannelData(i).slice()) };
}

const pcm = new Map<string, Pcm>();
const loading = new Map<string, Promise<Pcm>>();
export class MediaMissing extends Error { constructor(readonly id: string) { super(`Audio file ${id} is missing from this device`); } }
let fetchRemote: ((id: string) => Promise<Blob | null>) | null = null;
/** The cloud layer registers itself here so missing local audio can be fetched on demand. */
export const setRemoteMedia = (f: typeof fetchRemote) => { fetchRemote = f; };

export const cachedPcm = (id: string) => pcm.get(id);
export function getPcm(id: string): Promise<Pcm> {
  const c = pcm.get(id);
  if (c) return Promise.resolve(c);
  let l = loading.get(id);
  if (!l) {
    l = (async () => {
      const m = await db.media(id);
      const blob = m?.blob ?? (await fetchRemote?.(id));
      if (!blob) throw new MediaMissing(id);
      const buf = await blob.arrayBuffer();
      if (m?.hash) { const h = await sha256(buf); if (h && h !== m.hash) throw new Error(`Audio file "${m.name}" failed its integrity check`); }
      const p = await decodeAudio(buf);
      pcm.set(id, p);
      return p;
    })().finally(() => loading.delete(id));
    loading.set(id, l);
  }
  return l;
}
export const releasePcm = (keep: Set<string>) => { for (const id of pcm.keys()) if (!keep.has(id)) pcm.delete(id); };

const atRate = new Map<string, Promise<Pcm>>();
export async function getPcmAt(id: string, sr: number): Promise<Pcm> {
  const p = await getPcm(id);
  if (p.sampleRate === sr) return p;
  const k = `${id}@${sr}`;
  if (!atRate.has(k)) atRate.set(k, runJob('resample', { pcm: p, sampleRate: sr }).finally(() => atRate.delete(k)));
  return atRate.get(k)!;
}

const describe = (p: Pcm) => ({ duration: p.channels[0].length / p.sampleRate, sampleRate: p.sampleRate, channels: p.channels.length });

/** Imports keep the user's original file byte-for-byte. */
export async function importFile(file: Blob, name: string, source: MediaRef['source'] = 'import', license?: string): Promise<MediaRef> {
  if (file.size > 1024 ** 3) throw new Error('Files over 1 GB are not supported in the browser');
  const buf = await file.arrayBuffer();
  const p = await decodeAudio(buf);
  if (!p.channels[0]?.length) throw new Error('The file contains no audio');
  const ref: MediaRef = { id: uid(), name: name.replace(/\.[^.]+$/, ''), ...describe(p), hash: await sha256(buf), source, bytes: buf.byteLength, ...(license ? { license } : {}) };
  await db.putMedia({ ...ref, blob: new Blob([buf], { type: file.type }) });
  pcm.set(ref.id, p);
  return ref;
}
/** Generated audio (recordings, processed clips) is stored as 32-bit float WAV. */
export async function storePcm(p: Pcm, name: string, source: MediaRef['source'], license?: string): Promise<MediaRef> {
  const { buffer } = encodeWav(p, 32);
  const ref: MediaRef = { id: uid(), name, ...describe(p), hash: await sha256(buffer), source, bytes: buffer.byteLength, ...(license ? { license } : {}) };
  pcm.set(ref.id, p);
  await db.putMedia({ ...ref, blob: new Blob([buffer], { type: 'audio/wav' }) });
  return ref;
}

/* ---------- Waveform peaks ---------- */
export interface Peaks { base: number; levels: { min: Float32Array; max: Float32Array }[][] }
const peaks = new Map<string, Peaks>();
export const PEAK_BASE = 128;
export function buildPeaks(p: Pcm): Peaks {
  const levels = p.channels.map((c) => {
    const n = Math.ceil(c.length / PEAK_BASE), min = new Float32Array(n), max = new Float32Array(n);
    for (let i = 0; i < n; i++) { let a = Infinity, b = -Infinity; const e = Math.min(c.length, (i + 1) * PEAK_BASE); for (let j = i * PEAK_BASE; j < e; j++) { const v = c[j]; if (v < a) a = v; if (v > b) b = v; } min[i] = a; max[i] = b; }
    const out = [{ min, max }];
    while (out[out.length - 1].min.length > 512) {
      const q = out[out.length - 1], m = Math.ceil(q.min.length / 4), mn = new Float32Array(m), mx = new Float32Array(m);
      for (let i = 0; i < m; i++) { let a = Infinity, b = -Infinity; for (let j = i * 4; j < Math.min(q.min.length, i * 4 + 4); j++) { if (q.min[j] < a) a = q.min[j]; if (q.max[j] > b) b = q.max[j]; } mn[i] = a; mx[i] = b; }
      out.push({ min: mn, max: mx });
    }
    return out;
  });
  return { base: PEAK_BASE, levels };
}
export async function getPeaks(id: string): Promise<Peaks> {
  let k = peaks.get(id);
  if (!k) peaks.set(id, (k = buildPeaks(await getPcm(id))));
  return k;
}
export const cachedPeaks = (id: string) => peaks.get(id);
/** Min/max of source samples [a, b) using the coarsest level that still resolves the request. */
export function peakRange(p: Pcm, k: Peaks, ch: number, a: number, b: number): [number, number] {
  const x = p.channels[ch];
  a = Math.max(0, a); b = Math.min(x.length, b);
  if (b <= a) return [0, 0];
  let lo = Infinity, hi = -Infinity;
  if (b - a < PEAK_BASE * 2) { for (let i = Math.floor(a); i < Math.max(b, Math.floor(a) + 1) && i < x.length; i++) { if (x[i] < lo) lo = x[i]; if (x[i] > hi) hi = x[i]; } return [lo, hi]; }
  const l = Math.min(k.levels[ch].length - 1, Math.max(0, Math.floor(Math.log(((b - a) / PEAK_BASE) / 2) / Math.log(4)))), size = PEAK_BASE * 4 ** l, q = k.levels[ch][l];
  for (let i = Math.floor(a / size); i < Math.min(q.min.length, Math.ceil(b / size)); i++) { if (q.min[i] < lo) lo = q.min[i]; if (q.max[i] > hi) hi = q.max[i]; }
  return [lo, hi];
}

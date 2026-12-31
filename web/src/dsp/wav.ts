import { Rng } from './util.ts';

export interface Pcm { sampleRate: number; channels: Float32Array[] }
export interface WavInfo extends Pcm { bitDepth: number; float: boolean; frames: number }
export type WavFormat = 16 | 24 | 32;

const str = (v: DataView, o: number, n: number) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(v.getUint8(o + i)); return s; };

export function isWav(b: ArrayBuffer) {
  return b.byteLength > 44 && str(new DataView(b), 0, 4) === 'RIFF' && str(new DataView(b), 8, 4) === 'WAVE';
}

/** Parse PCM 8/16/24/32-bit and IEEE float WAV without resampling. */
export function decodeWav(buf: ArrayBuffer): WavInfo {
  const v = new DataView(buf);
  if (!isWav(buf)) throw new Error('Not a WAV file');
  let o = 12, fmt = 0, nch = 0, sr = 0, bits = 0, data = -1, len = 0;
  while (o + 8 <= v.byteLength) {
    const id = str(v, o, 4), size = v.getUint32(o + 4, true);
    if (id === 'fmt ') {
      fmt = v.getUint16(o + 8, true); nch = v.getUint16(o + 10, true); sr = v.getUint32(o + 12, true); bits = v.getUint16(o + 22, true);
      if (fmt === 0xfffe && size >= 40) fmt = v.getUint16(o + 32, true);
    } else if (id === 'data') { data = o + 8; len = Math.min(size, v.byteLength - data); break; }
    o += 8 + size + (size & 1);
  }
  if (data < 0 || !nch || !sr || nch > 32) throw new Error('WAV file has no readable audio data');
  if (!((fmt === 1 && [8, 16, 24, 32].includes(bits)) || (fmt === 3 && (bits === 32 || bits === 64)))) throw new Error(`Unsupported WAV encoding (format ${fmt}, ${bits}-bit)`);
  const bps = bits / 8, frames = Math.floor(len / (bps * nch));
  const channels = Array.from({ length: nch }, () => new Float32Array(frames));
  let p = data;
  for (let i = 0; i < frames; i++)
    for (let c = 0; c < nch; c++, p += bps) {
      channels[c][i] =
        fmt === 3 ? (bits === 32 ? v.getFloat32(p, true) : v.getFloat64(p, true))
        : bits === 16 ? v.getInt16(p, true) / 32768
        : bits === 24 ? ((v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getInt8(p + 2) << 16))) / 8388608
        : bits === 32 ? v.getInt32(p, true) / 2147483648
        : (v.getUint8(p) - 128) / 128;
    }
  return { sampleRate: sr, channels, bitDepth: bits, float: fmt === 3, frames };
}

export interface WavMeta { title?: string; artist?: string; genre?: string; comment?: string; date?: string }
function infoChunk(m?: WavMeta) {
  const items = ([['INAM', m?.title], ['IART', m?.artist], ['IGNR', m?.genre], ['ICMT', m?.comment], ['ICRD', m?.date], ['ISFT', 'Wanger Studio']] as const).filter((x) => x[1]);
  const enc = new TextEncoder();
  const parts = items.map(([id, s]) => { const b = enc.encode(s + '\0'); return { id, b, size: b.length + (b.length & 1) }; });
  const size = 4 + parts.reduce((a, p) => a + 8 + p.size, 0);
  const out = new Uint8Array(8 + size), v = new DataView(out.buffer);
  out.set(enc.encode('LIST'), 0); v.setUint32(4, size, true); out.set(enc.encode('INFO'), 8);
  let o = 12;
  for (const p of parts) { out.set(enc.encode(p.id), o); v.setUint32(o + 4, p.b.length, true); out.set(p.b, o + 8); o += 8 + p.size; }
  return out;
}

/** 16/24-bit integer (TPDF dither) or 32-bit float. Returns the number of samples that had to be clamped. */
export function encodeWav(pcm: Pcm, bits: WavFormat, opts: { dither?: boolean; meta?: WavMeta } = {}): { buffer: ArrayBuffer; clipped: number } {
  const { channels, sampleRate } = pcm;
  const nch = channels.length, frames = channels[0].length, bps = bits / 8;
  const dataLen = frames * nch * bps;
  if (dataLen > 0xfffff000 - 4096) throw new Error('WAV files cannot exceed 4 GB; export a shorter range');
  const info = infoChunk(opts.meta);
  const float = bits === 32;
  const head = float ? 58 : 44; // non-PCM formats carry an extended fmt chunk and a fact chunk
  const pad = dataLen & 1;
  const buffer = new ArrayBuffer(head + dataLen + pad + info.length);
  const v = new DataView(buffer);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, buffer.byteLength - 8, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, float ? 18 : 16, true); v.setUint16(20, float ? 3 : 1, true); v.setUint16(22, nch, true); v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * nch * bps, true); v.setUint16(32, nch * bps, true); v.setUint16(34, bits, true);
  if (float) { w(38, 'fact'); v.setUint32(42, 4, true); v.setUint32(46, frames, true); }
  w(head - 8, 'data'); v.setUint32(head - 4, dataLen, true);
  let p = head, clipped = 0;
  const rng = new Rng();
  const max = bits === 16 ? 32767 : 8388607, dither = opts.dither !== false && !float;
  for (let i = 0; i < frames; i++)
    for (let c = 0; c < nch; c++, p += bps) {
      const x = channels[c][i];
      if (float) { v.setFloat32(p, x, true); continue; }
      let s = x * (max + 1);
      if (Math.abs(x) > 1) clipped++;
      if (dither && x !== 0) s += rng.next() - rng.next();
      const q = Math.max(-max - 1, Math.min(max, Math.round(s)));
      if (bits === 16) v.setInt16(p, q, true);
      else { v.setUint8(p, q & 255); v.setUint8(p + 1, (q >> 8) & 255); v.setInt8(p + 2, q >> 16); }
    }
  new Uint8Array(buffer).set(info, head + dataLen + pad);
  return { buffer, clipped };
}

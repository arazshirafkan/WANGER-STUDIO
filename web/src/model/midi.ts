import type { MidiNote } from './types.ts';

export interface MidiFileTrack { name: string; channel: number; notes: MidiNote[] }
export interface MidiFile { tempo: number; timeSig: [number, number]; tempoChanges: number; tracks: MidiFileTrack[] }

/** Standard MIDI File reader (formats 0 and 1). Note times are in quarter-note beats. */
export function parseMidi(buf: ArrayBuffer): MidiFile {
  const v = new DataView(buf);
  let o = 0;
  const id = () => { let s = ''; for (let i = 0; i < 4; i++) s += String.fromCharCode(v.getUint8(o++)); return s; };
  if (buf.byteLength < 14 || id() !== 'MThd') throw new Error('Not a MIDI file');
  const hl = v.getUint32(o); o += 4;
  const format = v.getUint16(o), n = v.getUint16(o + 2), div = v.getUint16(o + 4);
  o += hl;
  if (div & 0x8000) throw new Error('SMPTE-timed MIDI files are not supported');
  if (format === 2) throw new Error('MIDI format 2 files are not supported');
  const out: MidiFile = { tempo: 120, timeSig: [4, 4], tempoChanges: 0, tracks: [] };
  for (let t = 0; t < n && o + 8 <= buf.byteLength; t++) {
    const type = id(), len = v.getUint32(o); o += 4;
    const end = Math.min(o + len, buf.byteLength);
    if (type !== 'MTrk') { o = end; continue; }
    let tick = 0, status = 0, name = '';
    const open = new Map<number, { tick: number; vel: number }[]>(), byCh = new Map<number, MidiNote[]>();
    const vlq = () => { let x = 0, b: number, g = 0; do { b = v.getUint8(o++); x = (x << 7) | (b & 127); } while (b & 128 && ++g < 4); return x; };
    const close = (ch: number, p: number) => {
      const s = open.get(ch * 128 + p)?.shift();
      if (!s) return;
      if (!byCh.has(ch)) byCh.set(ch, []);
      byCh.get(ch)!.push({ id: `${t}-${ch}-${p}-${s.tick}-${byCh.get(ch)!.length}`, pitch: p, start: s.tick / div, dur: Math.max(1 / 64, (tick - s.tick) / div), vel: s.vel / 127 });
    };
    while (o < end) {
      tick += vlq();
      let b = v.getUint8(o);
      if (b & 128) { o++; if (b < 0xf0) status = b; } else b = status;
      const ch = b & 15;
      switch (b >> 4) {
        case 9: case 8: {
          const p = v.getUint8(o++), vel = v.getUint8(o++), k = ch * 128 + p;
          if (b >> 4 === 9 && vel) { if (!open.has(k)) open.set(k, []); open.get(k)!.push({ tick, vel }); } else close(ch, p);
          break;
        }
        case 10: case 11: case 14: o += 2; break;
        case 12: case 13: o++; break;
        case 15: {
          if (b === 0xff) {
            const m = v.getUint8(o++), l = vlq();
            if (m === 3) name = new TextDecoder().decode(new Uint8Array(buf, o, l));
            if (m === 0x51 && l === 3) { const us = (v.getUint8(o) << 16) | (v.getUint8(o + 1) << 8) | v.getUint8(o + 2); if (!out.tempoChanges++) out.tempo = 60e6 / us; }
            if (m === 0x58) out.timeSig = [v.getUint8(o), 1 << v.getUint8(o + 1)];
            o += l;
          } else o += vlq(); // SysEx
          break;
        }
        default: throw new Error('Corrupt MIDI data');
      }
    }
    for (const [k, l] of open) while (l.length) close(k >> 7, k & 127);
    for (const [channel, notes] of byCh) out.tracks.push({ name: name || `Channel ${channel + 1}`, channel, notes: notes.sort((a, b) => a.start - b.start) });
    o = end;
  }
  return out;
}

export function writeMidi(tempo: number, timeSig: [number, number], tracks: { name: string; channel: number; notes: MidiNote[] }[]): Uint8Array {
  const DIV = 480, bytes: number[] = [];
  const u32 = (x: number) => [(x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255];
  const vlq = (x: number) => { const r = [x & 127]; while ((x >>= 7)) r.unshift((x & 127) | 128); return r; };
  const chunk = (d: number[]) => bytes.push(0x4d, 0x54, 0x72, 0x6b, ...u32(d.length)), end = [0, 0xff, 0x2f, 0];
  const push = (d: number[]) => { chunk(d); for (const b of d) bytes.push(b); };
  const n = tracks.length + 1;
  bytes.push(0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, n >> 8, n & 255, DIV >> 8, DIV & 255);
  const us = Math.round(60e6 / tempo);
  push([0, 0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255, 0, 0xff, 0x58, 4, timeSig[0], Math.log2(timeSig[1]), 24, 8, ...end]);
  for (const t of tracks) {
    const nm = [...new TextEncoder().encode(t.name)], d = [0, 0xff, 3, ...vlq(nm.length), ...nm];
    const ev = t.notes.flatMap((q) => {
      const a = Math.max(0, Math.round(q.start * DIV)), b = Math.max(a + 1, Math.round((q.start + q.dur) * DIV)), p = Math.max(0, Math.min(127, Math.round(q.pitch)));
      return [{ t: a, off: 0, d: [0x90 | t.channel, p, Math.max(1, Math.min(127, Math.round(q.vel * 127)))] }, { t: b, off: 1, d: [0x80 | t.channel, p, 0] }];
    }).sort((x, y) => x.t - y.t || y.off - x.off);
    let last = 0;
    for (const e of ev) { d.push(...vlq(e.t - last), ...e.d); last = e.t; }
    push([...d, ...end]);
  }
  return new Uint8Array(bytes);
}

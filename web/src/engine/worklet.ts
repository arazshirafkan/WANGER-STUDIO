/// <reference lib="webworker" />
import type { Track } from '../model/types.ts';
import { BLOCK, Engine, type EngineHeader, type Meters } from './engine.ts';

declare const sampleRate: number;
declare const registerProcessor: (n: string, c: unknown) => void;
declare class AudioWorkletProcessor { readonly port: MessagePort }

export type ToWorklet =
  | { t: 'project'; header: EngineHeader; tracks: Track[]; reset: boolean }
  | { t: 'media'; id: string; ch: Float32Array[] } | { t: 'drop'; ids: string[] }
  | { t: 'play'; from: number; countIn: number; record: boolean } | { t: 'stop' } | { t: 'seek'; pos: number }
  | { t: 'on'; track: string; pitch: number; vel: number } | { t: 'off'; track: string; pitch: number } | { t: 'ref'; on: boolean };
export type FromWorklet =
  | { t: 'meters'; m: Meters; load: number } | { t: 'rec'; take: number; pos: number; L: Float32Array; R: Float32Array } | { t: 'recEnd' }
  | { t: 'note'; on: boolean; track: string; pitch: number; vel: number; pos: number } | { t: 'error'; message: string };

class StudioProcessor extends AudioWorkletProcessor {
  private e = new Engine(sampleRate);
  private blocks = 0;
  private busy = 0;
  private load = 0;
  private failed = false;
  private window = 0;
  constructor() {
    super();
    this.e.onRecord = (c) => this.send({ t: 'rec', ...c }, [c.L.buffer, c.R.buffer]);
    this.port.onmessage = (ev: MessageEvent<ToWorklet>) => { try { this.handle(ev.data); } catch (x) { this.send({ t: 'error', message: String(x) }); } };
  }
  private send(m: FromWorklet, tr: Transferable[] = []) { this.port.postMessage(m, tr); }
  private handle(m: ToWorklet) {
    const e = this.e;
    switch (m.t) {
      case 'project':
        if (m.reset) { e.stop(); e.update({ ...m.header, order: [] }, []); }
        e.update(m.header, m.tracks); this.failed = false; break;
      case 'media': e.media.set(m.id, m.ch); break;
      case 'drop': for (const id of m.ids) e.media.delete(id); break;
      case 'play': e.play(m.from * sampleRate, m.countIn); e.recording = m.record; break;
      case 'stop': { const r = e.recording; e.stop(); if (r) this.send({ t: 'recEnd' }); this.meters(); break; }
      case 'seek': e.seek(m.pos * sampleRate); break;
      case 'on': e.noteOn(m.track, m.pitch, m.vel); this.send({ t: 'note', on: true, track: m.track, pitch: m.pitch, vel: m.vel, pos: e.position / sampleRate }); break;
      case 'off': e.noteOff(m.track, m.pitch); this.send({ t: 'note', on: false, track: m.track, pitch: m.pitch, vel: 0, pos: e.position / sampleRate }); break;
      case 'ref': e.referenceOn = m.on; break;
    }
  }
  private meters() { this.send({ t: 'meters', m: this.e.takeMeters(), load: this.load }); }
  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    const out = outputs[0], L = out[0], R = out[1] ?? out[0];
    const inp = inputs[0]?.length ? inputs[0] : null;
    // Only a millisecond clock exists here; averaged over many blocks it still gives a usable load estimate.
    const t0 = Date.now();
    if (!this.failed) {
      try {
        for (let o = 0; o + BLOCK <= L.length; o += BLOCK)
          this.e.process(L.subarray(o, o + BLOCK), R.subarray(o, o + BLOCK), inp ? inp[0].subarray(o, o + BLOCK) : null, inp ? (inp[1] ?? inp[0]).subarray(o, o + BLOCK) : null);
      } catch (x) { this.failed = true; L.fill(0); R.fill(0); this.send({ t: 'error', message: String(x) }); }
    }
    this.busy += Date.now() - t0;
    this.window += (L.length / sampleRate) * 1000;
    if (this.window >= 1000) { this.load = this.busy / this.window; this.busy = 0; this.window = 0; }
    if (++this.blocks % 12 === 0) this.meters();
    return true;
  }
}
registerProcessor('wanger-studio', StudioProcessor);

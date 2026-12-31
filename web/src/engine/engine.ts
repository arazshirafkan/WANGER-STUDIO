import { createFx, FX_BY_TYPE, type Fx, type FxContext } from '../dsp/effects.ts';
import { LoudnessMeter } from '../dsp/loudness.ts';
import { clamp, dbToGain, StereoDelay } from '../dsp/util.ts';
import { beatSec, clipMedia, expandMidi, isMidiTrack, laneValue } from '../model/project.ts';
import type { AutoLane, FxInstance, MetronomeSettings, Project, Track } from '../model/types.ts';
import { InstrumentPlayer } from './instruments.ts';

export const BLOCK = 128;
export interface EngineHeader { tempo: number; timeSig: [number, number]; loop: Project['loop']; metronome: MetronomeSettings; master: Project['master']; reference?: Project['reference']; order: string[] }
export const headerOf = (p: Project): EngineHeader => ({ tempo: p.tempo, timeSig: p.timeSig, loop: p.loop, metronome: p.metronome, master: p.master, reference: p.reference, order: p.tracks.map((t) => t.id) });

interface Seg { pos: number; off: number; len: number; wrapped: boolean }
interface CompiledClip { start: number; end: number; offset: number; loop: number; gain: number; fi: number; fo: number; media: string }
interface CompiledNote { at: number; len: number; pitch: number; vel: number }

class FxNode {
  fx: Fx; wet: number; dry: StereoDelay; dl = new Float32Array(BLOCK); dr = new Float32Array(BLOCK);
  constructor(public inst: FxInstance, sr: number) {
    this.fx = createFx(inst.type, sr, inst.params);
    this.fx.setData(inst.data);
    this.wet = inst.enabled ? 1 : 0;
    this.dry = new StereoDelay(this.fx.latency);
  }
  update(inst: FxInstance) {
    if (inst === this.inst) return;
    for (const k in inst.params) this.fx.set(k, inst.params[k]);
    if (inst.data !== this.inst.data) this.fx.setData(inst.data);
    this.inst = inst;
  }
  /** Bypass keeps the effect's latency and crossfades over one block, so A/B never clicks or shifts. */
  process(L: Float32Array, R: Float32Array, ctx: FxContext) {
    const to = this.inst.enabled ? 1 : 0;
    this.dl.set(L); this.dr.set(R);
    this.dry.process(this.dl, this.dr, BLOCK);
    if (to === 0 && this.wet === 0) { L.set(this.dl); R.set(this.dr); return; }
    this.fx.process(L, R, BLOCK, ctx);
    if (to === this.wet) return;
    const d = (to - this.wet) / BLOCK;
    for (let i = 0; i < BLOCK; i++) { const w = this.wet + d * (i + 1); L[i] = this.dl[i] + (L[i] - this.dl[i]) * w; R[i] = this.dr[i] + (R[i] - this.dr[i]) * w; }
    this.wet = to;
  }
}

interface Edge { to: Node; send: number; delay: StereoDelay | null; g: number }
class Node {
  L = new Float32Array(BLOCK); R = new Float32Array(BLOCK);
  preL = new Float32Array(BLOCK); preR = new Float32Array(BLOCK);
  fx: FxNode[] = []; edges: Edge[] = [];
  clips: CompiledClip[] = []; notes: CompiledNote[] = []; player: InstrumentPlayer | null = null;
  gl = NaN; gr = NaN; inLat = 0; chainLat = 0; audible = true; quiet = 0;
  pl = 0; pr = 0; sq = 0; cnt = 0;
  lanes: AutoLane[] = []; volume = 0; pan = 0;
  constructor(readonly id: string, public track: Track | null) {}
  syncFx(list: FxInstance[], sr: number) {
    const old = new Map(this.fx.map((f) => [f.inst.id, f]));
    let changed = list.length !== this.fx.length;
    this.fx = list.map((inst, i) => {
      const e = old.get(inst.id);
      if (e && e.inst.type === inst.type) { e.update(inst); if (this.fx[i] !== e) changed = true; return e; }
      changed = true;
      return new FxNode(inst, sr);
    });
    this.chainLat = this.fx.reduce((s, f) => s + f.fx.latency, 0);
    return changed;
  }
}

export interface RecChunk { take: number; pos: number; L: Float32Array; R: Float32Array }
export interface Meters {
  pos: number; playing: boolean; countIn: number; latency: number;
  tracks: Record<string, [number, number, number]>; gr: Record<string, number>;
  master: { peakL: number; peakR: number; rms: number; momentary: number; shortTerm: number; correlation: number };
  input: number;
}

/** The complete audio engine. One instance runs in the AudioWorklet; another renders exports offline.
 *  All audio is pulled in fixed 128-frame blocks at one sample rate. */
export class Engine {
  playing = false;
  position = 0;
  countIn = 0;
  recording = false;
  referenceOn = false;
  metronomeEnabled = true;
  bypassMasterFx = false;
  /** Sample position at which the transport stops itself (used by range exports). */
  stopAt = Infinity;
  onRecord: ((c: RecChunk) => void) | null = null;
  onLoop: (() => void) | null = null;
  readonly media = new Map<string, Float32Array[]>();
  private h: EngineHeader = { tempo: 120, timeSig: [4, 4], loop: { on: false, start: 0, end: 0 }, metronome: { on: false, volume: -12, subdivision: 1, countInBars: 0, accents: [2, 1, 1, 1] }, master: { volume: 0, fx: [], automation: [] }, order: [] };
  private nodes = new Map<string, Node>();
  private order: Node[] = [];
  private master = new Node('master', null);
  private ctx: FxContext = { tempo: 120, media: (id) => this.media.get(id) };
  private segs: Seg[] = [];
  private clicks: { delay: number; ph: number; f: number; a: number }[] = [];
  private cinPos = 0;
  private recL = new Float32Array(4096); private recR = new Float32Array(4096); private recN = 0; private recPos = 0; private recTake = 0;
  private loud: LoudnessMeter;
  private cLR = 0; private cLL = 0; private cRR = 0; private inPk = 0;
  private refG = 0;
  private scL = new Float32Array(BLOCK); private scR = new Float32Array(BLOCK);
  constructor(readonly sr: number) { this.loud = new LoudnessMeter(sr); }

  get latency() { return this.master.inLat + this.master.chainLat; }

  setProject(p: Project) { this.update(headerOf(p), p.tracks); }

  /** Apply a header and only the tracks that changed since the previous call. */
  update(h: EngineHeader, changed: Track[]) {
    const tempoChanged = h.tempo !== this.h.tempo;
    this.h = h;
    this.ctx.tempo = h.tempo;
    let topo = false;
    const live = new Set(h.order);
    for (const id of this.nodes.keys()) if (!live.has(id)) { this.nodes.delete(id); topo = true; }
    for (const t of changed) {
      let n = this.nodes.get(t.id);
      if (!n) { this.nodes.set(t.id, (n = new Node(t.id, null))); topo = true; }
      const o = n.track;
      if (!o || o.output !== t.output || o.sends.length !== t.sends.length || o.sends.some((s, i) => s.busId !== t.sends[i].busId)) topo = true;
      n.track = t;
      if (n.syncFx(t.fx, this.sr)) topo = true;
      n.volume = t.volume; n.pan = t.pan; n.lanes = t.automation.filter((l) => l.enabled && l.points.length);
      if (o?.clips !== t.clips || tempoChanged) this.compile(n, t);
      if (t.instrument) { if (n.player) n.player.update(t.instrument); else n.player = new InstrumentPlayer(t.instrument, this.sr, this.ctx.media); } else n.player = null;
    }
    if (this.master.syncFx(this.bypassMasterFx ? [] : h.master.fx, this.sr)) topo = true;
    this.master.volume = h.master.volume;
    this.master.lanes = h.master.automation.filter((l) => l.enabled && l.points.length);
    if (topo) this.route();
    this.solo();
  }

  private compile(n: Node, t: Track) {
    const s = (x: number) => Math.round(x * this.sr);
    n.clips = [];
    n.notes = [];
    const beat = beatSec(this.h);
    for (const c of t.clips) {
      if (c.muted) continue;
      if (c.kind === 'audio') {
        const start = s(c.start);
        n.clips.push({ start, end: s(c.start + c.duration), offset: s(c.offset), loop: c.loopLength ? Math.max(32, s(c.loopLength)) : 0, gain: dbToGain(c.gain), fi: s(c.fadeIn), fo: s(c.fadeOut), media: clipMedia(c) });
      } else if (isMidiTrack(t)) {
        const g = dbToGain(c.gain);
        for (const q of expandMidi(c, beat)) n.notes.push({ at: s(c.start + q.start * beat), len: Math.max(1, s(q.dur * beat)), pitch: q.pitch, vel: clamp(q.vel * g, 0, 1) });
      }
    }
    n.notes.sort((a, b) => a.at - b.at);
  }

  /** Topological order plus plugin delay compensation at every summing point. */
  private route() {
    const M = this.master;
    const all = this.h.order.map((id) => this.nodes.get(id)).filter((n): n is Node => !!n);
    const indeg = new Map<Node, number>(all.map((n) => [n, 0]));
    for (const n of all) {
      const t = n.track!;
      const dest = (id: string) => { const d = this.nodes.get(id); return d && d.track?.type === 'bus' && d !== n ? d : null; };
      n.edges = [{ to: dest(t.output) ?? M, send: -1, delay: null, g: 0 }];
      t.sends.forEach((s, i) => { const d = dest(s.busId); if (d) n.edges.push({ to: d, send: i, delay: null, g: 0 }); });
      for (const e of n.edges) if (e.to !== M) indeg.set(e.to, indeg.get(e.to)! + 1);
    }
    const q = all.filter((n) => !indeg.get(n)), out: Node[] = [];
    while (q.length) {
      const n = q.shift()!;
      out.push(n);
      for (const e of n.edges) if (e.to !== M) { const d = indeg.get(e.to)! - 1; indeg.set(e.to, d); if (!d) q.push(e.to); }
    }
    // Nodes left over are part of a loop. The model forbids that; if data slips through they stay silent.
    this.order = out;
    M.inLat = 0;
    for (const n of out) n.inLat = 0;
    for (const n of out) for (const e of n.edges) e.to.inLat = Math.max(e.to.inLat, n.inLat + n.chainLat);
    for (const n of out) for (const e of n.edges) { const d = e.to.inLat - n.inLat - n.chainLat; e.delay = d > 0 ? new StereoDelay(d) : null; }
  }

  private solo() {
    const all = [...this.nodes.values()], soloed = all.filter((n) => n.track!.solo);
    if (!soloed.length) { for (const n of all) n.audible = !n.track!.mute; return; }
    const on = new Set(soloed);
    // Buses downstream of a soloed track stay open; tracks feeding a soloed bus stay open.
    for (const n of this.order) if (on.has(n)) for (const e of n.edges) if (e.to !== this.master) on.add(e.to);
    const up = new Set(soloed);
    for (const n of [...this.order].reverse()) if (n.edges.some((e) => up.has(e.to))) up.add(n);
    for (const n of all) n.audible = (on.has(n) || up.has(n)) && !n.track!.mute;
  }

  play(from = this.position, countInBars = 0) {
    this.position = Math.max(0, Math.round(from));
    this.playing = true;
    const [num, den] = this.h.timeSig;
    this.countIn = Math.round(countInBars * num * (4 / den) * (60 / this.h.tempo) * this.sr);
    this.cinPos = 0;
    this.recTake = 0; this.recN = 0;
    this.loud = new LoudnessMeter(this.sr);
    for (const n of [...this.nodes.values(), this.master]) n.gl = n.gr = NaN;
  }
  stop() {
    if (this.recording) this.flushRec();
    this.playing = false; this.recording = false; this.countIn = 0; this.clicks = [];
    for (const n of this.nodes.values()) n.player?.allOff();
  }
  seek(pos: number) {
    this.position = Math.max(0, Math.round(pos));
    for (const n of this.nodes.values()) n.player?.allOff();
  }
  noteOn(track: string, pitch: number, vel: number) { this.nodes.get(track)?.player?.noteOn(pitch, vel, 0, Infinity); if (this.nodes.get(track)) this.nodes.get(track)!.quiet = 0; }
  noteOff(track: string, pitch: number) { this.nodes.get(track)?.player?.noteOff(pitch); }

  private advance() {
    this.segs.length = 0;
    if (!this.playing) return;
    let off = 0;
    if (this.countIn > 0) {
      const n = Math.min(this.countIn, BLOCK);
      this.scheduleClicks(this.cinPos, n, 0, true);
      this.cinPos += n; this.countIn -= n; off = n;
    }
    const ls = Math.round(this.h.loop.start * this.sr), le = Math.round(this.h.loop.end * this.sr);
    const loop = this.h.loop.on && le - ls >= BLOCK;
    let wrapped = false;
    while (off < BLOCK) {
      let len = Math.min(BLOCK - off, this.stopAt - this.position);
      if (len <= 0) { this.stop(); break; }
      if (loop && this.position < le) len = Math.min(len, le - this.position);
      this.segs.push({ pos: this.position, off, len, wrapped });
      if (this.h.metronome.on) this.scheduleClicks(this.position, len, off, false);
      this.position += len; off += len; wrapped = false;
      if (loop && this.position === le) { this.position = ls; wrapped = true; this.onLoop?.(); if (off >= BLOCK) this.pendingWrap = true; }
    }
    if (this.pendingWrap && this.segs.length && this.segs[0].pos === ls) { this.segs[0].wrapped = true; this.pendingWrap = false; }
  }
  private pendingWrap = false;

  private scheduleClicks(pos: number, len: number, off: number, countIn: boolean) {
    if (!this.metronomeEnabled) return;
    const { timeSig, tempo, metronome: m } = this.h;
    const sub = Math.max(1, Math.round(m.subdivision));
    const unit = ((60 / tempo) * (4 / timeSig[1]) * this.sr) / sub;
    for (let k = Math.ceil((pos - 0.5) / unit); Math.round(k * unit) < pos + len; k++) {
      const at = Math.round(k * unit);
      if (at < pos) continue;
      const beat = Math.floor(k / sub) % timeSig[0], main = k % sub === 0;
      const acc = main ? (m.accents[beat] ?? 1) : 0.5;
      if (acc <= 0) continue;
      this.clicks.push({ delay: off + at - pos + this.latency, ph: 0, f: acc >= 2 ? 1760 : main ? 1175 : 880, a: dbToGain(m.volume) * (acc >= 2 ? 1 : main ? 0.75 : 0.4) * (countIn ? 1 : 0.9) });
    }
  }

  private sources(n: Node, inL: Float32Array | null, inR: Float32Array | null) {
    const { L, R } = n;
    let active = false;
    for (const s of this.segs) {
      const a = s.pos, b = s.pos + s.len;
      for (const c of n.clips) {
        if (c.end <= a || c.start >= b) continue;
        const m = this.media.get(c.media);
        if (!m) continue;
        active = true;
        const ml = m[0], mr = m[1] ?? m[0], N = ml.length;
        const from = Math.max(a, c.start), to = Math.min(b, c.end), len = c.end - c.start;
        for (let p = from; p < to; p++) {
          const rel = p - c.start, src = c.offset + (c.loop ? rel % c.loop : rel);
          if (src >= N) continue;
          let g = c.gain;
          if (rel < c.fi) g *= Math.sin((Math.PI / 2) * (rel / c.fi));
          if (len - rel <= c.fo) g *= Math.sin((Math.PI / 2) * ((len - rel - 1) / c.fo));
          const o = s.off + p - a;
          L[o] += ml[src] * g; R[o] += mr[src] * g;
        }
      }
      if (n.player && n.notes.length) {
        if (s.wrapped) n.player.allOff();
        let lo = 0, hi = n.notes.length;
        while (lo < hi) { const m = (lo + hi) >> 1; if (n.notes[m].at < a) lo = m + 1; else hi = m; }
        for (; lo < n.notes.length && n.notes[lo].at < b; lo++) { const q = n.notes[lo]; n.player.noteOn(q.pitch, q.vel, s.off + q.at - a, q.len); }
      }
    }
    if (n.player?.voices.length) { active = true; n.player.render(L, R, BLOCK); }
    if (inL && n.track!.monitor && n.track!.armed) { active = true; for (let i = 0; i < BLOCK; i++) { L[i] += inL[i]; R[i] += inR![i]; } }
    return active;
  }

  private runChain(n: Node, active: boolean) {
    const t = (this.segs.length ? this.segs[this.segs.length - 1].pos + this.segs[this.segs.length - 1].len : this.position) / this.sr;
    // Idle optimisation: after 5 s of silent input and output a chain has decayed and is not run.
    if (active) n.quiet = 0;
    const sleeping = n.quiet > (5 * this.sr) / BLOCK;
    if (!sleeping) {
      let lat = n.inLat;
      for (const f of n.fx) {
        for (const l of n.lanes) if (l.target.startsWith(`fx:${f.inst.id}:`)) f.fx.set(l.target.slice(4 + f.inst.id.length), this.autoFx(f.inst, l, t - lat / this.sr));
        f.process(n.L, n.R, this.ctx);
        lat += f.fx.latency;
      }
      let e = 0;
      for (let i = 0; i < BLOCK; i++) { if (!(Math.abs(n.L[i]) < 1e6) || !(Math.abs(n.R[i]) < 1e6)) { n.L.fill(0); n.R.fill(0); n.fx = n.fx.map((f) => new FxNode(f.inst, this.sr)); break; } e += n.L[i] * n.L[i] + n.R[i] * n.R[i]; }
      n.quiet = e < 1e-12 ? n.quiet + 1 : 0;
    }
    const at = t - (n.inLat + n.chainLat) / this.sr;
    const vl = n.lanes.find((l) => l.target === 'volume'), pn = n.lanes.find((l) => l.target === 'pan');
    const vdb = vl ? laneValue(vl, at) : n.volume;
    const g = n.audible && vdb > -99 ? dbToGain(vdb) : 0;
    const pan = clamp(pn ? laneValue(pn, at) : n.pan, -1, 1), th = ((pan + 1) * Math.PI) / 4;
    const tl = g * Math.cos(th) * Math.SQRT2, tr = g * Math.sin(th) * Math.SQRT2;
    if (n.gl !== n.gl) { n.gl = tl; n.gr = tr; }
    n.preL.set(n.L); n.preR.set(n.R);
    const dl = (tl - n.gl) / BLOCK, dr = (tr - n.gr) / BLOCK;
    for (let i = 0; i < BLOCK; i++) {
      n.gl += dl; n.gr += dr;
      const l = (n.L[i] *= n.gl), r = (n.R[i] *= n.gr), al = Math.abs(l), ar = Math.abs(r);
      if (al > n.pl) n.pl = al;
      if (ar > n.pr) n.pr = ar;
      n.sq += (l * l + r * r) / 2;
    }
    n.gl = tl; n.gr = tr; n.cnt += BLOCK;
    return at;
  }
  private autoFx(inst: FxInstance, l: AutoLane, t: number) {
    const d = FX_BY_TYPE[inst.type].params.find((p) => p.id === l.target.slice(4 + inst.id.length));
    return d ? clamp(laneValue(l, t), d.min, d.max) : 0;
  }

  process(outL: Float32Array, outR: Float32Array, inL: Float32Array | null = null, inR: Float32Array | null = inL) {
    this.advance();
    if (inL) {
      for (let i = 0; i < BLOCK; i++) { const a = Math.max(Math.abs(inL[i]), Math.abs(inR![i])); if (a > this.inPk) this.inPk = a; }
      if (this.recording) for (const s of this.segs) this.capture(s, inL, inR!);
    }
    const M = this.master;
    M.L.fill(0); M.R.fill(0);
    for (const n of this.order) { n.L.fill(0); n.R.fill(0); }
    for (const n of this.order) {
      let active = this.sources(n, inL, inR);
      if (n.track!.type === 'bus') active = n.L.some((v) => v !== 0) || n.R.some((v) => v !== 0);
      const at = this.runChain(n, active);
      for (const e of n.edges) {
        const { scL, scR } = this;
        if (e.send < 0) { scL.set(n.L); scR.set(n.R); }
        else {
          const s = n.track!.sends[e.send];
          const lane = n.lanes.find((l) => l.target === `send:${s.busId}`);
          const db = lane ? laneValue(lane, at) : s.level;
          const g = db <= -99 || (s.pre && !n.audible) ? 0 : dbToGain(db), d = (g - e.g) / BLOCK;
          const a = s.pre ? n.preL : n.L, b = s.pre ? n.preR : n.R;
          for (let i = 0; i < BLOCK; i++) { e.g += d; scL[i] = a[i] * e.g; scR[i] = b[i] * e.g; }
          e.g = g;
        }
        e.delay?.process(scL, scR, BLOCK);
        const { L, R } = e.to;
        for (let i = 0; i < BLOCK; i++) { L[i] += scL[i]; R[i] += scR[i]; }
      }
    }
    this.runChain(M, true);
    this.reference(M);
    this.loud.process(M.L, M.R, BLOCK);
    for (let i = 0; i < BLOCK; i++) { const l = M.L[i], r = M.R[i]; this.cLR += l * r; this.cLL += l * l; this.cRR += r * r; outL[i] = l; outR[i] = r; }
    if (this.clicks.length) this.renderClicks(outL, outR);
  }

  /** Swap the mix for the level-matched reference track at the same timeline position. */
  private reference(M: Node) {
    const want = this.referenceOn && this.h.reference ? 1 : 0;
    if (!want && this.refG === 0) return;
    const m = this.h.reference && this.media.get(this.h.reference.mediaId);
    const g = dbToGain(this.h.reference?.gainDb ?? 0), d = (want - this.refG) / BLOCK;
    for (const s of this.segs.length ? this.segs : [{ pos: -1, off: 0, len: BLOCK }])
      for (let i = 0; i < s.len; i++) {
        const w = (this.refG += d), o = s.off + i, p = s.pos < 0 || !m ? -1 : s.pos + i - this.latency;
        const l = m && p >= 0 && p < m[0].length ? m[0][p] * g : 0, r = m && p >= 0 && p < m[0].length ? (m[1] ?? m[0])[p] * g : 0;
        M.L[o] = M.L[o] * (1 - w) + l * w; M.R[o] = M.R[o] * (1 - w) + r * w;
      }
    this.refG = want;
  }

  private renderClicks(L: Float32Array, R: Float32Array) {
    for (const c of this.clicks)
      for (let i = 0; i < BLOCK; i++) {
        if (c.delay > 0) { c.delay--; continue; }
        const v = Math.sin((2 * Math.PI * c.f * c.ph) / this.sr) * Math.exp(-c.ph / (0.012 * this.sr)) * c.a;
        c.ph++; L[i] += v; R[i] += v;
      }
    this.clicks = this.clicks.filter((c) => c.ph < 0.08 * this.sr);
  }

  private capture(s: Seg, inL: Float32Array, inR: Float32Array) {
    if (s.wrapped) { this.flushRec(); this.recTake++; }
    if (!this.recN) this.recPos = s.pos;
    for (let i = 0; i < s.len; i++) {
      this.recL[this.recN] = inL[s.off + i]; this.recR[this.recN] = inR[s.off + i];
      if (++this.recN === this.recL.length) { this.flushRec(); this.recPos = s.pos + i + 1; }
    }
  }
  private flushRec() {
    if (this.recN) this.onRecord?.({ take: this.recTake, pos: this.recPos, L: this.recL.slice(0, this.recN), R: this.recR.slice(0, this.recN) });
    this.recN = 0;
  }

  /** Read and reset the meters. */
  takeMeters(): Meters {
    const tracks: Meters['tracks'] = {}, gr: Meters['gr'] = {};
    const read = (n: Node): [number, number, number] => {
      const v: [number, number, number] = [n.pl, n.pr, Math.sqrt(n.sq / Math.max(1, n.cnt))];
      n.pl = n.pr = n.sq = n.cnt = 0;
      for (const f of n.fx) if (f.fx.gr === f.fx.gr) gr[f.inst.id] = f.inst.enabled ? f.fx.gr : 0;
      return v;
    };
    for (const n of this.nodes.values()) tracks[n.id] = read(n);
    const m = read(this.master);
    const c = this.cLL * this.cRR > 1e-14 ? this.cLR / Math.sqrt(this.cLL * this.cRR) : 0;
    this.cLR = this.cLL = this.cRR = 0;
    const input = this.inPk;
    this.inPk = 0;
    return { pos: this.position / this.sr, playing: this.playing, countIn: this.countIn / this.sr, latency: this.latency, tracks, gr, input, master: { peakL: m[0], peakR: m[1], rms: m[2], momentary: this.loud.momentary, shortTerm: this.loud.shortTerm, correlation: c } };
  }
  integrated() { return this.loud.integrated(); }
}

export interface RenderOptions { start: number; end: number; tail?: number; stemTrackId?: string; bypassMaster?: boolean; onProgress?: (p: number) => void }
/** Offline render through exactly the same engine used for playback. `media` must be at `sr`. */
export function renderProject(p: Project, media: Map<string, Float32Array[]>, sr: number, o: RenderOptions): [Float32Array, Float32Array] {
  const e = new Engine(sr);
  e.metronomeEnabled = false;
  e.bypassMasterFx = !!o.bypassMaster;
  media.forEach((v, k) => e.media.set(k, v));
  let q: Project = { ...p, loop: { ...p.loop, on: false }, metronome: { ...p.metronome, on: false } };
  if (o.stemTrackId) q = { ...q, tracks: q.tracks.map((t) => ({ ...t, solo: t.id === o.stemTrackId, mute: t.id === o.stemTrackId ? false : t.mute })) };
  e.setProject(q);
  const frames = Math.round((o.end - o.start + (o.tail ?? 0)) * sr), skip = e.latency, total = frames + skip;
  const L = new Float32Array(frames), R = new Float32Array(frames), bl = new Float32Array(BLOCK), br = new Float32Array(BLOCK);
  // Past the range only effect tails ring out; no new source material is triggered.
  if (o.tail) e.stopAt = Math.round(o.end * sr);
  e.play(Math.round(o.start * sr));
  for (let i = 0; i < total; i += BLOCK) {
    e.process(bl, br);
    for (let j = 0; j < BLOCK; j++) { const k = i + j - skip; if (k >= 0 && k < frames) { L[k] = bl[j]; R[k] = br[j]; } }
    if (o.onProgress && (i / BLOCK) % 256 === 0) o.onProgress(i / total);
  }
  return [L, R];
}

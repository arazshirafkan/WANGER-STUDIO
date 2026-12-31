import workletUrl from './worklet.ts?worker&url';
import { playbackMedia } from '../model/project.ts';
import type { Project, Track } from '../model/types.ts';
import { getPcmAt } from '../storage/media.ts';
import { headerOf, type Meters } from './engine.ts';
import type { FromWorklet, ToWorklet } from './worklet.ts';

export interface InputOptions { deviceId?: string; stereo: boolean; gainDb: number; echoCancellation: boolean; noiseSuppression: boolean; autoGain: boolean }
export type EngineEvent =
  | { type: 'state'; state: AudioContextState | 'interrupted' } | { type: 'error'; message: string } | { type: 'inputLost' }
  | { type: 'missing'; ids: string[] } | { type: 'rec'; take: number; pos: number; L: Float32Array; R: Float32Array } | { type: 'recEnd' }
  | { type: 'note'; on: boolean; track: string; pitch: number; vel: number; pos: number };

const EMPTY: Meters = { pos: 0, playing: false, countIn: 0, latency: 0, tracks: {}, gr: {}, input: 0, master: { peakL: 0, peakR: 0, rms: 0, momentary: -Infinity, shortTerm: -Infinity, correlation: 0 } };

/** Main-thread handle to the engine running in the AudioWorklet. React never touches audio data. */
class AudioEngine {
  ctx: AudioContext | null = null;
  analyser: AnalyserNode | null = null;
  inputAnalyser: AnalyserNode | null = null;
  /** Latest meter frame; UI reads this from requestAnimationFrame. */
  live: Meters = EMPTY;
  load = 0;
  metersAt = 0;
  inputStream: MediaStream | null = null;
  inputLabel = '';
  private node: AudioWorkletNode | null = null;
  private starting: Promise<void> | null = null;
  private project: Project | null = null;
  private sentTracks = new Map<string, Track>();
  private sentMedia = new Set<string>();
  private missing = new Set<string>();
  private pendingMedia = new Map<string, Promise<void>>();
  private reset = false;
  private inGain: GainNode | null = null;
  private inSrc: MediaStreamAudioSourceNode | null = null;
  private listeners = new Set<(e: EngineEvent) => void>();
  position = 0;

  on(f: (e: EngineEvent) => void) { this.listeners.add(f); return () => { this.listeners.delete(f); }; }
  private emit(e: EngineEvent) { this.listeners.forEach((f) => f(e)); }
  static supported() { return typeof AudioContext !== 'undefined' && typeof AudioWorkletNode !== 'undefined'; }
  get sampleRate() { return this.ctx?.sampleRate ?? 48000; }

  /** Must be reached from a user gesture the first time (browser autoplay policy). */
  async ensure(): Promise<void> {
    if (!AudioEngine.supported()) throw new Error('This browser does not support AudioWorklet. Use a current version of Chrome, Edge, Firefox or Safari.');
    this.starting ??= this.start().catch((e) => { this.starting = null; throw e; });
    await this.starting;
    if (this.ctx!.state !== 'running') await this.ctx!.resume();
  }
  private async start() {
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    await ctx.audioWorklet.addModule(workletUrl);
    this.ctx = ctx;
    this.node = new AudioWorkletNode(ctx, 'wanger-studio', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
    this.node.port.onmessage = (e: MessageEvent<FromWorklet>) => this.receive(e.data);
    this.node.onprocessorerror = () => this.emit({ type: 'error', message: 'The audio engine stopped unexpectedly. Reload the page; your project is saved.' });
    this.analyser = new AnalyserNode(ctx, { fftSize: 4096, smoothingTimeConstant: 0.8 });
    this.inputAnalyser = new AnalyserNode(ctx, { fftSize: 16384, smoothingTimeConstant: 0 });
    this.node.connect(this.analyser).connect(ctx.destination);
    ctx.onstatechange = () => this.emit({ type: 'state', state: ctx.state });
    if (this.project) { const p = this.project; this.project = null; this.sentTracks.clear(); this.sync(p); }
  }
  private send(m: ToWorklet) { this.node?.port.postMessage(m); }
  private receive(m: FromWorklet) {
    if (m.t === 'meters') { this.live = m.m; this.load = m.load; this.metersAt = performance.now(); this.position = m.m.pos; }
    else if (m.t === 'rec') this.emit({ type: 'rec', take: m.take, pos: m.pos, L: m.L, R: m.R });
    else if (m.t === 'recEnd') this.emit({ type: 'recEnd' });
    else if (m.t === 'note') this.emit({ type: 'note', on: m.on, track: m.track, pitch: m.pitch, vel: m.vel, pos: m.pos });
    else this.emit({ type: 'error', message: m.message });
  }

  /** Send only what changed. Tracks are immutable, so reference equality is enough. */
  sync(p: Project | null) {
    if (p?.id !== this.project?.id) { this.reset = true; this.sentTracks.clear(); this.position = 0; this.missing.clear(); if (this.sentMedia.size) this.send({ t: 'drop', ids: [...this.sentMedia] }); this.sentMedia.clear(); }
    this.project = p;
    if (!this.node) return;
    if (!p) { this.send({ t: 'project', reset: true, header: { ...headerOf({ tracks: [], tempo: 120, timeSig: [4, 4], loop: { on: false, start: 0, end: 0 }, master: { volume: 0, fx: [], automation: [] }, metronome: { on: false, volume: -12, subdivision: 1, countInBars: 1, accents: [2] } } as unknown as Project) }, tracks: [] }); return; }
    const changed = p.tracks.filter((t) => this.sentTracks.get(t.id) !== t);
    this.sentTracks = new Map(p.tracks.map((t) => [t.id, t]));
    this.send({ t: 'project', header: headerOf(p), tracks: changed, reset: this.reset });
    this.reset = false;
    void this.syncMedia(p);
  }
  private async syncMedia(p: Project) {
    const need = playbackMedia(p), drop = [...this.sentMedia].filter((id) => !need.has(id));
    if (drop.length) { this.send({ t: 'drop', ids: drop }); drop.forEach((id) => this.sentMedia.delete(id)); }
    await Promise.all([...need].map((id) => this.loadMedia(id, p.id)));
  }
  private loadMedia(id: string, projectId: string): Promise<void> {
    if (this.sentMedia.has(id) || this.missing.has(id)) return Promise.resolve();
    let l = this.pendingMedia.get(id);
    if (!l) {
      l = getPcmAt(id, this.sampleRate).then((x) => {
        if (this.project?.id !== projectId) return;
        this.send({ t: 'media', id, ch: x.channels }); this.sentMedia.add(id);
      }).catch(() => { this.missing.add(id); this.emit({ type: 'missing', ids: [id] }); }).finally(() => this.pendingMedia.delete(id));
      this.pendingMedia.set(id, l);
    }
    return l;
  }

  async play(o: { from?: number; countIn?: number; record?: boolean } = {}) {
    await this.ensure();
    if (this.project) await this.syncMedia(this.project); // never start with half-loaded material
    this.send({ t: 'play', from: o.from ?? this.position, countIn: o.countIn ?? 0, record: !!o.record });
  }
  stop() { this.send({ t: 'stop' }); }
  seek(pos: number) { this.position = Math.max(0, pos); this.live = { ...this.live, pos: this.position }; this.metersAt = performance.now(); this.send({ t: 'seek', pos: this.position }); }
  /** Smoothed playhead for display, compensated for engine and output latency. */
  displayPosition() {
    const m = this.live;
    if (!m.playing || m.countIn > 0) return m.countIn > 0 ? m.pos : this.position;
    const el = Math.min(0.1, (performance.now() - this.metersAt) / 1000);
    return Math.max(0, m.pos + el - m.latency / this.sampleRate - (this.ctx?.outputLatency || 0));
  }
  async noteOn(track: string, pitch: number, vel = 0.8) { await this.ensure(); this.send({ t: 'on', track, pitch, vel }); }
  noteOff(track: string, pitch: number) { this.send({ t: 'off', track, pitch }); }
  setReference(on: boolean) { this.send({ t: 'ref', on }); }

  /* ---------- Input ---------- */
  async openInput(o: InputOptions): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone access needs a secure (https) page and a supported browser');
    await this.ensure();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { ...(o.deviceId ? { deviceId: { exact: o.deviceId } } : {}), channelCount: { ideal: o.stereo ? 2 : 1 }, echoCancellation: o.echoCancellation, noiseSuppression: o.noiseSuppression, autoGainControl: o.autoGain },
    });
    this.closeInput();
    const tr = stream.getAudioTracks()[0];
    tr.onended = () => { this.closeInput(); this.emit({ type: 'inputLost' }); };
    this.inputStream = stream;
    this.inputLabel = tr.label;
    this.inSrc = this.ctx!.createMediaStreamSource(stream);
    this.inGain = new GainNode(this.ctx!, { gain: Math.pow(10, o.gainDb / 20), channelCount: o.stereo ? 2 : 1, channelCountMode: 'explicit' });
    this.inSrc.connect(this.inGain).connect(this.node!);
    this.inGain.connect(this.inputAnalyser!);
  }
  setInputGain(db: number) { if (this.inGain) this.inGain.gain.value = Math.pow(10, db / 20); }
  closeInput() {
    this.inSrc?.disconnect(); this.inGain?.disconnect();
    this.inputStream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    this.inputStream = null; this.inSrc = null; this.inGain = null; this.inputLabel = '';
  }
  /** Best available estimate of record misalignment in seconds, before the user's manual offset. */
  roundTripLatency() {
    const s = this.inputStream?.getAudioTracks()[0]?.getSettings() as { latency?: number } | undefined;
    return (this.ctx?.baseLatency || 0) + (this.ctx?.outputLatency || 0) + (s?.latency ?? 0) + this.live.latency / this.sampleRate;
  }

  /* ---------- One-shot previews (samples, takes) bypass the project ---------- */
  private preview: AudioBufferSourceNode | null = null;
  async playPreview(p: { sampleRate: number; channels: Float32Array[] }, onEnd?: () => void, gainDb = 0) {
    await this.ensure();
    this.stopPreview();
    const b = new AudioBuffer({ length: p.channels[0].length, numberOfChannels: p.channels.length, sampleRate: p.sampleRate });
    p.channels.forEach((c, i) => b.copyToChannel(c as Float32Array<ArrayBuffer>, i));
    const s = new AudioBufferSourceNode(this.ctx!, { buffer: b }), g = new GainNode(this.ctx!, { gain: Math.pow(10, gainDb / 20) });
    s.connect(g).connect(this.analyser!);
    s.onended = () => { if (this.preview === s) this.preview = null; onEnd?.(); };
    s.start();
    this.preview = s;
  }
  stopPreview() { this.preview?.stop(); this.preview = null; }
}
export const engine = new AudioEngine();

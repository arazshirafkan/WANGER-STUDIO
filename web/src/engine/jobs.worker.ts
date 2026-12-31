/// <reference lib="webworker" />
import { analyze, estimateKey, estimateTempo, spectrogram } from '../dsp/analysis.ts';
import { correctPitch, detectPitchTrack } from '../dsp/pitch.ts';
import { resample } from '../dsp/resample.ts';
import { declick, detectBreaths, detectClipping, detectPlosives, detectSilence } from '../dsp/restore.ts';
import { learnNoiseProfile, spectralAttenuate } from '../dsp/spectral.ts';
import { timeStretch, transpose } from '../dsp/stretch.ts';
import { mixToMono } from '../dsp/util.ts';
import type { Pcm } from '../dsp/wav.ts';
import { newAudioClip, newProject, newTrack } from '../model/project.ts';
import { renderProject } from './engine.ts';
import { exportProject, mediaAt } from './export.ts';
import type { JobName, Jobs } from './jobs.ts';

const scope = self as unknown as DedicatedWorkerGlobalScope;
let last = 0;
const progress = (p: number) => { const n = Date.now(); if (n - last > 60) { last = n; scope.postMessage({ progress: p }); } };
const same = (p: Pcm, channels: Float32Array[]): Pcm => ({ sampleRate: p.sampleRate, channels });

const handlers: { [K in JobName]: (a: Jobs[K][0]) => Jobs[K][1] | Promise<Jobs[K][1]> } = {
  export: (a) => exportProject(a.project, a.media, a.settings, progress),
  render: (a) => ({ sampleRate: a.sampleRate, channels: renderProject(a.project, mediaAt(a.media, a.sampleRate), a.sampleRate, { ...a, onProgress: progress }) }),
  analyze: ({ pcm }) => analyze(pcm.channels, pcm.sampleRate, progress),
  tempoKey: ({ pcm }) => ({ tempo: estimateTempo(pcm.channels, pcm.sampleRate), key: estimateKey(pcm.channels, pcm.sampleRate) }),
  spectrogram: ({ pcm, cols }) => spectrogram(mixToMono(pcm.channels), pcm.sampleRate, cols),
  pitchTrack: ({ pcm }) => detectPitchTrack(mixToMono(pcm.channels), pcm.sampleRate, {}, progress),
  pitchCorrect: ({ pcm, track, notes, settings }) => same(pcm, correctPitch(pcm.channels, pcm.sampleRate, track, notes, settings, progress)),
  stretch: ({ pcm, ratio }) => same(pcm, timeStretch(pcm.channels, pcm.sampleRate, ratio, progress)),
  transpose: ({ pcm, semitones }) => same(pcm, transpose(pcm.channels, pcm.sampleRate, semitones, progress)),
  declick: ({ pcm, sensitivity }) => { const r = pcm.channels.map((c) => declick(c, pcm.sampleRate, sensitivity)); return { pcm: same(pcm, r.map((x) => x.out)), count: Math.max(...r.map((x) => x.clicks.length)) }; },
  fxRender: ({ pcm, fx, tempo }) => {
    // Printing effects goes through the real engine so the result equals live playback.
    const p = newProject('fx', { tempo }), d = pcm.channels[0].length / pcm.sampleRate;
    p.tracks = [newTrack('audio', p, { fx, clips: [newAudioClip({ id: 'm', name: 'm', duration: d, sampleRate: pcm.sampleRate, channels: pcm.channels.length, source: 'import' }, 0)] })];
    const out = renderProject(p, new Map([['m', pcm.channels]]), pcm.sampleRate, { start: 0, end: d, onProgress: progress });
    return same(pcm, pcm.channels.length === 1 ? [out[0]] : out);
  },
  learnNoise: ({ pcm, start, end }) => learnNoiseProfile(mixToMono(pcm.channels), pcm.sampleRate, Math.round(start * pcm.sampleRate), Math.round(end * pcm.sampleRate)),
  spectralCut: ({ pcm, t0, t1, f0, f1, gainDb }) => same(pcm, pcm.channels.map((c) => spectralAttenuate(c, pcm.sampleRate, t0, t1, f0, f1, gainDb))),
  detect: ({ pcm, silenceDb }) => {
    const m = mixToMono(pcm.channels), c = detectClipping(pcm.channels, pcm.sampleRate);
    return { silence: detectSilence(m, pcm.sampleRate, silenceDb), breaths: detectBreaths(m, pcm.sampleRate), plosives: detectPlosives(m, pcm.sampleRate), clipping: c.regions, clippedSamples: c.samples };
  },
  resample: ({ pcm, sampleRate }) => ({ sampleRate, channels: pcm.channels.map((c) => resample(c, pcm.sampleRate, sampleRate)) }),
};

function buffers(x: unknown, out: Transferable[] = []): Transferable[] {
  if (x instanceof ArrayBuffer) out.push(x);
  else if (ArrayBuffer.isView(x)) out.push(x.buffer as ArrayBuffer);
  else if (x && typeof x === 'object') for (const v of Object.values(x)) if (typeof v === 'object') buffers(v, out);
  return out;
}
scope.onmessage = async (e: MessageEvent<{ name: JobName; args: never }>) => {
  try {
    const ok = await handlers[e.data.name](e.data.args);
    scope.postMessage({ ok }, [...new Set(buffers(ok))]);
  } catch (x) { scope.postMessage({ error: x instanceof Error ? x.message : String(x) }); }
};

import type { AnalysisReport, Estimate } from '../dsp/analysis.ts';
import type { CorrectionSettings, PitchNote, PitchTrack } from '../dsp/pitch.ts';
import type { Region } from '../dsp/restore.ts';
import type { NoiseProfile } from '../dsp/spectral.ts';
import type { Pcm, WavFormat, WavMeta } from '../dsp/wav.ts';
import type { FxInstance, Project } from '../model/types.ts';

export interface ExportSettings {
  format: 'wav' | 'mp3'; bits: WavFormat; sampleRate: number; channels: 1 | 2; start: number; end: number; tail: number;
  normalize: 'none' | 'peak' | 'loudness'; target: number; kbps: number; meta?: WavMeta; stemTrackId?: string; bypassMaster?: boolean;
}
export interface ExportResult { data: ArrayBuffer; frames: number; peakDb: number; truePeakDb: number; lufs: number; clipped: number; gainDb: number }

/** Every job: name -> [arguments, result]. */
export interface Jobs {
  export: [{ project: Project; media: Record<string, Pcm>; settings: ExportSettings }, ExportResult];
  render: [{ project: Project; media: Record<string, Pcm>; sampleRate: number; start: number; end: number; stemTrackId?: string; bypassMaster?: boolean }, Pcm];
  analyze: [{ pcm: Pcm }, AnalysisReport];
  tempoKey: [{ pcm: Pcm }, { tempo: Estimate<number> | null; key: Estimate<string> | null }];
  spectrogram: [{ pcm: Pcm; cols: number }, { data: Uint8Array; cols: number; bins: number; sr: number }];
  pitchTrack: [{ pcm: Pcm }, PitchTrack];
  pitchCorrect: [{ pcm: Pcm; track: PitchTrack; notes: PitchNote[]; settings: CorrectionSettings }, Pcm];
  stretch: [{ pcm: Pcm; ratio: number }, Pcm];
  transpose: [{ pcm: Pcm; semitones: number }, Pcm];
  declick: [{ pcm: Pcm; sensitivity: number }, { pcm: Pcm; count: number }];
  fxRender: [{ pcm: Pcm; fx: FxInstance[]; tempo: number }, Pcm];
  learnNoise: [{ pcm: Pcm; start: number; end: number }, NoiseProfile];
  spectralCut: [{ pcm: Pcm; t0: number; t1: number; f0: number; f1: number; gainDb: number }, Pcm];
  detect: [{ pcm: Pcm; silenceDb: number }, { silence: Region[]; breaths: Region[]; plosives: Region[]; clipping: Region[]; clippedSamples: number }];
  resample: [{ pcm: Pcm; sampleRate: number }, Pcm];
}
export type JobName = keyof Jobs;
export type WorkerOut = { progress: number } | { ok: unknown } | { error: string };

export class JobCancelled extends Error { constructor() { super('Cancelled'); this.name = 'JobCancelled'; } }

/** Runs one job in its own worker. Cancelling terminates the worker, so even tight DSP loops stop at once. */
export function runJob<K extends JobName>(name: K, args: Jobs[K][0], o: { onProgress?: (p: number) => void; signal?: AbortSignal } = {}): Promise<Jobs[K][1]> {
  return new Promise((res, rej) => {
    if (o.signal?.aborted) return rej(new JobCancelled());
    const w = new Worker(new URL('./jobs.worker.ts', import.meta.url), { type: 'module' });
    const abort = () => done(() => rej(new JobCancelled()));
    const done = (f: () => void) => { w.terminate(); o.signal?.removeEventListener('abort', abort); f(); };
    o.signal?.addEventListener('abort', abort);
    w.onmessage = (e: MessageEvent<WorkerOut>) => {
      const m = e.data;
      if ('progress' in m) o.onProgress?.(m.progress);
      else if ('error' in m) done(() => rej(new Error(m.error)));
      else done(() => res(m.ok as Jobs[K][1]));
    };
    w.onerror = (e) => done(() => rej(new Error(e.message || 'The audio worker stopped unexpectedly')));
    w.postMessage({ name, args });
  });
}

import type { PitchTrack } from '../dsp/pitch.ts';
import type { Pcm } from '../dsp/wav.ts';
import { JobCancelled, runJob, type JobName, type Jobs } from '../engine/jobs.ts';
import { clipMedia, findClip, mapClip, usedMedia } from '../model/project.ts';
import type { AudioClip, Derivation, FxInstance, PitchEdit, Project } from '../model/types.ts';
import { getPcm, storePcm } from '../storage/media.ts';
import { t } from '../i18n/index.ts';
import { edit, report, S, toast } from './studio.ts';

/** Run a worker job with a progress bar and cancel button. Resolves null when cancelled or failed. */
export async function job<K extends JobName>(label: string, name: K, args: Jobs[K][0]): Promise<Jobs[K][1] | null> {
  const ac = new AbortController();
  S().set({ job: { label: t(label), progress: 0, cancel: () => ac.abort() } });
  try { return await runJob(name, args, { signal: ac.signal, onProgress: (p) => { const j = S().job; if (j) S().set({ job: { ...j, progress: p } }); } }); }
  catch (e) { if (e instanceof JobCancelled) toast('Cancelled'); else report(e); return null; }
  finally { S().set({ job: null }); }
}
const audioClip = (id: string): AudioClip | null => { const f = S().project && findClip(S().project!, id); return f && f.clip.kind === 'audio' ? f.clip : null; };

/** Replace a clip's audio by a processed copy. The untouched original stays referenced for revert and A/B. */
async function derive(id: string, step: string, run: (pcm: Pcm, c: AudioClip) => Promise<Pcm | null>, ratio = 1) {
  const c = audioClip(id);
  if (!c) return false;
  const base: Derivation = c.derived ?? { originalMediaId: c.mediaId, originalOffset: c.offset, originalDuration: c.duration, steps: [] };
  try {
    const out = await run(await getPcm(c.mediaId), c);
    if (!out) return false;
    const ref = await storePcm(out, c.name, 'derived');
    const r = ratio;
    edit((p) => mapClip({ ...p, media: { ...p.media, [ref.id]: ref } }, id, (x) => {
      const a = x as AudioClip;
      return { ...a, mediaId: ref.id, bypassProcessing: false, offset: a.offset * r, duration: a.duration * r, fadeIn: a.fadeIn * r, fadeOut: a.fadeOut * r, loopLength: a.loopLength && a.loopLength * r,
        derived: { ...base, steps: [...base.steps, step], stretch: (base.stretch ?? 1) * r } };
    }));
    return true;
  } catch (e) { report(e); return false; }
}
export const revertClip = (id: string) => edit((p) => mapClip(p, id, (x) => {
  const c = x as AudioClip;
  if (!c.derived) return c;
  const r = c.derived.stretch ?? 1;
  return { ...c, mediaId: c.derived.originalMediaId, offset: c.offset / r, duration: c.duration / r, fadeIn: c.fadeIn / r, fadeOut: c.fadeOut / r, loopLength: c.loopLength && c.loopLength / r, derived: undefined, bypassProcessing: false };
}));
/** A/B against the original is only aligned while the clip has not been stretched. */
export const canAB = (c: AudioClip) => !!c.derived && (c.derived.stretch ?? 1) === 1;

export const stretchClip = (id: string, ratio: number) => derive(id, 'Time stretch', (pcm) => job('Stretching', 'stretch', { pcm, ratio }), ratio);
export const transposeClip = (id: string, semitones: number) => derive(id, 'Transpose', (pcm) => job('Transposing', 'transpose', { pcm, semitones }));
export const printFx = (id: string, fx: FxInstance[], step: string) => derive(id, step, (pcm) => job('Processing', 'fxRender', { pcm, fx, tempo: S().project!.tempo }));
export const spectralCut = (id: string, b: { t0: number; t1: number; f0: number; f1: number; gainDb: number }) => derive(id, 'Spectral edit', (pcm) => job('Processing', 'spectralCut', { pcm, ...b }));
export const declickClip = (id: string, sensitivity: number) => derive(id, 'De-click', async (pcm) => { const r = await job('Removing clicks', 'declick', { pcm, sensitivity }); if (r) toast(t('{n} clicks repaired', { n: r.count })); return r?.count ? r.pcm : null; });

/** Pitch correction always starts from the source it was analysed on, so repeated edits never stack artefacts. */
export async function applyPitch(id: string, track: PitchTrack, pitch: PitchEdit) {
  const c = audioClip(id);
  if (!c) return;
  const pcm = await getPcm(pitch.source);
  const out = await job('Correcting pitch', 'pitchCorrect', { pcm, track, notes: pitch.notes, settings: pitch.settings });
  if (!out) return;
  const ref = await storePcm(out, c.name, 'derived');
  edit((p) => mapClip({ ...p, media: { ...p.media, [ref.id]: ref } }, id, (x) => {
    const a = x as AudioClip, base = a.derived ?? { originalMediaId: a.mediaId, originalOffset: a.offset, originalDuration: a.duration, steps: [] };
    return { ...a, mediaId: ref.id, bypassProcessing: false, derived: { ...base, steps: [...base.steps.filter((s) => s !== 'Pitch correction'), 'Pitch correction'], pitch } };
  }));
}
export const pitchSource = (c: AudioClip) => { const d = c.derived; return d?.pitch && d.steps[d.steps.length - 1] === 'Pitch correction' ? d.pitch.source : c.mediaId; };

/** PCM for everything a render needs, at native rates. Fails loudly instead of exporting silence for a missing file. */
export async function gatherMedia(p: Project): Promise<Record<string, Pcm>> {
  const ids = new Set<string>();
  for (const t of p.tracks) for (const c of t.clips) if (c.kind === 'audio' && !c.muted) ids.add(clipMedia(c));
  usedMedia({ ...p, reference: undefined, tracks: p.tracks.map((t) => ({ ...t, clips: [], takes: [] })) }).forEach((i) => ids.add(i));
  return Object.fromEntries(await Promise.all([...ids].map(async (id) => [id, await getPcm(id)] as const)));
}

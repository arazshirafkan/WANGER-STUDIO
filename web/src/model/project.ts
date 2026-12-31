import { FX_BY_TYPE, fxDefaults } from '../dsp/effects.ts';
import { clamp } from '../dsp/util.ts';
import { INSTRUMENTS } from '../engine/instruments.ts';
import {
  FORMAT_VERSION, type AudioClip, type AutoLane, type Clip, type DrumPattern, type FxInstance, type MediaRef, type MidiClip, type MidiNote,
  type Project, type Take, type Track, type TrackType,
} from './types.ts';

export const uid = () => {
  const b = new Uint8Array(9);
  crypto.getRandomValues(b);
  return Array.from(b, (v) => v.toString(36).padStart(2, '0')).join('').slice(0, 14);
};
export const TRACK_COLORS = ['#6fa8dc', '#e06c75', '#d9a441', '#7bc47f', '#b48ead', '#56b6c2', '#e59866', '#a3b18a'];

export function newProject(name = 'Untitled project', p: Partial<Project> = {}): Project {
  const now = new Date().toISOString();
  return {
    id: uid(), formatVersion: FORMAT_VERSION, name, artist: '', genre: '', description: '', key: '', status: 'DRAFT', contributors: [],
    tempo: 120, timeSig: [4, 4], createdAt: now, modifiedAt: now, revision: 0, tracks: [], master: { volume: 0, fx: [], automation: [] },
    media: {}, markers: [], loop: { on: false, start: 0, end: 8 }, metronome: { on: false, volume: -12, subdivision: 1, countInBars: 1, accents: [2, 1, 1, 1] }, ...p,
  };
}
export const newFx = (type: string, params: Record<string, number> = {}, enabled = true): FxInstance => ({ id: uid(), type, enabled, params: { ...fxDefaults(type), ...params } });

const TYPE_NAMES: Record<TrackType, string> = { audio: 'Audio', vocal: 'Vocal', guitar: 'Guitar', instrument: 'Instrument', drum: 'Drums', bus: 'Bus' };
export function newTrack(type: TrackType, p: Project | null, over: Partial<Track> = {}): Track {
  const n = p ? p.tracks.filter((t) => t.type === type).length + 1 : 1;
  return {
    id: uid(), type, name: `${TYPE_NAMES[type]} ${n}`, color: TRACK_COLORS[(p?.tracks.length ?? 0) % TRACK_COLORS.length], volume: 0, pan: 0, mute: false, solo: false,
    armed: false, monitor: false, output: 'master', sends: [], fx: [], automation: [], clips: [], takes: [],
    ...(type === 'instrument' ? { instrument: { type: 'synth' as const, params: { ...INSTRUMENTS.synth.defaults } } } : {}),
    ...(type === 'drum' ? { instrument: { type: 'drums' as const, params: { ...INSTRUMENTS.drums.defaults } } } : {}),
    ...over,
  };
}
export const isMidiTrack = (t: Track) => t.type === 'instrument' || t.type === 'drum';
export const beatSec = (p: Pick<Project, 'tempo'>) => 60 / p.tempo; // tempo counts quarter notes
export const barSec = (p: Pick<Project, 'tempo' | 'timeSig'>) => beatSec(p) * p.timeSig[0] * (4 / p.timeSig[1]);
export const clipEnd = (c: Clip) => c.start + c.duration;
export const projectEnd = (p: Project) => Math.max(0, ...p.tracks.flatMap((t) => t.clips.map(clipEnd)));

export function newAudioClip(m: MediaRef, start: number, over: Partial<AudioClip> = {}): AudioClip {
  return { id: uid(), kind: 'audio', name: m.name, mediaId: m.id, start, offset: 0, duration: m.duration, gain: 0, fadeIn: 0, fadeOut: 0, ...over };
}
export function newMidiClip(start: number, duration: number, over: Partial<MidiClip> = {}): MidiClip {
  return { id: uid(), kind: 'midi', name: 'MIDI', start, duration, gain: 0, notes: [], ...over };
}

/* ---------- Immutable edits ---------- */
export const mapTrack = (p: Project, id: string, f: (t: Track) => Track): Project => ({ ...p, tracks: p.tracks.map((t) => (t.id === id ? f(t) : t)) });
export const mapClip = (p: Project, id: string, f: (c: Clip, t: Track) => Clip): Project => ({
  ...p, tracks: p.tracks.map((t) => (t.clips.some((c) => c.id === id) ? { ...t, clips: t.clips.map((c) => (c.id === id ? f(c, t) : c)) } : t)),
});
export function findClip(p: Project, id: string): { track: Track; clip: Clip } | null {
  for (const track of p.tracks) { const clip = track.clips.find((c) => c.id === id); if (clip) return { track, clip }; }
  return null;
}
export function addTrack(p: Project, t: Track, index = p.tracks.length): Project {
  const tracks = [...p.tracks]; tracks.splice(index, 0, t); return { ...p, tracks };
}
/** Removing a bus re-routes everything that fed it to the master. */
export function removeTrack(p: Project, id: string): Project {
  return {
    ...p, tracks: p.tracks.filter((t) => t.id !== id).map((t) =>
      t.output === id || t.sends.some((s) => s.busId === id) || t.automation.some((a) => a.target === `send:${id}`)
        ? { ...t, output: t.output === id ? 'master' : t.output, sends: t.sends.filter((s) => s.busId !== id), automation: t.automation.filter((a) => a.target !== `send:${id}`) } : t),
  };
}
/** True if routing `from` into `to` would close a feedback loop. */
export function wouldCycle(p: Project, from: string, to: string): boolean {
  if (from === to) return true;
  const seen = new Set<string>();
  const stack = [to];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === from) return true;
    if (id === 'master' || seen.has(id)) continue;
    seen.add(id);
    const t = p.tracks.find((x) => x.id === id);
    if (t) stack.push(t.output, ...t.sends.map((s) => s.busId));
  }
  return false;
}

export function splitClip(p: Project, id: string, at: number): Project {
  const f = findClip(p, id);
  if (!f || at <= f.clip.start + 0.001 || at >= clipEnd(f.clip) - 0.001) return p;
  const c = f.clip, d = at - c.start;
  let a: Clip, b: Clip;
  if (c.kind === 'audio') {
    a = { ...c, duration: d, fadeOut: 0, fadeIn: Math.min(c.fadeIn, d) };
    // Inside a looped clip the right half is unrolled so that playback is unchanged.
    b = { ...c, id: uid(), start: at, duration: c.duration - d, offset: c.offset + d, fadeIn: 0, fadeOut: Math.min(c.fadeOut, c.duration - d) };
    if (c.loopLength) {
      const inLoop = d % c.loopLength;
      if (inLoop > 1e-6) { const q = unrollLoop(p, id); return splitClip(q, findSegment(q, f.track.id, at) ?? '', at); }
      b.offset = c.offset;
    }
  } else {
    const bs = beatSec(p), db = d / bs;
    const notes = expandMidi(c, bs);
    a = { ...c, duration: d, loopBeats: undefined, pattern: undefined, notes: notes.filter((n) => n.start < db).map((n) => ({ ...n, dur: Math.min(n.dur, db - n.start) })) };
    b = { ...c, id: uid(), start: at, duration: c.duration - d, loopBeats: undefined, pattern: undefined, notes: notes.filter((n) => n.start >= db).map((n) => ({ ...n, id: uid(), start: n.start - db })) };
  }
  return mapTrack(p, f.track.id, (t) => ({ ...t, clips: t.clips.flatMap((x) => (x.id === id ? [a, b] : [x])) }));
}
const findSegment = (p: Project, trackId: string, at: number) => p.tracks.find((t) => t.id === trackId)?.clips.find((c) => c.start < at - 1e-6 && clipEnd(c) > at + 1e-6)?.id;
/** Replace a looped audio clip by its individual repetitions. */
export function unrollLoop(p: Project, id: string): Project {
  const f = findClip(p, id);
  if (!f || f.clip.kind !== 'audio' || !f.clip.loopLength) return p;
  const c = f.clip, L = f.clip.loopLength, out: AudioClip[] = [];
  for (let t = 0; t < c.duration - 1e-6; t += L) {
    const d = Math.min(L, c.duration - t), last = t + L >= c.duration - 1e-6;
    out.push({ ...c, id: out.length ? uid() : c.id, start: c.start + t, duration: d, loopLength: undefined, fadeIn: t ? 0 : c.fadeIn, fadeOut: last ? c.fadeOut : 0 });
  }
  return mapTrack(p, f.track.id, (t) => ({ ...t, clips: t.clips.flatMap((x) => (x.id === id ? out : [x])) }));
}

export function moveClips(p: Project, ids: string[], dt: number, toTrack?: string): Project {
  const all = ids.map((id) => findClip(p, id)).filter((x) => x !== null);
  if (!all.length) return p;
  dt = Math.max(dt, -Math.min(...all.map((x) => x.clip.start)));
  const target = toTrack ? p.tracks.find((t) => t.id === toTrack) : undefined;
  const cross = target && all.length === 1 && target.id !== all[0].track.id && target.type !== 'bus' && isMidiTrack(target) === (all[0].clip.kind === 'midi');
  if (cross) {
    const c = { ...all[0].clip, start: all[0].clip.start + dt };
    return { ...p, tracks: p.tracks.map((t) => (t.id === all[0].track.id ? { ...t, clips: t.clips.filter((x) => x.id !== c.id) } : t.id === target.id ? { ...t, clips: [...t.clips, c] } : t)) };
  }
  const set = new Set(ids);
  return { ...p, tracks: p.tracks.map((t) => (t.clips.some((c) => set.has(c.id)) ? { ...t, clips: t.clips.map((c) => (set.has(c.id) ? { ...c, start: c.start + dt } : c)) } : t)) };
}
/** Trim an edge to an absolute time. Audio can only be extended while source material (or a loop) exists. */
export function trimClip(p: Project, id: string, edge: 'start' | 'end', to: number): Project {
  return mapClip(p, id, (c) => {
    const MIN = 0.01;
    if (c.kind === 'audio') {
      const len = p.media[c.mediaId]?.duration ?? c.offset + c.duration;
      if (edge === 'end') {
        const max = c.loopLength ? Infinity : len - c.offset;
        const duration = clamp(to - c.start, MIN, max);
        return { ...c, duration, fadeOut: Math.min(c.fadeOut, duration), fadeIn: Math.min(c.fadeIn, duration) };
      }
      const min = c.loopLength ? c.start : Math.max(0, c.start - c.offset);
      const s = clamp(to, min, clipEnd(c) - MIN), d = s - c.start;
      return { ...c, start: s, duration: c.duration - d, offset: c.loopLength ? c.offset : c.offset + d, fadeIn: Math.min(c.fadeIn, c.duration - d) };
    }
    if (edge === 'end') return { ...c, duration: Math.max(MIN, to - c.start) };
    const s = clamp(to, 0, clipEnd(c) - MIN), db = (s - c.start) / beatSec(p);
    return { ...c, start: s, duration: clipEnd(c) - s, notes: c.pattern ? c.notes : c.notes.map((n) => ({ ...n, start: n.start - db })).filter((n) => n.start > -1e-6) };
  });
}
export function deleteClips(p: Project, ids: string[]): Project {
  const s = new Set(ids);
  return { ...p, tracks: p.tracks.map((t) => (t.clips.some((c) => s.has(c.id)) ? { ...t, clips: t.clips.filter((c) => !s.has(c.id)) } : t)) };
}
export function duplicateClips(p: Project, ids: string[]): { project: Project; ids: string[] } {
  const all = ids.map((id) => findClip(p, id)).filter((x) => x !== null);
  if (!all.length) return { project: p, ids: [] };
  const a = Math.min(...all.map((x) => x.clip.start)), b = Math.max(...all.map((x) => clipEnd(x.clip)));
  const made: string[] = [], groups = new Map<string, string>();
  let q = p;
  for (const { track, clip } of all) {
    const id = uid();
    made.push(id);
    let g = clip.groupId;
    if (g) { if (!groups.has(g)) groups.set(g, uid()); g = groups.get(g); }
    q = mapTrack(q, track.id, (t) => ({ ...t, clips: [...t.clips, { ...clip, id, groupId: g, start: clip.start + (b - a) }] }));
  }
  return { project: q, ids: made };
}
export const withGroup = (p: Project, ids: string[]) => {
  const g = new Set(ids.map((id) => findClip(p, id)?.clip.groupId).filter(Boolean));
  return g.size ? [...new Set([...ids, ...p.tracks.flatMap((t) => t.clips.filter((c) => c.groupId && g.has(c.groupId)).map((c) => c.id))])] : ids;
};

/** Remove [from, to) from a track, trimming or splitting clips non-destructively. */
export function clearRange(p: Project, trackId: string, from: number, to: number): Project {
  let q = p;
  for (const at of [from, to]) {
    const hit = q.tracks.find((t) => t.id === trackId)?.clips.filter((c) => c.start < at - 1e-4 && clipEnd(c) > at + 1e-4) ?? [];
    for (const c of hit) q = splitClip(q, c.id, at);
  }
  return mapTrack(q, trackId, (t) => ({ ...t, clips: t.clips.filter((c) => clipEnd(c) <= from + 2e-3 || c.start >= to - 2e-3) }));
}
/** Comping: put one take's audio into a region of the main lane with short crossfade-safe edges. */
export function compRange(p: Project, trackId: string, take: Take, from: number, to: number): Project {
  const a = Math.max(from, take.start), b = Math.min(to, take.start + take.duration);
  if (b - a < 0.01) return p;
  const media = p.media[take.mediaId];
  if (!media) return p;
  const q = clearRange(p, trackId, a, b);
  const clip = newAudioClip(media, a, { name: take.name, offset: a - take.start, duration: b - a, fadeIn: 0.005, fadeOut: 0.005 });
  return mapTrack(q, trackId, (t) => ({ ...t, clips: [...t.clips, clip] }));
}

/** Audio stays at its absolute position; MIDI clips, MIDI-track automation, markers and the loop follow the bars. */
export function setTempo(p: Project, tempo: number): Project {
  tempo = clamp(tempo, 20, 400);
  const k = p.tempo / tempo;
  if (k === 1) return p;
  const lane = (l: AutoLane) => ({ ...l, points: l.points.map((q) => ({ ...q, t: q.t * k })) });
  return {
    ...p, tempo, loop: { ...p.loop, start: p.loop.start * k, end: p.loop.end * k },
    markers: p.markers.map((m) => ({ ...m, t: m.t * k, length: m.length && m.length * k })),
    tracks: p.tracks.map((t) => (isMidiTrack(t) ? { ...t, automation: t.automation.map(lane), clips: t.clips.map((c) => ({ ...c, start: c.start * k, duration: c.duration * k })) } : t)),
  };
}

/* ---------- MIDI content ---------- */
export function patternNotes(pt: DrumPattern): MidiNote[] {
  const out: MidiNote[] = [], step = 1 / pt.stepsPerBeat;
  for (const [pitch, row] of Object.entries(pt.rows))
    row.forEach((v, i) => {
      if (v > 0 && i < pt.steps) out.push({ id: `${pitch}-${i}`, pitch: +pitch, start: i * step + (i % 2 ? step * (pt.swing / 100) * 0.66 : 0), dur: step * 0.9, vel: v });
    });
  return out.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}
/** Notes in beats from clip start, with loops unrolled and clipped to the clip length. */
export function expandMidi(c: MidiClip, beat: number): MidiNote[] {
  const src = c.pattern ? patternNotes(c.pattern) : c.notes;
  const total = c.duration / beat;
  const L = c.pattern ? c.pattern.steps / c.pattern.stepsPerBeat : c.loopBeats;
  const out: MidiNote[] = [];
  const reps = L && L > 0 ? Math.ceil(total / L - 1e-9) : 1;
  for (let r = 0; r < reps; r++)
    for (const n of src) {
      if (L && n.start >= L - 1e-9) continue;
      const start = n.start + r * (L ?? 0);
      if (start < -1e-9 || start >= total - 1e-9) continue;
      out.push(r ? { ...n, id: `${n.id}~${r}`, start } : { ...n, start });
    }
  return out.map((n) => (n.start + n.dur > total ? { ...n, dur: total - n.start } : n)).sort((a, b) => a.start - b.start);
}
export function quantize(notes: MidiNote[], grid: number, strength = 1, ids?: Set<string>): MidiNote[] {
  return notes.map((n) => (ids && !ids.has(n.id) ? n : { ...n, start: Math.max(0, n.start + (Math.round(n.start / grid) * grid - n.start) * strength) }));
}

/* ---------- Automation ---------- */
export function laneValue(l: AutoLane, t: number): number {
  const p = l.points;
  if (!p.length) return 0;
  if (t <= p[0].t) return p[0].v;
  let lo = 0, hi = p.length - 1;
  if (t >= p[hi].t) return p[hi].v;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p[m].t <= t) lo = m; else hi = m; }
  const a = p[lo], b = p[hi];
  let u = b.t > a.t ? (t - a.t) / (b.t - a.t) : 1;
  if (a.c) u = a.c > 0 ? Math.pow(u, 1 + a.c * 4) : 1 - Math.pow(1 - u, 1 - a.c * 4);
  return a.v + (b.v - a.v) * u;
}

/* ---------- Validation: projects can arrive from files or other users ---------- */
const num = (v: unknown, d: number, lo = -Infinity, hi = Infinity) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : d);
const text = (v: unknown, d = '', n = 5000) => (typeof v === 'string' ? v.slice(0, n) : d);
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const VALID_STATUS = ['DRAFT', 'IN_PROGRESS', 'IN_REVIEW', 'READY_TO_EXPORT', 'COMPLETED', 'ARCHIVED'];

function cleanFx(v: unknown): FxInstance[] {
  return arr(v).filter((f) => f && FX_BY_TYPE[f.type]).map((f) => {
    const d = FX_BY_TYPE[f.type];
    return { id: text(f.id) || uid(), type: d.type, enabled: f.enabled !== false, params: Object.fromEntries(d.params.map((q) => [q.id, num(f.params?.[q.id], q.def, q.min, q.max)])), ...(f.data && typeof f.data === 'object' ? { data: f.data } : {}) };
  });
}
const cleanAuto = (v: unknown): AutoLane[] => arr(v).filter((l) => l && typeof l.target === 'string').map((l) => ({
  id: text(l.id) || uid(), target: l.target, enabled: l.enabled !== false,
  points: arr(l.points).map((q) => ({ t: num(q?.t, 0, 0), v: num(q?.v, 0), ...(q?.c ? { c: num(q.c, 0, -1, 1) } : {}) })).sort((a, b) => a.t - b.t),
}));

export function parseProject(raw: any): Project {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.tracks)) throw new Error('This is not a Wanger Studio project');
  if (num(raw.formatVersion, 1) > FORMAT_VERSION) throw new Error('This project was made with a newer version of Wanger Studio');
  const base = newProject(text(raw.name, 'Untitled project', 200));
  const ts = arr(raw.timeSig);
  const p: Project = {
    ...base, ...raw, formatVersion: FORMAT_VERSION, id: text(raw.id) || base.id, name: base.name, artist: text(raw.artist), genre: text(raw.genre), description: text(raw.description), key: text(raw.key),
    status: VALID_STATUS.includes(raw.status) ? raw.status : 'DRAFT', contributors: arr(raw.contributors).map((c) => text(c)).filter(Boolean), tempo: num(raw.tempo, 120, 20, 400),
    timeSig: [Math.round(num(ts[0], 4, 1, 32)), [1, 2, 4, 8, 16].includes(ts[1]) ? ts[1] : 4], revision: num(raw.revision, 0, 0),
    master: { volume: num(raw.master?.volume, 0, -100, 12), fx: cleanFx(raw.master?.fx), automation: cleanAuto(raw.master?.automation) },
    media: raw.media && typeof raw.media === 'object' ? raw.media : {}, markers: arr(raw.markers).filter((m) => m && Number.isFinite(m.t)),
    loop: { on: !!raw.loop?.on, start: num(raw.loop?.start, 0, 0), end: num(raw.loop?.end, 8, 0) }, metronome: { ...base.metronome, ...raw.metronome },
    tracks: arr(raw.tracks).filter((t) => t && typeof t.id === 'string').map((t): Track => ({
      ...newTrack('audio', null), ...t, name: text(t.name, 'Track', 200), type: t.type in TYPE_NAMES ? t.type : 'audio', volume: num(t.volume, 0, -100, 12), pan: num(t.pan, 0, -1, 1),
      mute: !!t.mute, solo: !!t.solo, armed: false, monitor: false, fx: cleanFx(t.fx), automation: cleanAuto(t.automation), output: text(t.output, 'master'),
      sends: arr(t.sends).filter((s) => s?.busId).map((s) => ({ busId: s.busId, level: num(s.level, -100, -100, 12), pre: !!s.pre })), takes: arr(t.takes),
      clips: arr(t.clips).filter((c) => c && (c.kind === 'audio' ? typeof c.mediaId === 'string' : c.kind === 'midi')).map((c) => ({
        ...c, id: text(c.id) || uid(), name: text(c.name, 'Clip', 200), start: num(c.start, 0, 0), duration: num(c.duration, 1, 0.001), gain: num(c.gain, 0, -100, 36),
        ...(c.kind === 'audio' ? { offset: num(c.offset, 0, 0), fadeIn: num(c.fadeIn, 0, 0), fadeOut: num(c.fadeOut, 0, 0) } : { notes: arr(c.notes).filter((n) => n && Number.isFinite(n.pitch) && Number.isFinite(n.start) && Number.isFinite(n.dur)) }),
      })),
    })),
  };
  // Drop routes that point nowhere or would feed back.
  const ids = new Set(p.tracks.filter((t) => t.type === 'bus').map((t) => t.id));
  let q: Project = { ...p, tracks: p.tracks.map((t) => ({ ...t, output: 'master', sends: [] })) };
  for (const t of p.tracks) {
    if (ids.has(t.output) && !wouldCycle(q, t.id, t.output)) q = mapTrack(q, t.id, (x) => ({ ...x, output: t.output }));
    for (const s of t.sends) if (ids.has(s.busId) && !wouldCycle(q, t.id, s.busId)) q = mapTrack(q, t.id, (x) => ({ ...x, sends: [...x.sends, s] }));
  }
  return q;
}

/** Media ids still needed by the project, including originals behind processed clips and takes. */
export function usedMedia(p: Project): Set<string> {
  const s = new Set<string>();
  const fx = (l: FxInstance[]) => l.forEach((f) => f.data?.irMediaId && s.add(f.data.irMediaId));
  for (const t of p.tracks) {
    for (const c of t.clips) if (c.kind === 'audio') { s.add(c.mediaId); if (c.derived) { s.add(c.derived.originalMediaId); if (c.derived.pitch) s.add(c.derived.pitch.source); } }
    for (const k of t.takes) s.add(k.mediaId);
    if (t.instrument?.mediaId) s.add(t.instrument.mediaId);
    Object.values(t.instrument?.pads ?? {}).forEach((m) => s.add(m));
    fx(t.fx);
  }
  fx(p.master.fx);
  if (p.reference) s.add(p.reference.mediaId);
  return s;
}
/** Media the engine must hold to play the project right now. */
export function playbackMedia(p: Project): Set<string> {
  const s = usedMedia({ ...p, tracks: p.tracks.map((t) => ({ ...t, takes: [], clips: [] })) });
  for (const t of p.tracks) for (const c of t.clips) if (c.kind === 'audio') s.add(clipMedia(c));
  return s;
}
export const clipMedia = (c: AudioClip) => (c.bypassProcessing && c.derived ? c.derived.originalMediaId : c.mediaId);

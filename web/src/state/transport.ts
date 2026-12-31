import { engine } from '../engine/client.ts';
import { barSec, isMidiTrack, mapTrack, newAudioClip, newMidiClip, newTrack, addTrack, uid, clearRange } from '../model/project.ts';
import type { MidiNote, Take } from '../model/types.ts';
import { db, type RecPart, type RecSession } from '../storage/db.ts';
import { storePcm } from '../storage/media.ts';
import { encodeWav, type Pcm } from '../dsp/wav.ts';
import { useSettings } from './settings.ts';
import { edit, report, S, toast } from './studio.ts';

export async function togglePlay() {
  if (S().recording) return stop();
  if (S().playing) { engine.stop(); S().set({ playing: false }); return; }
  if (!S().project) return;
  try { S().set({ playing: true, cursor: engine.position }); await engine.play({ from: engine.position }); } catch (e) { S().set({ playing: false }); report(e); }
}
export function stop() {
  const was = S().playing || S().recording;
  engine.stop();
  S().set({ playing: false });
  // If a suspended context never confirms the stop, commit what has arrived.
  if (active) { const a = active; setTimeout(() => { if (active === a) { active = null; void finish(a); } }, 1500); }
  if (midi) { finishMidi(); engine.seek(S().cursor); }
  // Audio recording finishes when the worklet has delivered its last chunk ("recEnd").
  else if (!S().recording) engine.seek(was ? S().cursor : 0);
}
export function seek(t: number) { if (S().recording) return; engine.seek(t); S().set({ cursor: t }); }

/* ---------- Recording ---------- */
interface Active { session: RecSession; parts: RecPart[]; seq: number; from: number; unsafe: boolean; write: Promise<unknown>; done: () => void }
let active: Active | null = null;
let midi: { track: string; from: number; notes: MidiNote[]; open: Map<number, { at: number; vel: number }>; tempo: number } | null = null;

export async function record() {
  const s = S(), p = s.project;
  if (!p) return;
  if (s.recording) return stop();
  const track = p.tracks.find((t) => t.armed) ?? p.tracks.find((t) => t.id === s.track);
  if (!track || track.type === 'bus') return toast('Select or arm a track to record on', 'error');
  const from = engine.position, cfg = useSettings.getState();
  try {
    if (isMidiTrack(track)) { await engine.ensure(); midi = { track: track.id, from, notes: [], open: new Map(), tempo: p.tempo }; }
    else {
      if (!engine.inputStream) await engine.openInput(cfg.input);
      const session: RecSession = { id: uid(), projectId: p.id, trackId: track.id, startedAt: new Date().toISOString(), sampleRate: engine.sampleRate, stereo: cfg.input.stereo, latency: engine.roundTripLatency() + cfg.recordOffsetMs / 1000 };
      active = { session, parts: [], seq: 0, from, unsafe: false, write: Promise.resolve(), done: () => {} };
      active.write = db.putRecSession(session).catch(() => unsafe());
    }
    S().set({ recording: true, playing: true, cursor: from, track: track.id });
    await engine.play({ from, countIn: p.metronome.countInBars, record: !midi });
  } catch (e) {
    active = null; midi = null; engine.stop();
    S().set({ recording: false, playing: false });
    const n = e instanceof DOMException ? e.name : '';
    toast(n === 'NotAllowedError' ? 'Microphone permission was denied. Allow it in the browser’s site settings and try again.' : n === 'NotFoundError' || n === 'OverconstrainedError' ? 'No matching microphone was found. Check the input device in recording settings.' : n === 'NotReadableError' ? 'The microphone is in use by another application.' : e instanceof Error ? e.message : String(e), 'error');
  }
}
function unsafe() { if (active && !active.unsafe) { active.unsafe = true; toast('Crash protection is off: browser storage is full. Recording continues in memory.', 'error', { sticky: true }); } }

engine.on((e) => {
  if (e.type === 'rec' && active) {
    const a = active, part: RecPart = { session: a.session.id, seq: a.seq++, take: e.take, pos: e.pos, L: e.L, R: a.session.stereo ? e.R : null };
    a.parts.push(part);
    // Every ~85 ms chunk is written to IndexedDB so a crash or closed tab loses almost nothing.
    if (!a.unsafe) a.write = a.write.then(() => db.putRecPart(part)).catch(() => unsafe());
  } else if (e.type === 'recEnd' && active) { const a = active; active = null; void finish(a); }
  else if (e.type === 'inputLost') { if (S().recording) { toast('The microphone was disconnected. Everything recorded so far is kept.', 'error', { sticky: true }); stop(); } }
  else if (e.type === 'state' && e.state !== 'running' && S().recording) { toast('The browser interrupted audio. Everything recorded so far is kept.', 'error', { sticky: true }); stop(); }
  else if (e.type === 'note' && midi && e.track === midi.track) {
    if (e.on) midi.open.set(e.pitch, { at: e.pos, vel: e.vel });
    else closeNote(e.pitch, e.pos);
  }
});
function closeNote(pitch: number, at: number) {
  const o = midi?.open.get(pitch);
  if (!midi || !o) return;
  midi.open.delete(pitch);
  const k = midi.tempo / 60;
  if (at > o.at) midi.notes.push({ id: uid(), pitch, start: (o.at - midi.from) * k, dur: Math.max(0.05, (at - o.at) * k), vel: o.vel });
}
function finishMidi() {
  if (!midi) return;
  for (const p of [...midi.open.keys()]) closeNote(p, engine.position);
  const m = midi; midi = null;
  S().set({ recording: false });
  const notes = m.notes.filter((n) => n.start >= 0);
  if (!notes.length) return toast('No notes were played');
  edit((p) => {
    const bar = barSec(p), end = m.from + (Math.max(...notes.map((n) => n.start + n.dur)) * 60) / p.tempo;
    return mapTrack(p, m.track, (t) => ({ ...t, clips: [...t.clips, newMidiClip(m.from, Math.max(bar, Math.ceil((end - m.from) / bar) * bar), { name: 'MIDI take', notes })] }));
  });
}

/** Join chunks into one PCM buffer per take, shifted by the measured round-trip latency. */
export function assembleTakes(parts: RecPart[], s: Pick<RecSession, 'sampleRate' | 'latency' | 'stereo'>): { take: number; start: number; pcm: Pcm }[] {
  const by = new Map<number, RecPart[]>();
  for (const p of [...parts].sort((a, b) => a.seq - b.seq)) by.set(p.take, [...(by.get(p.take) ?? []), p]);
  return [...by].map(([take, ps]) => {
    const pos = ps[0].pos, n = Math.max(...ps.map((p) => p.pos - pos + p.L.length));
    const mk = (f: (p: RecPart) => Float32Array) => { const o = new Float32Array(n); for (const p of ps) o.set(f(p), p.pos - pos); return o; };
    let ch = [mk((p) => p.L)];
    if (s.stereo) ch.push(mk((p) => p.R ?? p.L));
    let start = pos / s.sampleRate - s.latency;
    if (start < 0) { const cut = Math.min(n - 1, Math.round(-start * s.sampleRate)); ch = ch.map((c) => c.slice(cut)); start = 0; }
    return { take, start, pcm: { sampleRate: s.sampleRate, channels: ch } };
  }).filter((t) => t.pcm.channels[0].length > s.sampleRate * 0.05);
}

async function finish(a: Active) {
  S().set({ recording: false, playing: false });
  engine.seek(a.from);
  await commitTakes(a.parts, a.session, a.write, a.unsafe);
}
async function commitTakes(parts: RecPart[], session: RecSession, write: Promise<unknown>, noStore: boolean) {
  const takes = assembleTakes(parts, session);
  if (!takes.length) { await write; if (!noStore) await db.clearRec(session.id); return toast('Nothing was recorded'); }
  const cur = S().project?.tracks.find((t) => t.id === session.trackId);
  const made: { take: Take; ref: Awaited<ReturnType<typeof storePcm>> }[] = [];
  let n = cur?.takes.length ?? 0;
  try {
    for (const t of takes) {
      const name = `Take ${++n}`, ref = await storePcm(t.pcm, `${cur?.name ?? 'Recording'} – ${name}`, 'recording');
      made.push({ ref, take: { id: uid(), name, mediaId: ref.id, start: t.start, duration: ref.duration, createdAt: session.startedAt } });
    }
  } catch {
    // Storage is full: hand the audio to the user as files rather than losing it.
    takes.forEach((t, i) => download(new Blob([encodeWav(t.pcm, 32).buffer], { type: 'audio/wav' }), `recording-${session.id}-${i + 1}.wav`));
    return toast('Browser storage is full, so the recording was downloaded as a WAV file instead.', 'error', { sticky: true });
  }
  if (S().project?.id !== session.projectId) return; // stays in the recovery list
  edit((p) => {
    let q = p.tracks.some((t) => t.id === session.trackId) ? p : addTrack(p, newTrack('audio', p, { id: session.trackId, name: 'Recovered recording' }));
    q = { ...q, media: { ...q.media, ...Object.fromEntries(made.map((m) => [m.ref.id, m.ref])) } };
    const last = made[made.length - 1];
    q = clearRange(q, session.trackId, last.take.start, last.take.start + last.take.duration);
    return mapTrack(q, session.trackId, (t) => ({ ...t, takes: [...t.takes, ...made.map((m) => m.take)], clips: [...t.clips, newAudioClip(last.ref, last.take.start, { name: last.take.name })] }));
  });
  const { saveNow } = await import('./studio.ts');
  await saveNow();
  await write;
  if (S().save === 'saved' || S().save === 'unsaved') await db.clearRec(session.id); // only after the project referencing it is on disk
  const pk = Math.max(...takes.map((t) => t.pcm.channels.reduce((m, c) => c.reduce((x, v) => Math.max(x, Math.abs(v)), m), 0)));
  if (pk >= 0.999) toast('The input clipped. Lower the microphone or interface gain and record again.', 'error');
  else if (pk < 0.003) toast('The recording is almost silent. Check the selected input and its gain.', 'error');
}

export async function recoverable(): Promise<(RecSession & { seconds: number })[]> {
  const out = [];
  for (const s of await db.recSessions()) {
    if (active?.session.id === s.id) continue;
    const parts = await db.recParts(s.id), n = parts.reduce((a, p) => a + p.L.length, 0);
    if (!n) await db.clearRec(s.id); else out.push({ ...s, seconds: n / s.sampleRate });
  }
  return out;
}
export async function recover(s: RecSession) { await commitTakes(await db.recParts(s.id), s, Promise.resolve(), false); }
export function download(b: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(b); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

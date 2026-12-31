import { engine } from '../engine/client.ts';
import { DRUM_PADS } from '../engine/instruments.ts';
import * as M from '../model/project.ts';
import { parseMidi, writeMidi } from '../model/midi.ts';
import type { MediaRef, Project, Track } from '../model/types.ts';
import { importFile } from '../storage/media.ts';
import { t } from '../i18n/index.ts';
import { edit, report, S, toast } from './studio.ts';
import { download, seek } from './transport.ts';

export const snapTime = (v: number, off = false) => { const s = S(), p = s.project!; if (off || !s.snap) return Math.max(0, v); const g = s.snap * M.beatSec(p); return Math.max(0, Math.round(v / g) * g); };
export const canRender = (p: Project) => p.tracks.some((x) => x.clips.length);

export async function importFiles(files: Iterable<File>, at = engine.position, trackId?: string, over: Partial<Track> = {}, source: MediaRef['source'] = 'import') {
  for (const f of files) {
    try {
      if (/\.midi?$/i.test(f.name)) { importMidi(await f.arrayBuffer(), f.name, at); continue; }
      const m = await importFile(f, f.name, source);
      placeMedia(m, at, trackId, over);
      trackId = undefined; // further files go to their own tracks
    } catch (e) { toast(`${f.name}: ${e instanceof Error ? e.message : e}`, 'error'); }
  }
}
export function placeMedia(m: MediaRef, at: number, trackId?: string, over: Partial<Track> = {}) {
  edit((p) => {
    let q: Project = { ...p, media: { ...p.media, [m.id]: m } };
    const hit = trackId && q.tracks.find((x) => x.id === trackId);
    let id = hit && hit.type !== 'bus' && !M.isMidiTrack(hit) ? hit.id : '';
    if (!id) { const n = M.newTrack('audio', q, { name: m.name.slice(0, 40), ...over }); q = M.addTrack(q, n); id = n.id; }
    return M.mapTrack(q, id, (x) => ({ ...x, clips: [...x.clips, M.newAudioClip(m, at)] }));
  });
}
export function importMidi(buf: ArrayBuffer, name: string, at = 0) {
  const f = parseMidi(buf);
  if (!f.tracks.length) return toast(t('The MIDI file contains no notes'), 'error');
  edit((p) => {
    // An empty project adopts the file's tempo; an existing one keeps its own.
    let q = p.tracks.some((x) => x.clips.length) ? p : { ...M.setTempo(p, f.tempo), timeSig: f.timeSig };
    for (const x of f.tracks) {
      const end = Math.max(...x.notes.map((n) => n.start + n.dur)), bar = q.timeSig[0] * (4 / q.timeSig[1]);
      const clip = M.newMidiClip(at, Math.ceil(end / bar) * bar * M.beatSec(q), { name: x.name, notes: x.notes });
      q = M.addTrack(q, M.newTrack(x.channel === 9 ? 'drum' : 'instrument', q, { name: x.name, clips: [clip] }));
    }
    return q;
  });
  toast(f.tempoChanges > 1 ? t('Imported {name}. Tempo changes inside the file are not supported; the first tempo was used.', { name }) : t('Imported {name}', { name }), 'ok');
}
export function exportMidi(ids?: string[]) {
  const p = S().project!, b = M.beatSec(p);
  let ch = 0;
  const tracks = p.tracks.filter((x) => M.isMidiTrack(x) && x.clips.length && (!ids || ids.includes(x.id))).map((x) => {
    const channel = x.type === 'drum' ? 9 : ch++ % 9;
    return { name: x.name, channel, notes: x.clips.flatMap((c) => (c.kind === 'midi' && !c.muted ? M.expandMidi(c, b).map((n) => ({ ...n, start: n.start + c.start / b })) : [])) };
  });
  if (!tracks.length) return toast(t('There are no MIDI clips to export'), 'error');
  download(new Blob([writeMidi(p.tempo, p.timeSig, tracks) as Uint8Array<ArrayBuffer>], { type: 'audio/midi' }), `${p.name}.mid`);
}

const sel = () => { const s = S(); return s.project ? M.withGroup(s.project, s.clips) : []; };
export function splitAtPlayhead(at = engine.position) {
  const s = S(), ids = sel();
  edit((p) => { const hit = ids.length ? ids : (p.tracks.find((x) => x.id === s.track)?.clips.map((c) => c.id) ?? []); return hit.reduce((q, id) => M.splitClip(q, id, at), p); });
}
export function duplicateSelection() { const p = S().project; if (!p || !S().clips.length) return; const r = M.duplicateClips(p, sel()); edit(() => r.project); S().set({ clips: r.ids }); }
export function deleteSelection() {
  const s = S();
  if (s.clips.length) { edit((p) => M.deleteClips(p, sel())); s.set({ clips: [], editClip: null }); }
  else if (s.range && s.track) { const [a, b] = s.range, id = s.track; edit((p) => M.clearRange(p, id, a, b)); }
}
export function toggleGroup() {
  const s = S();
  if (s.clips.length < 1) return;
  const has = s.clips.some((id) => M.findClip(s.project!, id)?.clip.groupId), g = has ? undefined : M.uid(), ids = sel();
  if (!has && s.clips.length < 2) return toast(t('Select two or more clips to group'));
  edit((p) => ids.reduce((q, id) => M.mapClip(q, id, (c) => ({ ...c, groupId: g })), p));
}
export function addMarker(at = engine.position) { edit((p) => ({ ...p, markers: [...p.markers, { id: M.uid(), t: at, name: t('Marker {n}', { n: p.markers.length + 1 }) }].sort((a, b) => a.t - b.t) })); }
export function removeTrackSafe(id: string) {
  const x = S().project?.tracks.find((q) => q.id === id);
  if (!x) return;
  edit((p) => M.removeTrack(p, id));
  S().set({ track: null, clips: [] });
  toast(t('Deleted track “{name}”', { name: x.name }), 'info');
}
export function newClipAt(trackId: string, at = engine.position) {
  const p = S().project!, x = p.tracks.find((q) => q.id === trackId)!, bar = M.barSec(p), start = Math.floor(at / bar + 1e-6) * bar;
  const steps = p.timeSig[0] * (16 / p.timeSig[1]);
  const c = x.type === 'drum' ? M.newMidiClip(start, bar * 2, { name: 'Pattern', pattern: { steps, stepsPerBeat: 4, swing: 0, rows: Object.fromEntries(DRUM_PADS.slice(0, 6).map((d) => [d.pitch, Array(steps).fill(0)])) } }) : M.newMidiClip(start, bar * 2, { name: 'MIDI' });
  edit((q) => M.mapTrack(q, trackId, (y) => ({ ...y, clips: [...y.clips, c] })));
  S().set({ clips: [c.id], editClip: c.id, bottom: 'clip', track: trackId });
  return c.id;
}
export function zoomBy(f: number) { S().set({ zoom: Math.max(4, Math.min(4000, S().zoom * f)) }); }
export function loopSelection() {
  const s = S(), p = s.project!;
  const cl = s.clips.map((id) => M.findClip(p, id)?.clip).filter((c) => !!c);
  const r = s.range ?? (cl.length ? [Math.min(...cl.map((c) => c.start)), Math.max(...cl.map(M.clipEnd))] : null);
  edit((q) => ({ ...q, loop: r && !q.loop.on ? { on: true, start: r[0], end: r[1] } : { ...q.loop, on: !q.loop.on && q.loop.end > q.loop.start } }));
}
export { seek, report };

import { describe, expect, it } from 'vitest';
import * as M from '../src/model/project.ts';
import { parseMidi, writeMidi } from '../src/model/midi.ts';
import type { AudioClip, MediaRef, MidiClip, Project } from '../src/model/types.ts';

const media: MediaRef = { id: 'm', name: 'take', duration: 10, sampleRate: 48000, channels: 1, source: 'import' };
const base = (clip: Partial<AudioClip> = {}) => {
  const p = M.newProject('T'); p.media.m = media;
  p.tracks = [M.newTrack('audio', p, { id: 'a', clips: [M.newAudioClip(media, 2, { id: 'c', ...clip })] }), M.newTrack('audio', p, { id: 'b' })];
  return p;
};
const c0 = (p: Project) => p.tracks[0].clips[0] as AudioClip;

describe('clip editing', () => {
  it('never mutates the previous state (undo safety)', () => {
    const p = base(), snap = JSON.stringify(p);
    M.splitClip(p, 'c', 5); M.trimClip(p, 'c', 'end', 4); M.moveClips(p, ['c'], 3, 'b'); M.setTempo(p, 90); M.removeTrack(p, 'a'); M.duplicateClips(p, ['c']); M.clearRange(p, 'a', 3, 4);
    expect(JSON.stringify(p)).toBe(snap);
  });
  it('trims within available source and restores hidden audio', () => {
    let p = M.trimClip(base(), 'c', 'start', 5); expect([c0(p).start, c0(p).offset, c0(p).duration]).toEqual([5, 3, 7]);
    p = M.trimClip(p, 'c', 'start', -10); expect([c0(p).start, c0(p).offset, c0(p).duration]).toEqual([2, 0, 10]);
    expect(c0(M.trimClip(p, 'c', 'end', 99)).duration).toBe(10);
  });
  it('moves between compatible tracks and never before zero', () => {
    const p = M.moveClips(base(), ['c'], -9, 'b'); expect(p.tracks[0].clips).toHaveLength(0); expect(p.tracks[1].clips[0].start).toBe(0);
    const q = base(); q.tracks.push(M.newTrack('drum', q, { id: 'd' })); expect(M.moveClips(q, ['c'], 1, 'd').tracks[0].clips[0].start).toBe(3);
  });
  it('splits a looped clip mid-repetition', () => {
    const p = M.splitClip(base({ loopLength: 3, duration: 9 }), 'c', 6.5), cl = [...p.tracks[0].clips].sort((x, y) => x.start - y.start) as AudioClip[];
    expect(cl.map((c) => [c.start, c.offset, c.duration])).toEqual([[2, 0, 3], [5, 0, 1.5], [6.5, 1.5, 1.5], [8, 0, 3]]);
  });
  it('comps a take region over the main lane', () => {
    const p = base(); p.media.t2 = { ...media, id: 't2' };
    const q = M.compRange(p, 'a', { id: 'k', name: 'Take 2', mediaId: 't2', start: 1, duration: 10, createdAt: '' }, 4, 6), cl = [...q.tracks[0].clips].sort((x, y) => x.start - y.start) as AudioClip[];
    expect(cl.map((c) => [c.mediaId, c.start, c.duration, c.offset])).toEqual([['m', 2, 2, 0], ['t2', 4, 2, 3], ['m', 6, 6, 4]]);
  });
  it('groups move together and duplicates get a new group', () => {
    const p = base({ groupId: 'g' }); p.tracks[1].clips = [M.newAudioClip(media, 3, { id: 'd', groupId: 'g' })];
    const ids = M.withGroup(p, ['c']); expect(ids.sort()).toEqual(['c', 'd']);
    const { project } = M.duplicateClips(p, ids); expect(project.tracks[0].clips[1].start).toBe(13); expect(project.tracks[0].clips[1].groupId).not.toBe('g'); expect(project.tracks[0].clips[1].groupId).toBe(project.tracks[1].clips[1].groupId);
  });
});

describe('tempo, routing and validation', () => {
  it('tempo changes move MIDI with the bars but leave audio in place', () => {
    const p = base(); p.tracks.push(M.newTrack('drum', p, { clips: [M.newMidiClip(4, 2)] })); p.markers = [{ id: 'k', t: 8, name: 'x' }];
    const q = M.setTempo(p, 60); expect(c0(q).start).toBe(2); expect([q.tracks[2].clips[0].start, q.tracks[2].clips[0].duration, q.markers[0].t]).toEqual([8, 4, 16]);
  });
  it('detects feedback and re-routes when a bus is removed', () => {
    let p = base(); p.tracks.push(M.newTrack('bus', p, { id: 'x', output: 'y' }), M.newTrack('bus', p, { id: 'y' })); p = M.mapTrack(p, 'a', (t) => ({ ...t, output: 'x', sends: [{ busId: 'y', level: 0 }] }));
    expect(M.wouldCycle(p, 'y', 'x')).toBe(true); expect(M.wouldCycle(p, 'x', 'y')).toBe(false);
    const q = M.removeTrack(M.removeTrack(p, 'x'), 'y'); expect(q.tracks[0].output).toBe('master'); expect(q.tracks[0].sends).toEqual([]);
  });
  it('round-trips a project through JSON and sanitises hostile input', () => {
    const p = base(); p.tracks[0].fx = [M.newFx('eq', { b1G: 6 })]; const q = M.parseProject(JSON.parse(JSON.stringify(p)));
    expect(q.tracks[0].fx).toEqual(p.tracks[0].fx); expect(q.tracks[0].clips).toEqual(p.tracks[0].clips);
    const bad = M.parseProject({ name: 5, tempo: 1e9, tracks: [{ id: 'x', type: 'evil', volume: 1e9, output: 'x', fx: [{ type: 'nope' }, { type: 'gain', params: { gain: 'NaN' } }], clips: [null, { kind: 'audio' }] }, { id: 'b1', type: 'bus', output: 'b2' }, { id: 'b2', type: 'bus', output: 'b1' }] });
    expect([bad.tempo, bad.tracks[0].volume, bad.tracks[0].type, bad.tracks[0].fx.length, bad.tracks[0].fx[0].params.gain, bad.tracks[0].clips.length]).toEqual([400, 12, 'audio', 1, 0, 0]);
    expect([bad.tracks[1].output, bad.tracks[2].output]).toEqual(['b2', 'master']);
    expect(() => M.parseProject({})).toThrow(); expect(() => M.parseProject({ formatVersion: 99, tracks: [] })).toThrow(/newer/);
  });
  it('keeps originals behind processed clips in the used-media set', () => {
    const p = base({ derived: { originalMediaId: 'orig', originalOffset: 0, originalDuration: 10, steps: ['pitch'] } }); expect([...M.usedMedia(p)].sort()).toEqual(['m', 'orig']);
    expect([...M.playbackMedia(M.mapClip(p, 'c', (c) => ({ ...c, bypassProcessing: true } as AudioClip)))]).toEqual(['orig']);
  });
});

describe('MIDI', () => {
  it('expands loops and patterns, applies swing, quantises', () => {
    const c = M.newMidiClip(0, 2.25, { loopBeats: 2, notes: [{ id: 'n', pitch: 60, start: 1.5, dur: 1, vel: 1 }] });
    expect(M.expandMidi(c, 0.5).map((n) => [n.start, n.dur])).toEqual([[1.5, 1], [3.5, 1]]);
    expect(M.patternNotes({ steps: 4, stepsPerBeat: 4, swing: 100, rows: { 36: [1, 1, 0, 0] } }).map((n) => n.start)).toEqual([0, 0.25 + 0.165]);
    expect(M.quantize([{ id: 'a', pitch: 1, start: 0.3, dur: 1, vel: 1 }], 0.25, 0.5)[0].start).toBeCloseTo(0.275);
  });
  it('round-trips a Standard MIDI File', () => {
    const notes = [{ id: '', pitch: 60, start: 0, dur: 1, vel: 100 / 127 }, { id: '', pitch: 60, start: 1, dur: 0.5, vel: 1 }, { id: '', pitch: 64, start: 0.25, dur: 2, vel: 0.5 }];
    const f = parseMidi(writeMidi(93, [6, 8], [{ name: 'لید', channel: 0, notes }, { name: 'Drums', channel: 9, notes: [notes[0]] }]).buffer as ArrayBuffer);
    expect(f.tempo).toBeCloseTo(93, 2); expect(f.timeSig).toEqual([6, 8]); expect(f.tracks.map((t) => [t.name, t.channel, t.notes.length])).toEqual([['لید', 0, 3], ['Drums', 9, 1]]);
    expect(f.tracks[0].notes.map((n) => [n.pitch, n.start, n.dur])).toEqual([[60, 0, 1], [64, 0.25, 2], [60, 1, 0.5]]); expect(f.tracks[0].notes[0].vel).toBeCloseTo(100 / 127, 5);
    expect(() => parseMidi(new ArrayBuffer(20))).toThrow();
  });
  it('splitting a MIDI clip preserves all notes', () => {
    const p = M.newProject(); p.tracks = [M.newTrack('instrument', p, { clips: [M.newMidiClip(0, 2, { id: 'm', notes: [0, 1, 2, 3].map((i) => ({ id: `${i}`, pitch: 60, start: i, dur: 1, vel: 1 })) })] })];
    const q = M.splitClip(p, 'm', 1.25).tracks[0].clips as MidiClip[]; expect(q.map((c) => c.notes.map((n) => [n.start, n.dur]))).toEqual([[[0, 1], [1, 1], [2, 0.5]], [[0.5, 1]]]);
  });
});

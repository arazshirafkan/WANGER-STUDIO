import { mapTrack, newFx, newMidiClip, newProject, newTrack, uid } from '../model/project.ts';
import type { MidiNote, Project } from '../model/types.ts';
import { DRUM_PATTERNS } from './patterns.ts';

/** An original eight-bar sketch built only from the internal instruments. */
export function demoProject(name: string): Project {
  let p = newProject(name, { tempo: 96, key: 'A minor', genre: 'Demo', status: 'IN_PROGRESS' });
  const bar = (60 / 96) * 4, N = (l: [number, number, number, number?][]): MidiNote[] => l.map(([pitch, start, dur, vel = 0.75]) => ({ id: uid(), pitch, start, dur, vel }));
  const chords = [[57, 60, 64, 67], [53, 57, 60, 64], [48, 55, 60, 64], [55, 59, 62, 67]], roots = [33, 29, 36, 31];
  const verb = newTrack('bus', p, { name: 'Reverb', color: '#56b6c2', fx: [newFx('reverb', { mix: 100, decay: 2.2 })] });
  const send = (level: number) => [{ busId: verb.id, level }];
  p.tracks = [
    newTrack('drum', p, { name: 'Drums', color: '#e06c75', clips: [newMidiClip(0, bar * 8, { name: 'Groove', pattern: DRUM_PATTERNS[2].pattern })], fx: [newFx('compressor', { threshold: -20, ratio: 3, attack: 20, makeup: 2 })], volume: -4, sends: send(-22) }),
    newTrack('instrument', p, { name: 'Bass', color: '#6fa8dc', volume: -6, instrument: { type: 'synth', preset: 'Round Bass', params: { wave1: 0, wave2: 1, detune: 5, sub: 60, cutoff: 260, reso: 25, envAmt: 30, decay: 0.28, sustain: 45, release: 0.09, level: -6 } }, clips: [newMidiClip(0, bar * 8, { name: 'Bass line', loopBeats: 16, notes: N(roots.flatMap((r, i) => [[r, i * 4, 1.3, 0.9], [r, i * 4 + 1.5, 0.4], [r + 12, i * 4 + 2.5, 0.4, 0.6], [r + 7, i * 4 + 3.25, 0.5]] as [number, number, number, number?][])) })] }),
    newTrack('instrument', p, { name: 'Keys', color: '#7bc47f', volume: -9, pan: -0.15, instrument: { type: 'keys', preset: 'Electric Keys', params: {} }, clips: [newMidiClip(0, bar * 8, { name: 'Chords', loopBeats: 16, notes: N(chords.flatMap((c, i) => c.map((n): [number, number, number, number] => [n, i * 4, 3.6, 0.6]))) })], sends: send(-12) }),
    newTrack('instrument', p, { name: 'Lead', color: '#d9a441', volume: -13, pan: 0.2, instrument: { type: 'synth', preset: 'Pluck', params: { wave1: 0, wave2: 1, semi2: 12, mix2: 30, cutoff: 500, envAmt: 52, reso: 30, attack: 0.002, decay: 0.22, sustain: 0, release: 0.2 } }, fx: [newFx('delay', { sync: 5, feedback: 40, mix: 30, pingpong: 1 })], clips: [newMidiClip(bar * 4, bar * 4, { name: 'Hook', loopBeats: 16, notes: N([[76, 0, 0.5], [74, 0.75, 0.25], [72, 1, 1], [69, 2.5, 0.5], [72, 4, 0.5], [74, 4.75, 0.25], [76, 5, 1.5], [79, 8, 0.5], [76, 8.75, 0.25], [74, 9, 1], [72, 10.5, 0.5], [74, 12, 1], [71, 13.5, 1]]) })], sends: send(-10) }),
    verb,
  ];
  p.master = { ...p.master, fx: [newFx('eq', { hpOn: 1, hpF: 28 }), newFx('limiter', { drive: 3 })] };
  p.markers = [{ id: uid(), t: 0, name: 'A', length: bar * 4 }, { id: uid(), t: bar * 4, name: 'B', length: bar * 4 }];
  p.loop = { on: true, start: 0, end: bar * 8 };
  p = mapTrack(p, p.tracks[0].id, (t) => t);
  return p;
}

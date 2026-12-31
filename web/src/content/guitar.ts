import { NOTE_NAMES } from '../dsp/pitch.ts';

/** MIDI pitches, lowest string first. */
export const TUNINGS: Record<string, number[]> = {
  Standard: [40, 45, 50, 55, 59, 64], 'Drop D': [38, 45, 50, 55, 59, 64], 'Half step down': [39, 44, 49, 54, 58, 63], 'Whole step down': [38, 43, 48, 53, 57, 62], 'Drop C': [36, 43, 48, 53, 57, 62], DADGAD: [38, 45, 50, 55, 57, 62], 'Open G': [38, 43, 50, 55, 59, 62], 'Open D': [38, 45, 50, 54, 57, 62], 'Open E': [40, 47, 52, 56, 59, 64], '7-string': [35, 40, 45, 50, 55, 59, 64], 'Bass 4-string': [28, 33, 38, 43], 'Bass 5-string': [23, 28, 33, 38, 43], Ukulele: [67, 60, 64, 69],
};
export const CHORD_TYPES: Record<string, number[]> = { Major: [0, 4, 7], Minor: [0, 3, 7], '7': [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], sus2: [0, 2, 7], sus4: [0, 5, 7], dim: [0, 3, 6], aug: [0, 4, 8], '5': [0, 7], add9: [0, 4, 7, 2], m7b5: [0, 3, 6, 10] };
export type Shape = (number | null)[];
const PC = (n: number) => ((n % 12) + 12) % 12;
/** Finds playable voicings in any tuning: root in the bass, every chord tone present, at most four fingers within four frets. */
export function voicings(tuning: number[], root: number, type: string, max = 4): Shape[] {
  const tones = CHORD_TYPES[type], pcs = new Set(tones.map((i) => PC(root + i))), found: { s: Shape; cost: number }[] = [];
  for (let pos = 0; pos <= 9; pos++) {
    for (let bass = 0; bass < Math.max(1, tuning.length - 2); bass++) {
      const opts = tuning.map((o, i) => { if (i < bass) return [null]; const l: (number | null)[] = []; for (const f of [...(pos <= 2 ? [0] : []), pos, pos + 1, pos + 2, pos + 3]) if (f >= 0 && !l.includes(f) && (i === bass ? PC(o + f) === root : pcs.has(PC(o + f)))) l.push(f); return l; });
      if (opts.some((l) => !l.length) && opts.slice(bass, bass + 3).some((l) => !l.length)) continue;
      const lists = opts.map((l) => (l.length ? l : [null]));
      const walk = (i: number, s: Shape) => {
        if (i === lists.length) {
          const fr = s.filter((f): f is number => f !== null && f > 0), lo = fr.length ? Math.min(...fr) : 0, barre = fr.filter((f) => f === lo).length > 1 && !s.slice(bass).includes(0);
          const fingers = barre ? 1 + fr.filter((f) => f !== lo).length : fr.length;
          const sounding = s.map((f, k) => (f === null ? null : PC(tuning[k] + f))).filter((x) => x !== null);
          if (fingers > 4 || new Set(sounding).size !== pcs.size) return;
          const holes = s.slice(bass).filter((f) => f === null).length;
          found.push({ s, cost: lo * 1.2 + fingers * 0.6 + (fr.length ? Math.max(...fr) - lo : 0) + bass * 0.5 + holes * 4 + (barre ? 1.5 : 0) });
          return;
        }
        for (const f of lists[i]) walk(i + 1, [...s, f]);
      };
      walk(0, []);
    }
  }
  const seen = new Set<string>(), out: Shape[] = [];
  for (const { s } of found.sort((a, b) => a.cost - b.cost)) {
    const k = s.join();
    // Skip near-duplicates so the list shows different positions on the neck.
    if (seen.has(k) || out.some((o) => o.filter((f, i) => f !== s[i]).length < 3)) continue;
    seen.add(k); out.push(s);
    if (out.length === max) break;
  }
  return out;
}
export const chordName = (root: number, type: string) => NOTE_NAMES[root] + ({ Major: '', Minor: 'm' }[type] ?? type);
/** Karplus–Strong pluck used for reference tones. */
export function pluck(midis: number[], sr = 48000, a4 = 440, strum = 0.03, sec = 2.5): Float32Array {
  const out = new Float32Array(Math.round(sr * sec));
  midis.forEach((m, k) => {
    const hz = a4 * 2 ** ((m - 69) / 12), period = sr / hz, N = Math.floor(period - 0.5), frac = period - 0.5 - N, buf = new Float32Array(N + 1), at = Math.round(k * strum * sr);
    let seed = 1 + m * 7919;
    for (let i = 0; i <= N; i++) { seed = (seed * 16807) % 2147483647; buf[i] = seed / 1073741823.5 - 1; }
    // One-pole loop filter gives half a sample of delay; an all-pass supplies the fractional rest so the tone is in tune.
    const c = (1 - frac) / (1 + frac); let i = 0, lp = 0, ax = 0, ay = 0;
    for (let n = at; n < out.length; n++) { const x = buf[i]; const f = 0.5 * (x + lp) * 0.9965; lp = x; const y = c * f + ax - c * ay; ax = f; ay = y; buf[i] = y; i = (i + 1) % N; out[n] += (x * 0.45) / Math.sqrt(midis.length); }
  });
  for (let i = 0; i < 2000; i++) out[out.length - 1 - i] *= i / 2000;
  return out;
}

import type { DrumPattern } from '../model/types.ts';

/** Rows are written as step strings: X = accent, x = normal, o = soft, anything else = rest. */
const P = (stepsPerBeat: number, swing: number, rows: Record<number, string>): DrumPattern => ({
  steps: Object.values(rows)[0].length, stepsPerBeat, swing,
  rows: Object.fromEntries(Object.entries(rows).map(([k, s]) => [k, [...s].map((c) => ({ X: 1, x: 0.75, o: 0.4 })[c] ?? 0)])),
});
export const DRUM_PATTERNS: { name: string; bpm: number; pattern: DrumPattern }[] = [
  { name: 'Straight Rock', bpm: 116, pattern: P(4, 0, { 36: 'X.......X.x.....', 38: '....X.......X...', 42: 'x.o.x.o.x.o.x.o.', 46: '................' }) },
  { name: 'Four on the Floor', bpm: 124, pattern: P(4, 0, { 36: 'X...X...X...X...', 39: '....x.......x...', 42: 'o.o.o.o.o.o.o.oo', 46: '..x...x...x...x.' }) },
  { name: 'Boom Bap', bpm: 90, pattern: P(4, 35, { 36: 'X.....x..x......', 38: '....X..o....X..o', 42: 'x.x.x.x.x.x.x.x.', 46: '..............x.' }) },
  { name: 'Half-time Trap', bpm: 140, pattern: P(4, 0, { 36: 'X......x..x.....', 38: '........X.......', 42: 'x.x.x.xxx.x.xoxo', 46: '................' }) },
  { name: 'Pop Ballad', bpm: 76, pattern: P(4, 0, { 36: 'X.........x.....', 37: '....x.......x...', 42: 'x.o.x.o.x.o.x.o.', 51: '................' }) },
  { name: 'Reggaeton Pulse', bpm: 95, pattern: P(4, 0, { 36: 'X...X...X...X...', 38: '...x..x....x..x.', 42: 'o.o.o.o.o.o.o.o.', 70: 'x.x.x.x.x.x.x.x.' }) },
  { name: '6/8 Persian Groove', bpm: 100, pattern: P(4, 0, { 36: 'X.....x.....', 38: '......X...o.', 45: '....x.......', 37: '..o.o...x.x.', 42: 'x.o.o.x.o.o.' }) },
  { name: 'Funk Sixteenths', bpm: 104, pattern: P(4, 12, { 36: 'X..x..x...x..x..', 38: '....X..o.o..X..o', 42: 'xoxoxoxoxoxoxoxo', 46: '................' }) },
];

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TUNINGS } from '../src/content/guitar.ts';
import { LESSONS } from '../src/content/lessons.ts';
import { DRUM_PATTERNS } from '../src/content/patterns.ts';
import { CHAIN_PRESETS } from '../src/content/presets.ts';
import { FACTORY_LICENSE, FACTORY_SOUNDS, SOUND_CATS } from '../src/content/sounds.ts';
import { FX } from '../src/dsp/effects.ts';
import { SCALES } from '../src/dsp/pitch.ts';
import { DRUM_PADS, INSTRUMENT_PRESETS, INSTRUMENTS } from '../src/engine/instruments.ts';
import { ACTION_NAMES } from '../src/state/settings.ts';

/** Every English string the interface can pass to t(), toast() or job(), found by scanning the source. */
export function uiStrings(): string[] {
  const root = new URL('../src', import.meta.url).pathname, out = new Set<string>();
  const src = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.endsWith('fa.ts')).map((f) => readFileSync(join(root, f), 'utf8'));
  const un = (s: string) => s.replace(/\\(.)/g, '$1');
  // Any literal inside the first argument of these calls counts, including both arms of a conditional.
  for (const s of src) for (const m of s.matchAll(/\b(?:t|toast|job)\(/g)) {
    let i = m.index + m[0].length, depth = 0, cmp = false;
    for (; i < s.length; i++) {
      const c = s[i];
      if (c === "'" ) { let j = i + 1; while (s[j] !== "'") j += s[j] === '\\' ? 2 : 1; const lit = un(s.slice(i + 1, j)); if (!cmp && /[a-zA-Z]{2}/.test(lit) && !/^\s*(===|!==|\?\?=)/.test(s.slice(j + 1))) out.add(lit); i = j; cmp = false; continue; }
      if (c === '`') { i = s.indexOf('`', i + 1); continue; }
      if ('([{'.includes(c)) depth++; else if (')]}'.includes(c)) { if (--depth < 0) break; } else if (c === ',' && depth === 0) break;
      if (s.startsWith('===', i) || s.startsWith('!==', i)) { cmp = true; i += 2; } else if (c === '?' || c === ':') cmp = false;
    }
  }
  return [...out].sort();
}

/** Names that live in registries and reach t() through a variable. */
export function registryStrings(): string[] {
  const out = new Set<string>(), add = (...s: (string | undefined)[]) => s.forEach((x) => x && /[a-zA-Z]{2}/.test(x) && out.add(x));
  for (const f of FX) { add(f.name); for (const p of f.params) { add(p.name); p.options?.forEach((o) => add(o)); } }
  for (const i of Object.values(INSTRUMENTS)) { add(i.name); for (const p of i.params) { add(p.name); p.options?.forEach((o) => add(o)); } }
  DRUM_PADS.forEach((d) => add(d.name)); INSTRUMENT_PRESETS.forEach((d) => add(d.name)); DRUM_PATTERNS.forEach((d) => add(d.name));
  CHAIN_PRESETS.forEach((c) => add(c.name, c.note)); add(...SOUND_CATS, FACTORY_LICENSE); FACTORY_SOUNDS.forEach((s) => add(s.name));
  add(...Object.keys(TUNINGS), ...Object.keys(SCALES), ...Object.values(ACTION_NAMES)); LESSONS.forEach((l) => add(l.topic));
  return [...out].sort();
}

/** Error texts shown to people: static messages thrown by the app and returned by the API. */
export function errorStrings(): string[] {
  const out = new Set<string>(), root = new URL('../..', import.meta.url).pathname;
  const read = (d: string, ext: string) => (readdirSync(join(root, d), { recursive: true }) as string[]).filter((f) => f.endsWith(ext)).map((f) => readFileSync(join(root, d, f), 'utf8'));
  for (const s of [...read('web/src', '.ts'), ...read('web/src', '.tsx')]) for (const m of s.matchAll(/new Error\('((?:[^'\\]|\\.)+)'\)/g)) out.add(m[1]);
  for (const s of read('api/wanger/routes', '.py')) for (const m of s.matchAll(/HTTPException\(\d+, (?:\{"message": )?"([^"]+)"/g)) out.add(m[1]);
  return [...out].sort();
}

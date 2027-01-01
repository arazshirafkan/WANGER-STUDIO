import { describe, expect, it } from 'vitest';
import { LESSONS } from '../src/content/lessons.ts';
import { fa } from '../src/i18n/fa.ts';
import { errorStrings, registryStrings, uiStrings } from './strings.ts';

const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
describe('Persian interface', () => {
  it('has a translation for every interface text', () => expect(uiStrings().filter((s) => !fa[s])).toEqual([]));
  it('has a translation for every registry name', () => expect(registryStrings().filter((s) => !fa[s])).toEqual([]));
  it('has a translation for every error message', () => expect(errorStrings().filter((s) => !fa[s])).toEqual([]));
  it('keeps every placeholder', () => { for (const [k, v] of Object.entries(fa)) expect(holes(v), k).toEqual(holes(k)); });
  it('has both languages for every lesson', () => { for (const l of LESSONS) expect(l.fa.body.length, l.id).toBe(l.en.body.length); });
});

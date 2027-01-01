import { readFileSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { FX } from '../src/dsp/effects.ts';

// The API tells AI providers which effects exist. Run `UPDATE_CATALOG=1 npx vitest run tests/catalog.test.ts` after changing effects.
it('the API effect catalogue matches the engine', () => {
  const f = new URL('../../api/wanger/ai/effects.json', import.meta.url);
  const now = Object.fromEntries(FX.map((x) => [x.type, { name: x.name, params: Object.fromEntries(x.params.map((p) => [p.id, [p.min, p.max, p.options ? p.options.join('|') : `${p.name}${p.unit ? ` (${p.unit})` : ''}`]])) }]));
  if (process.env.UPDATE_CATALOG) writeFileSync(f, JSON.stringify(now, null, 1) + '\n');
  expect(JSON.parse(readFileSync(f, 'utf8'))).toEqual(now);
});

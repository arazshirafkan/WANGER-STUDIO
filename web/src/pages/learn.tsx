import { useEffect, useRef, useState } from 'react';
import { demoProject } from '../content/demo.ts';
import { LESSONS, type Lesson } from '../content/lessons.ts';
import { pluck } from '../content/guitar.ts';
import { Biquad, design } from '../dsp/biquad.ts';
import { Rng } from '../dsp/util.ts';
import { engine } from '../engine/client.ts';
import { num, t } from '../i18n/index.ts';
import { ACTION_NAMES, comboOf, DEFAULT_KEYS, showCombo, useSettings, type ActionId, type Lang } from '../state/settings.ts';
import { collectGarbage, createProject, report, S, toast, useStudio } from '../state/studio.ts';
import { Account } from '../ui/account.tsx';
import { Head, Icon, NumField } from '../ui/kit.tsx';
import { InputPanel } from './record.tsx';

type Ex = NonNullable<Lesson['exercise']>;
/** Ear-training rounds: everything heard is generated here, so nothing needs a licence. */
const SETS: Record<Ex, { q: string; options: string[] }> = {
  eq: { q: 'Which frequency was boosted?', options: ['125 Hz', '500 Hz', '2 kHz', '8 kHz'] }, level: { q: 'How did the level change from A to B?', options: ['−6 dB', '−3 dB', '+3 dB', '+6 dB'] },
  compression: { q: 'How strongly was B compressed?', options: ['Not at all', 'Gently', 'Hard'] }, interval: { q: 'Which interval did you hear?', options: ['Minor third', 'Major third', 'Fourth', 'Fifth', 'Octave'] },
};
const SR = 48000;
async function makeRound(ex: Ex, ans: number, seed: number): Promise<{ a: Float32Array | null; b: Float32Array }> {
  if (ex === 'interval') { const r = 52 + (seed % 12); return { a: null, b: pluck([r, r + [3, 4, 5, 7, 12][ans]], SR, 440, 0.55, 2.4) }; }
  // Pink-ish noise with drum-like hits gives both spectrum and dynamics.
  const rng = new Rng(seed), a = new Float32Array(SR * 2); let p = 0;
  for (let i = 0; i < a.length; i++) { const w = rng.next() * 2 - 1; p = p * 0.985 + w * 0.12; const h = Math.exp(-(i % 24000) / 3500); a[i] = (p * 0.8 + w * 0.05) * (ex === 'compression' ? 0.12 + h * 0.9 : 0.35); }
  const b = a.slice();
  if (ex === 'level') { const g = 10 ** ([-6, -3, 3, 6][ans] / 20); return { a: a.map((v) => v * 0.45), b: b.map((v) => v * 0.45 * g) }; }
  if (ex === 'eq') { const f = new Biquad(design('peak', [125, 500, 2000, 8000][ans], SR, 1.2, 10)); for (let i = 0; i < b.length; i++) b[i] = f.tick(b[i]) * 0.55; return { a: a.map((v) => v * 0.55), b }; }
  const { compressorGain } = await import('../dsp/effects.ts'); let env = 0; const [th, r] = [[0, 1], [-22, 2.5], [-34, 12]][ans];
  for (let i = 0; i < b.length; i++) { const l = Math.abs(b[i]); env += (l - env) * (l > env ? 0.01 : 0.0003); b[i] *= 10 ** (compressorGain(20 * Math.log10(env + 1e-9), th, r, 6) / 20); }
  const e = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length), m = e(a) / e(b); // equal loudness so the ear judges dynamics
  return { a: a.map((v) => v * 0.6), b: b.map((v) => v * m * 0.6) };
}
function Exercise({ ex }: { ex: Ex }) {
  const s = SETS[ex], [r, setR] = useState<{ ans: number; a: Float32Array | null; b: Float32Array } | null>(null), [pick, setPick] = useState<number | null>(null), [score, setScore] = useState([0, 0]);
  const next = async () => { const ans = Math.floor(Math.random() * s.options.length), x = await makeRound(ex, ans, 1 + Math.floor(Math.random() * 1e6)); setPick(null); setR({ ans, ...x }); play(x.b); };
  const play = (x: Float32Array) => void engine.playPreview({ sampleRate: SR, channels: [x] }).catch(report);
  useEffect(() => () => engine.stopPreview(), []);
  return <section className="panel p-4 space-y-3 mt-4" aria-label={t('Listening exercise')}><div className="flex justify-between"><h2>{t('Listening exercise')}</h2><span className="mono" data-testid="score">{num(score[0])} / {num(score[1])}</span></div>
    {!r ? <button type="button" className="btn btn-pri" onClick={() => void next()}>{t('Start')}</button> : <><div className="flex gap-2">{r.a && <button type="button" className="btn" onClick={() => play(r.a!)}><Icon n="play" />A</button>}<button type="button" className="btn" onClick={() => play(r.b)}><Icon n="play" />{r.a ? 'B' : t('Listen')}</button></div><p>{t(s.q)}</p>
      <div className="flex gap-2 flex-wrap">{s.options.map((o, i) => <button key={o} type="button" disabled={pick !== null} className={`btn ${pick !== null && i === r.ans ? '!border-ok !opacity-100 text-ok' : pick === i ? '!border-rec !opacity-100 text-rec' : ''}`} onClick={() => { setPick(i); setScore([score[0] + (i === r.ans ? 1 : 0), score[1] + 1]); }}>{t(o)}</button>)}</div>
      {pick !== null && <div role="status" className="flex items-center gap-3"><span>{pick === r.ans ? t('Correct.') : t('It was {x}. Listen again.', { x: t(s.options[r.ans]) })}</span><button type="button" className="btn btn-pri" onClick={() => void next()}>{t('Next')}</button></div>}</>}</section>;
}
export function Tutorials() {
  const { lang, doneLessons, set } = useSettings(), [id, setId] = useState<string | null>(null), l = LESSONS.find((x) => x.id === id);
  const done = (x: string) => set({ doneLessons: doneLessons.includes(x) ? doneLessons.filter((y) => y !== x) : [...doneLessons, x] });
  if (l) return <div className="page"><div className="!max-w-[70ch] !mx-0"><button type="button" className="btn btn-ghost btn-sm mb-3" onClick={() => setId(null)}>{t('All lessons')}</button><h1 className="mb-3">{l[lang].title}</h1>{l[lang].body.map((b) => <p key={b} className="mb-3 text-[15px] leading-relaxed">{b}</p>)}
    <div className="flex gap-2 flex-wrap mt-4">{l.go && <button type="button" className="btn" onClick={() => { const g = l.go!; if (g.demo && !useStudio.getState().project) void createProject(demoProject(t('Demo sketch')), g.view).catch(report); else S().set({ view: g.view }); }}>{t('Try it in the workspace')}</button>}<button type="button" className="btn" aria-pressed={doneLessons.includes(l.id)} onClick={() => done(l.id)}>{doneLessons.includes(l.id) && <Icon n="check" />}{doneLessons.includes(l.id) ? t('Completed') : t('Mark as completed')}</button></div>{l.exercise && <Exercise key={l.id} ex={l.exercise} />}</div></div>;
  return <div className="page"><Head title={t('Tutorials')} sub={t('{a} of {b} lessons completed', { a: doneLessons.length, b: LESSONS.length })} /><ul className="grid gap-2 md:grid-cols-2">{LESSONS.map((x) => <li key={x.id}><button type="button" className="panel w-full p-3 text-start flex items-center gap-3 hover:border-brass" onClick={() => setId(x.id)}><span className="flex-1"><strong className="block">{x[lang].title}</strong><span className="label">{t(x.topic)} · {t('{n} min', { n: x.minutes })}{x.exercise ? ` · ${t('Listening exercise')}` : ''}</span></span>{doneLessons.includes(x.id) && <span className="text-ok" title={t('Completed')}><Icon n="check" /></span>}</button></li>)}</ul></div>;
}
export function Settings() {
  const { lang, keys, a4, set } = useSettings(), [cap, setCap] = useState<ActionId | null>(null), [use, setUse] = useState<{ used: number; quota: number; safe: boolean } | null>(null), btn = useRef<HTMLButtonElement>(null);
  const stat = async () => { const e = await navigator.storage?.estimate?.(), safe = (await navigator.storage?.persisted?.()) ?? false; if (e) setUse({ used: e.usage ?? 0, quota: e.quota ?? 0, safe }); };
  useEffect(() => { void stat(); }, []);
  const clash = (c: string, a: ActionId) => (Object.keys(keys) as ActionId[]).find((k) => k !== a && keys[k] === c);
  return <div className="page"><Head title={t('Settings')} /><div className="grid gap-4 lg:grid-cols-2 items-start"><div className="space-y-4">
    <section className="panel p-4 space-y-3"><h2>{t('Language')}</h2><div className="flex gap-2">{([['en', 'English'], ['fa', 'فارسی']] as [Lang, string][]).map(([k, n]) => <button key={k} type="button" lang={k} aria-pressed={lang === k} className={`btn ${lang === k ? 'on' : ''}`} onClick={() => set({ lang: k })}>{n}</button>)}</div></section>
    <section className="panel p-4 space-y-3"><h2>{t('Account')}</h2><Account /></section>
    <InputPanel />
    <section className="panel p-4"><label className="flex items-center justify-between">{t('Tuner reference A (Hz)')}<NumField label={t('Tuner reference A (Hz)')} value={a4} min={400} max={480} d={1} onChange={(v) => set({ a4: v })} /></label></section>
    <section className="panel p-4 space-y-3"><h2>{t('Storage on this device')}</h2>{use && <><p>{t('{a} MB used of about {b} GB available', { a: num(use.used / 1e6), b: num(use.quota / 1e9, 1) })}</p><progress className="w-full h-1.5 accent-(--color-brass)" value={use.used} max={use.quota || 1} aria-label={t('Storage used')} /><p className="label">{use.safe ? t('The browser will not clear your projects automatically.') : t('The browser may clear this data when space runs low. Keep backups of important projects.')}</p></>}<div className="flex gap-2 flex-wrap">{use && !use.safe && <button type="button" className="btn" onClick={() => void navigator.storage.persist().then((ok) => { toast(ok ? 'Storage is now protected' : 'The browser declined. Installing the site or bookmarking it can help.', ok ? 'ok' : 'info'); void stat(); })}>{t('Protect my projects')}</button>}<button type="button" className="btn" title={t('Removes audio that no project, version or library item uses')} onClick={() => void collectGarbage().then((n) => { toast(t('Removed {n} unused files', { n })); void stat(); }).catch(report)}>{t('Remove unused audio')}</button></div></section></div>
    <section className="panel p-4"><div className="flex justify-between mb-2"><h2>{t('Keyboard shortcuts')}</h2><button type="button" className="btn btn-sm" onClick={() => set({ keys: DEFAULT_KEYS })}>{t('Reset all')}</button></div><p className="label mb-2">{t('Select a shortcut, then press the new keys. Escape cancels.')}</p><ul className="divide-y divide-line">{(Object.keys(ACTION_NAMES) as ActionId[]).map((a) => <li key={a} className="flex items-center justify-between py-1.5"><span>{t(ACTION_NAMES[a])}</span><button ref={cap === a ? btn : null} type="button" dir="ltr" className={`btn btn-sm mono min-w-24 ${cap === a ? 'on' : ''}`} aria-label={t('Shortcut for {name}: {key}', { name: t(ACTION_NAMES[a]), key: showCombo(keys[a]) })} onClick={() => setCap(a)} onBlur={() => setCap(null)} onKeyDown={(e) => { if (cap !== a) return; e.preventDefault(); e.stopPropagation(); if (e.key === 'Escape') return setCap(null); if (/^(Control|Shift|Alt|Meta)/.test(e.key)) return; const c = comboOf(e.nativeEvent), k = clash(c, a); if (k) return toast(t('Already used for {name}', { name: t(ACTION_NAMES[k]) }), 'error'); set({ keys: { ...keys, [a]: c } }); setCap(null); }}>{cap === a ? '…' : showCombo(keys[a])}</button></li>)}</ul></section></div></div>;
}

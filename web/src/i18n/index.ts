import { useSettings, type Lang } from '../state/settings.ts';
import { fa } from './fa.ts';

/** Texts requested in Persian without a translation; the end-to-end test asserts this stays empty. */
export const missing = new Set<string>();
if (typeof window !== 'undefined') (window as unknown as { __missingText: Set<string> }).__missingText = missing;

/** Keys are the English strings; `{name}` placeholders are filled from `v`. The app remounts on language change. */
export function t(s: string, v?: Record<string, string | number>): string {
  const lang = useSettings.getState().lang;
  let o = lang === 'fa' ? (fa[s] ?? s) : s;
  if (lang === 'fa' && o === s && !(s in fa) && /[a-z]{2}/i.test(s)) missing.add(s);
  if (v) for (const k in v) o = o.replaceAll(`{${k}}`, typeof v[k] === 'number' ? num(v[k] as number, 2) : (v[k] as string));
  return o;
}
export const isRtl = (l: Lang) => l === 'fa';
const loc = () => (useSettings.getState().lang === 'fa' ? 'fa-IR' : 'en-US');
export const num = (n: number, d = 0) => (Number.isFinite(n) ? new Intl.NumberFormat(loc(), { maximumFractionDigits: d }).format(n) : '–');
export const fixed = (n: number, d = 1) => (Number.isFinite(n) ? new Intl.NumberFormat(loc(), { minimumFractionDigits: d, maximumFractionDigits: d }).format(n) : '–');
export const date = (s: string) => new Intl.DateTimeFormat(loc(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(s));
export const clock = (s: number, d = 0) => { const m = Math.floor(s / 60), r = s - m * 60; return `${m}:${r.toFixed(d).padStart(d ? 3 + d : 2, '0')}`; };

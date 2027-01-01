import { useState } from 'react';
import { t } from '../i18n/index.ts';
import { checkSession, login, logout, register, useCloud } from '../state/cloud.ts';
import { report } from '../state/studio.ts';
import { Note } from './kit.tsx';

/** Sign-in form and account state, used by Settings, Collaboration and the assistant. */
export function Account() {
  const { user, online, checked } = useCloud(), [mode, setMode] = useState<'in' | 'up'>('in'), [f, setF] = useState({ email: '', password: '', name: '' }), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  if (user) return <div className="flex items-center gap-3 flex-wrap"><span className="flex-1">{t('Signed in as {name}', { name: user.display_name })} <span className="label" dir="ltr">{user.email}</span></span><button type="button" className="btn" onClick={() => void logout().catch(report)}>{t('Sign out')}</button></div>;
  if (checked && !online) return <div className="space-y-2"><Note>{t('The Wanger Studio server is not reachable, so accounts and collaboration are unavailable. Everything else works on this device.')}</Note><button type="button" className="btn" onClick={() => void checkSession()}>{t('Try again')}</button></div>;
  const go = async (e: React.FormEvent) => { e.preventDefault(); setErr(''); setBusy(true); try { if (mode === 'in') await login(f.email, f.password); else await register(f.email, f.password, f.name); } catch (x) { setErr(x instanceof Error ? x.message : String(x)); } finally { setBusy(false); } };
  return <form className="space-y-3 max-w-sm" onSubmit={(e) => void go(e)}>
    {mode === 'up' && <label className="label flex flex-col gap-1">{t('Display name')}<input className="field" required maxLength={80} autoComplete="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>}
    <label className="label flex flex-col gap-1">{t('Email')}<input className="field" dir="ltr" type="email" required autoComplete="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
    <label className="label flex flex-col gap-1">{t('Password')}<input className="field" dir="ltr" type="password" required minLength={mode === 'up' ? 10 : 1} autoComplete={mode === 'up' ? 'new-password' : 'current-password'} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />{mode === 'up' && <span>{t('At least 10 characters')}</span>}</label>
    {err && <p role="alert" className="text-rec">{t(err)}</p>}
    <div className="flex gap-2 flex-wrap"><button type="submit" className="btn btn-pri" disabled={busy}>{mode === 'in' ? t('Sign in') : t('Create account')}</button><button type="button" className="btn btn-ghost" onClick={() => { setMode(mode === 'in' ? 'up' : 'in'); setErr(''); }}>{mode === 'in' ? t('Create an account instead') : t('I already have an account')}</button></div>
  </form>;
}

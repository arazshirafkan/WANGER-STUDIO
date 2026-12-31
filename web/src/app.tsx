import { Component, useEffect, useState, type ReactNode } from 'react';
import { isRtl, t } from './i18n/index.ts';
import { Beat, Effects, Mastering, Mixing } from './pages/mix.tsx';
import { Dashboard, Projects } from './pages/home.tsx';
import { Guitar } from './pages/guitar.tsx';
import { Recordings, Vocal } from './pages/record.tsx';
import { Settings, Tutorials } from './pages/learn.tsx';
import { Assistant, Collab } from './pages/assist.tsx';
import { checkSession, useCloud } from './state/cloud.ts';
import { useSettings } from './state/settings.ts';
import { dismiss, S, useStudio, type Workspace } from './state/studio.ts';
import { recoverable } from './state/transport.ts';
import { ExportDialog, Exports } from './ui/exports.tsx';
import { Icon, IconBtn, Empty, Modal } from './ui/kit.tsx';
import { Sounds } from './ui/sounds.tsx';
import { SaveBadge, Studio, Transport, useShortcuts } from './ui/studio.tsx';

export const NAV: [Workspace, string, string][] = [
  ['dashboard', 'Dashboard', 'dash'], ['studio', 'Studio', 'wave'], ['projects', 'Projects', 'folder'], ['recordings', 'Recordings', 'mic'], ['vocal', 'Vocal Studio', 'vocal'], ['guitar', 'Guitar Studio', 'guitar'],
  ['beat', 'Beat and MIDI', 'drum'], ['effects', 'Effects', 'fx'], ['mixing', 'Mixing', 'mixer'], ['mastering', 'Mastering', 'master'], ['assistant', 'Assistant', 'ai'], ['sounds', 'Sounds', 'sounds'],
  ['collab', 'Collaboration', 'team'], ['exports', 'Exports', 'export'], ['tutorials', 'Tutorials', 'learn'], ['settings', 'Settings', 'gear'],
];
/** Views that work on the open project. */
const NEEDS = new Set<Workspace>(['studio', 'vocal', 'beat', 'mixing', 'mastering', 'assistant', 'collab']);
const VIEWS: Record<Workspace, () => ReactNode> = { dashboard: Dashboard, studio: Studio, projects: Projects, recordings: Recordings, vocal: Vocal, guitar: Guitar, beat: Beat, effects: Effects, mixing: Mixing, mastering: Mastering, assistant: Assistant, sounds: Sounds, collab: Collab, exports: Exports, tutorials: Tutorials, settings: Settings };
const go = (view: Workspace) => S().set({ view });

function Nav() {
  const view = useStudio((s) => s.view), [more, setMore] = useState(false);
  const item = ([k, n, i]: (typeof NAV)[number], tall = false) => <button key={k} type="button" aria-current={view === k ? 'page' : undefined} onClick={() => { go(k); setMore(false); }} data-nav={k} title={t(n)}
    className={`flex items-center gap-2.5 rounded-md ${tall ? 'flex-col !gap-1 text-[11px] flex-1 py-2' : 'px-2.5 h-8 w-full text-start max-xl:justify-center max-xl:px-0'} ${view === k ? 'bg-raise text-brass' : 'text-dim hover:text-ink hover:bg-raise/60'}`}><Icon n={i} size={tall ? 20 : 17} /><span className={tall ? '' : 'max-xl:sr-only truncate'}>{t(n)}</span></button>;
  const main: Workspace[] = ['studio', 'recordings', 'guitar', 'collab'];
  return <>
    <nav aria-label={t('Workspaces')} className="max-md:hidden shrink-0 w-[190px] max-xl:w-[52px] border-e border-line bg-panel p-2 overflow-y-auto flex flex-col gap-0.5"><div className="flex items-center gap-2 px-2 h-10 mb-1 max-xl:justify-center max-xl:px-0"><img src="/icon.svg" alt="" width={24} height={24} /><strong className="max-xl:sr-only tracking-tight">Wanger Studio</strong></div>{NAV.map((n) => item(n))}</nav>
    <nav aria-label={t('Workspaces')} className="md:hidden fixed inset-x-0 bottom-0 h-[58px] bg-panel border-t border-line flex z-50">{NAV.filter(([k]) => main.includes(k)).map((n) => item(n, true))}<button type="button" aria-expanded={more} className="flex-1 flex flex-col items-center gap-1 text-[11px] py-2 text-dim" onClick={() => setMore(!more)}><Icon n="more" size={20} />{t('More')}</button></nav>
    {more && <Modal title={t('Workspaces')} onClose={() => setMore(false)}><div className="grid grid-cols-3 gap-2">{NAV.map((n) => item(n, true))}</div></Modal>}
  </>;
}
class Guard extends Component<{ children: ReactNode; k: string }, { e: Error | null }> {
  override state = { e: null as Error | null };
  static getDerivedStateFromError(e: Error) { return { e }; }
  override componentDidUpdate(p: { k: string }) { if (p.k !== this.props.k && this.state.e) this.setState({ e: null }); }
  override componentDidCatch(e: Error) { console.error(e); }
  override render() { return this.state.e ? <Empty action={<button type="button" className="btn" onClick={() => this.setState({ e: null })}>{t('Try again')}</button>}>{t('This view failed to load. Your project is safe on this device.')} ({this.state.e.message})</Empty> : this.props.children; }
}
function Notices() {
  const toasts = useStudio((s) => s.toasts), job = useStudio((s) => s.job), missing = useStudio((s) => s.missing), p = useStudio((s) => s.project), busy = useCloud((s) => s.busy);
  return <div className="fixed z-[80] end-4 bottom-4 max-md:bottom-[70px] max-md:inset-x-3 flex flex-col gap-2 max-w-sm" popover="manual" ref={(e) => { if (e && !e.matches(':popover-open')) e.showPopover?.(); }} style={{ inset: 'auto', insetInlineEnd: 16, bottom: window.innerWidth < 768 ? 70 : 16, background: 'transparent', border: 0, padding: 0, margin: 0, color: 'inherit', overflow: 'visible' }}>
    {missing.length > 0 && p && <div role="alert" className="panel p-3 bg-raise"><strong>{t('Missing audio')}</strong><p className="text-dim">{t('These files are not on this device and will be silent: {names}. Restore a backup or import them again.', { names: missing.map((m) => p.media[m]?.name ?? m).join(', ') })}</p><button type="button" className="btn btn-sm mt-2" onClick={() => S().set({ missing: [] })}>{t('Dismiss')}</button></div>}
    {(job || busy) && <div role="status" className="panel p-3 bg-raise shadow-xl w-80 max-w-full"><div className="flex justify-between items-center gap-3"><span>{job?.label ?? busy}</span>{job && <button type="button" className="btn btn-sm" onClick={job.cancel}>{t('Cancel')}</button>}</div>{job && <progress className="w-full h-1.5 mt-2 accent-(--color-brass)" value={job.progress} max={1} aria-label={job.label} />}</div>}
    <div role="log" aria-live="polite" className="flex flex-col gap-2">{toasts.map((x) => <div key={x.id} data-toast={x.kind} className={`panel p-3 bg-raise shadow-xl flex gap-2 items-start ${x.kind === 'error' ? '!border-rec' : x.kind === 'ok' ? '!border-ok' : ''}`}><span className="flex-1" dir="auto">{x.text}</span>{x.action && <button type="button" className="btn btn-sm" onClick={() => { x.action!.run(); dismiss(x.id); }}>{x.action.label}</button>}<IconBtn n="x" sm label={t('Dismiss')} className="btn-ghost" onClick={() => dismiss(x.id)} /></div>)}</div>
  </div>;
}
export function App() {
  const lang = useSettings((s) => s.lang), view = useStudio((s) => s.view), has = useStudio((s) => !!s.project), name = useStudio((s) => s.project?.name), exp = useStudio((s) => s.exportOpen), [rec, setRec] = useState(0);
  useShortcuts();
  useEffect(() => { void checkSession(); void recoverable().then((r) => setRec(r.length)).catch(() => {}); }, []);
  useEffect(() => { document.documentElement.lang = lang; document.documentElement.dir = isRtl(lang) ? 'rtl' : 'ltr'; }, [lang]);
  useEffect(() => { document.title = name ? `${name} – Wanger Studio` : 'Wanger Studio'; }, [name]);
  // Set before children render so menus and canvases measure the right direction.
  if (document.documentElement.dir !== (isRtl(lang) ? 'rtl' : 'ltr')) document.documentElement.dir = isRtl(lang) ? 'rtl' : 'ltr';
  const View = VIEWS[view];
  return (
    <div key={lang} className="h-full flex min-h-0">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:z-[99] focus:bg-brass focus:text-brass-ink focus:p-2">{t('Skip to content')}</a>
      <Nav />
      <div className="flex-1 min-w-0 flex flex-col min-h-0 max-md:pb-[58px]">
        {rec > 0 && <div role="alert" className="flex items-center gap-3 px-4 py-2 bg-[#3b2a16] text-[#f1cf94] flex-wrap"><span className="flex-1">{t('An interrupted recording can be recovered.')}</span><button type="button" className="btn btn-sm" onClick={() => { setRec(0); go('recordings'); }}>{t('Review recordings')}</button></div>}
        {has && view !== 'studio' && <div className="flex items-center gap-3 px-4 py-2 border-b border-line bg-panel flex-wrap"><Transport mini /><button type="button" className="font-semibold truncate max-w-[30ch] hover:text-brass" dir="auto" onClick={() => go('studio')}>{name}</button><SaveBadge /></div>}
        <main id="main" tabIndex={-1} className="flex-1 min-h-0 outline-none">
          <Guard k={view}>{NEEDS.has(view) && !has ? <div className="page"><Empty action={<div className="flex gap-2"><button type="button" className="btn btn-pri" onClick={() => go('dashboard')}>{t('Create a project')}</button><button type="button" className="btn" onClick={() => go('projects')}>{t('Open a project')}</button></div>}>{t('This workspace needs an open project.')}</Empty></div> : <View />}</Guard>
        </main>
      </div>
      {exp && has && <ExportDialog onClose={() => S().set({ exportOpen: false })} />}
      <Notices />
    </div>
  );
}

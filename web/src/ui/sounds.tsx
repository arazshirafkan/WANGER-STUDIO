import { useEffect, useState } from 'react';
import { FACTORY_LICENSE, FACTORY_SOUNDS, SOUND_CATS } from '../content/sounds.ts';
import { engine } from '../engine/client.ts';
import type { MediaRef } from '../model/types.ts';
import { uid } from '../model/project.ts';
import type { Pcm } from '../dsp/wav.ts';
import { db, type LibraryItem } from '../storage/db.ts';
import { getPcm, importFile, storePcm } from '../storage/media.ts';
import { placeMedia } from '../state/actions.ts';
import { useSettings } from '../state/settings.ts';
import { report, S, toast, useStudio } from '../state/studio.ts';
import { t } from '../i18n/index.ts';
import { Empty, Head, Icon, IconBtn } from './kit.tsx';

interface Row { id: string; name: string; category: string; tags: string[]; license: string; pcm: () => Promise<Pcm>; user?: LibraryItem }
const made = new Map<string, Pcm>();
export function SoundList({ compact }: { compact?: boolean }) {
  const [q, setQ] = useState(''), [cat, setCat] = useState(''), [mine, setMine] = useState<LibraryItem[]>([]), [on, setOn] = useState('');
  const fav = useSettings((s) => s.favoriteSounds), set = useSettings((s) => s.set), has = useStudio((s) => !!s.project);
  const load = () => void db.library().then(setMine).catch(report);
  useEffect(() => { load(); return () => engine.stopPreview(); }, []);
  const rows: Row[] = [
    ...FACTORY_SOUNDS.map((f) => ({ ...f, license: FACTORY_LICENSE, pcm: async () => { let p = made.get(f.id); if (!p) made.set(f.id, (p = f.make())); return p; } })),
    ...mine.map((m) => ({ ...m, pcm: () => getPcm(m.mediaId), user: m })),
  ];
  const list = rows.filter((r) => (!cat || (cat === '★' ? fav.includes(r.id) : r.category === cat || (cat === 'User uploads' && r.user))) && [r.name, t(r.name), r.category, t(r.category), ...r.tags].join(' ').toLowerCase().includes(q.toLowerCase()));
  const play = async (r: Row) => { if (on === r.id) { engine.stopPreview(); return setOn(''); } try { setOn(r.id); await engine.playPreview(await r.pcm(), () => setOn((x) => (x === r.id ? '' : x)), -4); } catch (e) { setOn(''); report(e); } };
  const add = async (r: Row) => { try { let m: MediaRef; if (r.user) { const s = await db.media(r.user.mediaId); if (!s) throw new Error(t('Audio file missing on this device')); const { blob: _b, ...ref } = s; m = ref; } else m = await storePcm(await r.pcm(), t(r.name), 'library', r.license); const s = S(); placeMedia(m, engine.position, s.track ?? undefined); toast(t('Added “{name}” at the playhead', { name: t(r.name) }), 'ok'); } catch (e) { report(e); } };
  const upload = async (files: FileList | null) => { for (const f of files ?? []) try { const m = await importFile(f, f.name, 'library', 'User supplied'); await db.putLibrary({ id: uid(), name: m.name, category: 'User uploads', tags: [], mediaId: m.id, license: 'User supplied' }); } catch (e) { report(e); } load(); };
  return (
    <div className="space-y-2">
      <div className="flex gap-2 flex-wrap"><input className="field flex-1 min-w-24" placeholder={t('Search sounds')} aria-label={t('Search sounds')} value={q} onChange={(e) => setQ(e.target.value)} /><select className="field" aria-label={t('Category')} value={cat} onChange={(e) => setCat(e.target.value)}><option value="">{t('All')}</option><option value="★">{t('Favorites')}</option>{SOUND_CATS.map((c) => <option key={c} value={c}>{t(c)}</option>)}</select>{!compact && <label className="btn cursor-pointer"><Icon n="plus" />{t('Upload')}<input type="file" multiple accept="audio/*" className="sr-only" onChange={(e) => void upload(e.target.files)} /></label>}</div>
      {!list.length && <Empty>{t('No sounds match. Try another search or upload your own.')}</Empty>}
      <ul className={compact ? '' : 'grid gap-x-6 sm:grid-cols-2 xl:grid-cols-3'}>{list.map((r) => <li key={r.id} className="flex items-center gap-1 border-b border-line/60 py-1"><IconBtn n={on === r.id ? 'stop' : 'play'} sm label={t('Preview {name}', { name: t(r.name) })} className="btn-ghost" onClick={() => void play(r)} /><div className="flex-1 min-w-0" title={r.license}><div className="truncate" dir="auto">{t(r.name)}</div>{!compact && <div className="text-[11px] text-faint truncate">{t(r.category)}{r.tags.length ? ` · ${r.tags.join(' · ')}` : ''} · {t(r.license)}</div>}</div>
        <IconBtn n="star" sm label={t('Favorite {name}', { name: t(r.name) })} on={fav.includes(r.id)} className="btn-ghost" onClick={() => set({ favoriteSounds: fav.includes(r.id) ? fav.filter((x) => x !== r.id) : [...fav, r.id] })} />{r.user && !compact && <IconBtn n="trash" sm label={t('Delete {name}', { name: r.name })} className="btn-ghost" onClick={async () => { if (confirm(t('Remove this sound from your library? Projects that use it keep their copy.'))) { await db.delLibrary(r.id); load(); } }} />}<IconBtn n="plus" sm label={t('Add {name} to project', { name: t(r.name) })} disabled={!has} onClick={() => void add(r)} /></li>)}</ul>
    </div>
  );
}
export const Sounds = () => <div className="page"><Head title={t('Samples and sounds')} sub={t('Every factory sound is synthesised by Wanger Studio, so there are no third-party samples to clear. Your uploads stay on this device.')} /><SoundList /></div>;

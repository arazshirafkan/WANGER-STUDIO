import { useMemo, useState } from 'react';
import { decodeWav, isWav } from '../dsp/wav.ts';
import type { ExportResult, ExportSettings } from '../engine/jobs.ts';
import { MP3_RATES } from '../engine/export.ts';
import { projectEnd } from '../model/project.ts';
import { gatherMedia, job } from '../state/processing.ts';
import { report, S, toast, useStudio } from '../state/studio.ts';
import { download } from '../state/transport.ts';
import { exportBackup } from '../storage/backup.ts';
import { exportMidi } from '../state/actions.ts';
import { clock, date, fixed, num, t } from '../i18n/index.ts';
import { Empty, Head, Modal, Note, NumField, Slider } from './kit.tsx';

export interface ExportLog { id: string; name: string; project: string; at: string; seconds: number; bytes: number; lufs: number; truePeak: number; clipped: number; format: string }
const KEY = 'wanger.exports';
export const exportLog = (): ExportLog[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]'); } catch { return []; } };
const safe = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || 'export';

/** Re-open what was written and compare it with what was asked for before calling the export finished. */
export function verifyExport(r: ExportResult, s: ExportSettings) {
  const want = Math.round((s.end - s.start + s.tail) * s.sampleRate);
  if (r.frames !== want) throw new Error(t('Export check failed: wrong length'));
  if (s.format === 'wav') { if (!isWav(r.data)) throw new Error(t('Export check failed: invalid file')); const w = decodeWav(r.data); if (w.frames !== want || w.sampleRate !== s.sampleRate || w.channels.length !== s.channels || w.bitDepth !== s.bits) throw new Error(t('Export check failed: header mismatch')); }
  else if (r.data.byteLength < (s.kbps * 1000 / 8) * (want / s.sampleRate) * 0.9) throw new Error(t('Export check failed: file is too short'));
}

export function ExportDialog({ onClose }: { onClose: () => void }) {
  const p = useStudio((s) => s.project)!, end = projectEnd(p), range = useStudio((s) => s.range);
  const [src, setSrc] = useState<'all' | 'range' | 'loop'>('all'), [what, setWhat] = useState<'mix' | 'stems' | string>('mix'), [name, setName] = useState(p.name), [res, setRes] = useState<{ file: string; r: ExportResult }[]>([]);
  const [o, setO] = useState<Omit<ExportSettings, 'start' | 'end'>>({ format: 'wav', bits: 24, sampleRate: 48000, channels: 2, tail: 2, normalize: 'none', target: -1, kbps: 256 });
  const set = (x: Partial<typeof o>) => setO({ ...o, ...x });
  const [a, b] = src === 'range' && range ? range : src === 'loop' ? [p.loop.start, p.loop.end] : [0, end];
  const refs = p.tracks.filter((x) => x.reference && !x.mute && x.clips.length), stems = p.tracks.filter((x) => x.clips.length && x.type !== 'bus' && !x.mute);
  const mb = o.format === 'wav' ? ((b - a + o.tail) * o.sampleRate * o.channels * o.bits) / 8e6 : ((b - a + o.tail) * o.kbps) / 8000;
  const run = async () => {
    setRes([]);
    try {
      const media = await gatherMedia(p), list = what === 'mix' ? [undefined] : what === 'stems' ? stems : p.tracks.filter((x) => x.id === what), out: { file: string; r: ExportResult }[] = [];
      for (const x of list) {
        const s: ExportSettings = { ...o, start: a, end: b, stemTrackId: x?.id, bypassMaster: !!x, normalize: x ? 'none' : o.normalize, meta: { title: x ? `${name} – ${x.name}` : name, artist: p.artist, genre: p.genre, date: new Date().toISOString().slice(0, 10) } };
        const r = await job(x ? t('Exporting stem {name}', { name: x.name }) : t('Exporting mix'), 'export', { project: p, media, settings: s });
        if (!r) return;
        verifyExport(r, s);
        const file = `${safe(name)}${x ? ` - ${safe(x.name)}` : ''}.${o.format}`;
        download(new Blob([r.data], { type: o.format === 'wav' ? 'audio/wav' : 'audio/mpeg' }), file);
        out.push({ file, r });
        const log: ExportLog = { id: crypto.randomUUID(), name: file, project: p.name, at: new Date().toISOString(), seconds: r.frames / s.sampleRate, bytes: r.data.byteLength, lufs: r.lufs, truePeak: r.truePeakDb, clipped: r.clipped, format: o.format === 'wav' ? `WAV ${o.bits === 32 ? '32f' : o.bits}/${o.sampleRate / 1000}` : `MP3 ${o.kbps}` };
        try { localStorage.setItem(KEY, JSON.stringify([log, ...exportLog()].slice(0, 100))); } catch { /* history is optional */ }
      }
      setRes(out);
      toast(t('Export finished and checked'), 'ok');
    } catch (e) { report(e); }
  };
  const F = ({ l, children }: { l: string; children: React.ReactNode }) => <label className="label flex flex-col gap-1">{l}{children}</label>;
  return (
    <Modal title={t('Export audio')} onClose={onClose} w={620}>
      {!end ? <Empty>{t('There is nothing on the timeline to export yet.')}</Empty> : <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          {F({ l: t('File name'), children: <input className="field" value={name} onChange={(e) => setName(e.target.value)} /> })}
          {F({ l: t('Content'), children: <select className="field" value={what} onChange={(e) => setWhat(e.target.value)}><option value="mix">{t('Full mix')}</option><option value="stems">{t('All tracks as stems ({n})', { n: stems.length })}</option>{stems.map((x) => <option key={x.id} value={x.id}>{t('Only: {name}', { name: x.name })}</option>)}</select> })}
          {F({ l: t('Range'), children: <select className="field" value={src} onChange={(e) => setSrc(e.target.value as never)}><option value="all">{t('Whole project')}</option><option value="range" disabled={!range}>{t('Selected range')}</option><option value="loop" disabled={p.loop.end <= p.loop.start}>{t('Loop region')}</option></select> })}
          {F({ l: t('Format'), children: <select className="field" value={o.format} onChange={(e) => set({ format: e.target.value as 'wav', sampleRate: e.target.value === 'mp3' && !MP3_RATES.includes(o.sampleRate) ? 48000 : o.sampleRate })}><option value="wav">{t('WAV (lossless)')}</option><option value="mp3">{t('MP3 (lossy)')}</option></select> })}
          {o.format === 'wav' ? F({ l: t('Bit depth'), children: <select className="field" value={o.bits} onChange={(e) => set({ bits: +e.target.value as 16 })}><option value={16}>16-bit PCM</option><option value={24}>24-bit PCM</option><option value={32}>32-bit float</option></select> }) : F({ l: t('Bitrate'), children: <select className="field" value={o.kbps} onChange={(e) => set({ kbps: +e.target.value })}>{[128, 192, 256, 320].map((k) => <option key={k} value={k}>{k} kbps</option>)}</select> })}
          {F({ l: t('Sample rate'), children: <select className="field" value={o.sampleRate} onChange={(e) => set({ sampleRate: +e.target.value })}>{(o.format === 'mp3' ? MP3_RATES : [44100, 48000, 88200, 96000]).map((r) => <option key={r} value={r}>{r / 1000} kHz</option>)}</select> })}
          {F({ l: t('Channels'), children: <select className="field" value={o.channels} onChange={(e) => set({ channels: +e.target.value as 1 })}><option value={2}>{t('Stereo')}</option><option value={1}>{t('Mono')}</option></select> })}
          {F({ l: t('Normalize'), children: <span className="flex gap-1"><select className="field flex-1" value={o.normalize} disabled={what !== 'mix'} onChange={(e) => set({ normalize: e.target.value as 'none', target: e.target.value === 'loudness' ? -14 : -1 })}><option value="none">{t('Off')}</option><option value="peak">{t('True peak (dBTP)')}</option><option value="loudness">{t('Loudness (LUFS)')}</option></select>{o.normalize !== 'none' && <NumField label={t('Target')} value={o.target} min={-40} max={0} d={1} onChange={(v) => set({ target: v })} />}</span> })}
        </div>
        <Slider label={t('Tail for reverb and delay')} min={0} max={10} step={0.5} unit=" s" value={o.tail} onChange={(v) => set({ tail: v })} />
        {o.normalize === 'loudness' && <Note>{t('Gain stops early if it would push true peaks above −1 dBTP. Check the current specification of the service you deliver to.')}</Note>}
        {what !== 'mix' && <Note>{t('Stems include track effects and their bus sends, and skip the master effects.')}</Note>}
        {refs.length > 0 && what === 'mix' && <Note warn>{t('Reference audio is audible in this mix: {names}. Mute it, or make sure you have the right to publish it.', { names: refs.map((x) => x.name).join(', ') })}</Note>}
        {res.map(({ file, r }) => <div key={file} className="rounded-md border border-line p-3" data-testid="export-result"><strong dir="auto">{file}</strong><p className="label">{t('{d} · {l} LUFS · true peak {p} dBTP · {c} clipped samples', { d: clock(r.frames / o.sampleRate, 1), l: fixed(r.lufs), p: fixed(r.truePeakDb), c: r.clipped })}</p>{r.clipped > 0 && <Note warn>{t('Some samples were above full scale and were clipped. Lower the master volume, add a limiter, or export 32-bit float.')}</Note>}</div>)}
        <div className="flex items-center justify-between gap-3 flex-wrap"><span className="label">{clock(b - a + o.tail)} · ~{num(mb, 1)} MB</span><div className="flex gap-2"><button type="button" className="btn" onClick={() => exportMidi()}>{t('Export MIDI')}</button><button type="button" className="btn btn-pri" disabled={b <= a} onClick={() => void run()}>{t('Export')}</button></div></div>
      </div>}
    </Modal>
  );
}
export function Exports() {
  const p = useStudio((s) => s.project), log = useMemo(exportLog, [useStudio((s) => s.exportOpen)]);
  return <div className="page"><Head title={t('Exports')} sub={t('Exports are rendered on this device by the same engine you hear, then re-opened and checked.')}>{p && <><button type="button" className="btn" onClick={() => void exportBackup(p).catch(report)}>{t('Download project backup')}</button><button type="button" className="btn btn-pri" onClick={() => S().set({ exportOpen: true })}>{t('New export')}</button></>}</Head>
    {!log.length ? <Empty>{t('No exports yet.')}</Empty> : <div className="panel overflow-x-auto"><table className="w-full text-start"><thead className="label"><tr>{['File', 'Project', 'Date', 'Format', 'Length', 'LUFS', 'dBTP', 'Size'].map((h) => <th key={h} className="p-2.5 text-start font-medium">{t(h)}</th>)}</tr></thead><tbody>{log.map((l) => <tr key={l.id} className="border-t border-line"><td className="p-2.5" dir="auto">{l.name}</td><td className="p-2.5" dir="auto">{l.project}</td><td className="p-2.5">{date(l.at)}</td><td className="p-2.5 mono">{l.format}</td><td className="p-2.5 mono">{clock(l.seconds)}</td><td className="p-2.5 mono" dir="ltr">{l.lufs === null ? '–' : fixed(l.lufs)}</td><td className="p-2.5 mono" dir="ltr">{l.truePeak === null ? '–' : fixed(l.truePeak)}{l.clipped ? ` · ${t('clipped')}` : ''}</td><td className="p-2.5 mono">{num(l.bytes / 1e6, 1)} MB</td></tr>)}</tbody></table></div>}
    <p className="label pt-3">{t('Files are saved to your downloads folder; this list only keeps their details.')}</p></div>;
}

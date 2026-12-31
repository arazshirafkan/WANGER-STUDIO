import type { AnalysisReport } from '../dsp/analysis.ts';
import type { Project } from '../model/types.ts';
import type { Suggestion } from '../state/cloud.ts';
import { fixed, t } from '../i18n/index.ts';

/** Deterministic mix advice from measurements. Every suggestion quotes the number that triggered it. */
export function adviseMix(a: AnalysisReport, p: Project): Suggestion[] {
  const out: Suggestion[] = [], B = Object.fromEntries(a.bands.map((b) => [b.name, b.db])), has = (k: string) => p.master.fx.some((f) => f.type === k && f.enabled);
  const add = (title: string, reason: string, effect: string, parameters: Suggestion['parameters'], confidence: Suggestion['confidence'], track_id: string | null = null) => out.push({ title, reason, effect, parameters, confidence, track_id });
  if (a.truePeakDb > -0.5) add(t('Peaks are close to clipping'), t('True peak is {x} dBTP. Turning the mix down leaves room for mastering.', { x: fixed(a.truePeakDb) }), 'gain', [{ id: 'gain', value: Math.round((-6 - a.truePeakDb) * 10) / 10 }], 'high');
  if (B['Low mid'] - B.Mid > 5) add(t('Low mids are building up'), t('250–500 Hz is {x} dB above the midrange.', { x: fixed(B['Low mid'] - B.Mid) }), 'eq', [{ id: 'b1F', value: 350 }, { id: 'b1G', value: -2 }, { id: 'b1Q', value: 0.9 }], 'medium');
  if (B.Sub - B.Bass > 3) add(t('Sub bass is dominant'), t('20–60 Hz is {x} dB above the bass range. Small speakers will not play it.', { x: fixed(B.Sub - B.Bass) }), 'eq', [{ id: 'hpOn', value: 1 }, { id: 'hpF', value: 32 }, { id: 'lsF', value: 60 }, { id: 'lsG', value: -2.5 }], 'medium');
  if (B.Mid - B.High > 22) add(t('The top end is dark'), t('6–12 kHz is {x} dB below the midrange.', { x: fixed(B.Mid - B.High) }), 'eq', [{ id: 'hsF', value: 8000 }, { id: 'hsG', value: 2 }], 'low');
  if (a.correlation < 0.1 && a.channels > 1) add(t('Parts may vanish in mono'), t('Stereo correlation is {x}. Narrowing the image makes mono playback safer.', { x: fixed(a.correlation, 2) }), 'stereo', [{ id: 'width', value: 80 }, { id: 'monoBelow', value: 120 }], 'high');
  if (a.crestDb > 20 && !has('compressor')) add(t('Very dynamic mix'), t('Peaks are {x} dB above the average level. Gentle bus compression can hold it together.', { x: fixed(a.crestDb) }), 'compressor', [{ id: 'threshold', value: -18 }, { id: 'ratio', value: 1.8 }, { id: 'attack', value: 30 }, { id: 'release', value: 180 }], 'low');
  if (a.integratedLufs > -9) add(t('The mix is already very loud'), t('Integrated loudness is {x} LUFS. Most services will turn it down.', { x: fixed(a.integratedLufs) }), 'gain', [{ id: 'gain', value: -3 }], 'medium');
  for (const x of p.tracks) if (x.type === 'vocal' && x.clips.length && !x.mute && !x.fx.some((f) => f.type === 'compressor')) add(t('No compression on “{name}”', { name: x.name }), t('Vocals usually need level control to stay above a full arrangement. This is a rule of thumb, not a measurement.'), 'compressor', [{ id: 'threshold', value: -24 }, { id: 'ratio', value: 3 }, { id: 'attack', value: 8 }, { id: 'release', value: 110 }, { id: 'makeup', value: 4 }], 'low', x.id);
  return out;
}
/** Exactly what may be sent to an AI provider: structure and measurements. Never audio, names, notes or file names. */
export function aiContext(p: Project, a: AnalysisReport | null) {
  return {
    tempo: p.tempo, time_signature: p.timeSig.join('/'), key: p.key.slice(0, 40), genre: p.genre.slice(0, 40),
    tracks: p.tracks.slice(0, 40).map((x) => ({ id: x.id, type: x.type, volume_db: Math.round(x.volume * 10) / 10, pan: Math.round(x.pan * 100) / 100, muted: x.mute, clips: x.clips.length, effects: x.fx.filter((f) => f.enabled).map((f) => f.type) })),
    master_effects: p.master.fx.filter((f) => f.enabled).map((f) => f.type),
    measurements: a && { integrated_lufs: r(a.integratedLufs), true_peak_dbtp: r(a.truePeakDb), crest_db: r(a.crestDb), loudness_range: r(a.loudnessRange), stereo_correlation: r(a.correlation), bands_db: Object.fromEntries(a.bands.map((b) => [b.name, r(b.db)!])) },
  };
}
const r = (n: number | null) => (n === null || !Number.isFinite(n) ? null : Math.round(n * 10) / 10);

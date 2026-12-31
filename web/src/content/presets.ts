import { newFx } from '../model/project.ts';
import type { FxInstance } from '../model/types.ts';

type Step = [type: string, params?: Record<string, number>, enabled?: boolean];
export interface ChainPreset { id: string; name: string; group: 'vocal' | 'guitar' | 'mastering' | 'cleanup'; note: string; steps: Step[]; pitch?: { amount: number; retune: number; humanize: number } }
export const buildChain = (p: ChainPreset): FxInstance[] => p.steps.map(([t, q, e]) => newFx(t, q, e ?? true));

const vox = (hp: number, mud: number, pres: number, air: number, thr: number, ratio: number, verb: Record<string, number>, delay: Record<string, number> | null, sat = 0): Step[] => [
  ['gain'], ['denoise', { amount: 10 }, false], ['eq', { hpOn: 1, hpF: hp, b1F: 280, b1G: mud, b1Q: 1.1, b3F: 3800, b3G: pres, b3Q: 0.9, hsF: 10500, hsG: air }], ['deesser', { threshold: -30 }],
  ['compressor', { threshold: thr, ratio, attack: 6, release: 90, makeup: Math.round(-thr * (1 - 1 / ratio) * 0.35) }], ...(sat ? [['saturation', { drive: sat, mix: 35 }] as Step] : []), ...(delay ? [['delay', delay] as Step] : []), ['reverb', verb], ['limiter', { ceiling: -1 }],
];
export const CHAIN_PRESETS: ChainPreset[] = [
  { id: 'v-natural', name: 'Natural Vocal', group: 'vocal', note: 'Light control, small room, no colour.', steps: vox(80, -2, 1.5, 1, -20, 2.5, { type: 0, decay: 0.7, mix: 9 }, null), pitch: { amount: 80, retune: 120, humanize: 80 } },
  { id: 'v-pop', name: 'Pop Vocal', group: 'vocal', note: 'Bright, dense and forward with plate and slap delay.', steps: vox(100, -3, 3, 3.5, -26, 4, { type: 2, decay: 1.5, mix: 16, predelay: 35 }, { sync: 7, feedback: 18, mix: 9, highCut: 5000 }, 5), pitch: { amount: 100, retune: 35, humanize: 40 } },
  { id: 'v-rap', name: 'Rap Vocal', group: 'vocal', note: 'Tight, dry and hard-compressed.', steps: vox(95, -4, 3.5, 2, -28, 5, { type: 0, decay: 0.4, mix: 5 }, null, 8), pitch: { amount: 100, retune: 10, humanize: 10 } },
  { id: 'v-acoustic', name: 'Acoustic Vocal', group: 'vocal', note: 'Open top end and a gentle hall.', steps: vox(75, -1.5, 1, 2, -18, 2, { type: 1, decay: 1.7, mix: 13 }, null), pitch: { amount: 70, retune: 160, humanize: 90 } },
  { id: 'v-rock', name: 'Rock Vocal', group: 'vocal', note: 'Midrange push with audible saturation.', steps: vox(110, -3, 4, 1, -26, 6, { type: 2, decay: 1.1, mix: 11 }, { sync: 0, time: 95, feedback: 5, mix: 10 }, 13), pitch: { amount: 80, retune: 70, humanize: 60 } },
  { id: 'v-warm', name: 'Warm Vocal', group: 'vocal', note: 'Fuller low mids, softened top.', steps: vox(65, 1.5, 0.5, -1.5, -22, 3, { type: 1, decay: 1.4, mix: 11, damping: 3500 }, null, 7) },
  { id: 'v-bright', name: 'Bright Vocal', group: 'vocal', note: 'Extra air for dark recordings.', steps: vox(110, -3.5, 3, 5.5, -22, 3, { type: 2, decay: 1.2, mix: 11 }, null) },
  { id: 'v-radio', name: 'Radio Vocal', group: 'vocal', note: 'Band-limited telephone effect.', steps: [['eq', { hpOn: 1, hpF: 450, hpQ: 1.2, b2F: 1700, b2G: 6, lpOn: 1, lpF: 3300, lpQ: 1.1 }], ['compressor', { threshold: -30, ratio: 8, makeup: 8 }], ['saturation', { drive: 18, mix: 70 }], ['limiter', { ceiling: -2 }]] },
  { id: 'v-dry', name: 'Dry Vocal', group: 'vocal', note: 'Cleanup and level control only.', steps: [['eq', { hpOn: 1, hpF: 85, b1G: -2 }], ['deesser'], ['compressor', { threshold: -22, ratio: 3, makeup: 4 }], ['limiter']] },
  { id: 'v-ambient', name: 'Ambient Vocal', group: 'vocal', note: 'Long hall and wide echoes.', steps: vox(140, -4, 1, 2, -22, 3, { type: 1, decay: 6, mix: 42, predelay: 60, width: 130 }, { sync: 3, pingpong: 1, feedback: 45, mix: 24, highCut: 4000 }) },

  { id: 'g-clean', name: 'Clean Studio', group: 'guitar', note: 'Clean amp, light chorus, 1x12.', steps: [['gate', { threshold: -60 }], ['compressor', { threshold: -24, ratio: 3, makeup: 5 }], ['amp', { model: 0, gain: 3, bass: 5, mid: 5, treble: 6 }], ['cabinet', { model: 0 }], ['chorus', { mix: 25 }], ['reverb', { type: 0, decay: 1, mix: 14 }]] },
  { id: 'g-blues', name: 'Edge of Breakup', group: 'guitar', note: 'Overdrive into a barely driven combo.', steps: [['overdrive', { drive: 14, level: -6 }], ['amp', { model: 1, gain: 2.5, mid: 6 }], ['cabinet', { model: 1 }], ['reverb', { type: 2, decay: 1.4, mix: 16 }]] },
  { id: 'g-crunch', name: 'Rock Crunch', group: 'guitar', note: 'Classic rhythm drive.', steps: [['gate', { threshold: -52 }], ['amp', { model: 1, gain: 6, bass: 5, mid: 6.5, treble: 6, presence: 6 }], ['cabinet', { model: 2 }], ['eq', { hpOn: 1, hpF: 80 }]] },
  { id: 'g-metal', name: 'Tight High Gain', group: 'guitar', note: 'Gate, tightening drive, high-gain amp.', steps: [['gate', { threshold: -44, release: 60 }], ['overdrive', { drive: 6, tone: 7000, level: 0 }], ['amp', { model: 2, gain: 6, bass: 6, mid: 3.5, treble: 6, presence: 6.5 }], ['cabinet', { model: 2, micPos: 15 }], ['eq', { hpOn: 1, hpF: 95, b2F: 700, b2G: -2, lpOn: 1, lpF: 9500 }]] },
  { id: 'g-lead', name: 'Singing Lead', group: 'guitar', note: 'Sustaining lead with quarter-note delay.', steps: [['gate', { threshold: -50 }], ['overdrive', { drive: 16, level: -4 }], ['amp', { model: 2, gain: 5, mid: 7, treble: 5 }], ['cabinet', { model: 2, micPos: 35 }], ['delay', { sync: 4, feedback: 32, mix: 20, highCut: 4500 }], ['reverb', { type: 1, mix: 16 }]] },
  { id: 'g-fuzz', name: 'Vintage Fuzz', group: 'guitar', note: 'Fuzz into a clean amp.', steps: [['fuzz', { drive: 34 }], ['amp', { model: 0, gain: 4 }], ['cabinet', { model: 1 }], ['phaser', { mix: 25 }]] },
  { id: 'g-acoustic', name: 'Acoustic Polish', group: 'guitar', note: 'For microphone-recorded acoustic guitar; no amp.', steps: [['eq', { hpOn: 1, hpF: 75, b1F: 220, b1G: -3, b2F: 1600, b2G: -1, hsF: 9000, hsG: 3 }], ['compressor', { threshold: -22, ratio: 2.5, attack: 20, makeup: 3 }], ['reverb', { type: 0, decay: 1.1, mix: 13 }]] },
  { id: 'g-bass', name: 'Bass DI', group: 'guitar', note: 'Compressed bass amp with an 8x10.', steps: [['compressor', { threshold: -24, ratio: 4, attack: 15, makeup: 6 }], ['amp', { model: 3, gain: 4, bass: 6, treble: 4 }], ['cabinet', { model: 3, mix: 70 }]] },
  { id: 'g-ambient', name: 'Ambient Swell', group: 'guitar', note: 'Wide delays and a long hall.', steps: [['compressor', { threshold: -28, ratio: 4, makeup: 7 }], ['amp', { model: 0, gain: 2.5 }], ['cabinet', { model: 1 }], ['chorus', { mix: 40 }], ['delay', { sync: 3, pingpong: 1, feedback: 55, mix: 38 }], ['reverb', { type: 1, decay: 7, mix: 42 }]] },

  ...([
    ['Streaming', 'Balanced starting point with moderate density.', { lo: 0, mid: 0, hi: 1 }, -16, 2, 3, 100, 3, -1],
    ['Pop', 'Bright, controlled lows.', { lo: 0.5, mid: -0.5, hi: 2 }, -18, 2.5, 5, 108, 5, -1],
    ['Rock', 'Midrange energy and saturation.', { lo: 0.5, mid: 1, hi: 1 }, -17, 2.5, 7, 100, 4.5, -1],
    ['Hip-Hop', 'Heavier low end kept mono.', { lo: 2, mid: -1, hi: 1.5 }, -16, 2.5, 5, 105, 5, -1],
    ['Electronic', 'Wide top, solid mono bass, loud.', { lo: 1.5, mid: -1, hi: 2 }, -18, 3, 5, 115, 6, -1],
    ['Acoustic', 'Minimal processing, dynamics kept.', { lo: 0, mid: 0, hi: 1 }, -14, 1.5, 0, 100, 1, -1],
    ['Podcast', 'Speech levelling, mono-safe.', { lo: -2, mid: 1.5, hi: 1 }, -24, 3.5, 2, 60, 5, -1.5],
    ['Vocal', 'A cappella and vocal-led material.', { lo: -1, mid: 0.5, hi: 1.5 }, -18, 2, 2, 100, 2.5, -1],
    ['Instrumental', 'Neutral tone, slightly wider.', { lo: 0.5, mid: 0, hi: 1 }, -16, 1.8, 2, 108, 2.5, -1],
  ] as const).map(([name, note, e, thr, ratio, sat, width, drive, ceiling]): ChainPreset => ({
    id: `m-${name}`, name, group: 'mastering', note,
    steps: [['gain'], ['eq', { hpOn: 1, hpF: 25 }], ['eq', { lsF: 90, lsG: e.lo, b2F: 1000, b2G: e.mid, b2Q: 0.6, hsF: 9500, hsG: e.hi }], ['compressor', { threshold: thr, ratio, attack: 30, release: 180, knee: 10, makeup: 1 }], ['saturation', { drive: sat, mix: sat ? 25 : 0 }, sat > 0], ['stereo', { width, monoBelow: name === 'Acoustic' ? 20 : 110 }], ['limiter', { drive, ceiling, release: 120 }]],
  })),

  { id: 'c-speech', name: 'Speech Clean-up', group: 'cleanup', note: 'Hum, noise, sibilance and level for spoken voice.', steps: [['dehum', { harmonics: 4 }], ['denoise', { amount: 16, sensitivity: 1.8 }], ['eq', { hpOn: 1, hpF: 90, b1F: 300, b1G: -2.5, b3F: 3500, b3G: 3 }], ['deesser'], ['compressor', { threshold: -26, ratio: 3.5, attack: 5, release: 150, makeup: 6 }], ['limiter', { ceiling: -1.5 }]] },
  { id: 'c-hiss', name: 'Hiss Reduction', group: 'cleanup', note: 'Spectral noise reduction only.', steps: [['denoise', { amount: 14, sensitivity: 1.6 }]] },
  { id: 'c-hum', name: 'Mains Hum', group: 'cleanup', note: 'Notches the mains frequency and its harmonics.', steps: [['dehum', { harmonics: 8 }]] },
];
export const presetsFor = (g: ChainPreset['group']) => CHAIN_PRESETS.filter((p) => p.group === g);

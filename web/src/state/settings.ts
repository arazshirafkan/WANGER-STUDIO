import { create } from 'zustand';
import type { InputOptions } from '../engine/client.ts';

export type Lang = 'en' | 'fa';
export type ActionId = 'play' | 'record' | 'stop' | 'home' | 'loop' | 'metronome' | 'undo' | 'redo' | 'save' | 'split' | 'duplicate' | 'delete' | 'group' | 'toolSelect' | 'toolSplit' | 'toolAuto' | 'zoomIn' | 'zoomOut' | 'mute' | 'solo' | 'marker';
export const DEFAULT_KEYS: Record<ActionId, string> = {
  play: 'Space', record: 'KeyR', stop: 'Period', home: 'Home', loop: 'KeyL', metronome: 'KeyC', undo: 'Mod+KeyZ', redo: 'Mod+Shift+KeyZ', save: 'Mod+KeyS', split: 'KeyS', duplicate: 'Mod+KeyD',
  delete: 'Delete', group: 'Mod+KeyG', toolSelect: 'Digit1', toolSplit: 'Digit2', toolAuto: 'Digit3', zoomIn: 'Equal', zoomOut: 'Minus', mute: 'KeyM', solo: 'KeyO', marker: 'KeyK',
};
export const ACTION_NAMES: Record<ActionId, string> = {
  play: 'Play / pause', record: 'Record', stop: 'Stop', home: 'Return to start', loop: 'Loop', metronome: 'Metronome', undo: 'Undo', redo: 'Redo', save: 'Save version', split: 'Split at playhead', duplicate: 'Duplicate',
  delete: 'Delete', group: 'Group / ungroup', toolSelect: 'Select tool', toolSplit: 'Split tool', toolAuto: 'Automation tool', zoomIn: 'Zoom in', zoomOut: 'Zoom out', mute: 'Mute track', solo: 'Solo track', marker: 'Add marker',
};
export const comboOf = (e: KeyboardEvent) => `${e.ctrlKey || e.metaKey ? 'Mod+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.altKey ? 'Alt+' : ''}${e.code}`;
export const showCombo = (c: string) => c.replace('Mod', navigator.platform?.startsWith('Mac') ? '⌘' : 'Ctrl').replace(/Key|Digit/g, '').replace('Equal', '=').replace('Minus', '−').replace('Period', '.');

export interface Settings {
  lang: Lang; keys: Record<ActionId, string>; input: InputOptions; recordOffsetMs: number; a4: number; favoriteFx: string[]; favoriteSounds: string[]; aiConsent: boolean; doneLessons: string[];
}
const DEF: Settings = {
  lang: 'en', keys: DEFAULT_KEYS, input: { stereo: false, gainDb: 0, echoCancellation: false, noiseSuppression: false, autoGain: false }, recordOffsetMs: 0, a4: 440, favoriteFx: [], favoriteSounds: [], aiConsent: false, doneLessons: [],
};
const KEY = 'wanger.settings';
function load(): Settings {
  try { const s = JSON.parse(localStorage.getItem(KEY) ?? '{}'); return { ...DEF, ...s, keys: { ...DEFAULT_KEYS, ...s.keys }, input: { ...DEF.input, ...s.input } }; } catch { return DEF; }
}
export const useSettings = create<Settings & { set: (p: Partial<Settings>) => void }>((set, get) => ({
  ...load(),
  set: (p) => { set(p); const { set: _s, ...rest } = get(); try { localStorage.setItem(KEY, JSON.stringify(rest)); } catch { /* private mode: settings last for the session */ } },
}));

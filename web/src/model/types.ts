import type { FxData } from '../dsp/effects.ts';
import type { CorrectionSettings, PitchNote } from '../dsp/pitch.ts';

export const FORMAT_VERSION = 1;
export type ProjectStatus = 'DRAFT' | 'IN_PROGRESS' | 'IN_REVIEW' | 'READY_TO_EXPORT' | 'COMPLETED' | 'ARCHIVED';
export type TrackType = 'audio' | 'vocal' | 'guitar' | 'instrument' | 'drum' | 'bus';

export interface FxInstance { id: string; type: string; enabled: boolean; params: Record<string, number>; data?: FxData }
export interface AutoPoint { t: number; v: number; /** -1..1 shape of the segment to the next point */ c?: number }
/** target: volume | pan | send:<busId> | fx:<fxId>:<param>. Point times are seconds. */
export interface AutoLane { id: string; target: string; enabled: boolean; points: AutoPoint[] }
export interface Send { busId: string; level: number; pre?: boolean }

export interface PitchEdit { /** media the notes were analysed on */ source: string; settings: CorrectionSettings; notes: PitchNote[] }
/** Describes how a derived media asset was produced from the original recording. */
export interface Derivation { originalMediaId: string; originalOffset: number; originalDuration: number; steps: string[]; pitch?: PitchEdit; stretch?: number }

interface ClipBase { id: string; name: string; start: number; duration: number; gain: number; muted?: boolean; groupId?: string; color?: string }
export interface AudioClip extends ClipBase {
  kind: 'audio'; mediaId: string; /** seconds into the media */ offset: number; fadeIn: number; fadeOut: number;
  /** When set, the source window [offset, offset+loopLength) repeats. */ loopLength?: number;
  derived?: Derivation; /** Hear the original instead of the processed audio (A/B). */ bypassProcessing?: boolean;
}
export interface MidiNote { id: string; pitch: number; /** beats from clip start */ start: number; dur: number; vel: number }
export interface DrumPattern { steps: number; stepsPerBeat: number; swing: number; rows: Record<number, number[]> }
export interface MidiClip extends ClipBase {
  kind: 'midi'; notes: MidiNote[]; /** beats; repeat the content */ loopBeats?: number; pattern?: DrumPattern;
}
export type Clip = AudioClip | MidiClip;

export interface Take { id: string; name: string; mediaId: string; start: number; duration: number; createdAt: string }
export type InstrumentType = 'synth' | 'keys' | 'piano' | 'sampler' | 'drums';
export interface Instrument { type: InstrumentType; params: Record<string, number>; preset?: string; mediaId?: string; pads?: Record<number, string> }

export interface Track {
  id: string; type: TrackType; name: string; color: string; volume: number; pan: number; mute: boolean; solo: boolean;
  armed: boolean; monitor: boolean; output: string; sends: Send[]; fx: FxInstance[]; automation: AutoLane[];
  clips: Clip[]; takes: Take[]; instrument?: Instrument; /** reference audio is flagged so it is never mistaken for user work */ reference?: boolean;
}
export interface MediaRef { id: string; name: string; duration: number; sampleRate: number; channels: number; hash?: string; source: 'import' | 'recording' | 'derived' | 'library' | 'reference'; license?: string; bytes?: number }
export interface Marker { id: string; t: number; name: string; /** arrangement section length in seconds */ length?: number; color?: string }
export interface MetronomeSettings { on: boolean; volume: number; subdivision: number; countInBars: number; accents: number[] }

export interface Project {
  id: string; formatVersion: number; name: string; artist: string; genre: string; description: string; key: string; status: ProjectStatus;
  contributors: string[]; artwork?: string; tempo: number; timeSig: [number, number]; createdAt: string; modifiedAt: string; revision: number;
  tracks: Track[]; master: { volume: number; fx: FxInstance[]; automation: AutoLane[] }; media: Record<string, MediaRef>; markers: Marker[];
  loop: { on: boolean; start: number; end: number }; metronome: MetronomeSettings; reference?: { mediaId: string; gainDb: number };
  cloud?: { projectId: string; revision: number };
}

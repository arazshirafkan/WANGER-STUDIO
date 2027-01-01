# Product requirements and status

Status words are defined in [PROJECT_AUDIT.md](PROJECT_AUDIT.md).

## Minimum product

| Requirement | Status |
|---|---|
| Create an account | VERIFIED |
| Create a project | VERIFIED |
| Import audio | VERIFIED (WAV end to end; MP3, FLAC, OGG, M4A depend on the browser's decoder and are IMPLEMENTED) |
| Record a microphone | VERIFIED with Chromium's simulated device; no physical microphone was available |
| Multiple tracks | VERIFIED |
| Move, trim, split, loop, fade, group clips | VERIFIED |
| Waveforms from real samples | VERIFIED |
| Playback control | VERIFIED |
| Volume and pan | VERIFIED |
| EQ, compression, reverb, delay | VERIFIED by measurement |
| Save and reopen | VERIFIED |
| Export WAV | VERIFIED (16, 24, 32-bit float; read back by our decoder and by ffmpeg) |

## Workspaces

| Workspace | Status | Notes |
|---|---|---|
| Dashboard, Projects | VERIFIED | Details, duplicate, archive, versions, backup, delete by typing the name |
| Studio | VERIFIED | Timeline, mixer, inspector, sound browser |
| Recordings | VERIFIED | Takes, loop takes, recovery after a crash |
| Vocal Studio | VERIFIED | Chains, pitch editor, clean-up suggestions |
| Guitar Studio | VERIFIED / IMPLEMENTED | Tuner, amp, cabinet and chords tested; practice and cover screens opened in tests but not scripted in depth |
| Beat and MIDI | VERIFIED | Sequencer, piano roll, MIDI files; hardware MIDI input is IMPLEMENTED, not tested with a device |
| Effects and Plugins | VERIFIED | 22 built-in effects; no third-party plugins |
| Mixing, Mastering | VERIFIED | |
| AI Music Assistant | PARTIALLY_IMPLEMENTED | Local measurement-based advice VERIFIED; live provider calls BLOCKED (no key) |
| Samples and Sounds | VERIFIED | 30 generated sounds |
| Collaboration | VERIFIED | Asynchronous; no simultaneous live editing |
| Exports | VERIFIED | |
| Tutorials | IMPLEMENTED | 12 original lessons in both languages; exercises not scripted in tests |
| Settings | VERIFIED / IMPLEMENTED | Language switch tested; shortcut editing not |

## Not implemented

VST, AU or AAX plugins · AI music or voice generation (interface only described, see [AI_MUSIC_ASSISTANT.md](AI_MUSIC_ASSISTANT.md)) · Wanger ecosystem adapters · password reset and email verification · invitation emails · tempo map · sidechain.

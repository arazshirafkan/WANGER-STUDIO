# Guitar Studio

| Tool | Notes | Status |
|---|---|---|
| Tuner | 13 tunings for guitar, 7-string, bass and ukulele; reference A adjustable; reference tones | VERIFIED |
| Tones | Nine chains from clean to high gain, acoustic and bass | VERIFIED (processing) |
| Amp and cabinet | Four amps, four cabinets, microphone position, your own impulse response | VERIFIED |
| Recording | Dry signal is recorded; the tone stays editable | VERIFIED (shared recorder) |
| Practice | Metronome, looping, speed trainer | IMPLEMENTED |
| Chords and scales | Shapes computed for any tuning | VERIFIED: every shape for 12 chord types × 12 roots × all tunings contains only chord tones |
| Cover workflow | Import reference, find tempo and key, slow down, record, balance | IMPLEMENTED |

Playing through the amp live adds the audio device's latency plus 32 samples in the amp. Use headphones; the browser's own delay varies and can be too long for fast playing, mostly on Windows and Bluetooth devices.

**Reference audio.** An imported song is stored as *reference*, has its own badge, and an export warns while it is still audible. The app gives no rights to the song; see [COPYRIGHT_AND_LICENSING.md](COPYRIGHT_AND_LICENSING.md).

Chord shapes are found by a playability score and may differ from the shapes guitarists usually learn. There is no tablature editor and no automatic transcription.

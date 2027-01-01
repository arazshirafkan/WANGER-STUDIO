# Audio engine

Stereo, 32-bit float buffers with 64-bit filter state, at the device's sample rate. Media is resampled to that rate on load (48 zero-crossing windowed sinc).

**Signal path:** clips or instrument → track gain and effect chain → fader, pan → output (bus or master), plus sends → master chain → output.

| Behaviour | Detail | Status |
|---|---|---|
| Clip timing | Sample-accurate start, offset, loop; splitting plays back bit-identically | VERIFIED |
| Latency compensation | Parallel paths are delayed to match the slowest; exports start on time | VERIFIED |
| Bypass | Keeps an effect's latency, so timing does not jump | VERIFIED |
| Pan | 0 dB centre, +3 dB at the extremes | VERIFIED |
| Buses and sends | Routing loops are refused in the editor and silenced in the engine | VERIFIED |
| Automation | Linear between points, for volume, pan, sends and effect parameters | VERIFIED |
| Looping | Sample-accurate | VERIFIED |
| Metronome | Beat-accurate with count-in; never exported | VERIFIED |
| Recording | Captured in the worklet with timeline positions, written to disk while recording | VERIFIED |
| Export | Same engine, offline, deterministic | VERIFIED |

## Recording latency

Latency is never zero. A take is moved earlier by what the browser reports (base, output and input latency) plus the engine's own live latency. Browsers can report it wrongly; a manual offset in milliseconds is in Recordings. There is no automatic loopback calibration.

## Cost

One effect, stereo, 48 kHz, as a share of one CPU core (measured in Node on the build container, noise input):

| Effect | % | Latency (samples) |
|---|---|---|
| Gain, gate, stereo imager | 0.05 | 0 |
| EQ | 0.24 | 0 |
| Compressor | 0.42 | 0 |
| De-esser | 0.54 | 0 |
| Reverb | 0.67 | 0 |
| Limiter | 0.82 | 200 |
| Cabinet | 1.3 | 0 |
| Noise reduction | 2.2 | 2048 |
| Saturation, overdrive, fuzz | 2.7–3.1 | 16 |
| Distortion | 6.1 | 16 |
| Amp | 8.7 | 32 |

The 21-second demo song (5 tracks, 48 kHz) renders in about 1.8 s. These figures describe one machine. No dropout or long-session soak test has been done on real devices.

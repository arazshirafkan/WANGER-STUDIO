# Vocal Studio

| Tool | Status |
|---|---|
| Recording with level advice, takes, loop takes | VERIFIED |
| Ten chains: Natural, Pop, Rap, Acoustic, Rock, Warm, Bright, Radio, Dry, Ambient | VERIFIED (application); sound judged by measurement only |
| Pitch analysis and note editor | VERIFIED |
| Pitch correction | VERIFIED |
| Clean-up suggestions: gaps, breaths, plosives, clicks, clipping, level | VERIFIED (detection) / IMPLEMENTED (each action) |
| Spectral editor | VERIFIED (processing) / IMPLEMENTED (drawing tool) |

## Pitch correction

The clip is analysed, split into notes and shown against the chosen key and scale. Amount, speed and vibrato can be set, and each note can be dragged. Correction is rendered when you press *Apply*; it does not run live while recording.

End-to-end measurement: a synthetic sung line, off by 34 to 40 cents, came back from an exported file within 1 cent of each target note. The test requires less than 8. Real voices, especially breathy, distorted or doubled ones, will track less well, and large shifts sound processed.

## Clean-up

The checker lists what it found with the measured value, and nothing changes until you accept an item. Detection thresholds are heuristics: breaths and plosives are likely positions, not certainties.

Clip edits are non-destructive. The original recording is kept, can be compared with the processed version, and can be restored.

Vocal clean-up and voice enhancement are separate from mastering by design: they act on a track or clip, mastering on the whole mix.

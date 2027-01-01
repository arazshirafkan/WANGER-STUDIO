# DSP

All processing is original TypeScript in `web/src/dsp`. Figures are limits asserted by automated tests on synthetic signals, not listening-test results.

| Processor | Method | Checked |
|---|---|---|
| Parametric EQ | RBJ biquads, high- and low-pass, two shelves, three bells | Measured response equals the drawn curve; flat setting is transparent |
| Compressor | Feed-forward, log domain, soft knee | Static curve, gain reduction, attack |
| Limiter | 4 ms look-ahead, 4× true-peak detection | Ceiling never exceeded; transparent below it |
| Gate, de-esser | Hysteresis gate; split band, 4th-order Linkwitz-Riley | Opens and closes; acts only when sibilance is present |
| Saturation, overdrive, distortion, fuzz | 4× oversampled waveshaping | Harmonic pattern; distortion aliasing at least 60 dB down |
| Amp, cabinet | Two oversampled gain stages with tone stack; partitioned convolution with generated or user impulse response | Gain behaviour, frequency response, user IR |
| Delay, reverb | Tempo-synced delay; algorithmic reverb | Echo timing and feedback; RT60 |
| Chorus, flanger, phaser, tremolo, wah | Modulated delay, all-pass and filters | Stability and decay only; no measurement of sound character |
| Noise reduction | 2048-point spectral gain with learned or adaptive profile | Noise falls, tone kept, 0 dB setting reconstructs the input |
| Hum removal | Harmonic notches | Hum at least 28 dB down |
| Pitch detection | YIN with confidence | Within 3 cents on synthetic voice; tuner within 2 cents |
| Pitch correction | Pitch-synchronous overlap-add with optional formant preservation | See [VOCAL_STUDIO.md](VOCAL_STUDIO.md) |
| Stretch and transpose | Waveform-similarity overlap-add, resampling | Duration and pitch change independently |
| Loudness | ITU-R BS.1770-4, EBU R128 gating and range | Within 0.1 LU of ffmpeg |
| True peak | 4× interpolation | Within 0.3 dB of ffmpeg; up to 0.5 dB low on full-band white noise |
| WAV | 16, 24-bit (TPDF dither), 32-bit float | Within one quantisation step; opened by ffmpeg |

## Known limits

- EQ bells narrow near the Nyquist frequency (normal for this filter design).
- Time stretching has audible artefacts on dense or percussive music, more so beyond about ±25 %.
- Pitch tools expect one voice at a time. Chords are not supported.
- Tempo and key are estimates, shown with a confidence and editable by hand.
- Amp and cabinet are generic designs. They do not reproduce any named product.

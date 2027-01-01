# Known limitations

## Verification gaps

- Recording was tested with a simulated microphone. Real interfaces, latency and clock drift were not.
- Only Chromium was tested. Firefox, Safari and real phones were not.
- Sound quality was measured, never judged by listeners.
- Live AI providers, live S3 or R2, and the compose file were not exercised.
- No long-session, large-project or server load test.

## Audio

- One tempo and time signature per project. No sidechain, track freeze or ripple edit.
- Notes already sounding before the playhead are not picked up when playback starts.
- Pitch correction is applied to clips, not live. Single voices only.
- Recording latency relies on the browser's report plus a manual offset. No automatic calibration.
- Each recording captures one input, mono or stereo, onto one track.
- The whole project's audio is held in memory, twice while playing. Roughly 23 MB per stereo minute and copy at 48 kHz; long multitrack sessions can exhaust a phone or a small laptop.
- Import depends on the browser's decoder. Files over 1 GB are refused.
- VST, AU and AAX plugins cannot run in a browser and are not supported. There is no third-party plugin format.

## Product

- Collaboration is asynchronous. People save versions; they do not see each other's edits live, and conflicts are resolved by choosing a version, not by merging.
- Comparing versions lists what changed; it does not play both side by side.
- No email is sent. Invitation codes must be passed on by the inviter. No address verification or password reset.
- Cloud versions and audit records are kept forever.
- Wanger ecosystem adapters, AI generation and payments do not exist.
- The Persian text has not been proofread by a second native speaker.

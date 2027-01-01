# Testing

| Suite | Command | Covers |
|---|---|---|
| Engine, DSP, model, translations | `cd web && npm test` | 186 tests. Measures gain, frequency response, pitch, latency, loudness. Compares loudness, true peak and WAV files with ffmpeg when installed |
| API | `cd api && pytest` | 63 tests on real PostgreSQL: accounts, roles, isolation, conflicts, uploads, AI adapters against simulated services, S3 against moto |
| End to end | `cd web && npm run e2e -- --trace off` | 13 tests in Chromium with the built app, real server and database |
| Types, lint, migrations | `npm run build`, `ruff check`, `ruff format --check`, `alembic check` | |

CI (`.github/workflows/ci.yml`) runs all of these and builds the container image.

Needed locally: PostgreSQL on 127.0.0.1:5432 with user and password `wanger`, databases `wanger_test` and `wanger_e2e` (**both are wiped**), a built web app, and Chromium for Playwright.

## End-to-end scenarios

1. **A song from account to WAV**: account, project, tempo and time signature, three imports, microphone take, move and trim, EQ, compressor, volume, pan, pitch correction, vocal and guitar chains, upload, reopen, export, decode and measure the file, and check that outsiders cannot reach the project or its audio.
2. Recording: several takes and reload, recovery after a closed tab, refused microphone, missing microphone, tuner.
3. Playback and meters, undo, mute; sequencer, mastering, mix check, MP3; backup after deletion; two people sharing; every workspace in both languages with right-to-left layout; phone size; automated accessibility check (WCAG 2 A and AA rules, serious and critical).

Test audio is synthetic. No test calls a paid service.

## Not covered

Physical microphones, interfaces and MIDI keyboards · Firefox, Safari, real phones · long sessions and large projects · listening tests · screen-reader use by people · live AI and S3 services · load on the server.

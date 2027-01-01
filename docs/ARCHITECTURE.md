# Architecture

```
Browser                                              Server (optional)
┌───────────────────────────────────────────┐        ┌──────────────────────────┐
│ React UI ── state (Zustand, undo) ── model │        │ FastAPI  /api/v1         │
│      │              │                      │ HTTPS  │  auth, roles, versions   │
│      │         IndexedDB ──── cloud.ts ────┼───────▶│  media, comments, AI     │
│      ▼                                     │        │   │         │        │   │
│ engine/client ─▶ AudioWorklet: Engine ─▶ 🔊 │        │ Postgres  storage   AI   │
│      └─────────▶ Web Worker: same Engine   │        │          (disk/S3) provider
│                   export, pitch, analysis  │        └──────────────────────────┘
└───────────────────────────────────────────┘
```

- **Model** (`web/src/model`). Every edit returns a new project; the previous one stays valid, which is what undo relies on.
- **Engine** (`web/src/engine/engine.ts`). Has no browser dependency. The worklet plays it in real time, a worker renders exports, Vitest runs it in Node.
- **Storage** (`web/src/storage`). IndexedDB holds projects, versions, original media, unfinished recordings, presets and the sound library. Changes are saved automatically; restore points are kept as versions.
- **Server**. Stores append-only project versions and immutable audio files, and enforces roles. It never renders audio. The container also serves the built web app, so the browser talks to a single origin and no CORS permission exists.
- **Conflicts**. A save names the revision it started from. If someone saved in between, the server answers 409 and the user chooses; nothing is overwritten.

Real-time rules followed in the worklet: fixed 128-frame blocks, buffers allocated up front for the audio path, no locks or network, and effect chains that sleep after 5 seconds of silence. An effect that produces a non-finite value is reset.

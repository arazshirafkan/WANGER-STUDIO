# Project audit

**Starting state.** The repository was empty: no files, no commits, no branches. Nothing existed to preserve or migrate, so the stack was chosen from scratch.

**Decisions**

| Decision | Reason |
|---|---|
| One pure TypeScript engine for playback, export and tests | An export is produced by the same code the user hears, and the code can be measured outside a browser |
| AudioWorklet instead of native Web Audio nodes | Sample-accurate clips, latency compensation, and effects whose output can be tested |
| Local-first storage (IndexedDB) | Editing must not depend on a server, an account or AI |
| Project as one versioned JSON document | Undo, backup, cloud versions and comparison all work on the same value |
| FastAPI, PostgreSQL, SQLAlchemy, Alembic | Requested stack |
| Audio in object storage, never in the database | Requested rule |

**Status words used in these documents**

- **VERIFIED**: implemented, and an automated test that was run checks the behaviour.
- **IMPLEMENTED**: implemented and used by hand or indirectly in tests, without a direct test.
- **PARTIALLY_IMPLEMENTED**, **NOT_IMPLEMENTED**.
- **BLOCKED**: needs a credential, device or service that was not available.

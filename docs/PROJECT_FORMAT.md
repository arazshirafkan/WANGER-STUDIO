# Project format

A project is one JSON document, `formatVersion` 1, defined in `web/src/model/types.ts`.

```
Project  id, name, artist, genre, key, status, tempo, timeSig, revision
├ tracks[]   type, volume, pan, output, sends[], fx[], automation[], clips[], takes[], instrument
│  ├ audio clip   mediaId, start, offset, duration, fades, gain, loopLength, derived
│  └ MIDI clip    notes[] in beats, or a drum pattern
├ master     volume, fx[], automation[]
├ media{}    id → name, duration, sample rate, channels, SHA-256, source, licence
└ markers[], loop, metronome, reference
```

- Clip positions are in seconds, MIDI notes in beats. Changing the tempo moves MIDI with the bars and leaves audio in place.
- `derived` names the original media and the steps applied, so processing can be compared and undone.
- Audio is never inside the document, only referenced by id.
- Reading sanitises everything: unknown fields are dropped, numbers clamped, routing loops removed. A document from a newer format version is refused instead of being damaged.

**Backup (`.wanger`).** A ZIP with `project.json` and `media/<id>` files exactly as imported. Checksums are verified on restore and damaged files are named.

**Status values:** `DRAFT`, `IN_PROGRESS`, `IN_REVIEW`, `READY_TO_EXPORT`, `COMPLETED`, `ARCHIVED`.

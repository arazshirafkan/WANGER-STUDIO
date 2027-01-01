# Database

PostgreSQL 16, SQLAlchemy 2, Alembic. The schema is in `api/migrations`; CI fails if the models and migrations differ.

| Table | Purpose |
|---|---|
| `users` | Account, argon2id password hash |
| `sessions` | SHA-256 of each session token, expiry |
| `throttles` | Attempt counters, keyed by hash |
| `projects` | Owner, name, status, tempo, current revision |
| `project_versions` | Append-only documents (JSONB), one per save, with author and label |
| `project_members` | Role of each person in each project |
| `invitations` | Address, role, hash of the secret code, expiry |
| `media` | Name, type, size, SHA-256 and storage key. **The audio itself is in object storage** |
| `comments` | Text, track, time, thread, resolved, review requests |
| `ai_runs` | Provider, model, tokens, outcome. No text |
| `audit_logs` | Who did what and when. No secrets, no content |

Saves and deletes lock the project row, so two people saving at once produce one success and one conflict (tested in parallel). Uploads lock the owner row for the storage quota.

Versions and audit rows are never pruned automatically. Each save stores the full document, so a retention policy is needed before heavy use.

Back up the database and the media storage together; a project needs both.

# API

Base path `/api/v1`. Interactive schema at `/api/docs`. All routes except register, login and health need the session cookie.

- **Writes** need the header `X-Wanger-Client: <any>` (see [SECURITY.md](SECURITY.md)).
- **Errors** are `{"detail": ...}`: 401 not signed in, 403 role too low, 404 missing **or not yours**, 409 conflict, 413 too large, 415 not audio, 422 invalid, 429 too many attempts.
- **Saving**: `PUT /projects/{pid}` sends the document with the revision it is based on. A different current revision gives 409 and changes nothing. Each save adds a version.
- **Invitations** return the secret code once. Accepting needs the code and an account with the invited address. The server sends no email.

| Method | Path |
|---|---|
| POST | `/auth/register` |
| POST | `/auth/login` |
| POST | `/auth/logout` |
| GET | `/auth/me` |
| DELETE | `/auth/me` |
| GET | `/projects` |
| POST | `/projects` |
| GET | `/projects/{pid}` |
| PUT | `/projects/{pid}` |
| DELETE | `/projects/{pid}` |
| GET | `/projects/{pid}/versions` |
| GET | `/projects/{pid}/versions/{rev}` |
| POST | `/projects/{pid}/versions/{rev}/restore` |
| GET | `/projects/{pid}/media` |
| POST | `/projects/{pid}/media` |
| GET | `/projects/{pid}/media/{client_id}/content` |
| GET | `/projects/{pid}/members` |
| PATCH | `/projects/{pid}/members/{uid}` |
| DELETE | `/projects/{pid}/members/{uid}` |
| GET | `/projects/{pid}/invitations` |
| POST | `/projects/{pid}/invitations` |
| DELETE | `/projects/{pid}/invitations/{iid}` |
| POST | `/invitations/preview` |
| POST | `/invitations/accept` |
| GET | `/projects/{pid}/comments` |
| POST | `/projects/{pid}/comments` |
| PATCH | `/projects/{pid}/comments/{cid}` |
| DELETE | `/projects/{pid}/comments/{cid}` |
| GET | `/projects/{pid}/activity` |
| GET | `/ai/status` |
| POST | `/ai/assist` |
| GET | `/usage` |

Outside the base path: `GET /health` (process is up) and `GET /ready` (database and storage respond, otherwise 503).

## Roles

| Action | Owner | Producer | Editor | Recording artist | Reviewer | Viewer |
|---|---|---|---|---|---|---|
| Open, listen, download | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Comment, request review | ✓ | ✓ | ✓ | ✓ | ✓ | |
| Add takes and tracks | ✓ | ✓ | ✓ | ✓ | | |
| Change anything else | ✓ | ✓ | ✓ | | | |
| Invite people, restore versions, see activity | ✓ | ✓ | | | | |
| Change roles, remove people | ✓ | | | | | |
| Delete the project | ✓ | | | | | |

The server enforces this table; `test_role_matrix` and `test_recording_artist_may_only_add` check it.

# Security

| Control | Detail | Status |
|---|---|---|
| Passwords | argon2id, at least 10 characters; unknown accounts take as long as known ones | VERIFIED |
| Sessions | Random token in an HttpOnly, Secure, SameSite=Lax cookie; only its hash is stored | VERIFIED |
| CSRF | Writes need a custom header that other sites cannot send; no CORS permission is given | VERIFIED |
| Project isolation | Every route passes one access check; outsiders get 404, not 403 | VERIFIED, also end to end with a second account and no account |
| Roles | Enforced on the server, including what a recording artist may change | VERIFIED |
| Uploads | Type from file content, size limit, per-owner quota, server-chosen storage keys, checksum | VERIFIED |
| Downloads | Through the API after the access check, or signed URLs valid for 5 minutes for S3 when enabled | VERIFIED against a simulated S3 |
| Rate limits | Login, registration, invitations, account deletion; stored in the database | VERIFIED |
| Headers | Content-Security-Policy, no-store on API replies (VERIFIED); HSTS with secure cookies | IMPLEMENTED |
| Invitations | Need the secret code and the invited address; expire | VERIFIED |
| Deletion | Needs the project name or password; removes stored audio | VERIFIED |
| AI keys | Server only. Unknown fields in AI requests are rejected | VERIFIED |
| Logs | No passwords, tokens, audio, comments or AI text | VERIFIED for the audit log |

## Known risks

1. **Addresses are not verified** and there is no password reset. Anyone can register an address they do not own. An invitation still needs its secret code.
2. Only basic abuse protection: no CAPTCHA, no second factor, no breached-password check.
3. Uploaded audio is not scanned or decoded on the server. It is served with its detected type, as a download, with sniffing disabled.
4. Audio on a shared computer stays in that browser's storage until the project or site data is deleted.
5. Behind a reverse proxy, set `FORWARDED_ALLOW_IPS` to the proxy's address. Without it every visitor shares one address for rate limits.
6. No independent security review or penetration test has been done.

Report a problem privately to the repository owner, not in a public issue.

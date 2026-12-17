# Security Architecture & Threat Model

1. **Tenant Isolation:** Every authenticated workspace query runs inside `withTenant(pool, userId, workspaceId, fn)`, setting transaction-local `app.user_id` and `app.workspace_id`. PostgreSQL RLS + composite `(workspace_id, id)` FKs enforce boundaries in the database.
2. **Least-Privilege Roles:** `ra_dashboard` (API), `ra_worker` (jobs/browser/outbox), `ra_public_audit` (isolated `public_audit` schema only), `ra_migrator` (migrations only). None have superuser or `BYPASSRLS`.
3. **SSRF & Browser Isolation:** Every target URL, redirect, and subresource is validated by `validateTargetUrl()` against loopback, RFC1918, link-local, metadata (`169.254.169.254`), CGNAT, and IPv6 ULA/link-local ranges. In production, pair with default-deny container egress firewalling.
4. **Prompt-Injection Defense:** Screenshots and DOM diagnostics are treated as untrusted data. Vision AI output is strict-Zod validated, advisory-only, and cannot suppress deterministic console/5xx/selector errors.
5. **Secrets & Auth:** Argon2id passwords, SHA-256 hashed session & email tokens, `__Host-session` HttpOnly/SameSite=Lax cookies, HMAC CSRF + `Origin` verification, AES-256-GCM encrypted channel configs with AAD binding, Pino log redaction.

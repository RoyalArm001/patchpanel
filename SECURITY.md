# Security Policy

## Strict Separation of Code and Private Data

This Git repository contains **application source code, static assets, tests,
and empty DDL schema migrations (`migrations/*.sql`) only**.

The following items are **strictly excluded from version control** (enforced
via `.gitignore`) and must never be committed or pushed:

- Production or personal database dumps (`*.sql`, `*.dump`, `*.sqlite*`, `*.db*`, `*_rows.sql`, `supabase-*.sql`)
- Environment configuration files (`.env`, `.env.*` except `.env.example`)
- Credentials, session secrets, TLS private keys (`*.pem`, `*.key`), and generated PIN files
- Automatic backup archives (`*.sql.gz`, `*.tar.gz`, `*.zip`)

Private databases are stored and restored exclusively on the owner's server
(cPanel MySQL / MariaDB) via Terminal or phpMyAdmin.

---

## Built-In Security Controls

- **Password & PIN hashing**: Native Node.js `crypto.scrypt` with random per-record salts and constant-time comparisons (`timingSafeEqual`).
- **Session management**: Server-side opaque session tokens (SHA-256 hashed at rest), `HttpOnly`, `Secure` (HTTPS), and `SameSite=Lax` cookies; PIN sessions bounded to 3 concurrent devices.
- **Role-based access control (RBAC)**: Team roles (`admin`, `editor`, `viewer`) plus isolated `personal` workspaces and per-company PIN access mappings.
- **Brute-force protection**: Per-IP attempt throttling with HTTP `429 Too Many Requests` and `Retry-After` responses.
- **Webhook verification**: `POST /api/deploy/webhook` is disabled (`404`) by default unless `DEPLOY_WEBHOOK_SECRET` (32+ chars) is set, and validates every request using HMAC-SHA256 (`X-Hub-Signature-256`).
- **HTTP hardening**: Strict `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `HSTS` over HTTPS, origin checks for mutations, and secret-free `/api/health`.
- **Audit logging**: Successful state-changing operations are recorded in `audit_log` without storing passwords, PINs, or secrets.

---

## Reporting a Vulnerability

If you discover a security vulnerability in this application:

1. **Do not** open a public issue containing exploit details, credentials, or user data.
2. Contact the maintainer privately via the author profile linked in [package.json](package.json) (`https://royalarm.uk`) or directly through the organization's private security channel.
3. Include the affected route or file, reproduction steps, and potential impact. We will review and remediate verified issues promptly.

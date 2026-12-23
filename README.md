<p align="center">
  <img src="assets/icons/icon-512.png" alt="Patch Panel (Իմ Փաչ) Logo" width="112" height="112" />
</p>

<h1 align="center">Patch Panel (Իմ Փաչ)</h1>

<p align="center">
  <strong>Independent Full-Stack Web Application &amp; PWA for Network Rack, Patch Panel, Switch, VLAN &amp; Floor-Plan Management</strong><br />
  Անկախ Node.js + MySQL/MariaDB վեբ հավելված և PWA՝ ցանցային ռաքերի, փաչ պանելների, սվիչների, VLAN-ների և հատակագծերի կառավարման համար
</p>

---

## Application Overview

| Attribute | Value |
| --- | --- |
| **Application Type** | Independent Full-Stack Web Application &amp; Installable PWA |
| **Production URL** | `https://patchpanel.smarttechllc.am` |
| **Runtime** | Node.js `>=22.0.0` (22.x / 24.x compatible, zero Docker/root required) |
| **Database** | MySQL / MariaDB (`mysql2` connection pool, InnoDB `utf8mb4`) |
| **Hosting Target** | cPanel / CloudLinux Phusion Passenger (`new-start.js`) |
| **Languages (UI &amp; PDF)** | Armenian (`HY`), English (`EN`), Russian (`RU`) |
| **Author** | Sipan Danielyan — [royalarm.uk](https://royalarm.uk) |
| **License** | Proprietary — All Rights Reserved ([LICENSE](LICENSE)) |
| **Third-Party Notices** | [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) |
| **Security Policy** | [SECURITY.md](SECURITY.md) |

> **Database &amp; Privacy Separation Notice:**
> This Git repository contains **application source code, static assets, tests, and empty DDL schema migrations (`migrations/*.sql`) only**.
> Personal/production databases, `.sql` dumps, `.env` files, credentials, and PIN lists are **never committed or pushed to Git** (enforced via `.gitignore`). Private data is restored directly on the target cPanel server.

---

## Key Features

- **Rack &amp; Patch Panel Management** — Visual rack elevation builder (configurable U height), drag/move positioning with collision checks, customizable port counts, device colors, and preset/custom equipment catalog.
- **Switches, Ports &amp; VLAN Management** — Copper and SFP/optical port layouts, PoE indicators, cross-rack patch links, cable/room/door labeling, VLAN &amp; IP host registries, and connection audit diagnostics.
- **3D Visualization (`rack3d.js`)** — Interactive front-view 3D rack and cable rendering with rotation, zoom, and animation controls.
- **Floor Plans &amp; Interactive Maps (`maps.js`)** — Upload PNG/JPEG/PDF floor plans, place calibrated endpoint and rack markers, group labels, and route orthogonal cables.
- **Network Schematics &amp; Drafting (`drawings.js`)** — Scale-calibrated drafting workspace with snapping, grid, bend points, and direct export to maps/racks.
- **Multi-Company Workspace** — Unlimited companies/projects with atomic cross-project copy/move transfers, duplicate checks, and safe deletion safeguards.
- **Trilingual Interface (HY / EN / RU)** — Full Armenian, English, and Russian localization across UI, reports, and PWA metadata, plus automatic day/night theme scheduling.
- **PDF &amp; Excel Export** — Branded handover PDFs and port reports (bundled Armenian-capable fonts `DejaVu Sans` / `Noto Sans Armenian`) plus structured `.xlsx` workbooks (`exceljs`).
- **PWA &amp; Mobile Support** — Installable web app (`manifest.webmanifest`, SHA-256 verified Service Worker `/sw.js`), responsive mobile navigation, and offline shell caching.
- **Independent Authentication &amp; RBAC** — Native `scrypt` password hashing, opaque server-side sessions (`users` / `user_sessions`), roles (`admin`, `editor`, `viewer`, `personal`), isolated personal workspaces, and team/admin PIN login (up to 3 concurrent devices per PIN).
- **Backups &amp; Revision History** — Last 50 revisions per company, automatic 72-hour MySQL snapshots guarded by `GET_LOCK`, preview/restore UI, and JSON export/import.
- **Real-Time Sync (SSE)** — Live updates and online presence list via `/api/live` and MySQL `live_presence`.
- **Secure View-Only PDF Sharing** — Expiring read-only share tokens (`/api/shares`, `/api/shared/:token`) stored as MySQL `LONGBLOB`s.
- **Zero-Platform Lock-In** — Runs independently on cPanel/Passenger with MySQL/MariaDB; no Vercel, Supabase, or Docker runtime dependencies.

---

## Architecture &amp; Project Structure

| Path | Responsibility |
| --- | --- |
| `new-start.js` | CloudLinux Phusion Passenger &amp; standalone Node.js startup entrypoint |
| `src/server/` | HTTP server, REST API routes, MySQL store, `scrypt` auth, PIN auth, SSE live presence, backups, sharing, and audit log |
| `src/client/` | Browser Web Application UI (HTML, CSS, JS, 3D viewer, maps, drawings, PWA manifest &amp; Service Worker, `release.json`) |
| `src/shared/` | Shared domain validation, i18n/locales, handover PDF generation, drawing geometry, merge logic |
| `migrations/` | Idempotent InnoDB `utf8mb4` schema migrations (`001`–`003`, 18 tables — DDL only, no user data) |
| `scripts/` | DB CLI (`db.js`), user manager (`manage-users.js`), streaming PostgreSQL/SQL importer (`import-postgres.js`), health doctor (`doctor.js`), cPanel deploy/auto-update scripts |
| `tests/` | Automated Node.js test suite (`node --test tests/*.test.js`) |
| `assets/` | App logo/icons (`assets/icons/`), branding, and open-licensed fonts (`assets/fonts/`) |
| `docs/` | Deployment guide ([DEPLOY-CPANEL.md](docs/DEPLOY-CPANEL.md)) and technical plans |

---

## Key HTTP &amp; API Endpoints

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/` | `GET` | Main Web Application UI (PWA) |
| `/api/health` | `GET`, `HEAD` | Public secret-free health check (`status`, `storage`, `database`, `schemaVersion`); extended telemetry with `HEALTH_TOKEN` |
| `/api/config` | `GET` | Runtime feature flags and setup status |
| `/api/auth/login`, `/api/auth/pin`, `/api/auth/logout`, `/api/auth/session` | `POST`, `GET` | Team password, PIN, and session endpoints |
| `/api/account/*` | `POST`, `GET` | Isolated personal account signup, login, recovery PIN, and password change |
| `/api/companies`, `/api/state`, `/api/history` | `GET`, `POST`, `PUT`, `DELETE` | Company/project CRUD, optimistic-locked saves, and revision history |
| `/api/projects/import` | `GET`, `POST` | Atomic cross-project rack/device copy or move |
| `/api/pins`, `/api/users`, `/api/audit` | `GET`, `POST`, `PUT`, `DELETE` | Admin-only PIN, user role, and audit-log management |
| `/api/live`, `/api/live/leave` | `GET`, `POST` | Server-Sent Events (SSE) real-time synchronization &amp; presence |
| `/api/export.xlsx`, `/api/export.pdf` | `GET` | Filtered Excel and PDF exports |
| `/api/shares`, `/api/shares/revoke`, `/api/shared/:token` | `GET`, `POST` | Expiring read-only PDF sharing |
| `/api/backup/*` | `GET`, `POST` | Automatic backup status, list, preview, restore, and full JSON export |
| `/api/deploy/webhook` | `POST` | Optional HMAC-SHA256 verified GitHub push auto-deploy webhook (disabled unless `DEPLOY_WEBHOOK_SECRET` is set) |

---

## Quick Start &amp; cPanel Deployment

Full step-by-step deployment, SSL/subdomain setup, automatic Git updates, and backup instructions are in **[docs/DEPLOY-CPANEL.md](docs/DEPLOY-CPANEL.md)**.

```bash
# 1. Configure environment (never commit .env)
cp .env.example .env && chmod 600 .env

# 2. Install production dependencies & run automated setup/verification
bash scripts/cpanel-setup.sh

# 3. Enable automatic Git updates (every 5 min) + hourly MySQL backups
bash scripts/install-cpanel-crons.sh
```

### Private Database Restore (Run Only on Your Server)

Personal/production database dumps stay strictly outside Git. Import directly on your cPanel server via Terminal:

```bash
# Streaming import from a PostgreSQL pg_dump data.sql (low RAM, CloudLinux safe)
bash scripts/cpanel-exec.sh npm run db:import-postgres -- --pg-dump ~/supabase-archive/data.sql --dry-run
bash scripts/cpanel-exec.sh npm run db:import-postgres -- --pg-dump ~/supabase-archive/data.sql

# Or from exported *_rows.sql files
bash scripts/cpanel-exec.sh npm run db:import-postgres -- --sql-dir ~/private-sql-dir --dry-run
bash scripts/cpanel-exec.sh npm run db:import-postgres -- --sql-dir ~/private-sql-dir --no-snapshot

# Or restore a native MySQL JSON export
bash scripts/cpanel-exec.sh npm run db:restore -- ~/patchpanel-backup.json
```

---

## Development, Testing &amp; Verification

```bash
npm run check          # Syntax validation across all JS files
npm test               # Full automated test suite (node --test)
npm run doctor         # Live MySQL, env, assets & HTTP health diagnostics
npm run build          # Static build check
npm run package:cpanel # Create reproducible cPanel deployment archive
```

---

## Legal, Trademarks &amp; Security

- **License**: Proprietary — All Rights Reserved. See [LICENSE](LICENSE).
- **Third-Party Software, Fonts &amp; Trademarks**: See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Hardware brand names (e.g., MikroTik, Cisco, Ubiquiti, Grandstream, Huawei, Fortinet, etc.) are trademarks of their respective owners and are used strictly for technical identification.
- **Security**: See [SECURITY.md](SECURITY.md). Zero private databases, user records, or secrets are stored in this repository.

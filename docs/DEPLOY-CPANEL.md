# Patch Panel — cPanel (CloudLinux Passenger) Deployment Guide

This guide describes how to deploy, configure, migrate, secure, and maintain the independent **Patch Panel** Node.js + MySQL application on cPanel with CloudLinux Passenger.

No Docker, root access, Vercel, or Supabase is required.

---

## 1. Production Specifications

| Setting | Value |
| --- | --- |
| Domain | `https://phachpanel.smarttechllc.am` |
| Application root | `repositories/patchpanel` |
| Node.js version | `24.x` |
| Startup file | `new-start.js` |
| Application mode | `Production` |
| Database engine | MySQL / MariaDB (`mysql2` connection pool) |
| Database name | `mdvovqwqjkwglcdq_PhachPanel` |
| Health check endpoint | `GET https://phachpanel.smarttechllc.am/api/health` |

---

## 2. Clone or Upload Repository to cPanel

### Option A — cPanel Git™ Version Control (Recommended)

1. Open **cPanel → Git™ Version Control → Create**.
2. Set **Clone URL** to `https://github.com/RoyalArm001/patchpanel.git`.
3. Set **Repository Path** to `repositories/patchpanel`.
4. Set **Repository Name** to `patchpanel`.
5. Click **Create** (tracks branch `main`).

### Option B — Reproducible Deployment Package

From a build machine:

```bash
npm ci
npm run package:cpanel
```

Upload `cpanel-release/patchpanel-cpanel.tar.gz` to `repositories/` and extract into `repositories/patchpanel`.

---

## 3. Configure MySQL Database & User in cPanel

1. Open **cPanel → Manage MySQL® Databases**.
2. Confirm database `mdvovqwqjkwglcdq_PhachPanel` exists.
3. Create (or select) a dedicated MySQL user with a strong random password.
4. Under **Add User to Database**, assign that user to `mdvovqwqjkwglcdq_PhachPanel` with **ALL PRIVILEGES** (or `SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES, LOCK TABLES`).

---

## 4. Configure Environment Variables (`.env`)

Copy `.env.example` to `.env` inside `repositories/patchpanel` (permissions `0600`):

```bash
cd ~/repositories/patchpanel
cp .env.example .env
chmod 600 .env
```

Generate a 64-character `SESSION_SECRET`:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Edit `.env`:

```env
NODE_ENV=production
APP_URL=https://phachpanel.smarttechllc.am
DB_HOST=localhost
DB_PORT=3306
DB_NAME=mdvovqwqjkwglcdq_PhachPanel
DB_USER=YOUR_CPANEL_MYSQL_USER
DB_PASSWORD=YOUR_STRONG_MYSQL_PASSWORD
SESSION_SECRET=YOUR_64_HEX_SESSION_SECRET
```

> Never commit `.env` to Git. Keep `chmod 600 .env`.

Optional variables:

- `DB_POOL_LIMIT=10` — tune connection pool size to your cPanel MySQL `max_user_connections` limit.
- `DB_SOCKET_PATH=/var/lib/mysql/mysql.sock` — use Unix socket if your cPanel host requires socket connections.
- `HEALTH_TOKEN=...` — optional Bearer token to unlock detailed telemetry (memory, Node version, backup health) on `/api/health`.
- `MAX_STATE_BYTES=16777216` — maximum project save payload (default 16 MB).

---

## 5. Setup Node.js App in cPanel (CloudLinux Passenger)

1. Open **cPanel → Setup Node.js App → Create Application**.
2. Configure:
   - **Node.js version**: `24.x` (e.g. `24.19.0`)
   - **Application mode**: `Production`
   - **Application root**: `repositories/patchpanel`
   - **Application URL**: `phachpanel.smarttechllc.am` (HTTPS)
   - **Application startup file**: `new-start.js`
3. Click **Create**.
4. Click **Run NPM Install** (or install inside the virtual environment via cPanel Terminal):

```bash
source ~/nodevenv/repositories/patchpanel/24/bin/activate
cd ~/repositories/patchpanel
npm ci --omit=dev
```

---

## 6. Initialize MySQL Schema, Admin Account & PINs

### Fast Automated Setup (Recommended on cPanel Terminal)

`scripts/cpanel-setup.sh` automatically finds Node.js 24 (across `~/nodevenv`, `/opt/alt/alt-nodejs24`, and `/opt/cpanel/ea-nodejs24`), generates `SESSION_SECRET` if empty, installs dependencies if needed, applies MySQL migrations, verifies backup locks, runs `npm run doctor`, restarts Passenger, and probes `/api/health`:

```bash
cd ~/repositories/patchpanel
bash scripts/cpanel-setup.sh

# Create an independent team administrator account (password >= 12 chars)
bash scripts/cpanel-exec.sh npm run user:create -- --email admin@smarttechllc.am --username admin --name "System Admin" --role admin --team --password "REPLACE_WITH_STRONG_PASSWORD"

# Provision team PINs (first PIN becomes Admin PIN; codes written to ~/.patchpanel/pins/)
bash scripts/cpanel-exec.sh npm run pin:cloud -- --count 3 --admin
```

### Manual Commands (Inside Virtual Environment)

Activate the cPanel Node.js 24 environment in **cPanel → Terminal** or SSH (use the exact `source` line displayed in **Setup Node.js App → Edit**):

```bash
source ~/nodevenv/repositories/patchpanel/24/bin/activate
cd ~/repositories/patchpanel

# 1. Apply MySQL schema migrations (idempotent)
npm run db:migrate

# 2. Initialize empty default project & session config if database is empty
npm run db:init

# 3. Create an independent team administrator account (password >= 12 chars)
npm run user:create -- --email admin@smarttechllc.am --username admin --name "System Admin" --role admin --team --password "REPLACE_WITH_STRONG_PASSWORD"

# 4. Provision team PINs (first PIN becomes Admin PIN; codes written to ~/.patchpanel/pins/)
npm run pin:cloud -- --count 3 --admin
```

User management commands:

```bash
npm run user:list
npm run user:passwd -- --email admin@smarttechllc.am --password "NEW_STRONG_PASSWORD"
npm run user:role -- --email staff@smarttechllc.am --role editor --team true
```

Supported roles:

- `admin`: full team access, PIN management, user management, audit logs, project deletion.
- `editor`: create/edit/export/backup/share team projects.
- `viewer`: read-only access to team projects and exports.
- `personal`: personal isolated cloud workspace only (registered via web signup).

---

## 7. Migrating Existing Data from PostgreSQL / Supabase (Optional)

### From a PostgreSQL `pg_dump` `data.sql` file (Recommended for large 100+ MB dumps)

Streams `COPY ... FROM stdin;` line-by-line with low RAM usage (safe on CloudLinux LVE):

```bash
# Dry-run validation first (writes nothing, checks max row size)
bash scripts/cpanel-exec.sh npm run db:import-postgres -- --pg-dump /path/to/supabase-data.sql --dry-run

# Two-pass streaming import (core tables atomic + history streamed & idempotent)
bash scripts/cpanel-exec.sh npm run db:import-postgres -- --pg-dump /path/to/supabase-data.sql
```

### From Supabase Table Editor `*_rows.sql` exports

```bash
bash scripts/cpanel-exec.sh npm run db:import-postgres -- --sql-dir /path/to/sql-folder --dry-run
bash scripts/cpanel-exec.sh npm run db:import-postgres -- --sql-dir /path/to/sql-folder --no-snapshot
```

> Security: After verifying imported data in the UI, delete or move all `.sql` dump files out of `~/repositories/patchpanel` into a private `chmod 700` archive directory.

### From a JSON export file (zero `pg` dependency needed)

```bash
# Dry-run validation first (writes nothing)
npm run db:import-postgres -- --file /path/to/export.json --dry-run

# Atomic import with post-write verification & pre-import snapshot
npm run db:import-postgres -- --file /path/to/export.json
```

### Directly from a PostgreSQL URI (one-time migration)

If you want to pull directly from an existing PostgreSQL database before decommissioning it:

```bash
npm install --no-save pg
npm run db:import-postgres -- --pg-url "postgresql://USER:PASS@HOST:PORT/DB" --dry-run
npm run db:import-postgres -- --pg-url "postgresql://USER:PASS@HOST:PORT/DB"
npm uninstall pg
```

You can also import a legacy SQLite database:

```bash
npm run db:import-sqlite -- /path/to/rackmap.sqlite
```

---

## 8. Domain, Subdomain Routing & SSL / HTTPS Configuration

> **Important:** Always mount Patch Panel at the dedicated subdomain root `https://phachpanel.smarttechllc.am/` — **not** under a subpath like `smarttechllc.am/phachpanel`. The PWA Service Worker, `manifest.webmanifest`, `HttpOnly` cookie paths (`/api`), and root-relative API routes require root `/` and must stay isolated from the main `smarttechllc.am` site.

1. Open **cPanel → Domains → Create A New Domain**:
   - Domain: `phachpanel.smarttechllc.am`
   - **Uncheck** *"Share document root"* (use its own dedicated document root, e.g. `phachpanel.smarttechllc.am`).
   - Verify DNS `A` record points to the cPanel server IP.
2. Open **cPanel → SSL/TLS Status** (or **Manage SSL Sites**):
   - Either run **AutoSSL** for `phachpanel.smarttechllc.am` or attach the valid wildcard certificate `*.smarttechllc.am` to the `phachpanel.smarttechllc.am` VirtualHost so Apache never falls back to the server's default self-signed certificate.
3. Open **cPanel → Domains** and enable **Force HTTPS Redirect** for `phachpanel.smarttechllc.am`.
4. Open **cPanel → Setup Node.js App** and ensure **Application URL** is `phachpanel.smarttechllc.am` (root `/`), **Application root** is `repositories/patchpanel`, and **Startup file** is `new-start.js`.
5. *(Optional)* If users previously visited `https://smarttechllc.am/phachpanel`, remove any Node.js App mounted on `/phachpanel` and add a clean 301 redirect in `smarttechllc.am`'s `.htaccess` (`Redirect 301 /phachpanel https://phachpanel.smarttechllc.am/`).
6. Ensure `APP_URL=https://phachpanel.smarttechllc.am` is set in `.env` so `Secure` cookies and `Strict-Transport-Security` headers are active.

---

## 8.5 Automatic Updates from GitHub

This repository provides three complementary ways to keep cPanel automatically updated from `origin/main` without touching `.env` or user data:

### Option 1 — Automatic 5-Minute Cron Update + Hourly Backup (Recommended, 1 command)

Run once in **cPanel → Terminal**:

```bash
cd ~/repositories/patchpanel
bash scripts/install-cpanel-crons.sh
```

This idempotently installs two Cron Jobs:
- `scripts/cpanel-autoupdate.sh` every **5 minutes** (fetches `origin/main`, fast-forward pulls only when new commits exist, runs `scripts/cpanel-deploy.sh`, restarts Passenger, logs to `tmp/autoupdate.log`).
- `npm run backup:capture` every **hour** (MySQL automatic backup with `GET_LOCK`).

### Option 2 — Instant GitHub Push Webhook (`POST /api/deploy/webhook`)

1. Generate a 64-char secret and add it to `.env`:
   ```env
   DEPLOY_WEBHOOK_SECRET=YOUR_64_HEX_SECRET
   DEPLOY_BRANCH=main
   ```
2. Restart Passenger (`touch ~/repositories/patchpanel/tmp/restart.txt`).
3. In GitHub repo → **Settings → Webhooks → Add webhook**:
   - **Payload URL**: `https://phachpanel.smarttechllc.am/api/deploy/webhook`
   - **Content type**: `application/json`
   - **Secret**: same `DEPLOY_WEBHOOK_SECRET`
   - **Events**: Just the `push` event.

Every signed push to `main` immediately triggers `scripts/cpanel-autoupdate.sh` in the background.

### Option 3 — cPanel Git™ Version Control (`.cpanel.yml`)

1. In **cPanel → Git™ Version Control → Manage** (`repositories/patchpanel`):
   - Click **Pull or Deploy → Update from Remote**, then **Deploy HEAD Commit**.
2. `.cpanel.yml` automatically runs `scripts/cpanel-deploy.sh`, which:
   - Activates CloudLinux `nodevenv` safely,
   - Runs `npm ci --omit=dev` only when `package-lock.json` changed,
   - Runs `npm run db:migrate` idempotently when `.env` is configured,
   - Touches `tmp/restart.txt` for a zero-downtime Passenger reload,
   - Logs non-secret status to `tmp/last-deploy.log` without touching `.env` or user data.

---

## 9. Automatic Hourly Backups (cPanel Cron Job)

The application captures automatic hourly MySQL snapshots (with 72-hour retention) using MySQL advisory locks (`GET_LOCK`) so duplicate runs never collide.

For reliable scheduling even when Passenger idles the app, add a **cPanel → Cron Jobs** entry running every hour (`0 * * * *`):

```bash
0 * * * * /bin/bash $HOME/repositories/patchpanel/scripts/cpanel-exec.sh npm run backup:capture >> $HOME/logs/patchpanel-backup.log 2>&1
```

Verify backup tables and advisory lock behavior:

```bash
npm run backup:verify
```

Manual full JSON export & restore:

```bash
npm run db:export -- ~/patchpanel-backup-$(date +%F).json
npm run db:restore -- ~/patchpanel-backup-YYYY-MM-DD.json
```

---

## 10. Health Check & Restart Procedures

### Verify Application Health

```bash
curl -fsS https://phachpanel.smarttechllc.am/api/health
```

Expected HTTP `200` response:

```json
{
  "status": "ok",
  "service": "patchpanel",
  "storage": "mysql",
  "database": "connected",
  "schemaVersion": 3,
  "latencyMs": 2,
  "uptimeSeconds": 120,
  "timestamp": "..."
}
```

### Restart Passenger Application

Either click **Restart** in **cPanel → Setup Node.js App**, or trigger a graceful Passenger restart from Terminal/SSH:

```bash
mkdir -p ~/repositories/patchpanel/tmp
touch ~/repositories/patchpanel/tmp/restart.txt
```

### Updating from GitHub

```bash
source ~/nodevenv/repositories/patchpanel/24/bin/activate
cd ~/repositories/patchpanel
git pull origin main
npm ci --omit=dev
npm run db:migrate
mkdir -p tmp && touch tmp/restart.txt
```

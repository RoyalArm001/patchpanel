#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

echo "==> Patch Panel cPanel Setup & Verification ($APP_DIR)"

# 1. Automatically locate Node.js 24 on CloudLinux / cPanel
ACTIVATED=""
for candidate in \
  "$HOME/nodevenv/repositories/patchpanel/24/bin/activate" \
  "$HOME"/nodevenv/repositories/patchpanel/*/bin/activate \
  "$HOME"/nodevenv/patchpanel/*/bin/activate; do
  if [ -f "$candidate" ]; then
    set +u
    # shellcheck disable=SC1090
    source "$candidate"
    set -u
    ACTIVATED="$candidate"
    break
  fi
done

if ! command -v node >/dev/null 2>&1; then
  for bindir in \
    /opt/alt/alt-nodejs24/root/usr/bin \
    /opt/cpanel/ea-nodejs24/bin \
    /opt/alt/alt-nodejs22/root/usr/bin \
    /opt/cpanel/ea-nodejs22/bin \
    /usr/local/bin; do
    if [ -x "$bindir/node" ]; then
      export PATH="$bindir:$PATH"
      ACTIVATED="$bindir"
      break
    fi
  done
fi

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js was not found in PATH, ~/nodevenv, /opt/alt/alt-nodejs*, or /opt/cpanel/ea-nodejs*." >&2
  echo "First open cPanel -> Setup Node.js App and create the application for repositories/patchpanel (Node.js 24.x, startup file: new-start.js)." >&2
  exit 1
fi

echo "==> Using Node.js $(node -v) / npm $(npm -v) (${ACTIVATED:-system PATH})"

# 2. Ensure .env exists with secure permissions and SESSION_SECRET
if [ ! -f .env ]; then
  cp .env.example .env
  chmod 600 .env
  echo "==> Created .env from .env.example"
fi
chmod 600 .env

CURRENT_SECRET="$(grep -E '^SESSION_SECRET=' .env | head -n 1 | cut -d= -f2- | tr -d '[:space:]')"
if [ -z "$CURRENT_SECRET" ]; then
  NEW_SECRET="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
  if grep -q '^SESSION_SECRET=' .env; then
    sed -i "s|^SESSION_SECRET=.*|SESSION_SECRET=${NEW_SECRET}|" .env
  else
    printf '\nSESSION_SECRET=%s\n' "$NEW_SECRET" >> .env
  fi
  echo "==> Generated strong 64-char SESSION_SECRET in .env"
fi

DB_USER_VAL="$(grep -E '^DB_USER=' .env | head -n 1 | cut -d= -f2- | tr -d '[:space:]')"
DB_PASS_VAL="$(grep -E '^DB_PASSWORD=' .env | head -n 1 | cut -d= -f2-)"
if [ -z "$DB_USER_VAL" ] || [ -z "$DB_PASS_VAL" ]; then
  echo "ERROR: Please set DB_USER and DB_PASSWORD in $APP_DIR/.env first, then re-run: bash scripts/cpanel-setup.sh" >&2
  exit 1
fi

# 3. Install production dependencies if mysql2 is missing
if ! node -e "require.resolve('mysql2')" >/dev/null 2>&1; then
  echo "==> Installing production dependencies..."
  npm ci --omit=dev
fi

# 4. Run MySQL migrations, init, backup verification, and full doctor check
echo "==> Running MySQL migrations..."
npm run db:migrate

echo "==> Initializing database defaults..."
npm run db:init

echo "==> Verifying automatic backup tables and MySQL GET_LOCK..."
npm run backup:verify

echo "==> Running deployment doctor (MySQL + local HTTP boot check)..."
npm run doctor

# 5. Restart Passenger
mkdir -p "$APP_DIR/tmp"
touch "$APP_DIR/tmp/restart.txt"
echo "==> Triggered CloudLinux Passenger restart (tmp/restart.txt)"

# 6. Probe public HTTPS health endpoint
APP_URL_VAL="$(grep -E '^APP_URL=' .env | head -n 1 | cut -d= -f2- | tr -d '[:space:]')"
APP_URL_VAL="${APP_URL_VAL:-https://phachpanel.smarttechllc.am}"
echo "==> Checking public endpoint: ${APP_URL_VAL%/}/api/health"
sleep 2
if curl -fsS --max-time 15 "${APP_URL_VAL%/}/api/health"; then
  echo ""
  echo "==> SUCCESS: Patch Panel is live and healthy on ${APP_URL_VAL}"
else
  echo ""
  echo "WARNING: Local doctor passed, but public ${APP_URL_VAL%/}/api/health did not return HTTP 200."
  echo "--- Public response details ---"
  curl -sS -i --max-time 15 "${APP_URL_VAL%/}/api/health" | head -n 25 || true
  if [ -f "$APP_DIR/stderr.log" ]; then
    echo "--- Last 20 lines of stderr.log ---"
    tail -n 20 "$APP_DIR/stderr.log" || true
  fi
  echo "Verify cPanel -> Setup Node.js App (Application root: repositories/patchpanel, Startup file: new-start.js) and click Restart."
  exit 1
fi

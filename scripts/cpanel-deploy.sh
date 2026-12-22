#!/usr/bin/env bash
# cPanel Git Version Control deployment hook (.cpanel.yml).
# Safe, idempotent update: installs production deps when lockfile changed,
# applies pending MySQL migrations if .env is configured, and triggers
# graceful CloudLinux Passenger reload without touching .env or user data.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

mkdir -p tmp
LOG_FILE="$APP_DIR/tmp/last-deploy.log"

activate_node() {
  for candidate in \
    "$HOME/nodevenv/repositories/patchpanel/24/bin/activate" \
    "$HOME/nodevenv/repositories/patchpanel/22/bin/activate" \
    "$HOME/nodevenv/patchpanel/24/bin/activate" \
    "$HOME/nodevenv/patchpanel/22/bin/activate" \
    "$HOME"/nodevenv/repositories/patchpanel/*/bin/activate \
    "$HOME"/nodevenv/*/bin/activate; do
    if [ -f "$candidate" ]; then
      # CloudLinux activate scripts may reference unset variables under `set -u`.
      set +u
      # shellcheck disable=SC1090
      source "$candidate"
      set -u
      if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
        return 0
      fi
    fi
  done

  for bindir in \
    /opt/alt/alt-nodejs24/root/usr/bin \
    /opt/alt/alt-nodejs22/root/usr/bin \
    /opt/cpanel/ea-nodejs24/bin \
    /opt/cpanel/ea-nodejs22/bin \
    /usr/local/bin; do
    if [ -x "$bindir/node" ] && [ -x "$bindir/npm" ]; then
      export PATH="$bindir:$PATH"
      return 0
    fi
  done

  command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1
}

{
  echo "=== Patch Panel Git Deploy: $(date -u '+%Y-%m-%dT%H:%M:%SZ') ==="
  if command -v git >/dev/null 2>&1 && [ -d .git ]; then
    echo "Commit: $(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
  fi

  if ! activate_node; then
    echo "ERROR: Node.js/npm environment not found. Verify cPanel -> Setup Node.js App."
    exit 1
  fi
  echo "Node: $(node -v) | npm: $(npm -v)"

  LOCK_HASH_FILE="$APP_DIR/tmp/.package-lock.sha256"
  CURRENT_LOCK_HASH=""
  if [ -f package-lock.json ]; then
    CURRENT_LOCK_HASH="$(node -e "const fs=require('node:fs'),c=require('node:crypto');process.stdout.write(c.createHash('sha256').update(fs.readFileSync('package-lock.json')).digest('hex'));")"
  fi
  PREVIOUS_LOCK_HASH=""
  if [ -f "$LOCK_HASH_FILE" ]; then
    PREVIOUS_LOCK_HASH="$(cat "$LOCK_HASH_FILE" 2>/dev/null || true)"
  fi

  if [ ! -d node_modules ] || [ "$CURRENT_LOCK_HASH" != "$PREVIOUS_LOCK_HASH" ]; then
    echo "Installing production dependencies..."
    npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund
    if [ -n "$CURRENT_LOCK_HASH" ]; then
      printf '%s' "$CURRENT_LOCK_HASH" > "$LOCK_HASH_FILE"
    fi
  else
    echo "Dependencies up to date (package-lock.json unchanged)."
  fi

  if [ -f .env ]; then
    HAS_DB="$(node -e "const e=require('./src/server/env-config');e.loadDefaultEnv();process.stdout.write(e.isMysqlConfigured()?'1':'0');")"
    if [ "$HAS_DB" = "1" ]; then
      echo "Applying MySQL migrations..."
      npm run db:migrate
    else
      echo "Skipping db:migrate (.env DB credentials not configured yet)."
    fi
  else
    echo "Skipping db:migrate (.env file not present yet)."
  fi

  touch "$APP_DIR/tmp/restart.txt"
  echo "Passenger restart requested (tmp/restart.txt)."
  echo "Deploy completed cleanly."
} 2>&1 | tee "$LOG_FILE"

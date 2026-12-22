#!/usr/bin/env bash
# Automatic Git update script for cPanel (safe for Cron Job every 5 min and /api/deploy/webhook).
# Fetches origin/main, pulls fast-forward only if new commits exist, runs scripts/cpanel-deploy.sh
# (npm ci if lockfile changed + db:migrate + Passenger restart), and never touches .env.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

BRANCH="${DEPLOY_BRANCH:-main}"
FORCE="${1:-}"
mkdir -p tmp

LOCK_DIR="$APP_DIR/tmp/.autoupdate.lock"
LOG_FILE="$APP_DIR/tmp/autoupdate.log"

# Clear stale lock older than 15 minutes
if [ -d "$LOCK_DIR" ]; then
  if [ -n "$(find "$LOCK_DIR" -maxdepth 0 -mmin +15 2>/dev/null || true)" ]; then
    rm -rf "$LOCK_DIR"
  fi
fi

if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  exit 0
fi
trap 'rm -rf "$LOCK_DIR"' EXIT

if ! command -v git >/dev/null 2>&1 || [ ! -d .git ]; then
  echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] ERROR: git repository not found in $APP_DIR" >> "$LOG_FILE"
  exit 1
fi

git fetch origin "$BRANCH" --quiet 2>> "$LOG_FILE" || {
  echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] WARN: git fetch origin $BRANCH failed" >> "$LOG_FILE"
  exit 1
}

LOCAL_SHA="$(git rev-parse HEAD)"
REMOTE_SHA="$(git rev-parse "origin/$BRANCH")"

if [ "$LOCAL_SHA" = "$REMOTE_SHA" ] && [ "$FORCE" != "--force" ]; then
  exit 0
fi

{
  echo "=== Auto-update $(date -u '+%Y-%m-%dT%H:%M:%SZ'): ${LOCAL_SHA:0:7} -> ${REMOTE_SHA:0:7} ==="
  git pull --ff-only origin "$BRANCH"
  /bin/bash "$APP_DIR/scripts/cpanel-deploy.sh"
} >> "$LOG_FILE" 2>&1

# Keep log file bounded to last 500 lines
if [ -f "$LOG_FILE" ] && [ "$(wc -l < "$LOG_FILE")" -gt 600 ]; then
  tail -n 500 "$LOG_FILE" > "$LOG_FILE.tmp" && mv "$LOG_FILE.tmp" "$LOG_FILE"
fi

#!/usr/bin/env bash
# Idempotently installs cPanel Cron Jobs for:
#   1. Automatic Git updates every 5 minutes (scripts/cpanel-autoupdate.sh)
#   2. Hourly MySQL automatic backup (npm run backup:capture)
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$HOME/logs" "$APP_DIR/tmp"

AUTOUPDATE_MARKER="# patchpanel-git-autoupdate"
BACKUP_MARKER="# patchpanel-hourly-backup"

AUTOUPDATE_LINE="*/5 * * * * /bin/bash $APP_DIR/scripts/cpanel-autoupdate.sh >/dev/null 2>&1 $AUTOUPDATE_MARKER"
BACKUP_LINE="0 * * * * /bin/bash $APP_DIR/scripts/cpanel-exec.sh npm run backup:capture >> $HOME/logs/patchpanel-backup.log 2>&1 $BACKUP_MARKER"

EXISTING="$(crontab -l 2>/dev/null || true)"
CLEANED="$(printf '%s\n' "$EXISTING" | grep -v "$AUTOUPDATE_MARKER" | grep -v "$BACKUP_MARKER" || true)"

{
  if [ -n "$CLEANED" ]; then
    printf '%s\n' "$CLEANED"
  fi
  printf '%s\n' "$AUTOUPDATE_LINE"
  printf '%s\n' "$BACKUP_LINE"
} | crontab -

echo "Installed cPanel Cron Jobs:"
crontab -l | grep -E "patchpanel-git-autoupdate|patchpanel-hourly-backup"

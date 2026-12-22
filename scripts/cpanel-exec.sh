#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

for candidate in \
  "$HOME/nodevenv/repositories/patchpanel/24/bin/activate" \
  "$HOME"/nodevenv/repositories/patchpanel/*/bin/activate \
  "$HOME"/nodevenv/patchpanel/*/bin/activate; do
  if [ -f "$candidate" ]; then
    set +u
    # shellcheck disable=SC1090
    source "$candidate"
    set -u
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
      break
    fi
  done
fi

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js not found. Create the Node.js 24 app in cPanel -> Setup Node.js App first." >&2
  exit 1
fi

if [ "$#" -eq 0 ]; then
  echo "Node $(node -v) / npm $(npm -v) at $(command -v node)"
  exit 0
fi

exec "$@"

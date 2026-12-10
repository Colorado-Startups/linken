#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Plugin entrypoint: resolves Node >= 26 across macOS GUI/Homebrew paths and installs production deps synchronously on
# first run so the server never races SessionStart.
set -eu
root=${1:-}
case "$root" in
  ""|*PLUGIN_ROOT*|*__dirname*) root=$(cd "$(dirname "$0")/.." && pwd) ;;
esac
data=${2:-}
case "$data" in
  ""|*PLUGIN_DATA*|*__dirname*) data="${HOME:-/tmp}/.cache/linken-plugin" ;;
esac

NODE="${LINKEN_NODE:-}"
if [ -z "$NODE" ]; then
  for cand in "$(command -v node 2>/dev/null || true)" /opt/homebrew/bin/node /usr/local/bin/node /usr/local/lib/linken/node; do
    if [ -n "$cand" ] && [ -x "$cand" ]; then
      ver="$("$cand" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
      if [ "$ver" -ge 26 ] 2>/dev/null; then
        NODE="$cand"
        break
      fi
    fi
  done
fi

[ -n "$NODE" ] || { echo "Linken requires Node 26 or newer on PATH, /opt/homebrew/bin/node, or /usr/local/bin/node." >&2; exit 1; }

export PATH="$(dirname "$NODE"):$PATH"

marker="$data/.linken-installed-lock"
if ! cmp -s "$root/package-lock.json" "$marker" || [ ! -d "$data/node_modules" ]; then
  sh "$root/plugin/deps.sh" "$root" "$data" >&2
fi

export LINKEN_DEPS="$data"
exec "$NODE" --import "$root/plugin/deps.mjs" "$root/src/server.ts"

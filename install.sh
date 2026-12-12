#!/bin/sh
# Installs the reviewed trusted helper on macOS and Linux.
# Default (user mode, supports Homebrew/nvm/Volta): ./install.sh [/path/to/node]
# Hardened (root-owned /usr/local, refuses writable Node): sudo ./install.sh --hardened [/path/to/node]
# Never touches a token.
set -eu
MIN=26
OS="$(uname -s)"
case "$OS" in
  Darwin|Linux) ;;
  *) echo "Linken supports macOS and Linux only." >&2; exit 1 ;;
esac
cd "$(dirname "$0")"

HARDENED=0
if [ "${1:-}" = "--hardened" ]; then
  HARDENED=1
  shift
elif [ "$(id -u)" = 0 ]; then
  HARDENED=1
fi

if [ "$HARDENED" = 1 ]; then
  [ "$(id -u)" = 0 ] || { echo "Run hardened mode with sudo: sudo ./install.sh --hardened" >&2; exit 1; }
  U="${SUDO_USER:-}"; [ -n "$U" ] && [ "$U" != root ] || { echo "Run it with sudo from your own account." >&2; exit 1; }
  NODE="${1:-$(su -l "$U" -c 'command -v node' 2>/dev/null | tail -n 1)}"
else
  NODE="${1:-$(command -v node 2>/dev/null || true)}"
fi

[ -n "$NODE" ] && [ -x "$NODE" ] || { echo "Node $MIN or newer not found. Install it, then rerun." >&2; exit 1; }
case "$NODE" in /*) ;; *) echo "Give the full path to Node, not $NODE" >&2; exit 1 ;; esac
case "$NODE" in *[!A-Za-z0-9._/+-]*) echo "Unsupported characters in the Node path: $NODE" >&2; exit 1 ;; esac

if [ "$HARDENED" = 1 ]; then
  # Hardened mode refuses a Node the member can write before running it as root (issue #2).
  RP=/bin/realpath; [ -x "$RP" ] || RP=/usr/bin/realpath
  [ -x "$RP" ] || RP="$(command -v realpath 2>/dev/null || true)"
  [ -n "$RP" ] && [ -x "$RP" ] || { echo "realpath not found." >&2; exit 1; }
  REAL="$("$RP" "$NODE")"
  sudo -u "$U" true || { echo "Cannot run the write test as $U. Run it with sudo from your own account." >&2; exit 1; }
  if sudo -u "$U" test -w "$REAL" || sudo -u "$U" test -w "$(dirname "$REAL")"; then
    echo "Your account can write $REAL. Install a root-owned Node from nodejs.org, then name it:" >&2
    echo "  sudo ./install.sh --hardened /usr/local/bin/node" >&2; exit 1
  fi
fi

V="$("$NODE" -p 'process.versions.node.split(".")[0]')"
[ "$V" -ge "$MIN" ] || { echo "Node $V is older than $MIN. Upgrade it, then rerun." >&2; exit 1; }

SH_BIN="/bin/dash"
[ "$OS" = Linux ] && [ ! -x /bin/dash ] && SH_BIN="/bin/sh"

if [ "$HARDENED" = 1 ]; then
  LIB_DIR="/usr/local/lib/linken"
  BIN_DIR="/usr/local/bin"
  ROOT_GROUP="root"
  [ "$OS" = Darwin ] && ROOT_GROUP="wheel"
  install -d -o root -g "$ROOT_GROUP" -m 755 "$LIB_DIR" "$BIN_DIR"
  install -o root -g "$ROOT_GROUP" -m 644 trusted/linken-linkedin.mjs "$LIB_DIR/linken-linkedin.mjs"
  install -o root -g "$ROOT_GROUP" -m 755 trusted/linken-token "$BIN_DIR/linken-token"
  if [ "$NODE" = /opt/homebrew/bin/node ] && [ "$SH_BIN" = /bin/dash ]; then
    install -o root -g "$ROOT_GROUP" -m 755 trusted/linken-linkedin "$BIN_DIR/linken-linkedin"
  else
    sed -e "s#/opt/homebrew/bin/node#$NODE#" \
        -e "s|^#!/bin/dash|#!$SH_BIN|" \
        trusted/linken-linkedin > "$BIN_DIR/linken-linkedin"
    grep -q "$NODE" "$BIN_DIR/linken-linkedin" || { echo "Launcher Node substitution failed." >&2; exit 1; }
    chown "root:$ROOT_GROUP" "$BIN_DIR/linken-linkedin"; chmod 755 "$BIN_DIR/linken-linkedin"
  fi
else
  LIB_DIR="${LINKEN_LIB_DIR:-$HOME/.local/lib/linken}"
  BIN_DIR="${LINKEN_BIN_DIR:-$HOME/.local/bin}"
  case "$LIB_DIR" in /*) ;; *) echo "Give the full path for LINKEN_LIB_DIR: $LIB_DIR" >&2; exit 1 ;; esac
  case "$BIN_DIR" in /*) ;; *) echo "Give the full path for LINKEN_BIN_DIR: $BIN_DIR" >&2; exit 1 ;; esac
  case "$LIB_DIR$BIN_DIR" in *[!A-Za-z0-9._/+-]*) echo "Unsupported characters in install dir." >&2; exit 1 ;; esac
  install -d -m 755 "$LIB_DIR" "$BIN_DIR"
  install -m 644 trusted/linken-linkedin.mjs "$LIB_DIR/linken-linkedin.mjs"
  install -m 755 trusted/linken-token "$BIN_DIR/linken-token"
  sed -e "s#/opt/homebrew/bin/node#$NODE#" \
      -e "s#/usr/local/lib/linken/linken-linkedin.mjs#$LIB_DIR/linken-linkedin.mjs#" \
      -e "s|^#!/bin/dash|#!$SH_BIN|" \
      trusted/linken-linkedin > "$BIN_DIR/linken-linkedin"
  grep -q "$LIB_DIR/linken-linkedin.mjs" "$BIN_DIR/linken-linkedin" || { echo "Launcher path substitution failed." >&2; exit 1; }
  chmod 755 "$BIN_DIR/linken-linkedin"
fi

if command -v shasum >/dev/null 2>&1; then
  shasum -a 256 "$LIB_DIR/linken-linkedin.mjs" "$BIN_DIR/linken-linkedin" "$BIN_DIR/linken-token"
elif command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$LIB_DIR/linken-linkedin.mjs" "$BIN_DIR/linken-linkedin" "$BIN_DIR/linken-token"
fi
echo "Installed ($LIB_DIR, $BIN_DIR) with Node at $NODE"

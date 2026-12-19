#!/bin/sh
set -eu

DRY_RUN=0
ENABLE_NOW=0

usage() {
  cat <<'EOF'
Usage: ./install-systemd.sh [--check | --dry-run] [--now]

Installs the persistent Public Parish user systemd units into
~/.config/systemd/user/ (Firecrawl Local + Codex Astra host bridge), reloads
systemd --user, and enables the units so they survive reboots.

Options:
  --check, --dry-run  Inspect resolved paths, unit contents, and linger status
                      without writing files or calling systemctl.
  --now               Pass --now to systemctl --user enable so units start
                      immediately after installation.
  -h, --help          Show this help message.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --check|--dry-run|-n)
      DRY_RUN=1
      ;;
    --now)
      ENABLE_NOW=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname "$0")" && pwd)"
SYSTEMD_SRC="$SCRIPT_DIR/systemd"
UNITS_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

NODE_BIN="$(command -v node || true)"
CODEX_BIN="$(command -v codex || true)"
FIRECRAWL_BIN="$HOME/.cargo/bin/firecrawl-local"
SOCKET_PROXYD="/usr/lib/systemd/systemd-socket-proxyd"
CODEX_HOST_JS="$SCRIPT_DIR/dist/codexHost.js"

# Build a deterministic PATH containing node, codex, and standard system dirs.
UNIT_PATH="/usr/local/bin:/usr/bin:/bin"
if [ -n "$NODE_BIN" ]; then
  NODE_DIR="$(dirname "$NODE_BIN")"
  case ":$UNIT_PATH:" in
    *":$NODE_DIR:"*) ;;
    *) UNIT_PATH="$NODE_DIR:$UNIT_PATH" ;;
  esac
fi
if [ -n "$CODEX_BIN" ]; then
  CODEX_DIR="$(dirname "$CODEX_BIN")"
  case ":$UNIT_PATH:" in
    *":$CODEX_DIR:"*) ;;
    *) UNIT_PATH="$CODEX_DIR:$UNIT_PATH" ;;
  esac
fi

systemd_quote() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/%/%%/g' -e 's/^/"/' -e 's/$/"/'
}

if [ -n "$NODE_BIN" ]; then
  EXEC_START="$(systemd_quote "$NODE_BIN") $(systemd_quote "$CODEX_HOST_JS")"
else
  EXEC_START="/usr/bin/env node $(systemd_quote "$CODEX_HOST_JS")"
fi
UNIT_PATH_ASSIGNMENT="$(systemd_quote "PATH=$UNIT_PATH")"

render_codex_unit() {
  UNIT_PATH_ASSIGNMENT="$UNIT_PATH_ASSIGNMENT" EXEC_START="$EXEC_START" awk '
    /^Environment=(")?PATH=/ { print "Environment=" ENVIRON["UNIT_PATH_ASSIGNMENT"]; next }
    /^ExecStart=/ { print "ExecStart=" ENVIRON["EXEC_START"]; next }
    { print }
  ' "$SYSTEMD_SRC/public-parish-codex.service"
}

check_linger() {
  target_user="${USER:-$(id -un)}"
  if ! command -v loginctl >/dev/null 2>&1; then
    echo "Linger status: unknown (loginctl not found)"
    echo "Hint: ensure user lingering is enabled so user services start on boot:"
    echo "  sudo loginctl enable-linger $target_user"
    return 0
  fi

  linger_val="$(loginctl show-user "$target_user" -p Linger --value 2>/dev/null || true)"
  if [ "$linger_val" = "yes" ]; then
    echo "Linger status for $target_user: enabled (yes)"
  else
    echo "Linger status for $target_user: ${linger_val:-no} (services will NOT start at boot without linger)"
    echo "Hint: enable reboot persistence with:"
    echo "  sudo loginctl enable-linger $target_user"
  fi
}

FIRECRAWL_UNITS="public-parish-firecrawl.service public-parish-firecrawl-proxy.service public-parish-firecrawl-proxy.socket"
ENABLE_UNITS="public-parish-firecrawl.service public-parish-firecrawl-proxy.socket public-parish-codex.service"

if [ "$DRY_RUN" -eq 1 ]; then
  echo "Mode: dry-run (--check) — no files will be written and systemctl will not be modified."
  echo "Source directory: $SYSTEMD_SRC"
  echo "Target directory: $UNITS_DIR"
  echo ""
  echo "Prerequisite checks:"
  [ -x "$FIRECRAWL_BIN" ] && echo "  [ok]   firecrawl-local: $FIRECRAWL_BIN" || echo "  [warn] firecrawl-local missing at $FIRECRAWL_BIN"
  [ -x "$SOCKET_PROXYD" ] && echo "  [ok]   systemd-socket-proxyd: $SOCKET_PROXYD" || echo "  [warn] systemd-socket-proxyd missing at $SOCKET_PROXYD"
  [ -n "$NODE_BIN" ] && echo "  [ok]   node: $NODE_BIN" || echo "  [warn] node not found in PATH"
  [ -n "$CODEX_BIN" ] && echo "  [ok]   codex: $CODEX_BIN" || echo "  [warn] codex not found in PATH"
  [ -f "$CODEX_HOST_JS" ] && echo "  [ok]   built bridge: $CODEX_HOST_JS" || echo "  [warn] built bridge missing ($CODEX_HOST_JS — run 'npm run build' in newsroom/)"
  echo ""
  echo "Units to install into $UNITS_DIR:"
  for unit in $FIRECRAWL_UNITS; do
    echo "  - $SYSTEMD_SRC/$unit -> $UNITS_DIR/$unit"
  done
  echo "  - $SYSTEMD_SRC/public-parish-codex.service -> $UNITS_DIR/public-parish-codex.service (rendered)"
  echo ""
  echo "Rendered public-parish-codex.service:"
  echo "---"
  render_codex_unit
  echo "---"
  echo ""
  echo "Commands that would run on apply:"
  echo "  systemctl --user daemon-reload"
  if [ "$ENABLE_NOW" -eq 1 ]; then
    echo "  systemctl --user enable --now $ENABLE_UNITS"
  else
    echo "  systemctl --user enable $ENABLE_UNITS"
  fi
  echo ""
  check_linger
  exit 0
fi

if [ -z "$NODE_BIN" ]; then
  echo "Error: node was not found in PATH." >&2
  exit 1
fi
if [ -z "$CODEX_BIN" ]; then
  echo "Error: codex was not found in PATH." >&2
  exit 1
fi
if [ ! -x "$FIRECRAWL_BIN" ]; then
  echo "Error: firecrawl-local not found at $FIRECRAWL_BIN" >&2
  exit 1
fi
if [ ! -x "$SOCKET_PROXYD" ]; then
  echo "Error: systemd-socket-proxyd not found at $SOCKET_PROXYD" >&2
  exit 1
fi
if [ -n "${XDG_RUNTIME_DIR:-}" ]; then
  if [ "$(stat -c %a "$XDG_RUNTIME_DIR")" != "700" ]; then
    echo "Error: XDG_RUNTIME_DIR ($XDG_RUNTIME_DIR) must have mode 700." >&2
    exit 1
  fi
fi

if [ ! -f "$CODEX_HOST_JS" ]; then
  echo "Building newsroom dist/codexHost.js..."
  (cd "$SCRIPT_DIR" && npm run build)
fi

install -d "$UNITS_DIR"
for unit in $FIRECRAWL_UNITS; do
  install -m 644 "$SYSTEMD_SRC/$unit" "$UNITS_DIR/$unit"
done

TMP_UNIT="$(mktemp "${TMPDIR:-/tmp}/public-parish-codex.service.XXXXXX")"
trap 'rm -f "$TMP_UNIT"' EXIT HUP INT TERM
render_codex_unit > "$TMP_UNIT"
install -m 644 "$TMP_UNIT" "$UNITS_DIR/public-parish-codex.service"
rm -f "$TMP_UNIT"
trap - EXIT HUP INT TERM

systemctl --user daemon-reload
if [ "$ENABLE_NOW" -eq 1 ]; then
  systemctl --user enable --now $ENABLE_UNITS
else
  systemctl --user enable $ENABLE_UNITS
fi

echo "Installed and enabled persistent user units in $UNITS_DIR:"
echo "  $ENABLE_UNITS"
echo ""
check_linger
if [ "$ENABLE_NOW" -eq 0 ]; then
  echo ""
  echo "Start or restart the services when ready:"
  echo "  systemctl --user start $ENABLE_UNITS"
  echo "Or use ./start-dev-codex.sh after rebuilding dist/codexHost.js."
fi

#!/bin/sh
set -eu
cd "$(dirname "$0")"
codex login status 2>&1 | grep -qi 'Logged in using ChatGPT' || {
  echo 'A Codex ChatGPT login is required.' >&2
  exit 1
}
if [ -z "${XDG_RUNTIME_DIR:-}" ] || [ ! -d "$XDG_RUNTIME_DIR" ]; then
  echo 'Error: XDG_RUNTIME_DIR is not set or does not exist.' >&2
  exit 1
fi
runtime_mode="$(stat -c %a "$XDG_RUNTIME_DIR")"
if [ "$runtime_mode" != "700" ]; then
  echo "Error: XDG_RUNTIME_DIR ($XDG_RUNTIME_DIR) must have mode 700 (found $runtime_mode)." >&2
  exit 1
fi
npm run build
runtime_dir=public-parish-dev-codex
persistent_unit=public-parish-codex.service
transient_unit=public-parish-dev-codex

if systemctl --user cat "$persistent_unit" >/dev/null 2>&1; then
  active_unit="$persistent_unit"
  if systemctl --user is-active --quiet "$transient_unit"; then
    systemctl --user stop "$transient_unit"
  fi
  systemctl --user restart "$persistent_unit"
else
  active_unit="$transient_unit"
  if systemctl --user is-active --quiet "$transient_unit"; then
    systemctl --user restart "$transient_unit"
  else
    systemd-run --user --unit="$transient_unit" --collect \
      --property=NoNewPrivileges=yes --property=Restart=on-failure \
      --property="RuntimeDirectory=$runtime_dir" --property=RuntimeDirectoryMode=0710 \
      --property=RuntimeDirectoryPreserve=restart \
      --working-directory="${XDG_RUNTIME_DIR:?}/$runtime_dir" \
      --setenv="PATH=$(dirname "$(command -v codex)"):$(dirname "$(command -v node)"):/usr/bin:/bin" \
      "$(command -v node)" "$PWD/dist/codexHost.js"
  fi
fi

for attempt in $(seq 1 30); do
  if curl -fsS --unix-socket "$XDG_RUNTIME_DIR/$runtime_dir/codex.sock" http://localhost/ready 2>/dev/null; then
    echo
    exit 0
  fi
  sleep 1
done
echo "Codex did not start. Check systemctl --user status $active_unit" >&2
exit 1

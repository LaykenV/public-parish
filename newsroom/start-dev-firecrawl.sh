#!/bin/sh
set -eu
cd "$(dirname "$0")"
test -x "$HOME/.cargo/bin/firecrawl-local"
test -x /usr/lib/systemd/systemd-socket-proxyd
test "$(stat -c %a "${XDG_RUNTIME_DIR:?}")" = 700
units="$HOME/.config/systemd/user"
install -d "$units"
install -m 644 systemd/public-parish-firecrawl* "$units/"
systemctl --user daemon-reload
systemctl --user enable --now public-parish-firecrawl.service public-parish-firecrawl-proxy.socket
for attempt in $(seq 1 30); do
  if systemctl --user is-active --quiet public-parish-firecrawl.service &&
    curl -fsS --unix-socket "$XDG_RUNTIME_DIR/public-parish-firecrawl/scrape.sock" http://localhost/health >/dev/null 2>&1; then
    echo 'Firecrawl Local is ready on the private writer socket.'
    exit 0
  fi
  sleep 1
done
echo 'Check systemctl --user status public-parish-firecrawl.service' >&2
exit 1

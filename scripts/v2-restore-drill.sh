#!/usr/bin/env bash
# Two clean loopback instances. Never takes a remote deployment, a customer
# backup or any token as input. Seed only the official fixtures and a fake
# reader. Keep both the portable backup and the digest for inspection.
set -euo pipefail
umask 077
repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo"
if [[ "${1:-}" != --codegen ]]; then
  files="$(realpath "${1:?Pass the directory with the frozen PDFs and OCR archives}")"
fi
localCache="$HOME/.cache/public-parish-v2"
mkdir -p "$localCache"
lab=$(mktemp -d "$localCache/drill-XXXXXXXX")
printf 'Private rehearsal files in %s\n' "$lab"
backend="${V2_CONVEX_BACKEND:-$(find "$HOME/.cache/convex/binaries" -type f -name convex-local-backend | sort | tail -1)}"
test -x "$backend" || { echo 'Set V2_CONVEX_BACKEND to a local Convex binary.' >&2; exit 1; }
backend="$(realpath "$backend")"
test -x node_modules/.bin/convex
test -x node_modules/.bin/jiti
mkdir "$lab/tmp"
export TMPDIR="$lab/tmp"
captureOptions=()
if [[ "${2:-}" == --captures ]]; then
  RUN_V2_JOURNEY=1 V2_EXPORT_FOR_RESTORE="$(basename "$lab")" node_modules/.bin/vitest run evals/v2-journey.test.ts --maxWorkers=1
  sha256sum "$lab/captured.json" | cut -d' ' -f1 > "$lab/captured.sha256"
  captureOptions+=(--captures)
elif [[ -n "${2:-}" ]]; then
  echo 'Unsupported option.' >&2
  exit 1
fi
if [[ -n "${3:-}" || "$#" -gt 3 ]]; then
  [[ "$#" -eq 3 && "$2" = --captures && "$3" = --ui ]] || { echo 'Use --captures --ui for the browser check.' >&2; exit 1; }
fi
child=""
function stopScratchBackend() {
  if test -n "$child"; then
    kill -TERM "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
    child=""
  fi
}
trap stopScratchBackend EXIT
trap 'exit 1' INT TERM
# Snapshot just the source files. Exclude local env files, keys and schedules.
mkdir -p "$lab/code/convex" "$lab/code/src/lib" "$lab/code/scripts"
cp scripts/v2-evidence.ts scripts/v2-manifest.ts scripts/v2-isolated.ts scripts/v2-read-fixtures.ts scripts/v2-release-fixture.ts "$lab/code/scripts/"
cp convex.json package.json package-lock.json tsconfig.json "$lab/code/"
rsync -a --exclude '*.test.*' --exclude 'crons.ts' --exclude '*.md' --include '*/' --include '*.ts' --include '*.js' --include '*.json' --exclude '*' convex/ "$lab/code/convex/"
rsync -a --exclude '*.test.*' --include '*.ts' --exclude '*' src/lib/ "$lab/code/src/lib/"
sed "s|from '../convex/|from './|g" scripts/v2-restore-fixture.ts > "$lab/code/convex/isolatedDrill.ts"
test ! -e "$lab/code/convex/crons.ts"
printf 'AUTH_PRIVATE_KEY=no-keys-in-this-database\nAUTH_JWKS={}\nAUTH_GOOGLE_CLIENT_ID=offline\nAUTH_GOOGLE_CLIENT_SECRET=offline\nAGENTMAIL_API_KEY=no-sends\nAI_SPENDING_GUARD_ENABLED=true\nPIPELINE_SHADOW_ENABLED=false\nSOURCE_MONITORING_ENABLED=false\nPUBLIC_SITE_URL=https://restore.invalid\n' > "$lab/vars"
printf 'EMAIL_ADDRESS_HMAC_KEY=%s\nEMAIL_ENCRYPTION_KEY=%s\n' "$(openssl rand -base64 32)" "$(openssl rand -base64 32)" >> "$lab/vars"
printf '{"token":"%s","unsubscribe":"%s"}\n' "$(openssl rand -hex 30)" "$(openssl rand -hex 30)" > "$lab/drill.json"
function scratchCLI() {
  test -d "$sandbox/app"
  grep -qx "CONVEX_SELF_HOSTED_URL=http://127[.]0[.]0[.]1:$port" "$sandbox/admin.env"
  (cd "$sandbox/app" && env -i PATH="$PATH" HOME="$sandbox/home" TMPDIR="$TMPDIR" CI=1 NO_COLOR=1 node_modules/.bin/convex "$@" --env-file "$sandbox/admin.env") >> "$sandbox/cli.log" 2>&1
}
function startScratchBackend() {
  sandbox="$lab/$1"
  mkdir -p "$sandbox/home" "$sandbox/db"
  cp -R "$lab/code" "$sandbox/app"
  ln -s "$repo/node_modules" "$sandbox/app/node_modules"
  cp "$lab/drill.json" "$sandbox/"
  local secret name site reply
  secret="$(openssl rand -hex 32)"
  name="dry-run-$1"
  read -r port site < <(python3 - <<'PY'
import socket
with socket.socket() as a, socket.socket() as b:
    for s in (a, b):
        s.bind(("127.0.0.1",0))
    print(a.getsockname()[1],b.getsockname()[1])
PY
)
  printf 'CONVEX_SELF_HOSTED_URL=http://127.0.0.1:%d\nCONVEX_SELF_HOSTED_ADMIN_KEY=' "$port" > "$sandbox/admin.env"
  "$backend" keygen admin-key --instance-name "$name" --instance-secret "$secret" >> "$sandbox/admin.env"
  (cd "$sandbox/db" && exec env -i HOME="$sandbox/home" PATH="$PATH" TMPDIR="$TMPDIR" "$backend" --disable-beacon --instance-name "$name" --instance-secret "$secret" --interface 127.0.0.1 --port "$port" --site-proxy-port "$site" --local-storage ./storage ./sqlite) > "$sandbox/backend.log" 2>&1 &
  child=$!
  reply="$(curl -fsS --noproxy '*' --retry 12 --retry-delay 1 --retry-connrefused --max-time 4 "http://127.0.0.1:$port/version" 2>> "$sandbox/cli.log")"
  test -n "$reply" && kill -0 "$child"
  scratchCLI env set --from-file "$lab/vars"
  if [[ "$1" = codegen ]]; then
    # The backend validates component exports. It never runs a cron or
    # publishes any function from the checkout in this mode.
    mv "$sandbox/admin.env" "$sandbox/app/.env.local"
    (cd "$sandbox/app" && env -i PATH="$PATH" HOME="$sandbox/home" TMPDIR="$TMPDIR" CI=1 NO_COLOR=1 node_modules/.bin/convex codegen --typecheck disable)
  else
    scratchCLI dev --once --codegen disable --typecheck disable --tail-logs disable
  fi
}
function checkScratchFixture() {
  (cd "$sandbox/app" && env -i PATH="$PATH" HOME="$sandbox/home" TMPDIR="$TMPDIR" node_modules/.bin/jiti scripts/v2-isolated.ts --instance "$sandbox" --files "$files" --dockets --scenario "${captureOptions[@]}" "$@") | tee "$sandbox/checks.log"
}
if [[ "$1" = --codegen ]]; then
  rm "$lab/code/convex/isolatedDrill.ts"
  cp convex/crons.ts "$lab/code/convex/"
  startScratchBackend codegen
  stopScratchBackend
  cp "$sandbox/app/convex/_generated/"{api.d.ts,api.js,dataModel.d.ts,server.d.ts,server.js} convex/_generated/
  echo 'Generated Convex types with local schema validation.'
  exit 0
fi
function checkScratchUI() {
  local app="$sandbox/app"
  # No local environment files or admin credentials enter the web build.
  cp playwright.config.ts vite.config.ts tsr.config.json "$app/"
  mkdir -p "$app/e2e"
  cp e2e/release.spec.ts e2e/vite.preview.config.ts "$app/e2e/"
  rsync -a --exclude '.env*' src public "$app/"
  (cd "$app" && env -i PATH="$PATH" HOME="$sandbox/home" TMPDIR="$TMPDIR" CI=1 \
    V2_TEST_BACKEND="http://127.0.0.1:$port" VITE_CONVEX_URL="http://127.0.0.1:$port" \
    V2_TEST_STAGE="$1" V2_TEST_RECEIPT="$lab/shared.json" \
    PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}" \
    node_modules/.bin/playwright test e2e/release.spec.ts --workers=1)
}
startScratchBackend source
checkScratchFixture
if [[ "${3:-}" = --ui ]]; then checkScratchUI source; fi
scratchCLI export --path "$lab/records.zip" --include-file-storage
(cd "$lab" && sha256sum records.zip > SHA256SUMS)
stopScratchBackend
startScratchBackend restored
(cd "$lab" && sha256sum --check SHA256SUMS)
# The destination has a different secret and was empty at startup.
scratchCLI import --append "$lab/records.zip"
checkScratchFixture --verify
if [[ "${3:-}" = --ui ]]; then checkScratchUI restored; fi
cmp "$lab/source/checks.log" "$lab/restored/checks.log"
stopScratchBackend
echo 'Restore, management link, changed cadence and repeated one-click unsubscribe passed.'
cat "$lab/SHA256SUMS"

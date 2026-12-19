#!/usr/bin/env bash
# Public Parish — Safe Post-Cutover V2 Code Retirement Script
#
# Dry-run by default. Uses an explicit, verified allowlist of ONLY truly
# standalone obsolete V2 files (zero imports or Convex api/internal references
# from convex/schema.ts, convex/ask.ts, convex/crons.ts, convex/email/,
# convex/v3/, src/, or any kept test/module).
#
# Usage:
#   ./scripts/v3-retire-v2.sh           # Dry-run: verify import safety + print plan
#   ./scripts/v3-retire-v2.sh --apply   # Verify preconditions + import safety, git rm, npm run typecheck

set -euo pipefail

APPLY=false
for arg in "$@"; do
  case "$arg" in
    --apply)
      APPLY=true
      ;;
    -h|--help)
      cat <<'EOF'
Usage: scripts/v3-retire-v2.sh [--apply]

Dry-run by default: verifies zero remaining references across the codebase and
prints the explicit standalone V2 retirement allowlist.
With --apply: verifies clean git status, existing `v2-final` tag, and zero
remaining references, runs `git rm` on the allowlist, and runs `npm run typecheck`
(does NOT commit or push).
EOF
      exit 0
      ;;
    *)
      echo "ERROR: Unknown argument: $arg" >&2
      echo "Usage: scripts/v3-retire-v2.sh [--apply]" >&2
      exit 1
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "ERROR: Must be run inside the public-parish git repository." >&2
  exit 1
fi

DIRTY_STATUS="$(git status --porcelain)"
HAS_V2_TAG=false
if git rev-parse -q --verify refs/tags/v2-final >/dev/null 2>&1; then
  HAS_V2_TAG=true
fi

echo "=== Public Parish V2 Code Retirement Kit ==="
echo "Repo root:     $REPO_ROOT"
echo "Mode:          $(if $APPLY; then echo 'APPLY (destructive git rm + typecheck)'; else echo 'DRY-RUN (no files modified)'; fi)"
echo "Git tree:      $(if [[ -z "$DIRTY_STATUS" ]]; then echo 'clean'; else echo 'DIRTY'; fi)"
echo "Tag v2-final:  $(if $HAS_V2_TAG; then echo 'present'; else echo 'MISSING'; fi)"
echo ""

if $APPLY; then
  if [[ -n "$DIRTY_STATUS" ]]; then
    echo "REFUSED: Working tree is dirty. Commit, stash, or clean changes before running --apply." >&2
    exit 1
  fi
  if ! $HAS_V2_TAG; then
    echo "REFUSED: Required git tag 'v2-final' is missing." >&2
    echo "Create it on the final V2 commit first: git tag -a v2-final -m 'Final V2 production snapshot before V3 retirement'" >&2
    exit 1
  fi
fi

# Explicit, verified allowlist of ONLY truly standalone obsolete V2 files.
# Never uses a directory-wide convex/pipeline/* wildcard because schema.ts,
# ask.ts, crons.ts, email/, and src/ still reference shared V2 schemas/readers.
STANDALONE_V2_ALLOWLIST=(
  "convex/pipeline/coverage/boarddocs.ts"
  "convex/pipeline/coverage/boarddocsHtml.ts"
  "convex/pipeline/handoff.ts"
  "convex/pipeline/handoffRecords.ts"
  "convex/pipeline/handoff.test.ts"
  "convex/pipeline/packets.ts"
)

TARGETS=()
for relpath in "${STANDALONE_V2_ALLOWLIST[@]}"; do
  if [[ -f "$relpath" ]]; then
    TARGETS+=("$relpath")
  fi
done

echo "--- KEPT modules (referenced by schema, ask, crons, email, v3, or src) ---"
KEPT_MODULES=(
  "convex/schema.ts & convex/pipeline/*Schema.ts / tables.ts"
  "convex/pipeline/reading*.ts"
  "convex/receipts/locators.ts"
  "convex/receipts/money.ts"
  "convex/receipts/quotes.ts"
  "convex/sources/registry.ts"
  "convex/v3/*"
)
for kept in "${KEPT_MODULES[@]}"; do
  echo "  KEEP  $kept"
done
echo ""

echo "--- EXPLICIT STANDALONE V2 allowlist (${#TARGETS[@]} existing files) ---"
if [[ ${#TARGETS[@]} -eq 0 ]]; then
  echo "  (none — standalone V2 obsolete files already retired)"
  exit 0
fi

for target in "${TARGETS[@]}"; do
  echo "  RETIRE  $target"
done
echo ""

# Verify zero remaining imports or Convex API references to any target file
# across convex/schema.ts, convex/ask.ts, convex/crons.ts, convex/email/,
# convex/v3/, src/, and all other kept modules/tests.
echo "--- Import & reference safety check ---"
node -e '
const fs = require("node:fs");
const path = require("node:path");

const targets = process.argv.slice(1);
const targetSet = new Set(targets);

function walk(dir) {
  let out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "_generated" || entry.name === "node_modules" || entry.name === "dist") continue;
      out = out.concat(walk(full));
    } else if (/\.(ts|tsx|mjs|cjs|js)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

const scanFiles = [
  ...walk("convex"),
  ...walk("src"),
  ...walk("evals"),
  ...walk("scripts"),
].filter((f) => !targetSet.has(f));

const violations = [];
for (const target of targets) {
  const stem = target.replace(/\.tsx?$/, "");
  const base = path.basename(stem);
  const convexApiPath = stem.replace(/^convex\//, "").replace(/\//g, ".");
  const escapedBase = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedApi = convexApiPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const importPattern = new RegExp(
    `(?:from\\s+|import\\s*\\(\\s*|import\\s+)["\x27][^"\x27]*/${escapedBase}(?:\\.tsx?)?["\x27]|\\b(?:api|internal)\\.${escapedApi}\\b`
  );

  for (const file of scanFiles) {
    const content = fs.readFileSync(file, "utf8");
    if (importPattern.test(content)) {
      violations.push({ target, file });
    }
  }
}

if (violations.length > 0) {
  console.error("REFUSED: Active references found to retirement target(s):");
  for (const v of violations) {
    console.error(`  - ${v.target} is referenced by ${v.file}`);
  }
  process.exit(1);
}
console.log(`PASS: Verified 0 remaining references across ${scanFiles.length} kept files.`);
' -- "${TARGETS[@]}"
echo ""

if ! $APPLY; then
  echo "Dry-run complete. No files were removed."
  if [[ -n "$DIRTY_STATUS" || "$HAS_V2_TAG" == false ]]; then
    echo "Preconditions still needed before --apply:"
    if [[ -n "$DIRTY_STATUS" ]]; then
      echo "  - Clean or commit working tree changes"
    fi
    if [[ "$HAS_V2_TAG" == false ]]; then
      echo "  - Create rollback tag: git tag -a v2-final -m 'Final V2 production snapshot'"
    fi
  fi
  echo "To apply removal after 24h V3 production smoke check: ./scripts/v3-retire-v2.sh --apply"
  exit 0
fi

echo "Applying retirement via git rm..."
git rm -f -- "${TARGETS[@]}"

echo ""
echo "Running npm run typecheck to verify build integrity..."
npm run typecheck

echo ""
echo "Retired ${#TARGETS[@]} standalone obsolete V2 files (staged in git, NOT committed) and typecheck passed."
echo "Next steps:"
echo "  1. Run: npm run verify"
echo "  2. Run: npx jiti scripts/v3-proof-runner.ts --proof all"
echo "  3. Review \`git status\` / \`git diff --staged\` and commit when ready."

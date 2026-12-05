#!/usr/bin/env bash
# Checks that the bot's committed change (BASE..HEAD) stays within what it may
# ship without a developer looking at it. Prints `reason=...` when it does
# not, and `migrations=...` (space-separated new migration files) when it does.
#
#   .github/issue-bot/guard.sh <base-commit>
set -euo pipefail
base=${1:?usage: guard.sh <base-commit>}
here=$(dirname "$0")

reason() { echo "reason=$*"; exit 0; }

changed=$(git diff --name-only "$base" HEAD)
[ -n "$changed" ] || reason "The change is empty."

off_limits=$(grep -E '^(\.github/|package\.json$|package-lock\.json$|\.env|playwright\.config\.ts$|next\.config\.ts$|src/proxy\.ts$|e2e/(credentials|db|auth\.setup)\.ts$)' <<<"$changed" || true)
[ -z "$off_limits" ] || reason "The change touches files the bot may not change: $(tr '\n' ' ' <<<"$off_limits")"

# supabase/: only brand-new migration files with a number main doesn't use.
# Numbers need not follow main's highest: two open changes take different
# numbers, and either may ship first. migrate.sh applies whatever is missing.
used=$(git ls-tree --name-only "$base" supabase/migrations/ | sed -E 's#.*/([0-9]{4})_.*#\1#')
migrations=""
while IFS=$'\t' read -r status path; do
  [[ $path == supabase/* ]] || continue
  [[ $status == A && $path =~ ^supabase/migrations/([0-9]{4})_[a-z0-9_]+\.sql$ ]] ||
    reason "The change edits $path; the bot may only add new migration files."
  ! grep -qx "${BASH_REMATCH[1]}" <<<"$used" ||
    reason "New migration $path reuses number ${BASH_REMATCH[1]}, which is already taken."
  used="$used"$'\n'"${BASH_REMATCH[1]}"
  migrations="$migrations $path"
done < <(git diff --name-status "$base" HEAD)

if [ -n "$migrations" ]; then
  # shellcheck disable=SC2086
  problems=$(node "$here/check-migration.mjs" $migrations) ||
    reason "The migration is not safe to apply unreviewed: $(tr '\n' ' ' <<<"$problems")"
fi

grep -qE '^e2e/.*\.spec\.ts$' <<<"$changed" || reason "The change has no e2e test."

echo "migrations=${migrations# }"

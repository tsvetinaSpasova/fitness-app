#!/usr/bin/env bash
# Apply the files in supabase/migrations that a database has not had yet, in
# order, each in its own transaction, and record them in
# app_migrations.applied (a schema the API does not expose).
#
#   .github/issue-bot/migrate.sh "<postgres connection string>"
#
# Use the session pooler string (port 5432): GitHub runners have no IPv6, so
# the direct db.<ref>.supabase.co host is unreachable from them.
#
# The tracking table was created by hand with 0001-0008 already recorded. The
# script refuses to run without it rather than replay every migration.
set -euo pipefail

db=${1:?usage: migrate.sh <database-url>}
dir=$(git rev-parse --show-toplevel)/supabase/migrations
run() { psql "$db" -X -q -v ON_ERROR_STOP=1 "$@"; }

if [ "$(run -tAc "select to_regclass('app_migrations.applied') is not null")" != t ]; then
  echo "migrate: app_migrations.applied is missing on this database; refusing to replay all migrations" >&2
  exit 1
fi

for file in "$dir"/*.sql; do
  name=$(basename "$file" .sql)
  version=${name%%_*}
  [[ $version =~ ^[0-9]{4}$ ]] || { echo "migrate: bad file name $name" >&2; exit 1; }
  sha=$(shasum -a 256 "$file" | cut -d' ' -f1)
  applied=$(run -tAc "select sha256 from app_migrations.applied where version = '$version'")
  if [ -n "$applied" ]; then
    if [ "$applied" != "$sha" ]; then
      echo "migrate: $name was already applied with different contents; fix by hand" >&2
      exit 1
    fi
    continue
  fi
  echo "migrate: applying $name"
  run --single-transaction -f "$file" \
    -c "insert into app_migrations.applied (version, name, sha256) values ('$version', '$name', '$sha')"
done
echo "migrate: up to date"

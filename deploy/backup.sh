#!/usr/bin/env bash
# Dumps the database into backups/ and deletes dumps older than 14 days.
#
# Restore (replaces the whole database; run from the repo root):
#   c() { docker compose -f deploy/compose.yml --env-file deploy/.env "$@"; }
#   c stop web api sync worker
#   c exec -T postgres dropdb -U mirro --force mirro
#   c exec -T postgres createdb -U mirro mirro
#   c exec -T postgres pg_restore -U mirro -d mirro --exit-on-error --single-transaction \
#     < backups/mirro-YYYYMMDDTHHMMSSZ.dump
#   deploy/deploy.sh --no-pull
set -euo pipefail

dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
backups="$dir/../backups"

umask 077
mkdir -p "$backups"
chmod 700 "$backups"

tmp="$(mktemp "$backups/.dump.XXXXXX")"
trap 'rm -f "$tmp"' EXIT

docker compose -f "$dir/compose.yml" --env-file "$dir/.env" \
  exec -T postgres pg_dump -U mirro -d mirro --format=custom </dev/null >"$tmp"

if [[ ! -s $tmp ]]; then
  echo 'Backup failed: the dump is empty.' >&2
  exit 1
fi

file="$backups/mirro-$(date -u +%Y%m%dT%H%M%SZ).dump"
mv "$tmp" "$file"
find "$backups" -maxdepth 1 -type f -name 'mirro-*.dump' -mtime +14 -delete
echo "Backup written: $file"

#!/usr/bin/env bash
# Runs on the server: pull, build, back up, start. Usage: deploy/deploy.sh [--no-pull]
set -euo pipefail

dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
compose=(docker compose -f "$dir/compose.yml" --env-file "$dir/.env")

pull=1
case "${1:-}" in
  '') ;;
  --no-pull) pull=0 ;;
  *)
    echo "Usage: $0 [--no-pull]" >&2
    exit 1
    ;;
esac

if [[ ! -f $dir/.env ]]; then
  echo "$dir/.env is missing. Create it with deploy/init-env.sh <domain>." >&2
  exit 1
fi

if ((pull)); then
  git -C "$dir/.." pull --ff-only
  # Start again, in case the pull changed this script.
  exec "$dir/deploy.sh" --no-pull
fi

show_failures() {
  local status=$?
  trap - EXIT
  ((status == 0)) && return
  echo "Deploy failed (exit $status)." >&2
  local failing
  failing="$("${compose[@]}" ps -a --format '{{.Service}} {{.State}} {{.Health}} {{.ExitCode}}' |
    awk '$2 == "restarting" || $3 == "unhealthy" || ($2 == "exited" && $NF != 0) { print $1 }')" || true
  # With nothing clearly failing (a timeout, say), show every service.
  # shellcheck disable=SC2086
  "${compose[@]}" logs --tail 50 $failing >&2 || true
  exit "$status"
}

"${compose[@]}" build
trap show_failures EXIT

running="$("${compose[@]}" ps --status running --services)"
if grep -qx postgres <<<"$running"; then
  "$dir/backup.sh"
fi

"${compose[@]}" up -d --wait --wait-timeout 180
"${compose[@]}" ps

#!/usr/bin/env bash
# Writes deploy/.env with fresh secrets. Usage: deploy/init-env.sh <domain>
set -euo pipefail

env_file="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/.env"
domain="${1:-}"

label='[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?'
# The last label must start with a letter, which rules out IP addresses.
hostname="^(${label}\.)+[A-Za-z]([A-Za-z0-9-]*[A-Za-z0-9])?$"
if [[ $# -ne 1 || ! ($domain == localhost || $domain =~ $hostname) ]]; then
  echo "Usage: $0 <domain>   (a bare hostname such as board.example.com)" >&2
  exit 1
fi

# A new password would not match the one already stored in the Postgres volume.
if [[ -e $env_file || -L $env_file ]]; then
  echo "$env_file already exists; not overwriting it." >&2
  exit 1
fi

postgres_password="$(openssl rand -hex 32)"
jwt_secret="$(openssl rand -hex 32)"
internal_secret="$(openssl rand -hex 32)"

umask 077
cat >"$env_file" <<ENV
DOMAIN=$domain
POSTGRES_PASSWORD=$postgres_password
JWT_SECRET=$jwt_secret
INTERNAL_SECRET=$internal_secret
# AI features: add a key from console.groq.com, with Zero Data Retention turned on there.
GROQ_API_KEY=
# Unauthenticated test hooks. The graders need them: set to 0 after grading.
EVAL_HOOKS=1
LOG_LEVEL=info
ENV

echo "Wrote $env_file. Keep a copy somewhere safe."

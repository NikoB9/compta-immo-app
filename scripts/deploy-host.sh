#!/usr/bin/env bash
set -Eeuo pipefail

cd /opt/compta-immo-app

branch=$(git branch --show-current)
if [[ "$branch" != "main" ]]; then
  printf 'Refusing deployment from branch %s (expected main).\n' "$branch" >&2
  exit 1
fi
if [[ -n "$(git status --porcelain)" ]]; then
  printf 'Refusing deployment: checkout is not clean.\n' >&2
  exit 1
fi

# The owner's AI agent key is encrypted with this secret. Create it once and never
# replace an existing value: the stored agent key would become unreadable.
env_file=infra/deploy/.env
if ! grep -qE '^SETTINGS_ENCRYPTION_KEY=.+' "$env_file"; then
  settings_key=$(openssl rand -base64 32)
  env_next=$(mktemp "$env_file.XXXXXX")
  chmod 600 "$env_next"
  { sed -e '/^SETTINGS_ENCRYPTION_KEY=/d' -e '$a\' "$env_file"; printf 'SETTINGS_ENCRYPTION_KEY=%s\n' "$settings_key"; } > "$env_next"
  chown --reference="$env_file" "$env_next"
  mv "$env_next" "$env_file"
  unset settings_key
  printf 'Generated SETTINGS_ENCRYPTION_KEY in %s.\n' "$env_file"
fi

compose=(docker compose --env-file infra/deploy/.env)
"${compose[@]}" build app
"${compose[@]}" --profile ops run --rm migrate
"${compose[@]}" up -d app
"${compose[@]}" ps

health=starting
for attempt in {1..30}; do
  health=$(docker inspect --format '{{.State.Health.Status}}' compta-immo-app-app-1)
  [[ "$health" == "healthy" ]] && break
  if [[ "$health" == "unhealthy" ]]; then
    docker logs --tail 80 compta-immo-app-app-1 >&2
    break
  fi
  sleep 2
done
if [[ "$health" != "healthy" ]]; then
  printf 'Application health is %s (expected healthy).\n' "$health" >&2
  exit 1
fi

http_status=$(curl --silent --output /dev/null --write-out '%{http_code}' http://127.0.0.1:3000/)
if [[ "$http_status" != "401" ]]; then
  printf 'Unauthenticated local health request returned HTTP %s (expected 401).\n' "$http_status" >&2
  exit 1
fi

printf 'Deployed commit: %s\n' "$(git rev-parse --short HEAD)"
printf 'Container health: %s; unauthenticated HTTP status: %s\n' "$health" "$http_status"

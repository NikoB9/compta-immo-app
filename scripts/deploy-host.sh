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

compose=(docker compose --env-file infra/deploy/.env)
git pull --ff-only origin main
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

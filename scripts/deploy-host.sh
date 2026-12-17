#!/usr/bin/env bash
set -Eeuo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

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

# COMPOSE_FILE, COMPOSE_PROJECT_NAME and APP_URL let scripts/test-deploy.sh use a throwaway project.
app_url=${APP_URL:-http://127.0.0.1:3000}
backup_root=$PWD/backups/deploy
backups_kept=5
compose() { docker compose --env-file "$env_file" "$@"; }

image_name=''
previous_image=''
backup_path=''
scanner_stopped=false
release_started=false

wait_until_healthy() {
  local container health
  for _ in {1..45}; do
    container=$(compose ps -q --all app)
    health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$container" || true)
    case $health in
      healthy) return 0 ;;
      unhealthy) return 1 ;;
    esac
    sleep 2
  done
  return 1
}

http_status() {
  curl --silent --max-time 15 --output /dev/null --write-out '%{http_code}' "$app_url$1" || true
}

restore_previous() {
  local container
  container=$(compose ps -q --all app)
  if [[ -n "$container" && "$(docker inspect --format '{{.Image}}' "$container")" != "$previous_image" ]]; then
    printf '\nLast log lines of the version that failed:\n'
    docker logs --tail 80 "$container"
    printf '\n'
  fi
  if [[ -z "$previous_image" ]]; then
    printf 'DEPLOYMENT FAILED. There is no previous version to put back.\n'
  else
    docker tag "$previous_image" "$image_name"
    compose up -d --no-deps --no-build app
    if wait_until_healthy && [[ "$(http_status /)" == 401 ]]; then
      printf 'DEPLOYMENT FAILED. The previous version is back and healthy.\n'
    else
      printf 'DEPLOYMENT FAILED. The previous version was put back but is not healthy either. The site needs a manual check.\n'
    fi
  fi
  if [[ -n "$backup_path" ]]; then
    printf 'The database was not rolled back. Backup made before the migrations: %s\n' "$backup_path"
  fi
}

finish() {
  local status=$?
  trap - EXIT
  trap '' HUP INT TERM PIPE
  set +e
  if [[ "$scanner_stopped" == true ]]; then
    compose start clamav || printf 'The antivirus could not be started again.\n' >&2
  fi
  if [[ "$release_started" == true ]]; then restore_previous >&2; fi
  exit "$status"
}
trap finish EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

container=$(compose ps -q --all app)
if [[ -n "$container" ]]; then
  image_name=$(docker inspect --format '{{.Config.Image}}' "$container")
  previous_image=$(docker inspect --format '{{.Image}}' "$container")
  docker tag "$previous_image" "${image_name%%:*}:previous"
fi

# The build and the antivirus signatures do not fit together in the memory of the server.
if [[ -n "$(compose ps -q --status running clamav)" ]]; then
  scanner_stopped=true
  compose stop clamav
fi
compose build app
if [[ "$scanner_stopped" == true ]]; then
  compose start clamav
  scanner_stopped=false
fi

if [[ -n "$container" ]]; then
  COMPOSE_ENV_FILE=$env_file BACKUP_DIR=$backup_root sh infra/deploy/backup.sh
  mapfile -t backups < <(find "$backup_root" -mindepth 1 -maxdepth 1 -type d -regextype posix-extended \
    -regex '.*/compta-immo-[0-9]{8}T[0-9]{6}Z-[0-9]+' | LC_ALL=C sort)
  backup_path=${backups[-1]}
  if ((${#backups[@]} > backups_kept)); then
    rm -rf -- "${backups[@]:0:${#backups[@]}-backups_kept}"
  fi
fi

# From here, any failure puts the previous image back.
release_started=true
compose --profile ops run --rm migrate
compose up -d app
compose ps
if ! wait_until_healthy; then
  printf 'The new version is not healthy.\n' >&2
  exit 1
fi
health_status=$(http_status /api/health)
root_status=$(http_status /)
if [[ "$health_status" != 200 || "$root_status" != 401 ]]; then
  printf 'Health check returned HTTP %s (expected 200) and unauthenticated request HTTP %s (expected 401).\n' "$health_status" "$root_status" >&2
  exit 1
fi
release_started=false

printf 'Deployed commit: %s\n' "$(git rev-parse --short HEAD)"
printf 'Health: %s\n' "$(curl --silent --max-time 15 "$app_url/api/health")"
printf 'Unauthenticated HTTP status: %s\n' "$root_status"
if [[ -n "$backup_path" ]]; then printf 'Backup made before the migrations: %s\n' "$backup_path"; fi

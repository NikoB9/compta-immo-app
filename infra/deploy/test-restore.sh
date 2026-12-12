#!/usr/bin/env bash
set -euo pipefail
work=$(mktemp -d)
export COMPOSE_PROJECT_NAME="restoretest$(date +%s)$$"
export COMPOSE_FILE="$work/compose.yaml" COMPOSE_ENV_FILE="$work/test.env" BACKUP_DIR="$work/backups"
touch "$COMPOSE_ENV_FILE"
cat > "$COMPOSE_FILE" <<'YAML'
services:
  database:
    image: postgres:18
    environment:
      POSTGRES_USER: postgres
      POSTGRES_DB: postgres
      POSTGRES_PASSWORD: test-only
    healthcheck:
      test: ["CMD", "pg_isready", "-U", "postgres", "-h", "127.0.0.1"]
      interval: 2s
      retries: 30
  app:
    image: node:24-bookworm-slim
    command: ["sleep", "infinity"]
    volumes:
      - source:/var/lib/compta-immo/documents
volumes:
  source:
YAML
cleanup() {
  docker compose down -v
  if [[ ${volume:-} =~ ^compta_restore_documents_[0-9]+_[0-9]+$ ]]; then docker volume rm "$volume"; fi
  rm -rf "$work"
}
trap cleanup EXIT
docker compose up -d --wait
sql() { docker compose exec -T database psql -X -v ON_ERROR_STOP=1 -U postgres "$@"; }
sql -c 'CREATE ROLE app_runtime NOLOGIN'
for migration in infra/postgres/migrations/*.sql; do sql < "$migration" >/dev/null; done
sql < infra/postgres/ops/grant_runtime_session_access.sql
sql < infra/postgres/ops/grant_runtime_ledger_access.sql
sql -c "INSERT INTO app.workspace(id,name) VALUES ('20000000-0000-4000-8000-000000000001','snapshot')"
key=20000000-0000-4000-8000-000000000001/40000000-0000-4000-8000-000000000001
docker compose exec -T app sh -ec '
  cd /var/lib/compta-immo/documents
  umask 077
  mkdir "$(dirname "$1")"
  printf proof > "$1"
  chown -R 1001:1001 .
' sh "$key"
sh infra/deploy/backup.sh
docker compose exec -T app node -e 'process.exit(0)'
sql -c "UPDATE app.workspace SET name='live'"
backup=("$BACKUP_DIR"/compta-immo-*)
cp -r "${backup[0]}" "$work/broken"
printf bad >> "$work/broken/documents.tar"
if sh infra/deploy/restore-staging.sh "$work/broken"; then exit 1; fi
sh infra/deploy/restore-staging.sh "${backup[0]}" | tee "$work/result"
db=$(sed -n 's/^Staging restore created. Database: //p' "$work/result")
volume=$(sed -n 's/^Document volume: //p' "$work/result")
[[ $db =~ ^restore_[0-9]+_[0-9]+$ && $volume =~ ^compta_restore_documents_[0-9]+_[0-9]+$ ]]
[[ $(sql -Atc 'SELECT name FROM app.workspace') == live ]]
[[ $(sql -d "$db" -Atc 'SELECT name FROM app.workspace') == snapshot ]]
[[ $(sql -d "$db" -Atc "SELECT has_table_privilege('app_runtime','app.user_profile','UPDATE') AND NOT has_table_privilege('app_runtime','app.user_profile','DELETE')") == t ]]
docker run --rm --user 1001:1001 -v "$volume:/docs" --entrypoint sh postgres:18 -ec '
  cd /docs
  test "$(cat "$1")" = proof
  test "$(stat -c %a "$1")" = 600
  test "$(stat -c %a .)" = 700
  test -w "$1"
' sh "$key"

#!/usr/bin/env bash
# Runs deploy-host.sh on a throwaway Compose project: a first deployment, failures that must
# put the previous version back, then a successful update.
set -euo pipefail

source_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
work=$(mktemp -d)
port=${TEST_PORT:-3199}
export COMPOSE_PROJECT_NAME="deploytest$(date +%s)$$"
export APP_URL="http://127.0.0.1:$port"

mkdir -p "$work/site/scripts" "$work/site/infra/deploy"
cd "$work/site"
cp "$source_root/scripts/deploy-host.sh" scripts/
cp "$source_root/infra/deploy/backup.sh" infra/deploy/
cp "$source_root/.gitignore" .
printf 'POSTGRES_DB=postgres\n' > infra/deploy/.env
cat > docker-compose.yml <<YAML
services:
  database:
    image: postgres:18
    environment:
      POSTGRES_USER: postgres
      POSTGRES_DB: postgres
      POSTGRES_PASSWORD: test-only
    healthcheck:
      test: ["CMD", "pg_isready", "-U", "postgres", "-h", "127.0.0.1"]
      interval: 1s
      retries: 60
  migrate:
    image: postgres:18
    profiles: ["ops"]
    entrypoint: ["sh", "/migrate.sh"]
    volumes:
      - ./migrate.sh:/migrate.sh:ro
    depends_on:
      database:
        condition: service_healthy
  clamav:
    image: postgres:18
    init: true
    entrypoint: ["sleep", "infinity"]
  app:
    build: .
    init: true
    ports:
      - "127.0.0.1:$port:3000"
    volumes:
      - documents:/var/lib/compta-immo/documents
    depends_on:
      database:
        condition: service_healthy
      clamav:
        condition: service_started
    healthcheck:
      test: ["CMD", "bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/3000 && printf 'GET /api/health HTTP/1.0\\\\r\\\\n\\\\r\\\\n' >&3 && grep -q ' 200 ' <&3"]
      interval: 1s
      retries: 3
volumes:
  documents:
YAML
cat > Dockerfile <<'DOCKERFILE'
FROM postgres:18
COPY build.sh app.pl version /app/
RUN sh /app/build.sh && mkdir -p /var/lib/compta-immo/documents
ENTRYPOINT ["perl", "/app/app.pl"]
DOCKERFILE
cat > app.pl <<'PERL'
use IO::Socket::INET;
open my $file, "<", "/app/version"; chomp(my $version = <$file>);
$| = 1; print "version $version started\n";
my $server = IO::Socket::INET->new(LocalPort => 3000, Listen => 5, ReuseAddr => 1) or die;
while (my $client = $server->accept) {
  my $path = (split / /, <$client> // "")[1] // "";
  my $status = $path eq "/api/health" ? ($version =~ /broken/ ? 503 : 200) : 401;
  print $client "HTTP/1.0 $status Test\r\n\r\n$version";
}
PERL
printf 'true\n' > build.sh
printf 'true\n' > migrate.sh

cleanup() {
  docker compose --env-file infra/deploy/.env --profile ops down -v --remove-orphans > /dev/null 2>&1
  docker image rm "$COMPOSE_PROJECT_NAME-app" "$COMPOSE_PROJECT_NAME-app:previous" > /dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

git init --quiet --initial-branch=main
release() {
  printf '%s\n' "$1" > version
  git add --all
  git -c user.name=Test -c user.email=test@example.invalid commit --quiet --allow-empty --message "$1"
}
deploy() { bash scripts/deploy-host.sh > "$work/log" 2>&1; }
fail() { printf 'FAILED: %s\n' "$1" >&2; cat "$work/log" >&2; exit 1; }
must_fail() { if deploy; then fail "$1 should have been refused"; fi; }
must_log() { grep -q -- "$1" "$work/log" || fail "the log does not say: $1"; }
must_not_log() { if grep -q -- "$1" "$work/log"; then fail "the log says: $1"; fi; }
must_serve() {
  [[ "$(curl --silent "$APP_URL/api/health")" == "$1" ]] || fail "$1 is not the running version"
  [[ -n "$(docker compose --env-file infra/deploy/.env ps -q --status running clamav)" ]] || fail 'the antivirus is stopped'
  [[ -z "$(git status --porcelain)" ]] || fail 'the checkout is not clean, so the next deployment would be refused'
}

printf '1. First deployment, with nothing running\n'
release one
deploy || fail 'the first deployment'
must_serve one
must_not_log 'Backup'

printf '2. New version that never becomes healthy\n'
release two-broken
must_fail 'An unhealthy version'
must_log 'version two-broken started'
must_log 'The previous version is back and healthy'
must_log "Backup made before the migrations: $PWD/backups/deploy/compta-immo-"
must_serve one

printf '3. Build that fails\n'
printf 'false\n' > build.sh
release three
must_fail 'A failed build'
must_serve one

printf '4. Migration that fails\n'
printf 'true\n' > build.sh
printf 'exit 1\n' > migrate.sh
release four
must_fail 'A failed migration'
must_log 'The previous version is back and healthy'
must_serve one

printf '5. Good version, deployed while the app is stopped\n'
printf 'true\n' > migrate.sh
for day in 01 02 03 04 05 06; do mkdir "backups/deploy/compta-immo-202001${day}T000000Z-1"; done
mkdir backups/deploy/compta-immo-20200101T000000Z-1-kept-by-hand
docker compose --env-file infra/deploy/.env stop app > /dev/null 2>&1
release five
deploy || fail 'the update'
must_serve five
[[ "$(docker run --rm --entrypoint cat "$COMPOSE_PROJECT_NAME-app:previous" /app/version)" == one ]] || fail 'the previous image was not kept'
[[ "$(find backups/deploy -regex '.*Z-[0-9]+' | wc -l)" == 5 ]] || fail 'five backups should remain'
[[ ! -e backups/deploy/compta-immo-20200104T000000Z-1 && -d backups/deploy/compta-immo-20200105T000000Z-1 ]] || fail 'the oldest backups should go first'
[[ -d backups/deploy/compta-immo-20200101T000000Z-1-kept-by-hand ]] || fail 'a folder with another name was deleted'
printf 'All deployment checks passed.\n'

#!/usr/bin/env bash
# Runs on the VPS. Pulls the latest image from GHCR and recreates the stack.
set -euo pipefail
cd "$(dirname "$0")"

COMPOSE_FILE="docker-compose.prod.yml"
export BACKEND_IMAGE="${BACKEND_IMAGE:-}"

echo "========================================="
echo ">>> BACKEND DEPLOY START"
echo ">>> HOST=$(hostname)"
echo ">>> DATE=$(date -Is)"
echo ">>> BACKEND_IMAGE=${BACKEND_IMAGE:-<unset>}"
echo ">>> COMPOSE_FILE=$COMPOSE_FILE"
echo ">>> DOCKER_VERSION=$(docker --version)"
echo ">>> COMPOSE_VERSION=$(docker compose version || echo 'compose plugin missing')"
echo ">>> WHOAMI=$(whoami)"
echo ">>> PWD=$(pwd)"
echo "========================================="

docker_retry() {
  local max=5
  local delay=10
  local n=1
  while [ $n -le $max ]; do
    echo ">>> [docker_retry] Attempt $n/$max: $*"
    if "$@"; then
      echo ">>> [docker_retry] Success on attempt $n"
      return 0
    fi
    echo ">>> [docker_retry] Failed attempt $n/$max — retrying in ${delay}s..."
    sleep $delay
    n=$((n+1))
  done
  echo ">>> [docker_retry] All $max attempts failed"
  return 1
}

echo ">>> Registry login check:"
docker info 2>&1 | grep -i 'Username\|Registry' || true

echo ">>> Pre-pulling image directly with retry..."
docker_retry docker pull "${BACKEND_IMAGE}" || echo ">>> WARNING: direct docker pull failed, will try compose pull"

echo ">>> Pulling latest image via compose with retry..."
docker_retry docker compose -f "$COMPOSE_FILE" pull || {
  echo ">>> ERROR: docker compose pull failed after retries — trying docker-compose fallback"
  docker-compose -f "$COMPOSE_FILE" pull
}

# Ensure durable Mongo data dir exists on the host (bind-mounted in compose).
mkdir -p /opt/katisha/data/mongo

# Merge server-local secrets (e.g. PAYOUT_PIN) that are intentionally NOT in
# GitHub Actions PROD_ENV. /opt/katisha/.env lives only on the VPS, so the pin
# is never written to the repo or Actions secrets and survives every redeploy.
if [ -f /opt/katisha/.env ]; then
  sed -i '/^PAYOUT_PIN=/d' .env.production 2>/dev/null || true
  grep -E '^PAYOUT_PIN=' /opt/katisha/.env >> .env.production || true
  chmod 600 .env.production
  echo ">>> Merged server-local secrets (/opt/katisha/.env)"
else
  echo ">>> WARNING: /opt/katisha/.env not found — PAYOUT_PIN (and $MONGO_ROOT_PASSWORD) must come from PROD_ENV"
fi

echo ">>> Recreating services (never use 'down -v' — that deletes DB data)"
# Force-recreate only the api so changes to .env.production (for example the
# Firebase service-account path) and re-written bind-mounted files are always
# picked up, even when the image digest is unchanged (e.g. a CI-only commit).
# Mongodb is selected implicitly as a dependency but is never recreated, so its
# bind-mounted data stays intact.
docker compose -f "$COMPOSE_FILE" up -d --force-recreate api

echo ">>> Waiting for API health"
for i in $(seq 1 30); do
  # Bypasses the config-file exec bug by checking the container directly via its docker container name
  health="$(docker exec $(docker compose -f "$COMPOSE_FILE" ps -q api) wget -qO- http://127.0.0.1:5001/health 2>/dev/null || true)"
  if [ -n "$health" ]; then
    # Includes push:"ready"|"disabled" so a missing Firebase secret is obvious
    # in the deploy log instead of silently dropping background alerts.
    echo ">>> API is healthy: $health"
    docker compose -f "$COMPOSE_FILE" ps
    docker image prune -f || true
    echo ">>> Deploy finished"
    exit 0
  fi
  sleep 2
done

echo ">>> API failed the health check — showing recent logs"
docker compose -f "$COMPOSE_FILE" logs --tail=80 api
exit 1

#!/usr/bin/env bash
# Runs on the VPS. Pulls the latest image from GHCR and recreates the stack.
set -euo pipefail
cd "$(dirname "$0")"

COMPOSE_FILE="docker-compose.prod.yml"

echo ">>> Pulling latest image"
COMPOSE_FILE="$COMPOSE_FILE" docker compose pull

echo ">>> Recreating services"
COMPOSE_FILE="$COMPOSE_FILE" docker compose up -d

echo ">>> Waiting for API health"
for i in $(seq 1 30); do
  # Bypasses the config-file exec bug by checking the container directly via its docker container name
  if docker exec $(COMPOSE_FILE="$COMPOSE_FILE" docker compose ps -q api) wget -qO- http://127.0.0.1:5001/health >/dev/null 2>&1; then
    echo ">>> API is healthy"
    COMPOSE_FILE="$COMPOSE_FILE" docker compose ps
    docker image prune -f
    echo ">>> Deploy finished"
    exit 0
  fi
  sleep 2
done

echo ">>> API failed the health check — showing recent logs"
COMPOSE_FILE="$COMPOSE_FILE" docker compose logs --tail=80 api
exit 1

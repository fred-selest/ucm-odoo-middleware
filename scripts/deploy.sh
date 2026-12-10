#!/usr/bin/env bash
# Déploiement du middleware UCM ↔ Odoo sur le VPS, avec retour arrière automatique.
#
# Usage (dans /opt/stacks/ucm-odoo-middleware) :
#   scripts/deploy.sh            # git pull origin/main + build + déploiement
#   scripts/deploy.sh --no-pull  # déploie le code déjà présent
#   scripts/deploy.sh --rollback # remet la dernière image de secours
#
# Étapes : image de secours → git pull → build → smoke-test de l'image →
# up -d → attente de /health (200) → sinon retour arrière automatique.
# Garde les KEEP_ROLLBACKS dernières images de secours.
set -euo pipefail

cd "$(dirname "$0")/.."

IMAGE="ucm-odoo-middleware"
CONTAINER="ucm_odoo_middleware"
HEALTH_URL="http://127.0.0.1:3000/health"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-90}"
KEEP_ROLLBACKS="${KEEP_ROLLBACKS:-3}"

log()  { printf '\033[1;34m[deploy]\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[deploy] ÉCHEC :\033[0m %s\n' "$*" >&2; }

latest_rollback() {
  docker images "$IMAGE" --format '{{.Tag}}' | grep '^rollback-' | sort -r | head -1
}

# 200 = sain. 503 = application démarrée mais dépendance externe (UCM, Odoo)
# indisponible : ce n'est pas la faute du déploiement, on ne revient pas en
# arrière pour ça (on le signale). Pas de réponse = échec.
wait_healthy() {
  local deadline=$((SECONDS + HEALTH_TIMEOUT)) code=""
  sleep 5
  while (( SECONDS < deadline )); do
    code=$(curl -s -o /dev/null -w '%{http_code}' -m 5 "$HEALTH_URL" || true)
    [[ "$code" == "200" ]] && return 0
    sleep 3
  done
  if [[ "$code" == "503" ]]; then
    log "ATTENTION : application démarrée mais dégradée (503) — vérifier UCM/Odoo"
    return 0
  fi
  log "dernier code /health : ${code:-aucun}"
  return 1
}

restore() {
  local tag="$1"
  log "retour arrière vers $IMAGE:$tag"
  docker tag "$IMAGE:$tag" "$IMAGE:latest"
  docker compose up -d --no-build
  if wait_healthy; then
    log "retour arrière OK ($tag) — service rétabli"
  else
    fail "le service ne répond pas non plus après retour arrière : intervention manuelle requise"
    docker logs --tail 40 "$CONTAINER" >&2 || true
    exit 2
  fi
}

if [[ "${1:-}" == "--rollback" ]]; then
  tag=$(latest_rollback)
  [[ -n "$tag" ]] || { fail "aucune image de secours"; exit 1; }
  restore "$tag"
  exit 0
fi

ts=$(date +%Y%m%d-%H%M%S)
rollback_tag="rollback-$ts"

if docker image inspect "$IMAGE:latest" >/dev/null 2>&1; then
  docker tag "$IMAGE:latest" "$IMAGE:$rollback_tag"
  log "image de secours : $IMAGE:$rollback_tag"
else
  rollback_tag=""
fi

if [[ "${1:-}" != "--no-pull" ]]; then
  log "git pull --ff-only origin main"
  git pull --ff-only origin main
fi
log "version : $(git log -1 --format='%h %s') (package $(node -p "require('./package.json').version" 2>/dev/null || grep -m1 '"version"' package.json))"

log "build de l'image"
docker compose build

log "smoke-test de la nouvelle image"
if ! docker run --rm --entrypoint node "$IMAGE:latest" -e "
  new (require('sqlite3').Database)(':memory:').close();
  require('./src/config');
  console.log('node', process.version, '— app', require('./package.json').version);
"; then
  fail "smoke-test KO : l'ancienne version reste en service"
  [[ -n "$rollback_tag" ]] && docker tag "$IMAGE:$rollback_tag" "$IMAGE:latest"
  exit 1
fi

log "mise en service"
docker compose up -d

if wait_healthy; then
  log "OK : $(curl -s -m 5 "$HEALTH_URL")"
else
  fail "/health ne répond pas 200 après ${HEALTH_TIMEOUT}s"
  docker logs --tail 40 "$CONTAINER" >&2 || true
  if [[ -n "$rollback_tag" ]]; then restore "$rollback_tag"; fi
  exit 1
fi

# Ménage : ne garder que les KEEP_ROLLBACKS images de secours les plus récentes
mapfile -t old < <(docker images "$IMAGE" --format '{{.Tag}}' | grep '^rollback-' | sort -r | tail -n +$((KEEP_ROLLBACKS + 1)))
for tag in "${old[@]}"; do
  docker rmi "$IMAGE:$tag" >/dev/null && log "image de secours supprimée : $tag"
done
docker image prune -f >/dev/null || true
log "terminé"

#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

gen_secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'
  fi
}

mkdir -p data gateway/data /opt/claw-tenants
chown -R 10001:10001 data /opt/claw-tenants 2>/dev/null || true

if command -v selinuxenabled >/dev/null 2>&1 && selinuxenabled && command -v chcon >/dev/null 2>&1; then
  chcon -Rt container_file_t data gateway/data /opt/claw-tenants 2>/dev/null || true
fi

SHARED_TOKEN="$(gen_secret)"
OAUTH_SECRET="$(gen_secret)"
GW_SECRET="$(gen_secret)"

if [ ! -f .env.docker ]; then
  cat <<ENV > .env.docker
PORT=8790
OAUTH_ENCRYPTION_SECRET=${OAUTH_SECRET}
API_AUTH_TOKEN=${SHARED_TOKEN}
ENV
  echo "[install] Created .env.docker"
fi

if [ ! -f .env.docker.private ]; then
  touch .env.docker.private
  echo "[install] Created empty .env.docker.private (add API keys here if needed)"
fi

if [ ! -f gateway/.env ]; then
  TOKEN_FROM_DOCKER="$(grep -E '^API_AUTH_TOKEN=' .env.docker | head -n1 | cut -d= -f2- || true)"
  cat <<ENV > gateway/.env
GATEWAY_SESSION_SECRET=${GW_SECRET}
CLAW_API_TOKEN=${TOKEN_FROM_DOCKER:-$SHARED_TOKEN}
ENV
  echo "[install] Created gateway/.env"
fi

echo "[install] Building and starting ClawsCorp + claw-gateway..."
docker compose up -d --build

echo "[install] Waiting for ClawsCorp health..."
for i in $(seq 1 60); do
  if docker exec claw-gateway node -e 'fetch("http://claw-empire:8790/healthz").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' 2>/dev/null; then
    break
  fi
  sleep 1
done

USER_COUNT="$(docker exec claw-gateway node -e 'import("node:sqlite").then(({DatabaseSync})=>{const db=new DatabaseSync("/app/data/users.db");console.log(db.prepare("SELECT COUNT(*) c FROM users").get().c)})' 2>/dev/null || echo 0)"
if [ "$USER_COUNT" = "0" ]; then
  echo ""
  echo "=== Create Initial CEO (admin) Account ==="
  read -r -p "CEO Email [ceo@localhost]: " ADMIN_EMAIL
  ADMIN_EMAIL="${ADMIN_EMAIL:-ceo@localhost}"
  read -r -s -p "CEO Password: " ADMIN_PASS
  echo ""
  if [ -n "$ADMIN_PASS" ]; then
    docker exec claw-gateway node users.mjs add "$ADMIN_EMAIL" "$ADMIN_PASS" --role=admin --container=claw-empire
  else
    echo "[warn] Empty password; create admin manually later with:"
    echo "  docker exec claw-gateway node users.mjs add ceo@example.com '<PASSWORD>' --role=admin --container=claw-empire"
  fi
fi

echo ""
echo "ClawsCorp is running! Open http://127.0.0.1:8789/gw/login"
echo "Add managers or observers anytime:"
echo "  docker exec claw-gateway node users.mjs add smith@example.com '<PASS>' --role=manager --container=claw-empire"
echo "  docker exec claw-gateway node users.mjs add viewer@example.com '<PASS>' --role=user --container=claw-empire"

#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

MODEL="${1:-16384-voytas26/openclaw-qwen3vl-8b-opt:latest}"
TARGET_SLUG="${2:-all}"

TENANTS_DIR="/opt/claw-tenants"
if [ -f .env ] && grep -q '^HOST_TENANTS_DIR=' .env; then
  TENANTS_DIR="$(grep '^HOST_TENANTS_DIR=' .env | head -n1 | cut -d= -f2- | tr -d '"'\'' ')"
fi

echo "=== ClawsCorp Bulk Model Assign ==="
echo "Provider : ollama-local (http://host.docker.internal:11434/v1)"
echo "Model    : $MODEL"
echo "Target   : $TARGET_SLUG"
echo ""

MODELS_JSON="$(curl -fsS http://127.0.0.1:11434/api/tags 2>/dev/null | python3 -c '
import json, sys
model = sys.argv[1]
try:
    names = [m["name"] for m in json.load(sys.stdin).get("models", []) if m.get("name")]
except Exception:
    names = []
if model not in names:
    names.insert(0, model)
print(json.dumps(names))
' "$MODEL" || echo "[\"$MODEL\"]")"

NODE_ASSIGN_JS='
(async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const dbPath = process.env.TARGET_DB;
  const model = process.env.TARGET_MODEL;
  const modelsJson = process.env.MODELS_JSON;
  const db = new DatabaseSync(dbPath);
  const now = Date.now();

  db.prepare(`
    INSERT INTO api_providers (id, name, type, base_url, api_key_enc, preset_key, enabled, models_cache, models_cached_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, NULL, ?, 1, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      type = excluded.type,
      base_url = excluded.base_url,
      enabled = 1,
      models_cache = excluded.models_cache,
      models_cached_at = excluded.models_cached_at,
      updated_at = excluded.updated_at
  `).run("ollama-local", "Ollama Local", "ollama", "http://host.docker.internal:11434/v1", "ollama", modelsJson, now, now, now);

  const info = db.prepare(`
    UPDATE agents
    SET cli_provider = '\''api'\'',
        oauth_account_id = NULL,
        api_provider_id = '\''ollama-local'\'',
        api_model = ?,
        cli_model = NULL
  `).run(model);

  const count = db.prepare("SELECT COUNT(*) AS c FROM agents").get().c;
  console.log(`  [ok] ${dbPath}: updated ${info.changes}/${count} agents -> api:ollama-local (${model})`);
})();
'

updated_any=0

wait_corp_health() {
  local cname="$1"
  for _ in $(seq 1 30); do
    if docker exec claw-gateway node -e "fetch('http://${cname}:8790/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
      return 0
    fi
    sleep 0.5
  done
}

update_corp_db() {
  local slug="$1"
  local cname="claw-biz-${slug}"
  local host_db="${TENANTS_DIR}/${slug}/data/claw-empire.sqlite"
  [ -f "$host_db" ] || return 0
  updated_any=1

  local running
  running="$(docker inspect -f '{{.State.Running}}' "$cname" 2>/dev/null || echo false)"
  if [ "$running" = "true" ]; then
    docker exec -e TARGET_DB="/app/data/claw-empire.sqlite" -e TARGET_MODEL="$MODEL" -e MODELS_JSON="$MODELS_JSON" \
      "$cname" node -e "$NODE_ASSIGN_JS"
    docker restart "$cname" >/dev/null
    wait_corp_health "$cname"
    echo "  [ok] Restarted & verified $cname"
  else
    docker exec -e TARGET_DB="/tenants/${slug}/data/claw-empire.sqlite" -e TARGET_MODEL="$MODEL" -e MODELS_JSON="$MODELS_JSON" \
      claw-gateway node -e "$NODE_ASSIGN_JS"
  fi
}

if [ "$TARGET_SLUG" = "all" ]; then
  if [ -d "$TENANTS_DIR" ]; then
    for d in "$TENANTS_DIR"/*; do
      [ -d "$d" ] || continue
      slug="$(basename "$d")"
      update_corp_db "$slug"
    done
  fi
  if [ -f "./data/claw-empire.sqlite" ] && docker inspect -f '{{.State.Running}}' claw-empire 2>/dev/null | grep -q true; then
    updated_any=1
    docker exec -e TARGET_DB="/app/data/claw-empire.sqlite" -e TARGET_MODEL="$MODEL" -e MODELS_JSON="$MODELS_JSON" \
      claw-empire node -e "$NODE_ASSIGN_JS"
    docker restart claw-empire >/dev/null
    echo "  [ok] Restarted claw-empire"
  fi
else
  update_corp_db "$TARGET_SLUG"
fi

if [ "$updated_any" = "0" ]; then
  echo "[warn] No Corp databases found under $TENANTS_DIR for '$TARGET_SLUG'"
  exit 1
fi
echo ""
echo "Done! All AI agents assigned to $MODEL via http://host.docker.internal:11434/v1"

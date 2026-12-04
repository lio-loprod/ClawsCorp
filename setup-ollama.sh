#!/usr/bin/env bash
set -euo pipefail

MODEL="${1:-16384-voytas26/openclaw-qwen3vl-8b-opt:latest}"

echo "=== ClawsCorp Ollama Setup ==="

if ! command -v ollama >/dev/null 2>&1; then
  echo "[ollama] Installing Ollama..."
  curl -fsSL https://ollama.com/install.sh | sh
else
  echo "[ollama] Already installed: $(command -v ollama)"
fi

if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files ollama.service >/dev/null 2>&1; then
  mkdir -p /etc/systemd/system/ollama.service.d
  cat <<'OVR' > /etc/systemd/system/ollama.service.d/override.conf
[Service]
Environment="OLLAMA_HOST=0.0.0.0:11434"
OVR
  systemctl daemon-reload
  systemctl enable --now ollama
  systemctl restart ollama
fi

if command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld; then
  firewall-cmd --permanent --add-port=11434/tcp >/dev/null 2>&1 || true
  firewall-cmd --reload >/dev/null 2>&1 || true
  echo "[firewalld] Allowed 11434/tcp for Docker -> Ollama access"
fi

if [[ "$MODEL" =~ ^([0-9]+)-([^/]+/.+)$ ]]; then
  CTX="${BASH_REMATCH[1]}"
  BASE_MODEL="${BASH_REMATCH[2]}"
  echo "[ollama] Pulling upstream model: $BASE_MODEL"
  ollama pull "$BASE_MODEL"

  echo "[ollama] Creating 0-extra-GB custom tag '$MODEL' (PARAMETER num_ctx $CTX)..."
  TMP_MF="$(mktemp /tmp/clawscorp-modelfile.XXXXXX)"
  trap 'rm -f "$TMP_MF"' EXIT
  cat <<MF > "$TMP_MF"
FROM ${BASE_MODEL}
PARAMETER num_ctx ${CTX}
MF
  ollama create "$MODEL" -f "$TMP_MF"
  echo "[verify] Modelfile context:"
  ollama show --modelfile "$MODEL" | grep -i num_ctx || true
else
  echo "[ollama] Pulling model: $MODEL"
  ollama pull "$MODEL"
fi

if docker inspect -f '{{.State.Running}}' claw-gateway 2>/dev/null | grep -q true; then
  echo "[check] Testing Docker -> http://host.docker.internal:11434/api/tags..."
  if docker exec claw-gateway node -e 'fetch("http://host.docker.internal:11434/api/tags").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' 2>/dev/null; then
    echo "[OK] Containers can reach Ollama at http://host.docker.internal:11434/v1"
  else
    echo "[WARN] Container could not reach host.docker.internal:11434 — check OLLAMA_HOST=0.0.0.0:11434 and firewalld"
  fi
fi

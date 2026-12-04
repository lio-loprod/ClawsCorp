#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
FORCE_REBUILD="${1:-}"

TMP_PY="$(mktemp /tmp/clawscorp-install.XXXXXX.py)"
trap 'rm -f "$TMP_PY"' EXIT

cat <<'PYEOF' > "$TMP_PY"
import os, pathlib, re, secrets, string, subprocess, sys, time, urllib.parse, urllib.request
try:
    import readline
except ImportError:
    readline = None

FORCE_REBUILD = (len(sys.argv) > 1 and sys.argv[1] == "--rebuild")

CYAN = "\033[1;36m"
GREEN = "\033[1;32m"
AMBER = "\033[1;33m"
BLUE = "\033[1;34m"
BOLD = "\033[1m"
DIM = "\033[2m"
RESET = "\033[0m"

def slugify(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return s[:28] or "corp"

def input_prefilled(prompt: str, default_val: str) -> str:
    if readline is not None:
        safe_prompt = re.sub(r"(\033\[[0-9;]*m)", r"\001\1\002", prompt)
        def hook():
            readline.insert_text(default_val)
        readline.set_startup_hook(hook)
        try:
            val = input(safe_prompt).strip()
        finally:
            readline.set_startup_hook()
        return val or default_val
    val = input(f"{prompt} [{default_val}]: ").strip()
    return val or default_val

def read_env_var(path: pathlib.Path, key: str, default: str) -> str:
    if not path.exists():
        return default
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith(f"{key}="):
            return line.split("=", 1)[1].strip().strip('"').strip("'") or default
    return default

def write_env_var(path: pathlib.Path, key: str, value: str) -> None:
    lines = path.read_text(encoding="utf-8").splitlines() if path.exists() else []
    out = [l for l in lines if not l.startswith(f"{key}=")]
    out.append(f"{key}={value}")
    path.write_text("\n".join(out) + "\n", encoding="utf-8")

print(f"\n{CYAN}╔══════════════════════════════════════════════════════════════════════╗{RESET}")
print(f"{CYAN}║{RESET}  {BOLD}🏢 ClawsCorp — eHITL AI Office Installer & Multi-Corp Provisioner{RESET}   {CYAN}║{RESET}")
print(f"{CYAN}╚══════════════════════════════════════════════════════════════════════╝{RESET}\n")

# 1. Company Name + Auto-generated Editable Slug Cell
while True:
    company = input(f"  {BOLD}1. Name of Company:{RESET} ").strip()
    if company:
        break
    print(f"  {AMBER}Please enter a company name.{RESET}")

auto_slug = slugify(company)
w1 = max(26, len(company) + 2)
w2 = max(26, len(auto_slug) + 2)
print()
print(f"  {DIM}┌{'─'*w1}┬{'─'*w2}┐{RESET}")
print(f"  {DIM}│{RESET} {BOLD}Company Name{RESET}{' '*(w1-13)}{DIM}│{RESET} {BOLD}Auto-Generated Slug{RESET}{' '*(w2-20)}{DIM}│{RESET}")
print(f"  {DIM}├{'─'*w1}┼{'─'*w2}┤{RESET}")
print(f"  {DIM}│{RESET} {GREEN}{company}{RESET}{' '*(w1-len(company)-1)}{DIM}│{RESET} {CYAN}{auto_slug}{RESET}{' '*(w2-len(auto_slug)-1)}{DIM}│{RESET}")
print(f"  {DIM}└{'─'*w1}┴{'─'*w2}┘{RESET}")

while True:
    raw_slug = input_prefilled(f"  {BOLD}   Slug (Enter to keep, or edit):{RESET} ", auto_slug)
    slug = slugify(raw_slug)
    cname = f"claw-biz-{slug}"
    exists = subprocess.run(
        ["docker", "ps", "-a", "--format", "{{.Names}}"],
        capture_output=True, text=True, check=False
    ).stdout.splitlines()
    if cname in exists:
        print(f"  {AMBER}Corp container '{cname}' already exists—choose a different slug.{RESET}")
        auto_slug = f"{slug}-2"
        continue
    break

# 2. CEO Email
while True:
    ceo_email = input(f"\n  {BOLD}2. CEO Email:{RESET} ").strip().lower()
    if re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", ceo_email):
        break
    print(f"  {AMBER}Please enter a valid email address.{RESET}")

# 3. Webserver Destination URL
default_web_url = "https://claw.augmentedintelligent.org"
while True:
    web_url = input_prefilled(f"\n  {BOLD}3. Webserver URL:{RESET} ", default_web_url).rstrip("/")
    if re.match(r"^https?://[^\s/]+", web_url):
        break
    print(f"  {AMBER}Please enter a valid URL starting with http:// or https://.{RESET}")

parsed_url = urllib.parse.urlparse(web_url)
web_host = parsed_url.netloc
is_https = parsed_url.scheme == "https"

# 4. Server Storage Path (Recommended RHEL 9 / FHS default: /opt/claw-tenants)
env_path = pathlib.Path(".env")
current_tenants_dir = read_env_var(env_path, "HOST_TENANTS_DIR", "/opt/claw-tenants")
print(f"\n  {DIM}Recommended RHEL 9 path: /opt/claw-tenants (FHS-compliant; alternatives: /srv/claw-tenants, /usr/local/claw-tenants){RESET}")
tenants_dir = input_prefilled(f"  {BOLD}4. Server Tenants Path:{RESET} ", current_tenants_dir).rstrip("/") or "/opt/claw-tenants"

# Generate strong initial CEO password
alphabet = string.ascii_letters + string.digits
ceo_pass = "Claw-" + "".join(secrets.choice(alphabet) for _ in range(10)) + "!"

print(f"\n{BLUE}▶ Bootstrapping secrets & storage at '{tenants_dir}'...{RESET}")
os.makedirs("data", exist_ok=True)
os.makedirs("gateway/data", exist_ok=True)
os.makedirs(tenants_dir, exist_ok=True)
subprocess.run(["chown", "-R", "10001:10001", "data", tenants_dir], check=False)
if subprocess.run(["sh", "-c", "command -v selinuxenabled >/dev/null && selinuxenabled"], check=False).returncode == 0:
    subprocess.run(["chcon", "-Rt", "container_file_t", "data", "gateway/data", tenants_dir], check=False)

env_docker = pathlib.Path(".env.docker")
env_priv = pathlib.Path(".env.docker.private")
gw_env = pathlib.Path("gateway/.env")

default_origins = f"{web_url},http://{web_host},http://127.0.0.1:8790"
if not env_docker.exists():
    shared_token = secrets.token_hex(32)
    oauth_secret = secrets.token_hex(32)
    env_docker.write_text(
        f"HOST=0.0.0.0\nPORT=8790\nOAUTH_ENCRYPTION_SECRET={oauth_secret}\nAPI_AUTH_TOKEN={shared_token}\nALLOWED_ORIGINS={default_origins}\n",
        encoding="utf-8"
    )
    print("  [ok] Created .env.docker")
else:
    shared_token = read_env_var(env_docker, "API_AUTH_TOKEN", secrets.token_hex(32))
    existing_origins = read_env_var(env_docker, "ALLOWED_ORIGINS", "")
    merged = []
    for o in (existing_origins.split(",") + default_origins.split(",")):
        o = o.strip()
        if o and o not in merged:
            merged.append(o)
    write_env_var(env_docker, "HOST", "0.0.0.0")
    write_env_var(env_docker, "ALLOWED_ORIGINS", ",".join(merged))

if not env_priv.exists():
    env_priv.write_text("# Add optional provider API keys here (e.g. OPENAI_API_KEY=...)\n", encoding="utf-8")
    print("  [ok] Created .env.docker.private")

if not gw_env.exists():
    gw_secret = secrets.token_hex(32)
    gw_env.write_text(
        f"GATEWAY_SESSION_SECRET={gw_secret}\nCLAW_API_TOKEN={shared_token}\n",
        encoding="utf-8"
    )
    print("  [ok] Created gateway/.env")

dir_changed = tenants_dir != current_tenants_dir
if dir_changed or not env_path.exists():
    write_env_var(env_path, "HOST_TENANTS_DIR", tenants_dir)

# Build ClawsCorp image if missing or --rebuild requested
img_exists = subprocess.run(
    ["docker", "image", "inspect", "claw-empire-claw-empire"],
    capture_output=True, check=False
).returncode == 0

if FORCE_REBUILD or not img_exists:
    print(f"{BLUE}▶ Building ClawsCorp tenant image (first install ~2 min)...{RESET}")
    subprocess.run(["docker", "compose", "--profile", "standalone", "build", "claw-empire"], check=True)

# Ensure docker-proxy & claw-gateway are running
proxy_up = subprocess.run(
    ["docker", "inspect", "-f", "{{.State.Running}}", "claw-docker-proxy"],
    capture_output=True, text=True, check=False
).stdout.strip() == "true"
gw_up = subprocess.run(
    ["docker", "inspect", "-f", "{{.State.Running}}", "claw-gateway"],
    capture_output=True, text=True, check=False
).stdout.strip() == "true"

if FORCE_REBUILD or dir_changed or not proxy_up or not gw_up:
    print(f"{BLUE}▶ Starting claw-docker-proxy & claw-gateway...{RESET}")
    subprocess.run(["docker", "compose", "up", "-d", "--build", "docker-proxy", "claw-gateway"], check=True)

# Wait for gateway HTTP readiness
for _ in range(40):
    try:
        with urllib.request.urlopen("http://127.0.0.1:8789/gw/login", timeout=2) as r:
            if r.status == 200:
                break
    except Exception:
        time.sleep(0.5)

print(f"{BLUE}▶ Registering CEO '{ceo_email}' for '{company}' (slug: {slug})...{RESET}")
subprocess.run([
    "docker", "exec", "claw-gateway", "node", "users.mjs",
    "add", ceo_email, ceo_pass, "--role=admin", f"--biz={slug}", f"--company={company}"
], check=True)

print(f"{BLUE}▶ Provisioning & waking container '{cname}'...{RESET}")
data = urllib.parse.urlencode({"email": ceo_email, "password": ceo_pass}).encode("utf-8")
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None
opener = urllib.request.build_opener(NoRedirect)
req = urllib.request.Request("http://127.0.0.1:8789/gw/login", data=data, method="POST")
try:
    opener.open(req, timeout=45)
    wake_status = "OK"
except urllib.error.HTTPError as e:
    wake_status = "OK" if e.code in (301, 302) else f"HTTP {e.code}"
except Exception as e:
    wake_status = f"WARN ({e})"

DEFAULT_OLLAMA_MODEL = "16384-voytas26/openclaw-qwen3vl-8b-opt:latest"
OLLAMA_URL = "http://host.docker.internal:11434/v1"

print(f"{BLUE}▶ Assigning default Ollama provider & model ({DEFAULT_OLLAMA_MODEL}) to all AI agents...{RESET}")
subprocess.run(["./assign-model.sh", DEFAULT_OLLAMA_MODEL, slug], check=False)

ollama_reach = subprocess.run(
    ["docker", "exec", "claw-gateway", "node", "-e",
     "fetch('http://host.docker.internal:11434/api/tags').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"],
    capture_output=True, check=False
).returncode == 0
ollama_status = "REACHABLE (Ready)" if ollama_reach else "NOT REACHABLE (Run ./setup-ollama.sh or open port 11434/tcp)"

proto_header_apache = '    RequestHeader set X-Forwarded-Proto "https"\n' if is_https else ""
proto_header_nginx = "https" if is_https else "$scheme"
ceo_domain = ceo_email.split("@", 1)[1]

print(f"""
{GREEN}╔══════════════════════════════════════════════════════════════════════╗
║  ✅  CORP PROVISIONED & READY ({wake_status})
╚══════════════════════════════════════════════════════════════════════╝{RESET}

================= 📋 COPY / PASTE REFERENCE & NOTES =================

Company Name : {company}
Corp Slug    : {slug}
Container    : {cname}
Data Path    : {tenants_dir}/{slug}/data

CEO Login    : {ceo_email}
CEO Password : {ceo_pass}

Login URL    : {web_url}/gw/login
Logout URL   : {web_url}/gw/logout

--- Quick Commands for {company} ({slug}) ---
# Add a Department Human Manager (e.g. AgSmith):
docker exec claw-gateway node users.mjs add smith@{ceo_domain} '<PASSWORD>' --role=manager --biz={slug} --company="{company}"

# Add a Read-Only Observer / Monitor:
docker exec claw-gateway node users.mjs add viewer@{ceo_domain} '<PASSWORD>' --role=user --biz={slug} --company="{company}"

# Change CEO Password:
docker exec claw-gateway node users.mjs passwd {ceo_email} '<NEW_PASSWORD>'

# Provision Another Corp on This Same Server:
cd /opt/claw-empire && ./install.sh

# View All Users & Corps:
docker exec claw-gateway node users.mjs list

# Container Logs:
docker logs -f {cname}

--- 🤖 Default Ollama LLM Connection (Pre-Configured) ---
Provider ID  : ollama-local (type: ollama)
Base URL     : {OLLAMA_URL}
Model        : {DEFAULT_OLLAMA_MODEL}
Status       : {ollama_status}

# Re-apply or switch model for all AI agents in this Corp (or 'all' Corps):
cd /opt/claw-empire && ./assign-model.sh {DEFAULT_OLLAMA_MODEL} {slug}

# If Ollama isn't installed yet or unreachable from Docker (sets OLLAMA_HOST=0.0.0.0:11434 + firewalld):
cd /opt/claw-empire && ./setup-ollama.sh {DEFAULT_OLLAMA_MODEL}

--- 🌐 Apache 2.4 / ISPConfig VHost Snippet ({web_host}) ---
(Required modules: proxy, proxy_http, proxy_wstunnel, rewrite, headers)

    ProxyPreserveHost On
{proto_header_apache}    RewriteEngine On
    RewriteCond %{{HTTP:Upgrade}} websocket [NC]
    RewriteCond %{{HTTP:Connection}} upgrade [NC]
    RewriteRule /(.*) ws://127.0.0.1:8789/$1 [P,L]

    ProxyPass / http://127.0.0.1:8789/ retry=0
    ProxyPassReverse / http://127.0.0.1:8789/

--- 🌐 Nginx Server Snippet ({web_host}) ---
    location / {{
        proxy_pass http://127.0.0.1:8789;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto {proto_header_nginx};
    }}
=====================================================================
""")
PYEOF

python3 "$TMP_PY" "$FORCE_REBUILD"

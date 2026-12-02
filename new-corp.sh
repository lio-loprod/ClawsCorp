#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

python3 - <<'PYEOF'
import os, pathlib, re, secrets, string, subprocess, urllib.parse, urllib.request
try:
    import readline
except ImportError:
    readline = None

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
        def hook():
            readline.insert_text(default_val)
            readline.redisplay()
        readline.set_startup_hook(hook)
        try:
            val = input(prompt).strip()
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
print(f"{CYAN}║{RESET}  {BOLD}🏢 ClawsCorp — Multi-Corp Instant Provisioner (Same Server){RESET}         {CYAN}║{RESET}")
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
        print(f"  {AMBER}Container '{cname}' already exists—choose a different slug.{RESET}")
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

print(f"\n{BLUE}▶ Preparing storage at '{tenants_dir}' & ensuring multi-tenant gateway is online...{RESET}")
os.makedirs(tenants_dir, exist_ok=True)
subprocess.run(["chown", "-R", "10001:10001", tenants_dir], check=False)
if subprocess.run(["sh", "-c", "command -v selinuxenabled >/dev/null && selinuxenabled"], check=False).returncode == 0:
    subprocess.run(["chcon", "-Rt", "container_file_t", tenants_dir], check=False)

dir_changed = tenants_dir != current_tenants_dir
if dir_changed or not env_path.exists():
    write_env_var(env_path, "HOST_TENANTS_DIR", tenants_dir)

gw_proxy_up = subprocess.run(
    ["docker", "inspect", "-f", "{{.State.Running}}", "claw-docker-proxy"],
    capture_output=True, text=True, check=False
).stdout.strip() == "true"

if dir_changed or not gw_proxy_up:
    subprocess.run(["docker", "compose", "up", "-d", "--build"], check=True)

print(f"{BLUE}▶ Registering CEO '{ceo_email}' for '{company}' (slug: {slug})...{RESET}")
subprocess.run([
    "docker", "exec", "claw-gateway", "node", "users.mjs",
    "add", ceo_email, ceo_pass, "--role=admin", f"--biz={slug}", f"--company={company}"
], check=True)

print(f"{BLUE}▶ Provisioning & waking container '{cname}' (first boot takes ~3s)...{RESET}")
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

# Reference & Notes + Webserver Proxy Snippets
proto_header_apache = '    RequestHeader set X-Forwarded-Proto "https"\n' if is_https else ""
proto_header_nginx = "https" if is_https else "$scheme"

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
docker exec claw-gateway node users.mjs add smith@{slug}.org '<PASSWORD>' --role=manager --biz={slug} --company="{company}"

# Add a Read-Only Observer / Monitor:
docker exec claw-gateway node users.mjs add viewer@{slug}.org '<PASSWORD>' --role=user --biz={slug} --company="{company}"

# Change CEO Password:
docker exec claw-gateway node users.mjs passwd {ceo_email} '<NEW_PASSWORD>'

# View All Users & Corps:
docker exec claw-gateway node users.mjs list

# Container Logs:
docker logs -f {cname}

--- 🌐 Apache 2.4 / ISPConfig VHost Snippet ({web_host}) ---
(Skip if {web_host} already proxies to 127.0.0.1:8789; required modules: proxy, proxy_http, proxy_wstunnel, rewrite, headers)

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

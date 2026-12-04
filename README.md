# ClawsCorp

**Enhanced Human-in-the-Loop (eHITL) Governance for Autonomous AI Agent Offices**

ClawsCorp extends [Claw-Empire](https://github.com/GreenSheep01201/claw-empire) (Apache-2.0) with tangible human accountability inside an interactive pixel-art AI company. Every department starts under **CEO human governance by default (`🛡️ CEO`)** until delegated to a named **Human Manager** (e.g. `🛡️ AgSmith`) holding an **Ethical Approval Switch**.

![ClawsCorp Full Office Overview](docs/images/clawscorp-office.png)

---

## Core Concepts

### 1. Visible Human Action Figures (CEO-by-Default)
- **Zero-Trust From Install**: Every department initializes with `🛡️ CEO` and `Require Human Sign-Off = ON`—no headless rooms on day one.
- **Custom CEO & Manager Portraits**: Upload circular portraits for the CEO and each Human Department Lead directly in the UI.
- **Dedicated Human Manager Modal**: Clicking any Human Manager (`🛡️ CEO` or `🛡️ AgSmith`) opens their **Ethical Switch Queue**, recent sign-off audit trail, and manager configuration—separate from the AI Team Leader.

![ClawsCorp Human Managers Close-Up](docs/images/clawscorp-managers.png)

### 2. The Ethical Switch
AI agents autonomously plan, collaborate, and execute tasks—but cannot unilaterally close them when governance is enabled:
1. **Mission**: CEO (`admin`) or Human Manager (`manager`) assigns work to a department.
2. **Freeze**: When AI execution finishes, the workflow pauses in `review` (`human_approval_status = 'pending_manager'`) and displays an amber `⏳` counter on the Human Manager's badge.
3. **Sign-Off**: Nothing moves to `done` until the assigned Human Manager (or CEO) inspects the output and clicks **✅ Approve & Complete** or **↩ Send Back** with revision feedback.

### 3. 3-Role RBAC Hierarchy
Backed by the bundled `claw-gateway` identity & multi-tenant reverse proxy:

| Role | Scope | Permissions |
| :--- | :--- | :--- |
| **`admin`** (CEO) | Global | Manage departments, assign Human Managers, upload CEO/Manager portraits, configure providers/settings, global approval override. |
| **`manager`** (Dept Lead) | Assigned Dept(s) | Delegate tasks to department AI staff, flip the Ethical Approval Switch (`approve` / `reject`), upload their own department portrait. Blocked from global settings/API keys/deletes. |
| **`user`** (Observer) | Global Read-Only | Watch the live pixel office, view task progress, terminal output, and reports (`GET`/`HEAD`/`OPTIONS` only; UI write controls hidden & API mutations blocked with `403`). |

### 4. Multi-Corp Shared-Server Mode
Run multiple completely isolated Corps (`claw-biz-<slug>`) behind one `claw-gateway` on the same server—with automatic wake-on-login and 30-minute idle sleep to maximize server RAM.

---

## Architecture

~~~text
Browser ──► Reverse Proxy (TLS) ──► claw-gateway (:8789)
                                      │  • Cookie auth (scrypt + HMAC)
                                      │  • 3-role UI + API firewall
                                      │  • Injects X-Claw-User-Email & X-Claw-User-Role
                                      │  • Multi-Corp wake/sleep via docker-proxy
                                      ▼
                        ClawsCorp / claw-biz-<slug> (:8790)
                                      │  • Express RBAC + WebSocket updates
                                      │  • Governance & Ethical Switch engine
                                      │  • Isolated SQLite per Corp
                                      │  • React + PixiJS Pixel Office
                                      ▼
                            Local / Cloud LLM Providers
~~~

---

## Quick Start (Fresh Install & Multi-Corp Provisioner)

ClawsCorp bundles the core AI office, 3-role RBAC gateway (`gateway/`), and multi-tenant Docker engine in one repository. One unified script handles **both** initial server installation and spinning up additional isolated Corps:

~~~bash
git clone https://github.com/lio-loprod/ClawsCorp.git /opt/claw-empire
cd /opt/claw-empire
./install.sh
~~~

`./install.sh` lands directly in an interactive setup asking only:
1. **Company Name** + editable auto-generated **Slug**
2. **CEO Email**
3. **Webserver URL** (e.g., `https://claw.augmentedintelligent.org`)
4. **Server Tenants Path** (default `/opt/claw-tenants`, FHS-compliant for RHEL/Rocky 9)

It automatically generates secrets, builds/starts the multi-tenant gateway (`claw-docker-proxy` + `claw-gateway`), provisions and wakes the isolated Corp container (`claw-biz-<slug>`), and prints your ready-to-save login/logout links, Apache/Nginx proxy snippets, and Manager/Observer commands:

~~~bash
# Add a Department Human Manager or Read-Only Observer to a Corp:
docker exec claw-gateway node users.mjs add smith@example.com '<PASS>' --role=manager --biz=<slug> --company="Company Name"
docker exec claw-gateway node users.mjs add viewer@example.com '<PASS>' --role=user --biz=<slug> --company="Company Name"

# Provision another isolated Corp on the same server (takes ~3s):
./install.sh

# Force image rebuild after pulling updates:
./install.sh --rebuild
~~~

---

## Local LLM Setup (Ollama + Bulk Model Assignment)

Every Corp provisioned by `./install.sh` is automatically pre-configured with `ollama-local` (`http://host.docker.internal:11434/v1`) and `16384-voytas26/openclaw-qwen3vl-8b-opt:latest` assigned to all AI agents.

On a fresh server without Ollama yet, or to switch models across all agents in one command:

~~~bash
# Optional: install Ollama, bind 0.0.0.0:11434, open firewalld 11434/tcp,
# pull voytas26/openclaw-qwen3vl-8b-opt:latest & create the 16384-ctx tag (0 extra GB)
./setup-ollama.sh 16384-voytas26/openclaw-qwen3vl-8b-opt:latest

# Bulk-assign a model to ALL AI agents across one Corp slug or 'all'
./assign-model.sh 16384-voytas26/openclaw-qwen3vl-8b-opt:latest all
~~~

---

## Governance API Extensions

| Endpoint | Method | Role | Description |
| :--- | :--- | :--- | :--- |
| `/api/clawscorp/me` | `GET` | Any authenticated | Returns active gateway identity (`email`, `role`) and `ceo_avatar_url`. |
| `/api/clawscorp/avatar` | `POST` | `admin` / assigned `manager` | Uploads & stores resized WebP/PNG/JPEG portraits (`ceo` or `department`). |
| `/api/clawscorp/uploads/:filename` | `GET` | Public/Session | Serves uploaded portrait assets with cache headers. |
| `/api/tasks/:id/human-approve` | `POST` | `admin` / assigned `manager` | Flips Ethical Switch to `approved` and transitions task to `done`. |
| `/api/tasks/:id/human-reject` | `POST` | `admin` / assigned `manager` | Returns task to `planned` with manager revision feedback. |

---

## License & Upstream Attribution
Licensed under the **Apache License 2.0** (see `LICENSE`).  
ClawsCorp is derived from [Claw-Empire](https://github.com/GreenSheep01201/claw-empire) by `GreenSheep01201`, adding eHITL governance, CEO-by-default department ownership, custom portraits, 3-role RBAC enforcement, and multi-corp orchestration.

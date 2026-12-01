# ClawsCorp

**Enhanced Human-in-the-Loop (eHITL) Governance for Autonomous AI Agent Offices**

ClawsCorp extends [Claw-Empire](https://github.com/GreenSheep01201/claw-empire) (Apache-2.0) with tangible human accountability inside an interactive pixel-art AI company. Instead of letting AI agents silently hallucinate results or mark tasks complete without oversight, every department can be led by a visible **Human Manager** holding an **Ethical Approval Switch**.

---

## Core Concepts

### 1. Visible Human Action Figures
- **CEO Portrait**: Upload a custom circular portrait for the CEO character in the office hallway.
- **Department Human Leads**: Assign a named Human Manager (e.g., `AgSmith`) with a custom portrait directly to any department room.
- **Dedicated Human Manager Modal**: Clicking a Human Manager sprite in the pixel office opens their **Ethical Switch Queue**, recent sign-off audit trail, and manager configuration—separate from the AI Team Leader.

### 2. The Ethical Switch
AI agents autonomously plan, collaborate, and execute tasks—but cannot unilaterally close them when governance is enabled:
1. **Mission**: CEO (`admin`) or Human Manager (`manager`) assigns work to a department.
2. **Freeze**: When AI execution finishes, the workflow pauses in `review` (`human_approval_status = 'pending_manager'`) and displays an amber `⏳` counter on the Human Manager's badge.
3. **Sign-Off**: Nothing moves to `done` until the assigned Human Manager (or CEO) inspects the output and clicks **✅ Approve & Complete** or **↩ Send Back** with revision feedback.

### 3. 3-Role RBAC Hierarchy
Designed to sit behind an identity-injecting reverse proxy (`claw-gateway`):

| Role | Scope | Permissions |
| :--- | :--- | :--- |
| **`admin`** (CEO) | Global | Manage departments, assign Human Managers, upload CEO/Manager portraits, configure providers/settings, override approvals. |
| **`manager`** (Dept Lead) | Assigned Dept(s) | Delegate tasks to department AI staff, flip the Ethical Approval Switch (`approve` / `reject`), upload their own department portrait. Blocked from global settings/API keys/deletes. |
| **`user`** (Observer) | Global Read-Only | Watch the live pixel office, view task progress, and inspect reports (`GET`/`HEAD`/`OPTIONS` only). |

---

## Architecture

```text
Browser ──► Reverse Proxy (TLS) ──► claw-gateway (:8789)
                                      │  • Cookie auth (scrypt + HMAC)
                                      │  • 3-role HTTP method/path firewall
                                      │  • Injects X-Claw-User-Email & X-Claw-User-Role
                                      ▼
                                 ClawsCorp (:8790)
                                      │  • Express API + WebSocket updates
                                      │  • Governance & Ethical Switch engine
                                      │  • SQLite (departments, tasks, audit trail)
                                      │  • React + PixiJS Pixel Office
                                      ▼
                            Local / Cloud LLM Providers

Governance API Extensions
Endpoint	Method	Role	Description
/api/clawscorp/me	GET	Any authenticated	Returns active gateway identity (email, role) and ceo_avatar_url.
/api/clawscorp/avatar	POST	admin / assigned manager	Uploads & stores resized WebP/PNG/JPEG portraits (ceo or department).
/api/clawscorp/uploads/:filename	GET	Public/Session	Serves uploaded portrait assets with cache headers.
/api/tasks/:id/human-approve	POST	admin / assigned manager	Flips Ethical Switch to approved and transitions task to done.
/api/tasks/:id/human-reject	POST	admin / assigned manager	Returns task to planned with manager revision feedback.
Tech Stack

    Frontend: React, TypeScript, Tailwind CSS, PixiJS

    Backend: Node.js 22, Express, node:sqlite, WebSockets

    Deployment: Docker & Docker Compose

Quick Start
Bash

pnpm install --frozen-lockfile
pnpm build
docker compose up -d --build

For multi-user RBAC, front ClawsCorp with an identity-injecting gateway passing X-Claw-User-Email and X-Claw-User-Role.
License & Upstream Attribution

Licensed under the Apache License 2.0 (see LICENSE).
ClawsCorp is derived from Claw-Empire by GreenSheep01201, adding eHITL governance, per-department human ownership, custom portraits, and multi-role gateway enforcement.

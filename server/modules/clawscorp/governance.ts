import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { Request } from "express";
import type { DatabaseSync } from "node:sqlite";
import type { RuntimeContext } from "../../types/runtime-context.ts";
import { DEFAULT_DB_PATH } from "../../config/runtime.ts";

export type ClawsCorpRole = "admin" | "manager" | "volunteer" | "user";

export interface GwIdentity {
  email: string;
  role: ClawsCorpRole;
}

export function readGwIdentity(req: Request): GwIdentity {
  const emailRaw = String(req.headers["x-claw-user-email"] ?? "").trim().toLowerCase();
  const roleRaw = String(req.headers["x-claw-user-role"] ?? "admin").trim().toLowerCase();
  const validRoles = new Set(["admin", "manager", "volunteer", "user"]);
  const role = (validRoles.has(roleRaw) ? roleRaw : "admin") as ClawsCorpRole;
  return { email: emailRaw || "ceo@local", role };
}

export function applyClawsCorpMigrations(db: Pick<DatabaseSync, "exec" | "prepare">): void {
  const alterStmts = [
    "ALTER TABLE departments ADD COLUMN manager_email TEXT DEFAULT NULL",
    "ALTER TABLE departments ADD COLUMN manager_name TEXT DEFAULT 'CEO'",
    "ALTER TABLE departments ADD COLUMN manager_avatar_url TEXT DEFAULT NULL",
    "ALTER TABLE departments ADD COLUMN require_human_approval INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE office_pack_departments ADD COLUMN manager_email TEXT DEFAULT NULL",
    "ALTER TABLE office_pack_departments ADD COLUMN manager_name TEXT DEFAULT 'CEO'",
    "ALTER TABLE office_pack_departments ADD COLUMN manager_avatar_url TEXT DEFAULT NULL",
    "ALTER TABLE office_pack_departments ADD COLUMN require_human_approval INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE tasks ADD COLUMN human_approval_status TEXT NOT NULL DEFAULT 'none'",
    "ALTER TABLE tasks ADD COLUMN human_approved_by TEXT DEFAULT NULL",
    "ALTER TABLE tasks ADD COLUMN human_approved_at INTEGER DEFAULT NULL",
    "ALTER TABLE tasks ADD COLUMN human_approval_note TEXT DEFAULT NULL",
  ];
  for (const sql of alterStmts) {
    try {
      db.exec(sql);
    } catch {
      /* column already exists */
    }
  }
  const backfillStmts = [
    "UPDATE departments SET manager_name = 'CEO' WHERE (manager_name IS NULL OR TRIM(manager_name) = '') AND (manager_email IS NULL OR TRIM(manager_email) = '')",
    "UPDATE office_pack_departments SET manager_name = 'CEO' WHERE (manager_name IS NULL OR TRIM(manager_name) = '') AND (manager_email IS NULL OR TRIM(manager_email) = '')",
  ];
  for (const sql of backfillStmts) {
    try {
      db.exec(sql);
    } catch {}
  }
}

export function getDepartmentManagerPolicy(
  db: Pick<DatabaseSync, "prepare">,
  departmentId: string | null | undefined,
): { requireHuman: boolean; managerName: string; managerEmail: string | null } {
  if (!departmentId) return { requireHuman: true, managerName: "Human Manager", managerEmail: null };
  const dept = db
    .prepare("SELECT name, manager_email, manager_name, require_human_approval FROM departments WHERE id = ?")
    .get(departmentId) as
    | { name?: string; manager_email?: string | null; manager_name?: string | null; require_human_approval?: number | null }
    | undefined;
  if (!dept) return { requireHuman: true, managerName: "Human Manager", managerEmail: null };
  const hasManager = Boolean((dept.manager_email ?? "").trim() || (dept.manager_name ?? "").trim());
  const requireHuman = dept.require_human_approval !== 0 || hasManager;
  const managerName = (dept.manager_name ?? "").trim() || (dept.manager_email ?? "").trim() || `${dept.name ?? "Dept"} Manager`;
  return { requireHuman, managerName, managerEmail: (dept.manager_email ?? "").trim().toLowerCase() || null };
}

export function pauseTaskForHumanSwitch(
  deps: {
    db: DatabaseSync;
    broadcast: (event: string, payload: unknown) => void;
    appendTaskLog: (taskId: string, kind: string, msg: string) => void;
    notifyCeo: (msg: string, taskId?: string) => void;
    notifyTaskStatus: (taskId: string, title: string, status: string, lang: any) => void;
    nowMs: () => number;
  },
  task: { id: string; title: string; department_id?: string | null; human_approval_status?: string | null },
  lang: any,
): boolean {
  if (task.human_approval_status === "approved") return false;
  const policy = getDepartmentManagerPolicy(deps.db, task.department_id);
  if (!policy.requireHuman) return false;

  const t = deps.nowMs();
  deps.db
    .prepare("UPDATE tasks SET status = 'review', human_approval_status = 'pending_manager', updated_at = ? WHERE id = ?")
    .run(t, task.id);
  deps.appendTaskLog(task.id, "system", `⏳ Human Switch: Awaiting sign-off from ${policy.managerName}`);
  const updated = deps.db.prepare("SELECT * FROM tasks WHERE id = ?").get(task.id);
  deps.broadcast("task_update", updated);
  deps.notifyTaskStatus(task.id, task.title, "review", lang);
  deps.notifyCeo(`⏳ '${task.title}' is ready and awaiting Human Sign-Off from ${policy.managerName}.`, task.id);
  return true;
}

function getUploadsDir(): string {
  const dbPath = process.env.DB_PATH ?? DEFAULT_DB_PATH;
  const dir = path.join(path.dirname(dbPath), "uploads");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function canUserApproveDepartment(
  db: Pick<DatabaseSync, "prepare">,
  identity: GwIdentity,
  departmentId: string | null | undefined,
): boolean {
  if (identity.role === "admin") return true;
  if (identity.role !== "manager") return false;
  const policy = getDepartmentManagerPolicy(db, departmentId);
  if (!policy.managerEmail) return false;
  return policy.managerEmail === identity.email;
}

export function registerClawsCorpRoutes(ctx: RuntimeContext): void {
  const { app, db, broadcast, appendTaskLog, nowMs, setTaskCreationAuditCompletion, endTaskExecutionSession } = ctx;

  app.get("/api/clawscorp/me", (req, res) => {
    const identity = readGwIdentity(req);
    const row = db.prepare("SELECT value FROM settings WHERE key = 'ceo_avatar_url'").get() as { value?: string } | undefined;
    let ceoAvatarUrl: string | null = null;
    if (row?.value) {
      try { ceoAvatarUrl = JSON.parse(row.value); } catch { ceoAvatarUrl = row.value; }
    }
    res.json({ ok: true, user: identity, ceo_avatar_url: ceoAvatarUrl });
  });

  app.get("/api/clawscorp/uploads/:filename", (req, res) => {
    const filename = String(req.params.filename || "");
    if (!/^[a-zA-Z0-9._-]+$/.test(filename)) return res.status(400).json({ error: "invalid_filename" });
    const full = path.join(getUploadsDir(), filename);
    if (!fs.existsSync(full)) return res.status(404).json({ error: "not_found" });
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.sendFile(full);
  });

  app.post("/api/clawscorp/avatar", (req, res) => {
    const identity = readGwIdentity(req);
    const { dataUrl, target, departmentId } = (req.body ?? {}) as {
      dataUrl?: string;
      target?: "ceo" | "department";
      departmentId?: string;
    };

    if (target === "ceo" && identity.role !== "admin") {
      return res.status(403).json({ error: "admin_required" });
    }
    if (target === "department" && !canUserApproveDepartment(db, identity, departmentId)) {
      return res.status(403).json({ error: "manager_or_admin_required" });
    }
    if (!dataUrl || typeof dataUrl !== "string") {
      return res.status(400).json({ error: "dataUrl_required" });
    }

    const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return res.status(400).json({ error: "invalid_image_data_url" });
    const ext = m[1] === "jpeg" ? "jpg" : m[1];
    const buf = Buffer.from(m[2], "base64");
    if (buf.length > 2_500_000) return res.status(413).json({ error: "image_too_large" });

    const prefix = target === "ceo" ? "ceo" : `dept-${String(departmentId || "mgr").replace(/[^a-zA-Z0-9_-]/g, "")}`;
    const filename = `${prefix}-${crypto.randomBytes(6).toString("hex")}.${ext}`;
    fs.writeFileSync(path.join(getUploadsDir(), filename), buf);
    const url = `/api/clawscorp/uploads/${filename}`;

    if (target === "ceo") {
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('ceo_avatar_url', ?)").run(JSON.stringify(url));
      broadcast("settings_changed", { ceo_avatar_url: url });
    } else if (target === "department" && departmentId) {
      db.prepare("UPDATE departments SET manager_avatar_url = ? WHERE id = ?").run(url, departmentId);
      try {
        db.prepare("UPDATE office_pack_departments SET manager_avatar_url = ? WHERE department_id = ?").run(url, departmentId);
      } catch {}
      broadcast("departments_changed", { department_id: departmentId });
    }

    res.json({ ok: true, url });
  });

  app.post("/api/tasks/:id/human-approve", (req, res) => {
    const id = String(req.params.id);
    const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Record<string, any> | undefined;
    if (!task) return res.status(404).json({ error: "not_found" });

    const identity = readGwIdentity(req);
    if (!canUserApproveDepartment(db, identity, task.department_id)) {
      return res.status(403).json({ error: "forbidden_manager_mismatch" });
    }

    const note = typeof (req.body as any)?.note === "string" ? (req.body as any).note.trim() : null;
    const t = nowMs();
    db.prepare(`
      UPDATE tasks
      SET status = 'done',
          human_approval_status = 'approved',
          human_approved_by = ?,
          human_approved_at = ?,
          human_approval_note = COALESCE(?, human_approval_note),
          completed_at = COALESCE(completed_at, ?),
          updated_at = ?
      WHERE id = ?
    `).run(identity.email, t, note, t, t, id);

    setTaskCreationAuditCompletion(id, true);
    endTaskExecutionSession(id, "task_human_approved");
    appendTaskLog(id, "system", `✅ Human Switch Approved by ${identity.email}${note ? ` (${note})` : ""}`);

    const updated = db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
    broadcast("task_update", updated);
    (ctx as any).notifyTaskStatus?.(id, String(task.title ?? ""), "done", (ctx as any).resolveLang?.(String(task.description ?? task.title ?? "")) ?? "en");
    res.json({ ok: true, task: updated });
  });

  app.post("/api/tasks/:id/human-reject", (req, res) => {
    const id = String(req.params.id);
    const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Record<string, any> | undefined;
    if (!task) return res.status(404).json({ error: "not_found" });

    const identity = readGwIdentity(req);
    if (!canUserApproveDepartment(db, identity, task.department_id)) {
      return res.status(403).json({ error: "forbidden_manager_mismatch" });
    }

    const note = typeof (req.body as any)?.note === "string" ? (req.body as any).note.trim() : "Returned for revision";
    const t = nowMs();
    db.prepare(`
      UPDATE tasks
      SET status = 'planned',
          human_approval_status = 'rejected',
          human_approval_note = ?,
          updated_at = ?
      WHERE id = ?
    `).run(note, t, id);

    appendTaskLog(id, "system", `↩️ Human Switch Returned by ${identity.email}: ${note}`);
    const updated = db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
    broadcast("task_update", updated);
    res.json({ ok: true, task: updated });
  });
}


export function registerClawsCorpRbacMiddleware(ctx: RuntimeContext): void {
  ctx.app.use("/api", (req, res, next) => {
    const method = (req.method || "GET").toUpperCase();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") return next();
    const identity = readGwIdentity(req);
    if (identity.role === "user") {
      return res.status(403).json({ error: "read_only_observer" });
    }
    if (identity.role === "manager" || identity.role === "volunteer") {
      if (method === "DELETE") {
        return res.status(403).json({ error: "admin_required" });
      }
      if (req.path === "/clawscorp/avatar") {
        return identity.role === "manager" ? next() : res.status(403).json({ error: "manager_required" });
      }
      if (/^\/(settings|api-providers|oauth|cli|company|agents|departments|office|reset|backup)/i.test(req.path)) {
        return res.status(403).json({ error: "admin_required" });
      }
    }
    return next();
  });
}

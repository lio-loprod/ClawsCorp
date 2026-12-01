import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

const VALID_ROLES = new Set(["admin", "manager", "volunteer", "user"]);
fs.mkdirSync("/app/data", { recursive: true });
const db = new DatabaseSync("/app/data/users.db");
db.exec("PRAGMA journal_mode = WAL;");
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    target_url TEXT NOT NULL DEFAULT '',
    container_name TEXT DEFAULT NULL,
    biz_slug TEXT DEFAULT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    oracle INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1,
    token_version INTEGER NOT NULL DEFAULT 1,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER NOT NULL DEFAULT 0,
    last_login_at TEXT DEFAULT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  )
`);

const cols = new Set(db.prepare("PRAGMA table_info(users)").all().map((c) => c.name));
const migrations = [
  ["container_name", "ALTER TABLE users ADD COLUMN container_name TEXT DEFAULT NULL"],
  ["biz_slug", "ALTER TABLE users ADD COLUMN biz_slug TEXT DEFAULT NULL"],
  ["role", "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'"],
  ["oracle", "ALTER TABLE users ADD COLUMN oracle INTEGER NOT NULL DEFAULT 1"],
  ["token_version", "ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1"],
  ["failed_attempts", "ALTER TABLE users ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0"],
  ["locked_until", "ALTER TABLE users ADD COLUMN locked_until INTEGER NOT NULL DEFAULT 0"],
  ["last_login_at", "ALTER TABLE users ADD COLUMN last_login_at TEXT DEFAULT NULL"],
];
for (const [col, sql] of migrations) {
  if (!cols.has(col)) db.exec(sql);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function prepTenantDirs(folder) {
  if (!fs.existsSync("/tenants")) return;
  for (const sub of ["data", "logs"]) {
    const p = `/tenants/${folder}/${sub}`;
    fs.mkdirSync(p, { recursive: true });
    fs.chownSync(p, 10001, 10001);
  }
  fs.chownSync(`/tenants/${folder}`, 10001, 10001);
}

const [, , cmd, ...args] = process.argv;

if (cmd === "add" && args[0] && args[1]) {
  const email = args[0].trim().toLowerCase();
  const password = args[1];
  const flags = args.slice(2);
  let customContainer = null;
  let bizSlug = null;
  let role = "user";
  let oracle = 1;

  for (const f of flags) {
    if (f.startsWith("--oracle=")) oracle = Number(f.split("=")[1]) ? 1 : 0;
    else if (f.startsWith("--container=")) customContainer = f.split("=")[1];
    else if (f.startsWith("--biz=")) bizSlug = f.split("=")[1].trim().toLowerCase();
    else if (f.startsWith("--role=")) role = f.split("=")[1].trim().toLowerCase();
    else if (VALID_ROLES.has(f.trim().toLowerCase())) role = f.trim().toLowerCase();
    else if (!f.startsWith("--")) customContainer = f;
  }

  if (!VALID_ROLES.has(role)) {
    console.error(`Invalid role '${role}'. Must be: admin, manager, volunteer, or user.`);
    process.exit(1);
  }

  const existing = db.prepare("SELECT id, biz_slug FROM users WHERE email = ?").get(email);
  if (existing) {
    const nextContainer = customContainer || (bizSlug ? `claw-biz-${bizSlug}` : null);
    db.prepare(`
      UPDATE users
      SET password_hash=?, role=?, oracle=?, active=1, token_version=token_version+1, failed_attempts=0, locked_until=0,
          container_name=COALESCE(?, container_name),
          biz_slug=COALESCE(?, biz_slug)
      WHERE email=?
    `).run(hashPassword(password), role, oracle, nextContainer, bizSlug, email);
    const cname = nextContainer || `claw-t-${existing.id}`;
    if (!customContainer) prepTenantDirs(bizSlug || existing.biz_slug || `t-${existing.id}`);
    console.log(`Updated: ${email} role=${role} -> ${cname} (oracle=${oracle})`);
  } else {
    const info = db.prepare(`
      INSERT INTO users (email, password_hash, target_url, container_name, biz_slug, role, oracle)
      VALUES (?, ?, '', ?, ?, ?, ?)
    `).run(email, hashPassword(password), customContainer, bizSlug, role, oracle);
    const id = info.lastInsertRowid;
    const cname = customContainer || (bizSlug ? `claw-biz-${bizSlug}` : `claw-t-${id}`);
    db.prepare("UPDATE users SET container_name=?, target_url=? WHERE id=?").run(cname, `http://${cname}:8790`, id);
    if (!customContainer) prepTenantDirs(bizSlug || `t-${id}`);
    console.log(`Created: ${email} role=${role} -> ${cname} (oracle=${oracle})`);
  }
} else if (cmd === "role" && args[0] && args[1]) {
  const email = args[0].trim().toLowerCase();
  const role = args[1].trim().toLowerCase();
  if (!VALID_ROLES.has(role)) {
    console.error(`Invalid role '${role}'. Must be: admin, manager, volunteer, or user.`);
    process.exit(1);
  }
  const res = db.prepare("UPDATE users SET role=?, token_version=token_version+1 WHERE email=?").run(role, email);
  console.log(res.changes ? `Set role=${role} & refreshed sessions for ${email}` : `Not found: ${email}`);
} else if (cmd === "passwd" && args[0] && args[1]) {
  const email = args[0].trim().toLowerCase();
  const res = db.prepare(`
    UPDATE users SET password_hash=?, token_version=token_version+1, failed_attempts=0, locked_until=0
    WHERE email=?
  `).run(hashPassword(args[1]), email);
  console.log(res.changes ? `Password updated & active sessions revoked for ${email}` : `Not found: ${email}`);
} else if (cmd === "disable" && args[0]) {
  const email = args[0].trim().toLowerCase();
  db.prepare("UPDATE users SET active=0, token_version=token_version+1 WHERE email=?").run(email);
  console.log(`Disabled & kicked: ${email}`);
} else if (cmd === "enable" && args[0]) {
  const email = args[0].trim().toLowerCase();
  db.prepare("UPDATE users SET active=1, failed_attempts=0, locked_until=0 WHERE email=?").run(email);
  console.log(`Enabled: ${email}`);
} else if (cmd === "oracle" && args[0] && args[1] !== undefined) {
  const email = args[0].trim().toLowerCase();
  const val = Number(args[1]) ? 1 : 0;
  db.prepare("UPDATE users SET oracle=? WHERE email=?").run(val, email);
  console.log(`Set oracle=${val} for ${email}`);
} else if (cmd === "list") {
  console.table(
    db.prepare("SELECT id, email, role, container_name, biz_slug, oracle, active, token_version, failed_attempts, last_login_at FROM users ORDER BY id").all()
  );
} else {
  console.log(`Usage:
  node users.mjs add <email> <password> [--role=admin|manager|volunteer|user] [--container=claw-empire] [--biz=slug] [--oracle=1|0]
  node users.mjs role <email> <admin|manager|volunteer|user>
  node users.mjs passwd <email> <new_password>
  node users.mjs disable <email>
  node users.mjs enable <email>
  node users.mjs oracle <email> <1|0>
  node users.mjs list`);
}

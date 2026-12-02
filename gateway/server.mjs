import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import httpProxy from "http-proxy";

const PORT = Number(process.env.PORT || 8789);
const STATIC_UPSTREAM = (process.env.STATIC_UPSTREAM || "").replace(/\/+$/, "");
function readEnvFileVar(file, key) {
  if (!fs.existsSync(file)) return "";
  for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || !line.startsWith(key + "=")) continue;
    return line.slice(key.length + 1).trim().replace(/^['"]|['"]$/g, "");
  }
  return "";
}
const CLAW_TOKEN = process.env.CLAW_API_TOKEN || process.env.API_AUTH_TOKEN || readEnvFileVar("/etc/claw/env.docker", "API_AUTH_TOKEN");
const DOCKER_PROXY = process.env.DOCKER_PROXY_URL || "";
const TENANT_IMAGE = process.env.TENANT_IMAGE || "claw-empire-claw-empire";
const TENANT_NET = process.env.TENANT_NET || "clawscorp_net";
const HOST_TENANTS_DIR = process.env.HOST_TENANTS_DIR || "/opt/claw-tenants";
const IDLE_MS = Number(process.env.IDLE_MINUTES || 30) * 60_000;
const MAX_ACTIVE = Number(process.env.MAX_ACTIVE_TENANTS || 40);
const TENANT_MEM_BYTES = Number(process.env.TENANT_MEMORY_MB || 1024) * 1024 * 1024;

fs.mkdirSync("/app/data", { recursive: true });

let SECRET = process.env.GATEWAY_SESSION_SECRET || "";
if (!SECRET) {
  const secretFile = "/app/data/.session_secret";
  if (fs.existsSync(secretFile)) {
    SECRET = fs.readFileSync(secretFile, "utf8").trim();
  } else {
    SECRET = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(secretFile, SECRET, { mode: 0o600 });
  }
}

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
    company_name TEXT DEFAULT NULL,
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
for (const sql of [
  "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'",
  "ALTER TABLE users ADD COLUMN biz_slug TEXT DEFAULT NULL",
  "ALTER TABLE users ADD COLUMN company_name TEXT DEFAULT NULL",
]) {
  try { db.exec(sql); } catch {}
}

function loadClawEnv(user) {
  const map = new Map();
  for (const file of ["/etc/claw/env.docker", "/etc/claw/env.docker.private"]) {
    if (!fs.existsSync(file)) continue;
    for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#") || !line.includes("=")) continue;
      const idx = line.indexOf("=");
      const k = line.slice(0, idx).trim();
      let v = line.slice(idx + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      map.set(k, v);
    }
  }
  map.set("PORT", "8790");
  map.set("DB_PATH", "/app/data/claw-empire.sqlite");
  map.set("LOGS_DIR", "/app/data/logs");
  if (CLAW_TOKEN && !map.has("API_AUTH_TOKEN")) map.set("API_AUTH_TOKEN", CLAW_TOKEN);
  if (!map.has("OAUTH_ENCRYPTION_SECRET")) map.set("OAUTH_ENCRYPTION_SECRET", "clawscorp-change-me");
  if (user?.company_name) map.set("COMPANY_NAME", user.company_name);
  return Array.from(map.entries()).map(([k, v]) => `${k}=${v}`);
}

const lastActive = new Map();
const wakeLocks = new Map();

function isManagedName(name) {
  return name.startsWith("claw-t-") || name.startsWith("claw-biz-");
}

async function dockerReq(path, method = "GET", body = null) {
  const res = await fetch(`${DOCKER_PROXY}${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null };
}

async function listManagedRunning() {
  const filters = encodeURIComponent(JSON.stringify({ status: ["running"] }));
  const { status, data } = await dockerReq(`/containers/json?filters=${filters}`);
  if (status !== 200 || !Array.isArray(data)) return [];
  return data.map((c) => (c.Names?.[0] || "").replace(/^\//, "")).filter(isManagedName);
}

async function waitForHealthUrl(healthUrl) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(healthUrl, { signal: AbortSignal.timeout(1000) });
      if (r.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timeout waiting for ${healthUrl}`);
}

async function resolveUpstream(user) {
  if (STATIC_UPSTREAM) {
    await waitForHealthUrl(`${STATIC_UPSTREAM}/healthz`);
    return STATIC_UPSTREAM;
  }
  if (!DOCKER_PROXY) {
    return user.target_url || "http://claw-empire:8790";
  }

  const cname = user.container_name || `claw-t-${user.id}`;
  const folder = user.biz_slug || `t-${user.id}`;
  lastActive.set(cname, Date.now());

  if (wakeLocks.has(cname)) {
    await wakeLocks.get(cname);
    return `http://${cname}:8790`;
  }

  const task = (async () => {
    const info = await dockerReq(`/containers/${cname}/json`);
    if (info.status === 200 && info.data?.State?.Running) return cname;

    if (isManagedName(cname)) {
      const running = await listManagedRunning();
      if (running.length >= MAX_ACTIVE) {
        running.sort((a, b) => (lastActive.get(a) || 0) - (lastActive.get(b) || 0));
        if (running[0]) await dockerReq(`/containers/${running[0]}/stop?t=10`, "POST");
      }
    }

    if (info.status === 404) {
      for (const sub of ["data", "data/logs"]) {
        const p = `/tenants/${folder}/${sub}`;
        fs.mkdirSync(p, { recursive: true });
        fs.chownSync(p, 10001, 10001);
      }
      fs.chownSync(`/tenants/${folder}`, 10001, 10001);

      const hostConfig = {
        Binds: [`${HOST_TENANTS_DIR}/${folder}/data:/app/data`],
        Memory: TENANT_MEM_BYTES,
        NanoCpus: 1000000000,
        RestartPolicy: { Name: "unless-stopped" },
        NetworkMode: TENANT_NET,
        ExtraHosts: ["host.docker.internal:host-gateway"],
      };

      const created = await dockerReq(`/containers/create?name=${cname}`, "POST", {
        Image: TENANT_IMAGE,
        Env: loadClawEnv(user),
        HostConfig: hostConfig,
      });
      if (created.status >= 400) throw new Error(`Create failed: ${JSON.stringify(created.data)}`);
    }

    await dockerReq(`/containers/${cname}/start`, "POST");
    await waitForHealthUrl(`http://${cname}:8790/healthz`);
    return cname;
  })().finally(() => wakeLocks.delete(cname));

  wakeLocks.set(cname, task);
  await task;
  return `http://${cname}:8790`;
}

function isAuthorizedByRole(role, method, path) {
  if (role === "admin") return true;
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;
  if (role === "user") return false;
  if (role === "manager" || role === "volunteer") {
    if (method === "DELETE") return false;
    if (path === "/api/clawscorp/avatar") return role === "manager";
    if (/^\/api\/(settings|api-providers|oauth|cli|company|agents|departments|office|reset|backup)/i.test(path)) {
      return false;
    }
    return true;
  }
  return false;
}

if (!STATIC_UPSTREAM && DOCKER_PROXY) {
  setInterval(async () => {
    try {
      const now = Date.now();
      for (const cname of await listManagedRunning()) {
        const seen = lastActive.get(cname);
        if (!seen) lastActive.set(cname, now);
        else if (now - seen > IDLE_MS) {
          console.log(`[reaper] sleeping idle workspace ${cname}`);
          await dockerReq(`/containers/${cname}/stop?t=10`, "POST");
          lastActive.delete(cname);
        }
      }
    } catch (e) {
      console.error("[reaper]", e.message);
    }
  }, 5 * 60_000);
}

const proxy = httpProxy.createProxyServer({ ws: true, xfwd: true });
proxy.on("error", (err, req, res) => {
  if (res && typeof res.writeHead === "function" && !res.headersSent) {
    res.writeHead(502, { "Content-Type": "text/plain" });
    res.end("Workspace starting. Refresh in 2 seconds.");
  }
});

function verifyPassword(password, stored) {
  const [salt, keyHex] = stored.split(":");
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, "hex");
  return derived.length === storedBuf.length && crypto.timingSafeEqual(derived, storedBuf);
}

function signSession(email, tv) {
  const payload = Buffer.from(JSON.stringify({ email, tv, exp: Date.now() + 7 * 86400_000 })).toString("base64url");
  const sig = crypto.createHmac("sha256", SECRET).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function readCookie(req, name) {
  for (const part of (req.headers.cookie || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

function authenticate(req) {
  const token = readCookie(req, "claw_gw_session");
  if (!token || !token.includes(".")) return null;
  const [payload, sig] = token.split(".");
  const expected = crypto.createHmac("sha256", SECRET).update(payload).digest("base64url");
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!data.email || Date.now() > data.exp) return null;
    const row = db.prepare("SELECT id, email, container_name, biz_slug, company_name, role, oracle, active, token_version FROM users WHERE email = ?").get(data.email);
    if (!row || row.active !== 1 || row.token_version !== data.tv) return null;
    return row;
  } catch {
    return null;
  }
}

function loginHtml(errorMsg = "") {
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ClawsCorp | Sign In</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4efe6;font-family:system-ui,-apple-system,sans-serif;color:#222}
  .card{width:100%;max-width:360px;background:#fff;border:1px solid #e2d9c8;border-radius:16px;padding:28px;box-shadow:0 12px 32px rgba(0,0,0,.08)}
  h1{margin:0 0 6px;font-size:22px} p{margin:0 0 20px;color:#666;font-size:14px}
  label{display:block;font-size:13px;font-weight:600;margin-bottom:6px}
  input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #d5cbb8;border-radius:10px;margin-bottom:14px;font-size:15px}
  button{width:100%;padding:11px;border:0;border-radius:10px;background:#2563eb;color:#fff;font-size:15px;font-weight:600;cursor:pointer}
  button:hover{background:#1d4ed8}
  .err{background:#fee2e2;color:#991b1b;padding:10px;border-radius:8px;font-size:13px;margin-bottom:14px}
</style></head><body>
<form class="card" method="POST" action="/gw/login">
  <h1>ClawsCorp Office</h1>
  <p>Sign in with your assigned email and password.</p>
  ${errorMsg ? `<div class="err">${errorMsg}</div>` : ""}
  <label>Email</label><input name="email" type="email" required autofocus placeholder="you@domain.com">
  <label>Password</label><input name="password" type="password" required placeholder="••••••••">
  <button type="submit">Enter Office</button>
</form></body></html>`;
}

const server = http.createServer(async (req, res) => {
  const url = (req.url || "/").split("?")[0];

  if (url === "/gw/login" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(loginHtml());
  }

  if (url === "/gw/login" && req.method === "POST") {
    let body = "";
    req.on("data", (c) => { body += c; if (body.length > 16384) req.destroy(); });
    req.on("end", async () => {
      const params = new URLSearchParams(body);
      const email = (params.get("email") || "").trim().toLowerCase();
      const password = params.get("password") || "";
      const ip = req.headers["x-real-ip"] || req.socket.remoteAddress;
      const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
      const now = Date.now();

      if (user && user.locked_until > now) {
        const mins = Math.ceil((user.locked_until - now) / 60_000);
        res.writeHead(429, { "Content-Type": "text/html; charset=utf-8" });
        return res.end(loginHtml(`Account temporarily locked. Try again in ${mins} min.`));
      }

      if (!user || user.active !== 1 || !verifyPassword(password, user.password_hash)) {
        if (user) {
          const fails = user.failed_attempts + 1;
          const lock = fails >= 5 ? now + 15 * 60_000 : 0;
          db.prepare("UPDATE users SET failed_attempts=?, locked_until=? WHERE id=?").run(fails, lock, user.id);
        }
        console.warn(`[AUTH_FAIL] ip=${ip} email=${email}`);
        res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" });
        return res.end(loginHtml("Invalid email or password."));
      }

      db.prepare("UPDATE users SET failed_attempts=0, locked_until=0, last_login_at=CURRENT_TIMESTAMP WHERE id=?").run(user.id);
      try {
        await resolveUpstream(user);
      } catch (e) {
        console.error("[wake]", e);
        res.writeHead(503, { "Content-Type": "text/html; charset=utf-8" });
        return res.end(loginHtml("Failed to wake workspace. Check admin logs."));
      }

      const isHttps =
        req.headers["x-forwarded-proto"] === "https" ||
        String(req.headers["origin"] || "").startsWith("https://") ||
        String(req.headers["referer"] || "").startsWith("https://");
      const cookieAttrs = isHttps
        ? "HttpOnly; Path=/; SameSite=None; Secure; Partitioned"
        : "HttpOnly; Path=/; SameSite=Lax";
      res.writeHead(302, {
        "Set-Cookie": `claw_gw_session=${signSession(user.email, user.token_version)}; ${cookieAttrs}`,
        "Location": "/",
      });
      res.end();
    });
    return;
  }

  if (url === "/gw/logout") {
    const isHttps =
      req.headers["x-forwarded-proto"] === "https" ||
      String(req.headers["origin"] || "").startsWith("https://") ||
      String(req.headers["referer"] || "").startsWith("https://");
    const clearAttrs = isHttps
      ? "HttpOnly; Path=/; Max-Age=0; SameSite=None; Secure; Partitioned"
      : "HttpOnly; Path=/; Max-Age=0; SameSite=Lax";
    res.writeHead(302, {
      "Set-Cookie": `claw_gw_session=; ${clearAttrs}`,
      "Location": "/gw/login",
    });
    return res.end();
  }

  const user = authenticate(req);
  if (!user) {
    if ((req.headers.accept || "").includes("text/html")) {
      res.writeHead(302, { Location: "/gw/login" });
      return res.end();
    }
    res.writeHead(401, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "Unauthorized" }));
  }

  if (!isAuthorizedByRole(user.role, req.method || "GET", url)) {
    res.writeHead(403, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: `Forbidden for role '${user.role}'` }));
  }

  try {
    const target = await resolveUpstream(user);
    if (CLAW_TOKEN) req.headers["authorization"] = `Bearer ${CLAW_TOKEN}`;
    req.headers["x-claw-user-email"] = user.email;
    req.headers["x-claw-user-role"] = user.role;
    proxy.web(req, res, { target });
  } catch {
    res.writeHead(503, { "Content-Type": "text/plain" });
    res.end("Workspace starting up, please refresh.");
  }
});

server.on("upgrade", async (req, socket, head) => {
  const user = authenticate(req);
  if (!user) return socket.destroy();
  try {
    const target = await resolveUpstream(user);
    if (!STATIC_UPSTREAM && user.container_name) {
      socket.on("data", () => lastActive.set(user.container_name, Date.now()));
    }
    if (CLAW_TOKEN) req.headers["authorization"] = `Bearer ${CLAW_TOKEN}`;
    req.headers["x-claw-user-email"] = user.email;
    req.headers["x-claw-user-role"] = user.role;
    proxy.ws(req, socket, head, { target });
  } catch {
    socket.destroy();
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[claw-gateway v2.4] listening on :${PORT} (mode=${STATIC_UPSTREAM ? "single-office" : "multi-tenant"})`);
});

import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync, appendFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const stateDir = join(root, "deploy", "preview");
const accessFile = join(stateDir, "access.json");
const logFile = join(stateDir, "tunnel.log");
const volume = "pai-preview-data";
const label = "io.pai.preview.project";
const image = "pai-deploy-check:local";
let password = randomBytes(24).toString("base64url");
let passwordHash;
const docker = (...args) => execFileSync("docker", args, {
  encoding: "utf8",
  env: { ...process.env, ...(passwordHash ? { PAI_LOGIN_USER: "pai", PAI_LOGIN_PASSWORD_HASH: passwordHash } : {}) },
}).trim();
let tunnel;
let network;
let app;
let proxy;
let access;
let stopping = false;
let volumeCreated = false;
let volumeInitialized = false;

async function localHealth(url, headers) {
  // Node fetch ignores custom Host headers; internal probes must preserve the public host.
  return new Promise((resolve, reject) => {
    const request = httpRequest(`${url}/api/health`, { headers, timeout: 3000 }, (response) => {
      let body = "";
      response.on("data", (chunk) => { body += chunk; });
      response.on("error", reject);
      response.on("end", () => {
        if (response.statusCode !== 200) return reject(new Error(`Health returned HTTP ${response.statusCode}`));
        try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
      });
    });
    request.on("timeout", () => request.destroy(new Error("Local health check timed out")));
    request.on("error", reject);
    request.end();
  });
}

async function waitHealth(url, extraHeaders = {}) {
  let lastError;
  const deadline = Date.now() + 180000;
  for (let attempt = 0; Date.now() < deadline; attempt++) {
    if (tunnel.exitCode !== null || stopping) throw new Error(`Tunnel exited before the application became ready; details are in ${logFile}`);
    try {
      const headers = { ...extraHeaders };
      let health;
      if (extraHeaders.host) {
        health = await localHealth(url, headers);
      } else {
        const response = await fetch(`${url}/api/health`, { headers, signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw new Error(`Health returned HTTP ${response.status}`);
        health = await response.json();
      }
      if (health?.ok !== true || !["self", "ai"].includes(health.mode)) throw new Error("Invalid health response");
      return health;
    } catch (error) {
      lastError = error;
    }
    if (attempt === 0) console.error(`Health check pending for ${new URL(url).host}: ${lastError.message}`);
    await delay(1000);
  }
  throw new Error("Preview health check timed out", { cause: lastError });
}

function saveAccess() {
  writeFileSync(accessFile, `${JSON.stringify(access, null, 2)}\n`, { mode: 0o600 });
  chmodSync(accessFile, 0o600);
}

try {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  chmodSync(stateDir, 0o700);
  if (existsSync(logFile)) chmodSync(logFile, 0o600);
  if (existsSync(accessFile)) {
    const previous = JSON.parse(readFileSync(accessFile, "utf8"));
    if (previous.project !== root) throw new Error("Preview state belongs to a different project");
    if (previous.username !== "pai" || typeof previous.password !== "string" || previous.password.length < 16
      || Buffer.byteLength(previous.password) > 72) {
      throw new Error("Preview login information is invalid; refusing to replace existing credentials");
    }
    password = previous.password;
    if (typeof previous.passwordHash === "string" && bcrypt.compareSync(password, previous.passwordHash)) {
      passwordHash = previous.passwordHash;
    }
    if (previous.status === "running") {
      if (!Number.isSafeInteger(previous.launcherPid) || previous.launcherPid < 1) throw new Error("Invalid preview process state");
      try {
        process.kill(previous.launcherPid, 0);
        throw new Error("This preview is already running; stop it before creating a replacement");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
        console.log("Previous preview is no longer running; preserving its database.");
      }
    }
  }
  const volumes = docker("volume", "ls", "--format", "{{.Name}}").split("\n");
  if (volumes.includes(volume)) {
    const info = JSON.parse(docker("volume", "inspect", volume))[0];
    if (info.Labels?.[label] !== root) throw new Error("The preview volume belongs to a different project");
    volumeInitialized = true;
  } else {
    docker("volume", "create", "--label", `${label}=${root}`, volume);
    volumeCreated = true;
    const sourcePath = process.env.PAI_DATA_DIR ? join(process.env.PAI_DATA_DIR, "pai.sqlite") : join(root, "data", "pai.sqlite");
    if (existsSync(sourcePath)) {
      const seedDir = join(stateDir, "seed");
      const seedPath = join(seedDir, "pai.sqlite");
      mkdirSync(seedDir, { recursive: true, mode: 0o700 });
      const db = new DatabaseSync(sourcePath, { readOnly: true });
      try { await backup(db, seedPath); } finally { db.close(); }
      docker("run", "--rm", "--network", "none", "--user", "0",
        "-v", `${volume}:/var/lib/pai`, "-v", `${seedDir}:/seed:ro`, image,
        "node", "-e", "const fs=require('node:fs'); fs.copyFileSync('/seed/pai.sqlite','/var/lib/pai/pai.sqlite'); fs.chownSync('/var/lib/pai/pai.sqlite',1000,1000);");
      unlinkSync(seedPath);
      console.log("Existing local review data migrated using a consistent SQLite backup.");
    } else {
      console.log("No local database found; starting a new persistent preview database.");
    }
    volumeInitialized = true;
  }
  const tunnelHome = join(stateDir, "tunnel-home");
  mkdirSync(tunnelHome, { recursive: true, mode: 0o700 });
  const tunnelEnv = { ...process.env, HOME: tunnelHome };
  delete tunnelEnv.PAI_API_KEY;
  delete tunnelEnv.PAI_LOGIN_PASSWORD_HASH;
  const command = process.env.PAI_CLOUDFLARED || "cloudflared";
  const args = [
    "tunnel", "--url", "http://127.0.0.1:3110", "--protocol", "auto", "--no-autoupdate",
  ];
  tunnel = spawn(command, args, { env: tunnelEnv, stdio: ["ignore", "pipe", "pipe"] });
  const ended = new Promise((resolve) => {
    tunnel.once("exit", (code, signal) => resolve({ code, signal }));
    tunnel.once("error", (error) => resolve({ error }));
  });
  let resolveUrl;
  const foundUrl = new Promise((resolve) => { resolveUrl = resolve; });
  let output = "";
  const onOutput = (chunk) => {
    appendFileSync(logFile, chunk, { mode: 0o600 });
    output = (output + chunk.toString()).slice(-12000);
    const pattern = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/g;
    const url = [...output.matchAll(pattern)].at(-1)?.[0];
    if (url) {
      resolveUrl(url);
      if (access?.status === "running" && access.url !== url) {
        console.error("The provider rotated the temporary domain; stopping the preview. Restart it to get a new address. Data is preserved.");
        stopping = true;
        tunnel.kill("SIGTERM");
      }
    }
  };
  tunnel.stdout.on("data", onOutput);
  tunnel.stderr.on("data", onOutput);
  const onStop = () => { stopping = true; tunnel.kill("SIGTERM"); };
  process.once("SIGINT", onStop);
  process.once("SIGTERM", onStop);
  let timer;
  let url;
  try {
    url = await Promise.race([
      foundUrl,
      ended.then((result) => {
        const reason = output.includes("status 429") ? "Provider temporarily rate-limited tunnel provisioning (429)"
          : `Tunnel could not start (exit ${result.code ?? result.signal ?? "unknown"})`;
        throw new Error(`${reason}; details are in ${logFile}`, { cause: result.error });
      }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Tunnel registration timed out")), 60000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  network = docker("network", "create", "--label", `${label}=${root}`, `pai-preview-${randomUUID().slice(0, 8)}`);
  passwordHash ??= bcrypt.hashSync(password, 12);
  app = docker("run", "-d", "--label", `${label}=${root}`, "--network", network, "--network-alias", "app",
    "-e", `PAI_PUBLIC_ORIGIN=${url}`, "-e", "PAI_PROVIDER", "-e", "PAI_MODEL", "-e", "PAI_API_KEY",
    "-e", "PAI_LOGIN_USER", "-e", "PAI_LOGIN_PASSWORD_HASH",
    "-v", `${volume}:/var/lib/pai`, image);
  proxy = docker("run", "-d", "--label", `${label}=${root}`, "--network", network,
    "-p", "127.0.0.1:3110:3110",
    "-v", `${join(root, "deploy", "preview.Caddyfile")}:/etc/caddy/Caddyfile:ro`, "caddy:2-alpine");
  access = {
    project: root, url, username: "pai", password, passwordHash, mode: null, provider: "cloudflare", status: "starting",
    createdAt: new Date().toISOString(), launcherPid: process.pid, tunnelPid: tunnel.pid,
    app, proxy, network, volume,
  };
  saveAccess();
  await waitHealth("http://127.0.0.1:3110", { host: new URL(url).host, "x-forwarded-proto": "https" });
  const health = await waitHealth(url);
  const plain = await fetch(url.replace("https:", "http:"), { redirect: "manual", signal: AbortSignal.timeout(15000) });
  if (![301, 302, 307, 308].includes(plain.status) || !plain.headers.get("location")?.startsWith(url)) {
    throw new Error("The public endpoint does not safely redirect HTTP to HTTPS");
  }
  const anonymous = await fetch(`${url}/api/dashboard`, { signal: AbortSignal.timeout(15000) });
  if (anonymous.status !== 401 || anonymous.headers.get("www-authenticate")) throw new Error("Public API must deny access without native browser challenges");
  const login = await fetch(`${url}/api/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "pai", password }),
    signal: AbortSignal.timeout(15000),
  });
  if (!login.ok) throw new Error(`Public login failed (${login.status})`);
  const sessionCookie = login.headers.get("set-cookie");
  if (!sessionCookie?.includes("HttpOnly") || !sessionCookie.includes("Secure")) throw new Error("Public login did not issue a secure session cookie");
  const cookie = sessionCookie.split(";")[0];
  const dashboard = await fetch(`${url}/api/dashboard`, { headers: { cookie }, signal: AbortSignal.timeout(15000) });
  if (!dashboard.ok) throw new Error(`Public dashboard returned HTTP ${dashboard.status}`);
  const data = await dashboard.json();
  if (data.stats?.totalTopics !== 12) throw new Error("Public application did not return the expected topic catalog");
  const logout = await fetch(`${url}/api/auth/logout`, { method: "POST", headers: { cookie }, signal: AbortSignal.timeout(15000) });
  if (logout.status !== 204) throw new Error("Public logout failed");
  access.mode = health.mode;
  access.status = "running";
  saveAccess();
  console.log(`Public preview verified: ${url}`);
  console.log(`Login credentials are stored only in ${accessFile} (not committed).`);
  console.log("Keep this machine and process running. This is a temporary preview, not permanent hosting.");
  const result = await ended;
  if (!stopping && (result.error || result.code !== 0)) throw new Error("Tunnel process stopped unexpectedly", { cause: result.error });
} finally {
  if (tunnel && tunnel.exitCode === null) tunnel.kill("SIGTERM");
  if (access) { access.status = "stopped"; saveAccess(); }
  for (const args of [
    proxy && ["rm", "-f", proxy],
    app && ["rm", "-f", app],
    network && ["network", "rm", network],
    volumeCreated && !volumeInitialized && ["volume", "rm", volume],
  ].filter(Boolean)) {
    try { docker(...args); } catch (error) {
      console.error("Preview cleanup failed:", error.message);
      process.exitCode = 1;
    }
  }
}

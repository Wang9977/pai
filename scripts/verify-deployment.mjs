import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import bcrypt from "bcryptjs";

const suffix = randomUUID().slice(0, 8);
const origin = "http://localhost:3112";
const password = "pai-deployment-test-only";
const hash = bcrypt.hashSync(password, 4);
const headers = { "Content-Type": "application/json", cookie: "" };
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" }).trim();
let network;
let volume;
let app;
let proxy;

async function ready() {
  let lastError;
  for (let attempt = 0; attempt < 150; attempt++) {
    try {
      const response = await fetch(`${origin}/api/health`, { headers, signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
      lastError = new Error(`Health returned HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await delay(200);
  }
  throw new Error("Deployment did not become ready within 30 seconds", { cause: lastError });
}

async function request(path, body) {
  const response = await fetch(`${origin}/api${path}`, {
    method: body === undefined ? "GET" : "POST", headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200, `Unexpected status for ${path}: ${await response.clone().text()}`);
  return response.json();
}

function startApp() {
  return docker("run", "-d", "--network", network, "--network-alias", "app",
    "-e", `PAI_PUBLIC_ORIGIN=${origin}`, "-e", "PAI_LOGIN_USER=pai", "-e", `PAI_LOGIN_PASSWORD_HASH=${hash}`,
    "-v", `${volume}:/var/lib/pai`, "pai-deploy-check:local");
}

try {
  network = docker("network", "create", `pai-verify-${suffix}`);
  volume = docker("volume", "create", `pai-verify-${suffix}`);
  app = startApp();
  const config = fileURLToPath(new URL("../deploy/Caddyfile", import.meta.url));
  proxy = docker("run", "-d", "--network", network,
    "-p", "127.0.0.1:3112:3112",
    "-e", `PAI_DOMAIN=${origin}`,
    "-v", `${config}:/etc/caddy/Caddyfile:ro`, "caddy:2-alpine");
  await ready();
  assert.equal((await fetch(origin)).status, 200, "The app must show its own login page");
  const anonymous = await fetch(`${origin}/api/dashboard`);
  assert.equal(anonymous.status, 401, "The API must require authentication");
  assert.equal(anonymous.headers.get("www-authenticate"), null, "Native browser login dialogs must not be triggered");
  const wrong = await fetch(`${origin}/api/auth/login`, {
    method: "POST", headers, body: JSON.stringify({ username: "pai", password: "incorrect-test-password" }),
  });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.get("www-authenticate"), null);
  const login = await fetch(`${origin}/api/auth/login`, {
    method: "POST", headers, body: JSON.stringify({ username: "pai", password }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie");
  assert.ok(cookie?.includes("HttpOnly"));
  headers.cookie = cookie.split(";")[0];
  assert.equal((await fetch(`${origin}/api/dashboard`, {
    headers: { ...headers, origin: "https://untrusted.example" },
  })).status, 403, "Unexpected origins must be rejected");
  const page = await fetch(origin, { headers });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes("PAI"));
  const asset = html.match(/src="([^"]+\.js)"/)?.[1];
  assert.ok(asset, "Built frontend script must be present");
  assert.equal((await fetch(`${origin}${asset}`, { headers })).status, 200);

  const review = await request("/reviews", { topicId: "js-event-loop" });
  assert.equal(review.mode, "self");
  assert.equal(review.feedback, null);
  await request(`/reviews/${review.id}/answer`, {
    answer: "A D C B。同步代码之后执行微任务，再执行计时器任务。", requestId: randomUUID(),
  });
  const completed = await request(`/reviews/${review.id}/rating`, { rating: 2 });
  assert.equal(completed.status, "completed");
  assert.ok(completed.nextReviewAt);
  const before = await request("/dashboard");
  assert.equal(before.stats.completedReviews, 1);
  assert.equal(docker("exec", app, "node", "-e",
    "console.log(require('node:fs').existsSync('/app/node_modules/tsx'))"), "false");
  assert.equal(docker("exec", app, "id", "-u"), "1000");

  docker("rm", "-f", app);
  app = undefined;
  app = startApp();
  await ready();
  const restored = await request("/dashboard");
  assert.equal((await request("/auth/session")).authenticated, true, "Login must survive container recreation");
  assert.equal(restored.stats.completedReviews, 1, "Records must survive container recreation");
  assert.equal(restored.reviews[0].id, review.id);
  assert.equal(restored.reviews[0].answer, completed.answer);
  assert.equal(restored.reviews[0].nextReviewAt, completed.nextReviewAt);
  assert.equal((await fetch(`${origin}/api/auth/logout`, { method: "POST", headers: { cookie: headers.cookie } })).status, 204);
  assert.equal((await fetch(`${origin}/api/dashboard`, { headers })).status, 401, "Logout must revoke the previous cookie");
  console.log("Deployment smoke test passed: cookie login without native dialogs, non-root runtime and persisted data/sessions.");
} finally {
  let cleanupFailed = false;
  for (const args of [
    proxy && ["rm", "-f", proxy],
    app && ["rm", "-f", app],
    network && ["network", "rm", network],
    volume && ["volume", "rm", volume],
  ].filter(Boolean)) {
    try { docker(...args); } catch (error) {
      cleanupFailed = true;
      console.error("Deployment test cleanup failed:", error.message);
    }
  }
  if (cleanupFailed) process.exitCode = 1;
}

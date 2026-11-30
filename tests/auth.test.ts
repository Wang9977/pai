import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bcrypt from "bcryptjs";
import { createApp } from "../server/app.js";
import { authConfig } from "../server/auth.js";
import { ReviewStore } from "../server/store.js";
import { SESSION_MAX_AGE_SECONDS, type AuthStatus } from "../shared/contracts.js";
import type { Evaluator } from "../server/evaluator.js";

const password = "correct-test-password";
const config = { username: "pai", passwordHash: bcrypt.hashSync(password, 4) };
const evaluator: Evaluator = { mode: "self", model: null, async evaluate() { throw new Error("Not used in self mode"); } };
const fixtures: Array<{ app: ReturnType<typeof createApp>; db: ReviewStore }> = [];
const directories: string[] = [];

function fixture(path = ":memory:", now = () => new Date(), origin?: string) {
  const db = new ReviewStore(path, now);
  const app = createApp(db, evaluator, { auth: config, origin });
  const item = { app, db };
  fixtures.push(item);
  return item;
}
function cookie(value: string | string[] | undefined) {
  if (typeof value !== "string") throw new Error("Expected a session cookie");
  return value.split(";")[0];
}

afterEach(async () => {
  for (const item of fixtures.splice(0)) { await item.app.close(); item.db.close(); }
  for (const path of directories.splice(0)) rmSync(path, { recursive: true });
});

describe("persistent cookie login", () => {
  it("returns explicit auth state and JSON errors, never browser login challenges", async () => {
    const { app } = fixture();
    const session = await app.inject("/api/auth/session");
    expect(session.json<AuthStatus>()).toEqual({ required: true, authenticated: false, username: null });
    for (const path of ["/api/dashboard", "/api/reviews/missing"]) {
      const result = await app.inject(path);
      expect(result.statusCode).toBe(401);
      expect(result.headers["www-authenticate"]).toBeUndefined();
    }
    const wrong = await app.inject({
      method: "POST", url: "/api/auth/login", payload: { username: "pai", password: "incorrect-test-password" },
    });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error).toBe("用户名或密码错误");
    expect(wrong.headers["www-authenticate"]).toBeUndefined();
  });

  it("keeps the session across repeated requests and revokes it on logout", async () => {
    const { app } = fixture();
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "pai", password } });
    expect(login.statusCode).toBe(200);
    expect(login.json<AuthStatus>().authenticated).toBe(true);
    const header = login.headers["set-cookie"];
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).toContain(`Max-Age=${SESSION_MAX_AGE_SECONDS}`);
    const headers = { cookie: cookie(header) };
    for (let i = 0; i < 3; i++) {
      expect((await app.inject({ url: "/api/auth/session", headers })).json<AuthStatus>().authenticated).toBe(true);
      expect((await app.inject({ url: "/api/dashboard", headers })).statusCode).toBe(200);
    }
    const logout = await app.inject({ method: "POST", url: "/api/auth/logout", headers });
    expect(logout.statusCode).toBe(204);
    expect((await app.inject({ url: "/api/dashboard", headers })).statusCode).toBe(401);
  });

  it("marks the cookie Secure behind a public HTTPS origin", async () => {
    const { app } = fixture(":memory:", () => new Date(), "https://pai.example.com");
    const login = await app.inject({
      method: "POST", url: "/api/auth/login", payload: { username: "pai", password },
      headers: { host: "pai.example.com", origin: "https://pai.example.com" },
    });
    expect(login.statusCode).toBe(200);
    expect(login.headers["set-cookie"]).toContain("Secure");
    expect(login.headers["set-cookie"]).toContain("__Host-pai_session=");
    expect(login.headers["set-cookie"]).not.toContain("Domain=");
    expect((await app.inject({
      method: "POST", url: "/api/auth/login", payload: { username: "pai", password },
      headers: { host: "pai.example.com", origin: "https://untrusted.example" },
    })).statusCode).toBe(403);
  });

  it("expires at exactly seven days, not before", async () => {
    let now = Date.now();
    const { app } = fixture(":memory:", () => new Date(now));
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "pai", password } });
    const headers = { cookie: cookie(login.headers["set-cookie"]) };
    now += SESSION_MAX_AGE_SECONDS * 1000 - 1;
    expect((await app.inject({ url: "/api/dashboard", headers })).statusCode).toBe(200);
    now++;
    expect((await app.inject({ url: "/api/dashboard", headers })).statusCode).toBe(401);
  });

  it("preserves sessions across reopening the database", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pai-auth-test-"));
    directories.push(dir);
    const path = join(dir, "test.sqlite");
    const first = fixture(path);
    const login = await first.app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "pai", password } });
    const headers = { cookie: cookie(login.headers["set-cookie"]) };
    await first.app.close(); first.db.close(); fixtures.splice(fixtures.indexOf(first), 1);
    const second = fixture(path);
    expect((await second.app.inject({ url: "/api/dashboard", headers })).statusCode).toBe(200);
  });

  it("rejects malformed cookies and does not expose data through encoded paths", async () => {
    const { app } = fixture();
    expect((await app.inject({ url: "/api/dashboard", headers: { cookie: "pai_session=invalid" } })).statusCode).toBe(401);
    expect((await app.inject({ url: "/%61pi/dashboard" })).statusCode).not.toBe(200);
  });

  it("limits repeated login attempts without native challenges", async () => {
    const { app } = fixture();
    for (let i = 0; i < 20; i++) {
      await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "pai", password: "incorrect" } });
    }
    const limit = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "pai", password } });
    expect(limit.statusCode).toBe(429);
    expect(limit.headers["retry-after"]).toBeDefined();
    expect(limit.headers["www-authenticate"]).toBeUndefined();
  });

  it("preserves optional local mode and rejects incomplete login configuration", () => {
    expect(authConfig({})).toBeUndefined();
    expect(authConfig({ PAI_LOGIN_PASSWORD_HASH: config.passwordHash })).toEqual(config);
    expect(() => authConfig({ PAI_LOGIN_USER: "pai" })).toThrow("PAI_LOGIN_PASSWORD_HASH");
    expect(() => authConfig({ PAI_LOGIN_PASSWORD_HASH: "plaintext" })).toThrow("bcrypt");
  });
});

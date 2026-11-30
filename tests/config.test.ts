import { describe, expect, it } from "vitest";
import { serverConfig } from "../server/config.js";
import { createApp } from "../server/app.js";
import { ReviewStore } from "../server/store.js";
import type { Evaluator } from "../server/evaluator.js";

describe("deployment configuration", () => {
  it("preserves local-only defaults", () => {
    expect(serverConfig({})).toEqual({ port: 3000, host: "127.0.0.1", origin: undefined });
  });
  it("normalizes a public origin without weakening the allowed host", () => {
    expect(serverConfig({ HOST: "0.0.0.0", PAI_PUBLIC_ORIGIN: "https://pai.example.com/" }))
      .toEqual({ port: 3000, host: "0.0.0.0", origin: "https://pai.example.com" });
  });
  it("requires an explicit origin for external binding", () => {
    expect(() => serverConfig({ HOST: "0.0.0.0" })).toThrow("PAI_PUBLIC_ORIGIN");
  });
  it.each([
    "invalid", "ftp://pai.example.com", "https://pai.example.com/path",
    "https://user:password@pai.example.com", "https://pai.example.com/?token=x",
    "https://pai.example.com/#section",
  ])("rejects invalid public origin %s", (origin) => {
    expect(() => serverConfig({ PAI_PUBLIC_ORIGIN: origin })).toThrow("PAI_PUBLIC_ORIGIN");
  });
  it.each(["0", "65536", "NaN", "1.5"])("rejects invalid port %s", (port) => {
    expect(() => serverConfig({ PORT: port })).toThrow("PORT");
  });
  it("rejects unknown listen addresses", () => {
    expect(() => serverConfig({ HOST: "some-host" })).toThrow("HOST");
  });
  it("allows only the configured same-origin host behind the proxy", async () => {
    const db = new ReviewStore(":memory:");
    const evaluator: Evaluator = {
      mode: "self", model: null,
      async evaluate() { throw new Error("Self mode must not evaluate"); },
    };
    const app = createApp(db, evaluator, { origin: "https://pai.example.com" });
    try {
      const allowed = await app.inject({
        url: "/api/dashboard", headers: { host: "pai.example.com", origin: "https://pai.example.com" },
      });
      expect(allowed.statusCode).toBe(200);
      expect((await app.inject({ url: "/api/dashboard", headers: { host: "localhost" } })).statusCode).toBe(403);
      expect((await app.inject({
        url: "/api/dashboard", headers: { host: "pai.example.com", origin: "https://untrusted.example" },
      })).statusCode).toBe(403);
      expect((await app.inject({
        method: "POST", url: "/api/reviews", payload: {},
        headers: { host: "pai.example.com", origin: "https://pai.example.com", "sec-fetch-site": "same-origin" },
      })).statusCode).toBe(200);
    } finally {
      await app.close();
      db.close();
    }
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import type { Dashboard, Review } from "../shared/contracts.js";

let api: typeof import("../client/static-api.js").staticApi;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-30T08:00:00Z"));
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  api = (await import("../client/static-api.js")).staticApi;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("GitHub Pages browser-local review", () => {
  it("needs neither backend login nor API requests", async () => {
    const session = await api("/auth/session");
    expect(await session.json()).toEqual({ required: false, authenticated: true, username: null });
    const dashboard: Dashboard = await (await api("/dashboard")).json();
    expect(dashboard.mode).toBe("self");
    expect(dashboard.stats.totalTopics).toBe(12);
    expect(dashboard.stats.completedReviews).toBe(0);
  });
  it.each(["frontend", "backend", "agent"])("completes and persists a %s self review with exact idempotency", async (domain) => {
    const started = await api("/reviews", { method: "POST", body: { domain } });
    const review: Review = await started.json();
    expect(review.domain).toBe(domain);
    expect(review.feedback).toBeNull();
    expect(started.status).toBe(200);
    const input = { answer: "我的独立回答", requestId: crypto.randomUUID() };
    const answer: Review = await (await api(`/reviews/${review.id}/answer`, { method: "POST", body: input })).json();
    expect(answer.status).toBe("awaiting_rating");
    expect(answer.feedback?.referenceAnswer).toBeTruthy();
    expect(answer.feedback?.assessment).toBeNull();
    const rated: Review = await (await api(`/reviews/${review.id}/rating`, { method: "POST", body: { rating: 2 } })).json();
    expect(rated.status).toBe("completed");
    expect(rated.nextReviewAt).toBe("2026-12-01T08:00:00.000Z");
    await api(`/reviews/${review.id}/rating`, { method: "POST", body: { rating: 2 } });
    await api(`/reviews/${review.id}/answer`, { method: "POST", body: input });
    vi.resetModules();
    api = (await import("../client/static-api.js")).staticApi;
    const dashboard: Dashboard = await (await api("/dashboard")).json();
    expect(dashboard.stats.completedReviews).toBe(1);
    expect(dashboard.stats.reviewedTopics).toBe(1);
    expect(dashboard.reviews[0].answer).toBe(input.answer);
  });
  it("rejects invalid input and conflicting submissions without losing saved state", async () => {
    const review: Review = await (await api("/reviews", { method: "POST", body: { domain: "frontend" } })).json();
    expect((await api("/reviews", { method: "POST", body: { domain: "backend" } })).status).toBe(409);
    expect((await api(`/reviews/${review.id}/rating`, { method: "POST", body: { rating: 2 } })).status).toBe(409);
    expect((await api(`/reviews/${review.id}/answer`, { method: "POST", body: { answer: " ", requestId: crypto.randomUUID() } })).status).toBe(400);
    const input = { answer: "第一份答案", requestId: crypto.randomUUID() };
    await api(`/reviews/${review.id}/answer`, { method: "POST", body: input });
    expect((await api(`/reviews/${review.id}/answer`, { method: "POST", body: { ...input, answer: "不同内容" } })).status).toBe(409);
    expect((await api(`/reviews/${review.id}`, { method: "DELETE" })).status).toBe(409);
    expect((await (await api(`/reviews/${review.id}`)).json()).answer).toBe(input.answer);
  });
  it("serializes concurrent rating updates so they cannot double-count", async () => {
    const review: Review = await (await api("/reviews", { method: "POST", body: {} })).json();
    await api(`/reviews/${review.id}/answer`, { method: "POST", body: { answer: "回答", requestId: crypto.randomUUID() } });
    const responses = await Promise.all([1, 2].map(() => api(`/reviews/${review.id}/rating`, { method: "POST", body: { rating: 1 } })));
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const dashboard: Dashboard = await (await api("/dashboard")).json();
    expect(dashboard.stats.completedReviews).toBe(1);
  });
  it("surfaces missing browser storage instead of pretending records were saved", async () => {
    vi.stubGlobal("indexedDB", undefined);
    const response = await api("/dashboard");
    expect(response.status).toBe(500);
    expect((await response.json()).error).toContain("本地数据库");
  });
});

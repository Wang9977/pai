import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app.js";
import { ReviewStore } from "../server/store.js";
import { schedule } from "../server/scheduler.js";
import { createEvaluator, validateAssessment, type Evaluator } from "../server/evaluator.js";
import { topics } from "../server/catalog.js";
import type { Assessment, Dashboard, Review } from "../shared/contracts.js";

const stores: ReviewStore[] = [];
const apps: ReturnType<typeof createApp>[] = [];
const directories: string[] = [];
const fixedTime = new Date("2026-11-30T05:00:00Z");
const assessment: Assessment = {
  score: 90, correctPoints: ["解释同步与微任务顺序"], missingPoints: [], misconceptions: [],
  explanation: "关键机制正确。", sourceIds: ["mdn-microtasks"],
};

function store(path = ":memory:", now = () => new Date(fixedTime)) {
  const result = new ReviewStore(path, now);
  stores.push(result);
  return result;
}
const self: Evaluator = {
  mode: "self", model: null,
  async evaluate() { throw new Error("Self mode must not call AI"); },
};
function app(evaluator = self) {
  const db = store();
  const server = createApp(db, evaluator);
  apps.push(server);
  return { server, db };
}
function post(url: string, payload: Record<string, unknown>) {
  return { method: "POST" as const, url, payload };
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((server) => server.close()));
  stores.splice(0).forEach((db) => db.close());
  directories.splice(0).forEach((path) => rmSync(path, { recursive: true }));
});

describe("review scheduling", () => {
  it("advances through exact 1/3/7/14/30 day intervals and caps at 30", () => {
    let stage: number | null = null;
    for (const days of [1, 3, 7, 14, 30, 30]) {
      const next = schedule(stage, 2, fixedTime);
      expect(new Date(next.nextReviewAt).getTime() - fixedTime.getTime()).toBe(days * 86_400_000);
      stage = next.stage;
    }
  });
  it("resets wrong answers and does not advance partial answers", () => {
    expect(schedule(3, 0, fixedTime)).toEqual({ stage: 0, nextReviewAt: "2026-12-01T05:00:00.000Z" });
    expect(schedule(3, 1, fixedTime)).toEqual({ stage: 3, nextReviewAt: "2026-12-01T05:00:00.000Z" });
  });
});

describe("review API", () => {
  it.each(["frontend", "backend", "agent"])("completes the self-assessment loop for %s without leaking answers", async (domain) => {
    const { server } = app();
    const response = await server.inject(post("/api/reviews", { domain }));
    expect(response.statusCode).toBe(200);
    const review = response.json<Review>();
    expect(review.domain).toBe(domain);
    expect(review.feedback).toBeNull();
    expect(response.body).not.toContain("referenceAnswer");
    expect(response.body).not.toContain("criteria");
    const premature = await server.inject(post(`/api/reviews/${review.id}/rating`, { rating: 2 }));
    expect(premature.statusCode).toBe(409);
    const requestId = randomUUID();
    const submitted = await server.inject(post(`/api/reviews/${review.id}/answer`, { answer: "我的独立回答", requestId }));
    expect(submitted.statusCode).toBe(200);
    expect(submitted.json<Review>().status).toBe("awaiting_rating");
    expect(submitted.json<Review>().feedback?.assessment).toBeNull();
    const before = (await server.inject("/api/dashboard")).json<Dashboard>();
    expect(before.stats.completedReviews).toBe(0);
    const rated = await server.inject(post(`/api/reviews/${review.id}/rating`, { rating: 2 }));
    expect(rated.json<Review>().status).toBe("completed");
    expect(rated.json<Review>().nextReviewAt).toBe("2026-12-01T05:00:00.000Z");
    await server.inject(post(`/api/reviews/${review.id}/rating`, { rating: 2 }));
    const retry = await server.inject(post(`/api/reviews/${review.id}/answer`, { answer: "我的独立回答", requestId }));
    expect(retry.json<Review>().status).toBe("completed");
    const after = (await server.inject("/api/dashboard")).json<Dashboard>();
    expect(after.stats.completedReviews).toBe(1);
    expect(after.stats.reviewedTopics).toBe(1);
    expect(after.stats.streak).toBe(1);
    expect(after.reviews[0].answer).toBe("我的独立回答");
  });

  it("rejects invalid answers, ratings, unknown topics and conflicting retries", async () => {
    const { server } = app();
    expect((await server.inject(post("/api/reviews", { topicId: "missing" }))).statusCode).toBe(404);
    const review = (await server.inject(post("/api/reviews", { topicId: "js-event-loop" }))).json<Review>();
    for (const answer of [" ", "x".repeat(12001)]) {
      expect((await server.inject(post(`/api/reviews/${review.id}/answer`, { answer, requestId: randomUUID() }))).statusCode).toBe(400);
    }
    const requestId = randomUUID();
    await server.inject(post(`/api/reviews/${review.id}/answer`, { answer: "第一份答案", requestId }));
    expect((await server.inject(post(`/api/reviews/${review.id}/answer`, { answer: "修改答案", requestId }))).statusCode).toBe(409);
    expect((await server.inject(post(`/api/reviews/${review.id}/rating`, { rating: 3 }))).statusCode).toBe(400);
    expect((await server.inject({ method: "DELETE", url: `/api/reviews/${review.id}` })).statusCode).toBe(409);
    await server.inject(post(`/api/reviews/${review.id}/rating`, { rating: 0 }));
    expect((await server.inject(post(`/api/reviews/${review.id}/rating`, { rating: 2 }))).statusCode).toBe(409);
  });

  it("keeps one active review and permits explicit discard before submission", async () => {
    const { server } = app();
    const first = (await server.inject(post("/api/reviews", { domain: "frontend" }))).json<Review>();
    expect((await server.inject(post("/api/reviews", {}))).json<Review>().id).toBe(first.id);
    expect((await server.inject(post("/api/reviews", { domain: "backend" }))).statusCode).toBe(409);
    expect((await server.inject({ method: "DELETE", url: `/api/reviews/${first.id}` })).statusCode).toBe(204);
    expect((await server.inject(post("/api/reviews", { domain: "backend" }))).statusCode).toBe(200);
  });

  it("rejects cross-origin and unexpected hosts", async () => {
    const { server } = app();
    expect((await server.inject({ ...post("/api/reviews", {}), headers: { origin: "https://untrusted.example" } })).statusCode).toBe(403);
    expect((await server.inject({ url: "/api/dashboard", headers: { host: "untrusted.example" } })).statusCode).toBe(403);
    expect((await server.inject({ url: "/api/dashboard", headers: { "sec-fetch-site": "cross-site" } })).statusCode).toBe(403);
  });

  it("persists active questions, pending ratings, answers and schedules across reopening", () => {
    const dir = mkdtempSync(join(tmpdir(), "pai-test-"));
    directories.push(dir);
    const file = join(dir, "test.sqlite");
    const first = store(file);
    const review = first.start("self", "agent");
    const requestId = randomUUID();
    first.saveAnswer(review.id, "业务记忆需要数据库", requestId, null);
    first.close(); stores.splice(stores.indexOf(first), 1);
    const reopened = store(file);
    expect(reopened.dashboard("self", null).activeReview?.status).toBe("awaiting_rating");
    expect(reopened.get(review.id).answer).toBe("业务记忆需要数据库");
    reopened.rate(review.id, 1);
    reopened.close(); stores.splice(stores.indexOf(reopened), 1);
    const final = store(file, () => new Date("2026-12-02T05:00:00Z"));
    expect(final.dashboard("self", null).stats.dueTopics).toBe(1);
    expect(final.dashboard("self", null).reviews[0].rating).toBe(1);
    expect(final.start("self").topicId).toBe(review.topicId);
  });

  it("saves AI feedback atomically and never calls the evaluator again for a completed retry", async () => {
    let calls = 0;
    const { server } = app({ mode: "ai", model: "test/model", async evaluate() { calls++; return assessment; } });
    const review = (await server.inject(post("/api/reviews", { topicId: "js-event-loop" }))).json<Review>();
    const input = { answer: "A D C B", requestId: randomUUID() };
    const response = await server.inject(post(`/api/reviews/${review.id}/answer`, input));
    expect(response.json<Review>().feedback?.assessment?.score).toBe(90);
    expect(response.json<Review>().status).toBe("completed");
    await server.inject(post(`/api/reviews/${review.id}/answer`, input));
    expect(calls).toBe(1);
    expect((await server.inject("/api/dashboard")).json<Dashboard>().stats.completedReviews).toBe(1);
    expect((await server.inject(post(`/api/reviews/${review.id}/rating`, { rating: 2 }))).statusCode).toBe(400);
  });

  it.each([[39, 0], [40, 1], [79, 1], [80, 2]] as const)("maps score %i to exact rating %i", (score, rating) => {
    const db = store();
    const review = db.start("ai", undefined, "js-event-loop");
    const result = db.saveAnswer(review.id, "A D C B", randomUUID(), { ...assessment, score });
    expect(result.rating).toBe(rating);
    expect(db.dashboard("ai", "test/model").stats.completedReviews).toBe(1);
  });

  it("does not record grades on evaluation failure and allows a retry", async () => {
    let calls = 0;
    const { server } = app({
      mode: "ai", model: "test/model",
      async evaluate() { if (++calls === 1) throw new Error("Provider unavailable"); return assessment; },
    });
    const review = (await server.inject(post("/api/reviews", {}))).json<Review>();
    const input = { answer: "A D C B", requestId: randomUUID() };
    expect((await server.inject(post(`/api/reviews/${review.id}/answer`, input))).statusCode).toBe(500);
    expect((await server.inject("/api/dashboard")).json<Dashboard>().stats.completedReviews).toBe(0);
    expect((await server.inject(`/api/reviews/${review.id}`)).json<Review>().status).toBe("awaiting_answer");
    expect((await server.inject(post(`/api/reviews/${review.id}/answer`, input))).statusCode).toBe(200);
  });

  it("blocks overlapping evaluation and discard during evaluation", async () => {
    let finish: ((value: Assessment) => void) | undefined;
    let signalStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { signalStarted = resolve; });
    const { server } = app({
      mode: "ai", model: "test/model",
      evaluate() {
        signalStarted?.();
        return new Promise((resolve) => { finish = resolve; });
      },
    });
    const review = (await server.inject(post("/api/reviews", {}))).json<Review>();
    const input = { answer: "A D C B", requestId: randomUUID() };
    const pending = server.inject(post(`/api/reviews/${review.id}/answer`, input));
    const result = pending.then((response) => response);
    await started;
    expect((await server.inject(post(`/api/reviews/${review.id}/answer`, input))).statusCode).toBe(409);
    expect((await server.inject({ method: "DELETE", url: `/api/reviews/${review.id}` })).statusCode).toBe(409);
    finish?.(assessment);
    expect((await result).statusCode).toBe(200);
  });
});

describe("model configuration and validation", () => {
  it("offers explicit self mode but never silently downgrades incomplete configuration", async () => {
    expect((await createEvaluator({})).mode).toBe("self");
    await expect(createEvaluator({ PAI_MODEL: "some-model" })).rejects.toThrow("同时配置");
  });
  it("requires exact score shape and real source IDs", () => {
    expect(validateAssessment(JSON.stringify(assessment), topics[0]).score).toBe(90);
    expect(() => validateAssessment(JSON.stringify({ ...assessment, score: 101 }), topics[0])).toThrow();
    expect(() => validateAssessment(JSON.stringify({ ...assessment, sourceIds: ["invented"] }), topics[0])).toThrow();
    expect(() => validateAssessment("not JSON", topics[0])).toThrow();
  });
});

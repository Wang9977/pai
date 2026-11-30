import Fastify from "fastify";
import cookie from "@fastify/cookie";
import { ZodError } from "zod";
import { answerSchema, selfRatingSchema, startSchema } from "../shared/contracts.js";
import type { Evaluator } from "./evaluator.js";
import { AppError } from "./errors.js";
import type { ReviewStore } from "./store.js";
import { registerAuth, type AuthConfig } from "./auth.js";

export function createApp(store: ReviewStore, evaluator: Evaluator, options: { logger?: boolean; origin?: string; auth?: AuthConfig } = {}) {
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 80_000 });
  const evaluating = new Set<string>();
  app.register(cookie);
  registerAuth(app, store, options.auth, options.origin);

  app.addHook("onRequest", async (request, reply) => {
    if (!(request.routeOptions.url ?? request.url).startsWith("/api/")) return;
    reply.header("Cache-Control", "no-store");
    const host = request.headers.host;
    const allowedHost = options.origin ? new URL(options.origin).host : null;
    if (!host || (allowedHost ? host !== allowedHost : !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host))) {
      throw new AppError(403, "不允许的主机");
    }
    const origin = request.headers.origin;
    if (origin && origin !== (options.origin ?? `http://${host}`)) throw new AppError(403, "不允许跨来源访问");
    if (request.headers["sec-fetch-site"] === "cross-site") throw new AppError(403, "不允许跨站访问");
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) {
      request.log.warn({ issues: error.issues }, "Invalid request");
      return reply.code(400).send({ error: error.issues[0]?.message ?? "请求参数无效" });
    }
    if (error instanceof AppError) {
      request.log.warn({ statusCode: error.statusCode }, error.message);
      return reply.code(error.statusCode).send({ error: error.message });
    }
    request.log.error(error, "Request failed");
    if (error !== null && typeof error === "object" && "statusCode" in error
      && typeof error.statusCode === "number" && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: "请求格式无效或内容过大" });
    }
    return reply.code(500).send({ error: "服务处理失败，请查看服务端日志；本次操作未确认成功" });
  });

  app.get("/api/health", async () => ({ ok: true, mode: evaluator.mode }));
  app.get("/api/dashboard", async () => store.dashboard(evaluator.mode, evaluator.model));
  app.post("/api/reviews", async (request) => {
    const input = startSchema.parse(request.body);
    return store.start(evaluator.mode, input.domain, input.topicId);
  });
  app.get<{ Params: { id: string } }>("/api/reviews/:id", async (request) => store.get(request.params.id));
  app.post<{ Params: { id: string } }>("/api/reviews/:id/answer", async (request) => {
    const { answer, requestId } = answerSchema.parse(request.body);
    const id = request.params.id;
    const existing = store.existingAnswer(id, answer, requestId);
    if (existing) return existing;
    if (evaluating.has(id) || evaluating.size > 0) throw new AppError(409, "已有答案正在评价，请稍后查看当前题目");
    const review = store.get(id);
    if (review.mode === "ai" && evaluator.mode !== "ai") {
      throw new AppError(503, "本题开始于 AI 模式，请恢复模型配置，或放弃本题后以自评模式重新开始");
    }
    evaluating.add(id);
    try {
      const assessment = review.mode === "ai" ? await evaluator.evaluate(store.context(id), answer) : null;
      return store.saveAnswer(id, answer, requestId, assessment);
    } finally {
      evaluating.delete(id);
    }
  });
  app.post<{ Params: { id: string } }>("/api/reviews/:id/rating", async (request) =>
    store.rate(request.params.id, selfRatingSchema.parse(request.body).rating));
  app.delete<{ Params: { id: string } }>("/api/reviews/:id", async (request, reply) => {
    if (evaluating.has(request.params.id)) throw new AppError(409, "正在评价，暂时不能放弃题目");
    store.discard(request.params.id);
    return reply.code(204).send();
  });
  return app;
}

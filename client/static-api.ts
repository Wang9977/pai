import { z } from "zod";
import { answerSchema, ratingSchema, selfRatingSchema, startSchema, type Dashboard, type Review, type TopicSummary } from "../shared/contracts.js";
import { getTopic, pickReviewTopic, topics, topicSchema } from "../server/catalog.js";
import { reviewStreak, schedule } from "../server/scheduler.js";
import { AppError } from "../server/errors.js";

const storedReviewSchema = z.object({
  id: z.string().uuid(), topic: topicSchema, createdAt: z.iso.datetime(),
  answer: z.string().nullable(), requestId: z.string().uuid().nullable(),
  rating: ratingSchema.nullable(), nextReviewAt: z.iso.datetime().nullable(), completedAt: z.iso.datetime().nullable(),
});
const stateSchema = z.object({
  reviews: z.array(storedReviewSchema),
  learning: z.record(z.string(), z.object({
    stage: z.number().int().min(0).max(4), nextReviewAt: z.iso.datetime(),
    reviewCount: z.number().int().min(1), lastRating: ratingSchema,
  })),
});
type State = z.infer<typeof stateSchema>;
type StoredReview = z.infer<typeof storedReviewSchema>;
let database: Promise<IDBDatabase> | undefined;

function openDatabase() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("浏览器不支持本地数据库，无法保存复习记录"));
    const request = indexedDB.open(`pai-review:${import.meta.env.BASE_URL}`, 1);
    let failed = false;
    request.onupgradeneeded = () => {
      request.result.createObjectStore("state").put({ reviews: [], learning: {} }, "current");
    };
    request.onsuccess = () => {
      if (failed) { request.result.close(); return; }
      request.result.onversionchange = () => { request.result.close(); database = undefined; };
      resolve(request.result);
    };
    request.onerror = () => { failed = true; database = undefined; reject(request.error ?? new Error("无法打开浏览器本地数据库")); };
    request.onblocked = () => { failed = true; database = undefined; reject(new Error("本地数据库被其他标签页占用，请关闭旧标签页后重试")); };
  });
  return database.catch((error: unknown) => { database = undefined; throw error; });
}

async function access<T>(write: boolean, operation: (state: State) => T): Promise<T> {
  const db = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction("state", write ? "readwrite" : "readonly");
    const store = tx.objectStore("state");
    const request = store.get("current");
    let result: T;
    let failure: unknown;
    request.onsuccess = () => {
      try {
        const raw: unknown = request.result;
        const parsed = stateSchema.safeParse(raw);
        if (!parsed.success) throw new Error("本地复习数据格式无效，未自动重置；请保留浏览器数据并检查错误");
        result = operation(parsed.data);
        if (write) store.put(parsed.data, "current");
      } catch (error) { failure = error; tx.abort(); }
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure ?? tx.error ?? new Error("浏览器未能保存复习记录，请重试"));
    tx.onerror = () => { failure ??= tx.error; };
  });
}

function present(row: StoredReview): Review {
  const status = row.answer === null ? "awaiting_answer" : row.rating === null ? "awaiting_rating" : "completed";
  return {
    id: row.id, topicId: row.topic.id, title: row.topic.title, domain: row.topic.domain,
    question: row.topic.question, mode: "self", status, createdAt: row.createdAt, answer: row.answer,
    rating: row.rating, nextReviewAt: row.nextReviewAt,
    feedback: status === "awaiting_answer" ? null : {
      assessment: null, referenceAnswer: row.topic.referenceAnswer, criteria: row.topic.criteria, sources: row.topic.sources,
    },
  };
}

function summaries(state: State): TopicSummary[] {
  return topics.map((topic) => {
    const item = state.learning[topic.id];
    return {
      id: topic.id, domain: topic.domain, title: topic.title, description: topic.description,
      tags: topic.tags, level: topic.level, nextReviewAt: item?.nextReviewAt ?? null,
      reviewCount: item?.reviewCount ?? 0, lastRating: item?.lastRating ?? null,
    };
  });
}

function dashboard(state: State): Dashboard {
  const items = summaries(state);
  const completed = state.reviews.filter((row) => row.completedAt !== null);
  const active = state.reviews.find((row) => row.completedAt === null);
  const now = new Date();
  return {
    mode: "self", model: null, topics: items, activeReview: active ? present(active) : null,
    reviews: [...completed].reverse().sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? "")).slice(0, 30).map(present),
    stats: {
      totalTopics: topics.length, reviewedTopics: Object.keys(state.learning).length,
      dueTopics: items.filter((item) => item.nextReviewAt !== null && item.nextReviewAt <= now.toISOString()).length,
      completedReviews: completed.length, correctReviews: completed.filter((row) => row.rating === 2).length,
      streak: reviewStreak(completed.flatMap((row) => row.completedAt ? [row.completedAt] : []), now),
    },
  };
}

function route(state: State, path: string, method: string, body: unknown) {
  if (path === "/dashboard" && method === "GET") return dashboard(state);
  if (path === "/reviews" && method === "POST") {
    const input = startSchema.parse(body);
    const active = state.reviews.find((row) => row.completedAt === null);
    if (active) {
      if ((!input.topicId || active.topic.id === input.topicId) && (!input.domain || active.topic.domain === input.domain)) return present(active);
      throw new AppError(409, "请先完成或放弃当前题目，再切换知识点");
    }
    if (input.topicId && !getTopic(input.topicId)) throw new AppError(404, "知识点不存在");
    const candidates = summaries(state).filter((item) =>
      (!input.topicId || item.id === input.topicId) && (!input.domain || item.domain === input.domain));
    const selected = pickReviewTopic(candidates, new Date().toISOString());
    if (!selected) throw new AppError(400, "所选方向与知识点不匹配");
    const topic = getTopic(selected.id);
    if (!topic) throw new Error("Topic catalog is inconsistent");
    const row: StoredReview = {
      id: crypto.randomUUID(), topic: topicSchema.parse(topic), createdAt: new Date().toISOString(),
      answer: null, requestId: null, rating: null, nextReviewAt: null, completedAt: null,
    };
    state.reviews.push(row);
    return present(row);
  }
  const match = path.match(/^\/reviews\/([^/]+)(?:\/(answer|rating))?$/);
  if (!match) throw new AppError(404, "静态版本不支持此操作");
  const row = state.reviews.find((item) => item.id === match[1]);
  if (!row) throw new AppError(404, "找不到这次复习");
  if (!match[2] && method === "GET") return present(row);
  if (!match[2] && method === "DELETE") {
    if (row.answer !== null) throw new AppError(409, "已提交的题目不可放弃，请完成自评");
    state.reviews = state.reviews.filter((item) => item.id !== row.id);
    return null;
  }
  if (match[2] === "answer" && method === "POST") {
    const input = answerSchema.parse(body);
    if (row.answer !== null) {
      if (row.answer === input.answer && row.requestId === input.requestId) return present(row);
      throw new AppError(409, "本题已提交，请勿用不同内容重复提交");
    }
    if (state.reviews.some((item) => item.id !== row.id && item.requestId === input.requestId)) throw new AppError(409, "提交标识已被使用");
    row.answer = input.answer;
    row.requestId = input.requestId;
    return present(row);
  }
  if (match[2] === "rating" && method === "POST") {
    const { rating } = selfRatingSchema.parse(body);
    if (row.answer === null) throw new AppError(409, "请先提交答案，再对照参考答案自评");
    if (row.rating !== null) {
      if (row.rating === rating) return present(row);
      throw new AppError(409, "自评已保存，不能重复修改");
    }
    const old = state.learning[row.topic.id];
    const now = new Date();
    const next = schedule(old?.stage ?? null, rating, now);
    row.rating = rating;
    row.nextReviewAt = next.nextReviewAt;
    row.completedAt = now.toISOString();
    state.learning[row.topic.id] = {
      stage: next.stage, nextReviewAt: next.nextReviewAt, reviewCount: (old?.reviewCount ?? 0) + 1, lastRating: rating,
    };
    return present(row);
  }
  throw new AppError(405, "此操作不支持该请求方法");
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}

export async function staticApi(path: string, options?: { method: string; body?: unknown }): Promise<Response> {
  const method = options?.method ?? "GET";
  if (path === "/auth/session" && method === "GET") return json({ required: false, authenticated: true, username: null });
  if (path === "/health" && method === "GET") return json({ ok: true, mode: "self" });
  try {
    const value = await access(method !== "GET", (state) => route(state, path, method, options?.body));
    return method === "DELETE" ? new Response(null, { status: 204 }) : json(value);
  } catch (error) {
    if (error instanceof z.ZodError) return json({ error: error.issues[0]?.message ?? "请求参数无效" }, 400);
    if (error instanceof AppError) return json({ error: error.message }, error.statusCode);
    console.error("Browser review storage failed", error);
    return json({ error: error instanceof Error ? error.message : "浏览器本地存储失败，请勿清除现有数据" }, 500);
  }
}

import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  assessmentSchema, domainSchema, modeSchema, ratingSchema, SESSION_MAX_AGE_SECONDS,
  type Assessment, type Dashboard, type Domain, type Rating, type Review, type ReviewMode,
} from "../shared/contracts.js";
import { getTopic, topics, type Topic } from "./catalog.js";
import { AppError } from "./errors.js";
import { schedule } from "./scheduler.js";

const topicSchema = z.object({
  id: z.string(), domain: domainSchema, title: z.string(), description: z.string(),
  tags: z.array(z.string()), level: z.enum(["基础", "进阶"]), question: z.string(),
  referenceAnswer: z.string(), criteria: z.array(z.string()),
  sources: z.array(z.object({ id: z.string(), title: z.string(), url: z.url() })),
});
const recordSchema = z.object({
  id: z.string(), topic_id: z.string(), topic_json: z.string(), mode: modeSchema,
  status: z.enum(["awaiting_answer", "awaiting_rating", "completed"]),
  created_at: z.string(), answer: z.string().nullable(), request_id: z.string().nullable(),
  assessment: z.string().nullable(), rating: ratingSchema.nullable(),
  next_review_at: z.string().nullable(), completed_at: z.string().nullable(),
});
const learningSchema = z.object({
  topic_id: z.string(), stage: z.number().int(),
  next_review_at: z.string(), review_count: z.number().int(), last_rating: ratingSchema,
});
type StoredReview = z.infer<typeof recordSchema>;

function dayKey(date: Date) {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

export class ReviewStore {
  private readonly db: DatabaseSync;

  constructor(path: string, private readonly now: () => Date = () => new Date()) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS reviews (
        id TEXT PRIMARY KEY, topic_id TEXT NOT NULL, topic_json TEXT NOT NULL,
        mode TEXT NOT NULL CHECK(mode IN ('self','ai')),
        status TEXT NOT NULL CHECK(status IN ('awaiting_answer','awaiting_rating','completed')),
        created_at TEXT NOT NULL, answer TEXT, request_id TEXT UNIQUE, assessment TEXT,
        rating INTEGER CHECK(rating IN (0,1,2)), next_review_at TEXT, completed_at TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_active_review
        ON reviews ((1)) WHERE status != 'completed';
      CREATE TABLE IF NOT EXISTS learning (
        topic_id TEXT PRIMARY KEY, stage INTEGER NOT NULL, next_review_at TEXT NOT NULL,
        review_count INTEGER NOT NULL, last_rating INTEGER NOT NULL CHECK(last_rating IN (0,1,2))
      );
      CREATE TABLE IF NOT EXISTS auth_sessions (
        token_hash TEXT PRIMARY KEY, credential_hash TEXT NOT NULL, expires_at INTEGER NOT NULL
      );
    `);
    topics.forEach((topic) => topicSchema.parse(topic));
  }

  close() { this.db.close(); }

  createAuthSession(tokenHash: string, credentialHash: string) {
    const now = this.now().getTime();
    this.db.prepare("DELETE FROM auth_sessions WHERE expires_at <= ?").run(now);
    this.db.prepare("INSERT INTO auth_sessions (token_hash,credential_hash,expires_at) VALUES (?,?,?)")
      .run(tokenHash, credentialHash, now + SESSION_MAX_AGE_SECONDS * 1000);
  }

  hasAuthSession(tokenHash: string, credentialHash: string) {
    const row = this.db.prepare("SELECT credential_hash,expires_at FROM auth_sessions WHERE token_hash = ?").get(tokenHash);
    if (!row) return false;
    const session = z.object({ credential_hash: z.string(), expires_at: z.number().int() }).parse(row);
    if (session.credential_hash !== credentialHash || session.expires_at <= this.now().getTime()) {
      this.deleteAuthSession(tokenHash);
      return false;
    }
    return true;
  }

  deleteAuthSession(tokenHash: string) {
    this.db.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").run(tokenHash);
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private record(id: string): StoredReview {
    const row = this.db.prepare("SELECT * FROM reviews WHERE id = ?").get(id);
    if (!row) throw new AppError(404, "找不到这次复习");
    return recordSchema.parse(row);
  }

  private present(row: StoredReview): Review {
    const topic = topicSchema.parse(JSON.parse(row.topic_json));
    return {
      id: row.id, topicId: row.topic_id, title: topic.title, domain: topic.domain,
      question: topic.question, mode: row.mode, status: row.status, createdAt: row.created_at,
      answer: row.answer, rating: row.rating, nextReviewAt: row.next_review_at,
      feedback: row.status === "awaiting_answer" ? null : {
        assessment: row.assessment ? assessmentSchema.parse(JSON.parse(row.assessment)) : null,
        referenceAnswer: topic.referenceAnswer, criteria: topic.criteria, sources: topic.sources,
      },
    };
  }

  get(id: string) { return this.present(this.record(id)); }

  context(id: string): Topic {
    return topicSchema.parse(JSON.parse(this.record(id).topic_json));
  }

  dashboard(mode: ReviewMode, model: string | null): Dashboard {
    const learning = new Map(this.db.prepare("SELECT * FROM learning").all()
      .map((row) => { const item = learningSchema.parse(row); return [item.topic_id, item]; }));
    const summaries = topics.map((topic) => {
      const item = learning.get(topic.id);
      return {
        id: topic.id, domain: topic.domain, title: topic.title, description: topic.description,
        tags: topic.tags, level: topic.level, nextReviewAt: item?.next_review_at ?? null,
        reviewCount: item?.review_count ?? 0, lastRating: item?.last_rating ?? null,
      };
    });
    const active = this.db.prepare("SELECT * FROM reviews WHERE status != 'completed'").get();
    const history = this.db.prepare("SELECT * FROM reviews WHERE status = 'completed' ORDER BY completed_at DESC, rowid DESC LIMIT 30")
      .all().map((row) => this.present(recordSchema.parse(row)));
    const counts = z.object({ total: z.number(), correct: z.number() }).parse(
      this.db.prepare("SELECT count(*) AS total, coalesce(sum(rating = 2),0) AS correct FROM reviews WHERE status = 'completed'").get(),
    );
    const dates = new Set(this.db.prepare("SELECT completed_at FROM reviews WHERE completed_at IS NOT NULL").all()
      .map((row) => dayKey(new Date(z.string().parse(row.completed_at)))));
    const cursor = new Date(this.now());
    if (!dates.has(dayKey(cursor))) cursor.setDate(cursor.getDate() - 1);
    let streak = 0;
    while (dates.has(dayKey(cursor))) {
      streak++;
      cursor.setDate(cursor.getDate() - 1);
    }
    return {
      mode, model, topics: summaries, reviews: history,
      activeReview: active ? this.present(recordSchema.parse(active)) : null,
      stats: {
        totalTopics: topics.length, reviewedTopics: learning.size,
        dueTopics: summaries.filter((item) => item.nextReviewAt !== null && item.nextReviewAt <= this.now().toISOString()).length,
        completedReviews: counts.total, correctReviews: counts.correct, streak,
      },
    };
  }

  start(mode: ReviewMode, domain?: Domain, topicId?: string): Review {
    return this.transaction(() => {
      const active = this.db.prepare("SELECT * FROM reviews WHERE status != 'completed'").get();
      if (active) {
        const current = this.present(recordSchema.parse(active));
        if ((!topicId || current.topicId === topicId) && (!domain || current.domain === domain)) return current;
        throw new AppError(409, "请先完成或放弃当前题目，再切换知识点");
      }
      if (topicId && !getTopic(topicId)) throw new AppError(404, "知识点不存在");
      const candidates = this.dashboard(mode, null).topics.filter((item) =>
        (!topicId || item.id === topicId) && (!domain || item.domain === domain));
      if (!candidates.length) throw new AppError(400, "所选方向与知识点不匹配");
      const now = this.now().toISOString();
      candidates.sort((a, b) => {
        const priority = (item: typeof a) => item.nextReviewAt && item.nextReviewAt <= now ? 0 : item.reviewCount === 0 ? 1 : 2;
        return priority(a) - priority(b) || (a.nextReviewAt ?? "").localeCompare(b.nextReviewAt ?? "") || a.reviewCount - b.reviewCount;
      });
      const topic = getTopic(candidates[0].id);
      if (!topic) throw new Error("Catalog and topic index are inconsistent");
      const id = randomUUID();
      this.db.prepare("INSERT INTO reviews (id,topic_id,topic_json,mode,status,created_at) VALUES (?,?,?,?,?,?)")
        .run(id, topic.id, JSON.stringify(topic), mode, "awaiting_answer", now);
      return this.get(id);
    });
  }

  existingAnswer(id: string, answer: string, requestId: string): Review | null {
    const row = this.record(id);
    if (row.status !== "awaiting_answer") {
      if (row.request_id === requestId && row.answer === answer) return this.present(row);
      throw new AppError(409, "本题已提交，请勿用不同内容重复提交");
    }
    const reused = this.db.prepare("SELECT id FROM reviews WHERE request_id = ? AND id != ?").get(requestId, id);
    if (reused) throw new AppError(409, "提交标识已被使用，请重新打开当前题目");
    return null;
  }

  saveAnswer(id: string, answer: string, requestId: string, assessment: Assessment | null): Review {
    return this.transaction(() => {
      const existing = this.existingAnswer(id, answer, requestId);
      if (existing) return existing;
      const row = this.record(id);
      if ((row.mode === "ai") !== (assessment !== null)) throw new Error("Assessment mode mismatch");
      this.db.prepare("UPDATE reviews SET answer = ?, request_id = ?, assessment = ?, status = 'awaiting_rating' WHERE id = ?")
        .run(answer, requestId, assessment ? JSON.stringify(assessment) : null, id);
      if (assessment) this.complete(id, assessment.score >= 80 ? 2 : assessment.score >= 40 ? 1 : 0);
      return this.get(id);
    });
  }

  rate(id: string, rating: Rating): Review {
    return this.transaction(() => {
      const row = this.record(id);
      if (row.mode !== "self") throw new AppError(400, "AI 评价不使用自评接口");
      if (row.status === "completed") {
        if (row.rating === rating) return this.present(row);
        throw new AppError(409, "自评已保存，不能重复修改");
      }
      if (row.status !== "awaiting_rating") throw new AppError(409, "请先提交答案，再对照参考答案自评");
      this.complete(id, rating);
      return this.get(id);
    });
  }

  private complete(id: string, rating: Rating) {
    const row = this.record(id);
    const old = this.db.prepare("SELECT * FROM learning WHERE topic_id = ?").get(row.topic_id);
    const learning = old ? learningSchema.parse(old) : null;
    const now = this.now();
    const next = schedule(learning?.stage ?? null, rating, now);
    this.db.prepare(`INSERT INTO learning (topic_id,stage,next_review_at,review_count,last_rating)
      VALUES (?,?,?,?,?) ON CONFLICT(topic_id) DO UPDATE SET stage=excluded.stage,
      next_review_at=excluded.next_review_at, review_count=excluded.review_count,last_rating=excluded.last_rating`)
      .run(row.topic_id, next.stage, next.nextReviewAt, (learning?.review_count ?? 0) + 1, rating);
    this.db.prepare("UPDATE reviews SET status='completed',rating=?,next_review_at=?,completed_at=? WHERE id=?")
      .run(rating, next.nextReviewAt, now.toISOString(), id);
  }

  discard(id: string) {
    const row = this.record(id);
    if (row.status !== "awaiting_answer") throw new AppError(409, "已提交的题目不可放弃，请完成自评");
    this.db.prepare("DELETE FROM reviews WHERE id = ?").run(id);
  }
}

import { z } from "zod";

export const domainSchema = z.enum(["frontend", "backend", "agent"]);
export type Domain = z.infer<typeof domainSchema>;
export const domainLabels: Record<Domain, string> = {
  frontend: "前端开发",
  backend: "后端开发",
  agent: "Agent 开发",
};
export const modeSchema = z.enum(["self", "ai"]);
export type ReviewMode = z.infer<typeof modeSchema>;
export const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
export interface AuthStatus {
  required: boolean;
  authenticated: boolean;
  username: string | null;
}
export const ratingSchema = z.union([z.literal(0), z.literal(1), z.literal(2)]);
export type Rating = z.infer<typeof ratingSchema>;
export const ratingLabels: Record<Rating, string> = {
  0: "还没掌握",
  1: "部分掌握",
  2: "独立答对",
};

export const assessmentSchema = z.object({
  score: z.number().int().min(0).max(100),
  correctPoints: z.array(z.string().min(1)).max(10),
  missingPoints: z.array(z.string().min(1)).max(10),
  misconceptions: z.array(z.string().min(1)).max(10),
  explanation: z.string().min(1).max(6000),
  sourceIds: z.array(z.string()).min(1).max(10),
});
export type Assessment = z.infer<typeof assessmentSchema>;

export interface Source {
  id: string;
  title: string;
  url: string;
}
export interface TopicSummary {
  id: string;
  domain: Domain;
  title: string;
  description: string;
  tags: string[];
  level: "基础" | "进阶";
  nextReviewAt: string | null;
  reviewCount: number;
  lastRating: Rating | null;
}
export interface Review {
  id: string;
  topicId: string;
  title: string;
  domain: Domain;
  question: string;
  mode: ReviewMode;
  status: "awaiting_answer" | "awaiting_rating" | "completed";
  createdAt: string;
  answer: string | null;
  feedback: {
    assessment: Assessment | null;
    referenceAnswer: string;
    criteria: string[];
    sources: Source[];
  } | null;
  rating: Rating | null;
  nextReviewAt: string | null;
}
export interface Dashboard {
  mode: ReviewMode;
  model: string | null;
  topics: TopicSummary[];
  reviews: Review[];
  activeReview: Review | null;
  stats: {
    totalTopics: number;
    reviewedTopics: number;
    dueTopics: number;
    completedReviews: number;
    correctReviews: number;
    streak: number;
  };
}

export const startSchema = z.object({
  domain: domainSchema.optional(),
  topicId: z.string().min(1).optional(),
}).strict();
export const answerSchema = z.object({
  answer: z.string().trim().min(1, "请先写下你的答案").max(12000, "答案不能超过 12000 字"),
  requestId: z.string().uuid(),
}).strict();
export const selfRatingSchema = z.object({
  rating: ratingSchema,
}).strict();

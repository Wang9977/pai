import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { SESSION_MAX_AGE_SECONDS, type AuthStatus } from "../shared/contracts.js";
import { AppError } from "./errors.js";
import type { ReviewStore } from "./store.js";

export interface AuthConfig {
  username: string;
  passwordHash: string;
}
const loginSchema = z.object({
  username: z.string().trim().min(1).max(80),
  password: z.string().min(1).max(128).refine((value) => Buffer.byteLength(value) <= 72, "密码不能超过 72 字节"),
}).strict();
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export function authConfig(env: NodeJS.ProcessEnv): AuthConfig | undefined {
  const passwordHash = env.PAI_LOGIN_PASSWORD_HASH?.trim();
  const username = env.PAI_LOGIN_USER?.trim();
  if (!passwordHash && !username) return undefined;
  if (!passwordHash || !/^\$2[aby]\$(0[4-9]|[12]\d|3[01])\$[./A-Za-z0-9]{53}$/.test(passwordHash)) {
    throw new Error("PAI_LOGIN_PASSWORD_HASH 必须是有效的 bcrypt 哈希，不能使用明文密码");
  }
  if (username && username.length > 80) throw new Error("PAI_LOGIN_USER 不能超过 80 个字符");
  return { username: username || "pai", passwordHash };
}

export function registerAuth(app: FastifyInstance, store: ReviewStore, config?: AuthConfig, origin?: string) {
  const secure = origin?.startsWith("https://") ?? false;
  const cookieName = secure ? "__Host-pai_session" : "pai_session";
  const cookieOptions = { path: "/", httpOnly: true, sameSite: "lax" as const, secure };
  const credentialHash = config ? hash(`${config.username}\0${config.passwordHash}`) : "";
  const attempts = new Map<string, { count: number; resetAt: number }>();

  function tokenHash(request: FastifyRequest) {
    const token = request.cookies[cookieName];
    if (!token) return null;
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      request.log.warn("Invalid session cookie");
      return null;
    }
    return hash(token);
  }

  function status(request: FastifyRequest): AuthStatus {
    if (!config) return { required: false, authenticated: true, username: null };
    const token = tokenHash(request);
    const authenticated = token !== null && store.hasAuthSession(token, credentialHash);
    if (token !== null && !authenticated) request.log.warn("Session expired or revoked");
    return { required: true, authenticated, username: authenticated ? config.username : null };
  }

  function clearCookie(reply: FastifyReply) { reply.clearCookie(cookieName, cookieOptions); }

  app.addHook("preHandler", async (request, reply) => {
    const path = request.routeOptions.url ?? request.url.split("?")[0];
    if (!config || !path.startsWith("/api/") || ["/api/health", "/api/auth/session", "/api/auth/login", "/api/auth/logout"].includes(path)) return;
    if (!status(request).authenticated) {
      clearCookie(reply);
      throw new AppError(401, "登录已过期或尚未登录，请重新登录");
    }
  });

  app.get("/api/auth/session", async (request, reply) => {
    const result = status(request);
    if (result.required && !result.authenticated && request.cookies[cookieName]) clearCookie(reply);
    return result;
  });
  app.post("/api/auth/login", async (request, reply): Promise<AuthStatus> => {
    if (!config) throw new AppError(400, "本地模式未启用登录保护");
    const now = Date.now();
    const old = attempts.get(request.ip);
    const attempt = old && old.resetAt > now ? old : { count: 0, resetAt: now + 60_000 };
    attempt.count++;
    attempts.set(request.ip, attempt);
    if (attempt.count > 20) {
      reply.header("Retry-After", Math.ceil((attempt.resetAt - now) / 1000));
      throw new AppError(429, "登录尝试过于频繁，请一分钟后重试");
    }
    const input = loginSchema.parse(request.body);
    const passwordMatches = await bcrypt.compare(input.password, config.passwordHash);
    if (!passwordMatches || input.username !== config.username) throw new AppError(401, "用户名或密码错误");
    const token = randomBytes(32).toString("base64url");
    store.createAuthSession(hash(token), credentialHash);
    reply.setCookie(cookieName, token, { ...cookieOptions, maxAge: SESSION_MAX_AGE_SECONDS });
    return { required: true, authenticated: true, username: config.username };
  });
  app.post("/api/auth/logout", async (request, reply) => {
    const token = tokenHash(request);
    if (token) store.deleteAuthSession(token);
    clearCookie(reply);
    return reply.code(204).send();
  });
}

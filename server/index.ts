import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import { createApp } from "./app.js";
import { createEvaluator } from "./evaluator.js";
import { ReviewStore } from "./store.js";
import { serverConfig } from "./config.js";
import { authConfig } from "./auth.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const dataDir = resolve(process.env.PAI_DATA_DIR ?? resolve(root, "data"));
const { port, host, origin } = serverConfig(process.env);
const auth = authConfig(process.env);
const evaluator = await createEvaluator(process.env);
mkdirSync(dataDir, { recursive: true });
const store = new ReviewStore(resolve(dataDir, "pai.sqlite"));
const app = createApp(store, evaluator, { logger: true, origin, auth });
const production = process.argv.includes("--production");

if (production) {
  await app.register(fastifyStatic, { root: resolve(root, "dist"), index: "index.html" });
} else {
  const { createServer } = await import("vite");
  const vite = await createServer({
    root, server: { middlewareMode: true, hmr: false }, appType: "spa",
  });
  app.addHook("onClose", async () => vite.close());
  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith("/api/")) return reply.code(404).send({ error: "接口不存在" });
    reply.hijack();
    vite.middlewares(request.raw, reply.raw, (error?: unknown) => {
      if (error) {
        app.log.error(error, "Vite middleware failed");
        reply.raw.statusCode = 500;
        reply.raw.end("Frontend middleware failed");
      } else {
        reply.raw.statusCode = 404;
        reply.raw.end("Not found");
      }
    });
  });
}
app.addHook("onClose", async () => store.close());
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    app.close().catch((error: unknown) => {
      app.log.error(error, "Graceful shutdown failed");
      process.exitCode = 1;
    });
  });
}
await app.listen({ port, host });
app.log.info(`PAI ready: ${origin ?? `http://127.0.0.1:${port}`} (${evaluator.mode === "ai" ? evaluator.model : "自评模式"})`);

import express, { NextFunction, Request, Response } from "express";
import { config } from "../config";
import { logger } from "../lib/logger";
import { eventsRouter } from "./routes/events";
import { subscriptionsRouter } from "./routes/subscriptions";
import { requireApiKey } from "./middleware/auth";
import { closePool, pool } from "../db/client";
import { closeQueue, connection } from "../queue/bullmq";

export function buildApp(): express.Express {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  // Liveness: cheap, always 200 unless the process is wedged.
  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  // Readiness: gated on dependencies. K8s pulls from rotation on failure.
  app.get("/ready", async (_req, res) => {
    const checks: { postgres: boolean; redis: boolean } = { postgres: false, redis: false };
    try {
      await pool.query("SELECT 1");
      checks.postgres = true;
    } catch (err) {
      logger.warn({ err }, "readiness: postgres check failed");
    }
    try {
      const pong = await connection.ping();
      checks.redis = pong === "PONG";
    } catch (err) {
      logger.warn({ err }, "readiness: redis check failed");
    }
    const ok = checks.postgres && checks.redis;
    res.status(ok ? 200 : 503).json({ ok, checks });
  });

  // Everything under /events and /subscriptions requires an API key.
  app.use("/events", requireApiKey, eventsRouter);
  app.use("/subscriptions", requireApiKey, subscriptionsRouter);

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    logger.error({ err }, "request failed");
    res.status(500).json({ error: "internal_error", message: err.message });
  });

  return app;
}

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, "shutting down api");
  await closeQueue().catch(() => undefined);
  await closePool().catch(() => undefined);
  process.exit(0);
}

if (require.main === module) {
  const app = buildApp();
  const server = app.listen(config.port, () => {
    logger.info({ port: config.port }, "api listening");
  });
  process.on("SIGTERM", () => {
    server.close();
    void shutdown("SIGTERM");
  });
  process.on("SIGINT", () => {
    server.close();
    void shutdown("SIGINT");
  });
}

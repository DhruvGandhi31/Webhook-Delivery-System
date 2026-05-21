import { startDeliveryWorker } from "./delivery.worker";
import { startCleanupWorker } from "./cleanup.worker";
import { logger } from "../lib/logger";
import { closeQueue } from "../queue/bullmq";
import { closePool } from "../db/client";

async function main(): Promise<void> {
  const delivery = startDeliveryWorker();
  const cleanup = startCleanupWorker();

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, "shutting down workers");
    cleanup.stop();
    await delivery.close().catch(() => undefined);
    await closeQueue().catch(() => undefined);
    await closePool().catch(() => undefined);
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

void main();

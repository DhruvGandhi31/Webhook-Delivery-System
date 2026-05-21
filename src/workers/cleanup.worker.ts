import { pool } from "../db/client";
import { deleteExpired } from "../lib/idempotency";
import { logger } from "../lib/logger";

const RUN_EVERY_MS = 10 * 60 * 1000;

export function startCleanupWorker(): { stop: () => void } {
  let timer: NodeJS.Timeout | null = null;

  const tick = async (): Promise<void> => {
    try {
      const deleted = await deleteExpired(pool);
      if (deleted > 0) logger.info({ deleted }, "cleaned up expired idempotency keys");
    } catch (err) {
      logger.error({ err }, "idempotency cleanup failed");
    }
  };

  // Initial run is delayed so it doesn't race startup.
  timer = setInterval(() => void tick(), RUN_EVERY_MS);

  logger.info({ intervalMs: RUN_EVERY_MS }, "cleanup worker started");

  return {
    stop: () => {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

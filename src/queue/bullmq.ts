import { Queue, QueueEvents } from "bullmq";
import IORedis from "ioredis";
import { config } from "../config";
import { DeliveryJobData } from "../types";

export const DELIVERY_QUEUE_NAME = "webhook-delivery";

export const connection = new IORedis({
  host: config.redis.host,
  port: config.redis.port,
  maxRetriesPerRequest: null,
});

export const deliveryQueue = new Queue<DeliveryJobData>(DELIVERY_QUEUE_NAME, { connection });

export function makeQueueEvents(): QueueEvents {
  return new QueueEvents(DELIVERY_QUEUE_NAME, { connection: connection.duplicate() });
}

export async function enqueueDelivery(
  data: DeliveryJobData,
  opts: { delayMs?: number } = {},
): Promise<void> {
  await deliveryQueue.add("deliver", data, {
    delay: opts.delayMs ?? 0,
    removeOnComplete: { count: 1000 },
    removeOnFail: { count: 1000 },
  });
}

export async function closeQueue(): Promise<void> {
  await deliveryQueue.close();
  await connection.quit();
}

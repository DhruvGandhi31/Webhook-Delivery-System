import { Job, Worker } from "bullmq";
import { config } from "../config";
import { logger } from "../lib/logger";
import { connection, DELIVERY_QUEUE_NAME, enqueueDelivery } from "../queue/bullmq";
import { pool, withTransaction } from "../db/client";
import { getEventByIdUnscoped, updateEventStatus } from "../db/queries/events";
import { getSubscriptionByIdUnscoped } from "../db/queries/subscriptions";
import { recordAttempt } from "../db/queries/deliveryAttempts";
import { moveToDeadLetter } from "../db/queries/dlq";
import { signPayload } from "../lib/hmac";
import { isFinalAttempt, MAX_ATTEMPTS, nextDelayMs } from "../lib/backoff";
import { decryptSecret } from "../lib/crypto";
import { assertSafeDeliveryUrl, UnsafeUrlError } from "../lib/safeUrl";
import { AttemptStatus, DeliveryJobData } from "../types";

interface DeliveryOutcome {
  status: AttemptStatus;
  httpStatus: number | null;
  responseBody: string | null;
  errorMessage: string | null;
}

async function attemptDelivery(args: {
  url: string;
  secret: string;
  eventId: string;
  eventType: string;
  payload: Record<string, unknown>;
  attemptNumber: number;
}): Promise<DeliveryOutcome> {
  const rawBody = JSON.stringify(args.payload);
  const signature = signPayload(args.secret, rawBody);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.deliveryTimeoutMs);

  try {
    const res = await fetch(args.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-webhook-id": args.eventId,
        "x-webhook-event": args.eventType,
        "x-webhook-attempt": String(args.attemptNumber),
        "x-webhook-signature": signature,
      },
      body: rawBody,
      signal: controller.signal,
    });
    const text = await res.text().catch(() => "");
    const truncated = text.length > 2048 ? text.slice(0, 2048) : text;
    if (res.status >= 200 && res.status < 300) {
      return { status: "success", httpStatus: res.status, responseBody: truncated, errorMessage: null };
    }
    return {
      status: "failed",
      httpStatus: res.status,
      responseBody: truncated,
      errorMessage: `non-2xx response: ${res.status}`,
    };
  } catch (err) {
    const error = err as { name?: string; message?: string };
    if (error.name === "AbortError") {
      return {
        status: "timeout",
        httpStatus: null,
        responseBody: null,
        errorMessage: `timed out after ${config.deliveryTimeoutMs}ms`,
      };
    }
    return {
      status: "failed",
      httpStatus: null,
      responseBody: null,
      errorMessage: error.message ?? "network error",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function processDeliveryJob(job: Job<DeliveryJobData>): Promise<void> {
  const { event_id, subscription_id, attempt_number, tenant_id } = job.data;
  const log = logger.child({ tenant_id, event_id, subscription_id, attempt: attempt_number });

  const event = await getEventByIdUnscoped(event_id);
  if (!event) {
    log.warn("event vanished — dropping job");
    return;
  }
  const subscription = await getSubscriptionByIdUnscoped(subscription_id);
  if (!subscription || !subscription.active) {
    log.warn("subscription missing or inactive — dropping job");
    return;
  }
  // Defence-in-depth tenant check: a job that crossed tenant boundary is a bug.
  if (event.tenant_id !== subscription.tenant_id || event.tenant_id !== tenant_id) {
    log.error(
      { evTenant: event.tenant_id, subTenant: subscription.tenant_id },
      "tenant mismatch — refusing to deliver",
    );
    return;
  }

  // Re-validate URL at delivery time (DNS-rebinding defence): a subscriber
  // registered with example.com today could be re-pointed to 169.254.169.254
  // tomorrow.
  try {
    await assertSafeDeliveryUrl(subscription.url);
  } catch (err) {
    if (err instanceof UnsafeUrlError) {
      log.error({ url: subscription.url, reason: err.message }, "refused unsafe delivery URL");
      await withTransaction(async (client) => {
        await recordAttempt(client, {
          tenantId: tenant_id,
          eventId: event_id,
          subscriptionId: subscription_id,
          attemptNumber: attempt_number,
          status: "failed",
          httpStatus: null,
          responseBody: `unsafe_url: ${err.message}`,
          nextRetryAt: null,
        });
        await moveToDeadLetter(client, {
          tenantId: tenant_id,
          eventId: event_id,
          subscriptionId: subscription_id,
          failureReason: `unsafe_url: ${err.message}`,
          finalAttemptAt: new Date(),
        });
        await updateEventStatus(client, event_id, "dead_lettered");
      });
      return;
    }
    throw err;
  }

  let secret: string;
  try {
    secret = decryptSecret(subscription.secret_encrypted);
  } catch (err) {
    log.error({ err }, "failed to decrypt subscription secret — dropping job");
    return;
  }

  if (attempt_number === 1) {
    await updateEventStatus(pool, event_id, "delivering");
  }

  const outcome = await attemptDelivery({
    url: subscription.url,
    secret,
    eventId: event.id,
    eventType: event.type,
    payload: event.payload,
    attemptNumber: attempt_number,
  });

  const delayMs = outcome.status === "success" ? null : nextDelayMs(attempt_number);
  const nextRetryAt = delayMs === null ? null : new Date(Date.now() + delayMs);

  await withTransaction(async (client) => {
    await recordAttempt(client, {
      tenantId: tenant_id,
      eventId: event_id,
      subscriptionId: subscription_id,
      attemptNumber: attempt_number,
      status: outcome.status,
      httpStatus: outcome.httpStatus,
      responseBody: outcome.responseBody ?? outcome.errorMessage,
      nextRetryAt,
    });

    if (outcome.status === "success") {
      await updateEventStatus(client, event_id, "delivered");
      return;
    }

    if (isFinalAttempt(attempt_number)) {
      await moveToDeadLetter(client, {
        tenantId: tenant_id,
        eventId: event_id,
        subscriptionId: subscription_id,
        failureReason: outcome.errorMessage ?? "unknown failure",
        finalAttemptAt: new Date(),
      });
      await updateEventStatus(client, event_id, "dead_lettered");
    }
  });

  if (outcome.status === "success") {
    log.info({ http: outcome.httpStatus }, "delivered");
    return;
  }

  if (isFinalAttempt(attempt_number)) {
    log.error(
      { http: outcome.httpStatus, error: outcome.errorMessage, attempts: MAX_ATTEMPTS },
      "max attempts exhausted — dead-lettered",
    );
    return;
  }

  if (delayMs !== null) {
    log.warn(
      { http: outcome.httpStatus, error: outcome.errorMessage, nextDelayMs: delayMs },
      "delivery failed — scheduling retry",
    );
    await enqueueDelivery(
      {
        event_id,
        subscription_id,
        attempt_number: attempt_number + 1,
        tenant_id,
      },
      { delayMs },
    );
  }
}

export function startDeliveryWorker(): Worker<DeliveryJobData> {
  const worker = new Worker<DeliveryJobData>(
    DELIVERY_QUEUE_NAME,
    async (job) => processDeliveryJob(job),
    { connection, concurrency: config.workerConcurrency },
  );
  worker.on("failed", (job, err) => {
    logger.error({ jobId: job?.id, err }, "delivery job threw");
  });
  worker.on("ready", () => logger.info("delivery worker ready"));
  return worker;
}

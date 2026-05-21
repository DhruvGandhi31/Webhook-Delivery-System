import { v4 as uuid } from "uuid";
import { withTransaction } from "../db/client";
import { insertEvent, updateEventStatus } from "../db/queries/events";
import { findActiveSubscriptionsForType } from "../db/queries/subscriptions";
import { lookupIdempotencyKey, storeIdempotencyKey } from "../lib/idempotency";
import { enqueueDelivery } from "../queue/bullmq";
import { logger } from "../lib/logger";

export interface IngestResult {
  eventId: string;
  status: "queued" | "deduplicated";
  createdAt: Date;
  fanoutCount: number;
}

export async function ingestEvent(args: {
  tenantId: string;
  type: string;
  payload: Record<string, unknown>;
  idempotencyKey: string | null;
}): Promise<IngestResult> {
  const { eventId, createdAt, status, fanoutCount, subscriptionIds } = await withTransaction(
    async (client) => {
      if (args.idempotencyKey) {
        const existing = await lookupIdempotencyKey(client, args.tenantId, args.idempotencyKey);
        if (existing.hit) {
          const res = await client.query<{ id: string; created_at: Date }>(
            `SELECT id, created_at FROM events WHERE id = $1 AND tenant_id = $2`,
            [existing.event_id, args.tenantId],
          );
          const row = res.rows[0];
          if (row) {
            return {
              eventId: row.id,
              createdAt: row.created_at,
              status: "deduplicated" as const,
              fanoutCount: 0,
              subscriptionIds: [] as string[],
            };
          }
        }
      }

      const id = uuid();
      const event = await insertEvent(client, {
        id,
        tenantId: args.tenantId,
        type: args.type,
        payload: args.payload,
        idempotencyKey: args.idempotencyKey,
      });

      if (args.idempotencyKey) {
        await storeIdempotencyKey(client, args.tenantId, args.idempotencyKey, id);
      }

      const subs = await findActiveSubscriptionsForType(client, args.tenantId, args.type);

      if (subs.length === 0) {
        // No subscribers — mark delivered immediately to avoid stranded "queued" rows.
        await updateEventStatus(client, id, "delivered");
      }

      return {
        eventId: event.id,
        createdAt: event.created_at,
        status: "queued" as const,
        fanoutCount: subs.length,
        subscriptionIds: subs.map((s) => s.id),
      };
    },
  );

  if (status === "queued" && subscriptionIds.length > 0) {
    await Promise.all(
      subscriptionIds.map((subscription_id) =>
        enqueueDelivery({
          event_id: eventId,
          subscription_id,
          attempt_number: 1,
          tenant_id: args.tenantId,
        }),
      ),
    );
    logger.info(
      { tenantId: args.tenantId, eventId, fanout: subscriptionIds.length },
      "event enqueued",
    );
  } else if (status === "deduplicated") {
    logger.info({ tenantId: args.tenantId, eventId }, "idempotent replay");
  } else {
    logger.info(
      { tenantId: args.tenantId, eventId },
      "event accepted with no subscribers",
    );
  }

  return { eventId, status, createdAt, fanoutCount };
}

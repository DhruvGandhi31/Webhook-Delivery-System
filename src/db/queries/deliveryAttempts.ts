import { v4 as uuid } from "uuid";
import { pool } from "../client";
import { Queryable } from "../queryable";
import { AttemptStatus, DeliveryAttempt } from "../../types";

export async function recordAttempt(
  client: Queryable,
  args: {
    tenantId: string;
    eventId: string;
    subscriptionId: string;
    attemptNumber: number;
    status: AttemptStatus;
    httpStatus: number | null;
    responseBody: string | null;
    nextRetryAt: Date | null;
  },
): Promise<DeliveryAttempt> {
  const res = await client.query<DeliveryAttempt>(
    `INSERT INTO delivery_attempts
       (id, tenant_id, event_id, subscription_id, attempt_number, status,
        http_status, response_body, next_retry_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING *`,
    [
      uuid(),
      args.tenantId,
      args.eventId,
      args.subscriptionId,
      args.attemptNumber,
      args.status,
      args.httpStatus,
      args.responseBody,
      args.nextRetryAt,
    ],
  );
  const row = res.rows[0];
  if (!row) throw new Error("recordAttempt returned no row");
  return row;
}

export async function listAttemptsForEvent(
  tenantId: string,
  eventId: string,
): Promise<DeliveryAttempt[]> {
  const res = await pool.query<DeliveryAttempt>(
    `SELECT * FROM delivery_attempts
     WHERE event_id = $1 AND tenant_id = $2
     ORDER BY attempted_at ASC`,
    [eventId, tenantId],
  );
  return res.rows;
}

/** Unscoped lookup for CLI ops. */
export async function listAttemptsForEventUnscoped(
  eventId: string,
): Promise<DeliveryAttempt[]> {
  const res = await pool.query<DeliveryAttempt>(
    `SELECT * FROM delivery_attempts WHERE event_id = $1 ORDER BY attempted_at ASC`,
    [eventId],
  );
  return res.rows;
}

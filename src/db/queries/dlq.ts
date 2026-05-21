import { v4 as uuid } from "uuid";
import { pool } from "../client";
import { Queryable } from "../queryable";
import { DeadLetterEntry } from "../../types";

export async function moveToDeadLetter(
  client: Queryable,
  args: {
    tenantId: string;
    eventId: string;
    subscriptionId: string;
    failureReason: string;
    finalAttemptAt: Date;
  },
): Promise<DeadLetterEntry> {
  const res = await client.query<DeadLetterEntry>(
    `INSERT INTO dead_letter_queue
       (id, tenant_id, event_id, subscription_id, failure_reason, final_attempt_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [uuid(), args.tenantId, args.eventId, args.subscriptionId, args.failureReason, args.finalAttemptAt],
  );
  const row = res.rows[0];
  if (!row) throw new Error("moveToDeadLetter returned no row");
  return row;
}

export async function listDeadLetters(
  tenantId: string,
  limit: number,
): Promise<DeadLetterEntry[]> {
  const res = await pool.query<DeadLetterEntry>(
    `SELECT * FROM dead_letter_queue
     WHERE tenant_id = $1
     ORDER BY moved_at DESC LIMIT $2`,
    [tenantId, limit],
  );
  return res.rows;
}

export async function listDeadLettersAllTenants(limit: number): Promise<DeadLetterEntry[]> {
  const res = await pool.query<DeadLetterEntry>(
    `SELECT * FROM dead_letter_queue ORDER BY moved_at DESC LIMIT $1`,
    [limit],
  );
  return res.rows;
}

export async function findDeadLetterByEventId(eventId: string): Promise<DeadLetterEntry | null> {
  const res = await pool.query<DeadLetterEntry>(
    `SELECT * FROM dead_letter_queue WHERE event_id = $1 ORDER BY moved_at DESC LIMIT 1`,
    [eventId],
  );
  return res.rows[0] ?? null;
}

export async function deleteDeadLetterById(id: string): Promise<boolean> {
  const res = await pool.query(`DELETE FROM dead_letter_queue WHERE id = $1`, [id]);
  return (res.rowCount ?? 0) > 0;
}

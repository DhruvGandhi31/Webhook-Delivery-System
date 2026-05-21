import { pool } from "../client";
import { Queryable } from "../queryable";
import { Event, EventStatus } from "../../types";

export async function insertEvent(
  client: Queryable,
  args: {
    id: string;
    tenantId: string;
    type: string;
    payload: Record<string, unknown>;
    idempotencyKey: string | null;
  },
): Promise<Event> {
  const res = await client.query<Event>(
    `INSERT INTO events (id, tenant_id, type, payload, idempotency_key)
     VALUES ($1, $2, $3, $4::jsonb, $5)
     RETURNING *`,
    [args.id, args.tenantId, args.type, JSON.stringify(args.payload), args.idempotencyKey],
  );
  const row = res.rows[0];
  if (!row) throw new Error("insertEvent returned no row");
  return row;
}

export async function getEventById(tenantId: string, id: string): Promise<Event | null> {
  const res = await pool.query<Event>(
    `SELECT * FROM events WHERE id = $1 AND tenant_id = $2`,
    [id, tenantId],
  );
  return res.rows[0] ?? null;
}

/** Tenant-less lookup — for the delivery worker and CLI ops only. */
export async function getEventByIdUnscoped(id: string): Promise<Event | null> {
  const res = await pool.query<Event>(`SELECT * FROM events WHERE id = $1`, [id]);
  return res.rows[0] ?? null;
}

export async function listEvents(args: {
  tenantId: string;
  status?: EventStatus;
  limit: number;
}): Promise<Event[]> {
  if (args.status) {
    const res = await pool.query<Event>(
      `SELECT * FROM events
       WHERE tenant_id = $1 AND status = $2
       ORDER BY created_at DESC LIMIT $3`,
      [args.tenantId, args.status, args.limit],
    );
    return res.rows;
  }
  const res = await pool.query<Event>(
    `SELECT * FROM events
     WHERE tenant_id = $1
     ORDER BY created_at DESC LIMIT $2`,
    [args.tenantId, args.limit],
  );
  return res.rows;
}

/** Cross-tenant list — CLI ops only. */
export async function listEventsAllTenants(args: {
  status?: EventStatus;
  limit: number;
}): Promise<Event[]> {
  if (args.status) {
    const res = await pool.query<Event>(
      `SELECT * FROM events WHERE status = $1 ORDER BY created_at DESC LIMIT $2`,
      [args.status, args.limit],
    );
    return res.rows;
  }
  const res = await pool.query<Event>(
    `SELECT * FROM events ORDER BY created_at DESC LIMIT $1`,
    [args.limit],
  );
  return res.rows;
}

export async function updateEventStatus(
  client: Queryable,
  id: string,
  status: EventStatus,
): Promise<void> {
  await client.query(`UPDATE events SET status = $1 WHERE id = $2`, [status, id]);
}

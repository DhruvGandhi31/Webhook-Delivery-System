import { pool } from "../client";
import { Queryable } from "../queryable";
import { Subscription } from "../../types";

export async function insertSubscription(args: {
  id: string;
  tenantId: string;
  url: string;
  secretEncrypted: Buffer;
  eventTypes: string[];
}): Promise<Subscription> {
  const res = await pool.query<Subscription>(
    `INSERT INTO subscriptions (id, tenant_id, url, secret_encrypted, event_types)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [args.id, args.tenantId, args.url, args.secretEncrypted, args.eventTypes],
  );
  const row = res.rows[0];
  if (!row) throw new Error("insertSubscription returned no row");
  return row;
}

/** Tenant-scoped lookup for API + CLI tenant context. */
export async function getSubscriptionById(
  tenantId: string,
  id: string,
): Promise<Subscription | null> {
  const res = await pool.query<Subscription>(
    `SELECT * FROM subscriptions WHERE id = $1 AND tenant_id = $2`,
    [id, tenantId],
  );
  return res.rows[0] ?? null;
}

/** Tenant-less lookup — used by the delivery worker and CLI ops. */
export async function getSubscriptionByIdUnscoped(id: string): Promise<Subscription | null> {
  const res = await pool.query<Subscription>(
    `SELECT * FROM subscriptions WHERE id = $1`,
    [id],
  );
  return res.rows[0] ?? null;
}

export async function listSubscriptions(tenantId: string): Promise<Subscription[]> {
  const res = await pool.query<Subscription>(
    `SELECT * FROM subscriptions WHERE tenant_id = $1 ORDER BY created_at DESC`,
    [tenantId],
  );
  return res.rows;
}

export async function findActiveSubscriptionsForType(
  client: Queryable,
  tenantId: string,
  eventType: string,
): Promise<Subscription[]> {
  const res = await client.query<Subscription>(
    `SELECT * FROM subscriptions
     WHERE tenant_id = $1 AND active = TRUE AND $2 = ANY(event_types)`,
    [tenantId, eventType],
  );
  return res.rows;
}

export async function deleteSubscription(tenantId: string, id: string): Promise<boolean> {
  const res = await pool.query(
    `DELETE FROM subscriptions WHERE id = $1 AND tenant_id = $2`,
    [id, tenantId],
  );
  return (res.rowCount ?? 0) > 0;
}

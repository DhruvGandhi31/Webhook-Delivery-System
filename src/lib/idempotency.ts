import { Queryable } from "../db/queryable";
import { config } from "../config";

export interface IdempotencyHit {
  hit: true;
  event_id: string;
}
export interface IdempotencyMiss {
  hit: false;
}
export type IdempotencyResult = IdempotencyHit | IdempotencyMiss;

// Returns hit=true with the existing event_id if (tenant, key) was already used
// within TTL; otherwise reserves nothing — the caller inserts the key after
// creating the event.
export async function lookupIdempotencyKey(
  client: Queryable,
  tenantId: string,
  key: string,
): Promise<IdempotencyResult> {
  const res = await client.query<{ event_id: string }>(
    `SELECT event_id FROM idempotency_keys
     WHERE tenant_id = $1 AND key = $2 AND expires_at > NOW()`,
    [tenantId, key],
  );
  const row = res.rows[0];
  if (row) return { hit: true, event_id: row.event_id };
  return { hit: false };
}

export async function storeIdempotencyKey(
  client: Queryable,
  tenantId: string,
  key: string,
  eventId: string,
): Promise<void> {
  const ttlHours = config.idempotencyTtlHours;
  await client.query(
    `INSERT INTO idempotency_keys (tenant_id, key, event_id, expires_at)
     VALUES ($1, $2, $3, NOW() + ($4 || ' hours')::INTERVAL)
     ON CONFLICT (tenant_id, key) DO NOTHING`,
    [tenantId, key, eventId, String(ttlHours)],
  );
}

export async function deleteExpired(client: Queryable): Promise<number> {
  const res = await client.query(`DELETE FROM idempotency_keys WHERE expires_at <= NOW()`);
  return res.rowCount ?? 0;
}

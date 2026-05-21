import { createHash, randomBytes } from "node:crypto";
import { pool } from "../client";

export interface ApiKey {
  id: string;
  tenant_id: string;
  key_hash: string;
  prefix: string;
  name: string;
  created_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
}

export interface IssuedApiKey {
  id: string;
  tenant_id: string;
  prefix: string;
  /** The raw key — shown to the user exactly once at creation. */
  rawKey: string;
}

const KEY_PREFIX = "whs_";

export function hashApiKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex");
}

export function generateApiKey(): string {
  return `${KEY_PREFIX}${randomBytes(24).toString("hex")}`; // 48 hex chars after prefix
}

export async function issueApiKey(args: {
  id: string;
  tenantId: string;
  name: string;
}): Promise<IssuedApiKey> {
  const rawKey = generateApiKey();
  const hash = hashApiKey(rawKey);
  const prefix = rawKey.slice(0, 12); // e.g. "whs_a1b2c3d4"
  await pool.query(
    `INSERT INTO api_keys (id, tenant_id, key_hash, prefix, name)
     VALUES ($1, $2, $3, $4, $5)`,
    [args.id, args.tenantId, hash, prefix, args.name],
  );
  return { id: args.id, tenant_id: args.tenantId, prefix, rawKey };
}

export async function findActiveApiKeyByHash(hash: string): Promise<ApiKey | null> {
  const res = await pool.query<ApiKey>(
    `SELECT * FROM api_keys WHERE key_hash = $1 AND revoked_at IS NULL`,
    [hash],
  );
  return res.rows[0] ?? null;
}

export async function touchApiKey(id: string): Promise<void> {
  await pool.query(`UPDATE api_keys SET last_used_at = NOW() WHERE id = $1`, [id]);
}

export async function revokeApiKey(id: string): Promise<boolean> {
  const res = await pool.query(
    `UPDATE api_keys SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL`,
    [id],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function listApiKeysForTenant(tenantId: string): Promise<ApiKey[]> {
  const res = await pool.query<ApiKey>(
    `SELECT * FROM api_keys WHERE tenant_id = $1 ORDER BY created_at DESC`,
    [tenantId],
  );
  return res.rows;
}

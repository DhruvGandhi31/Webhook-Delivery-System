import { pool } from "../client";

export interface Tenant {
  id: string;
  name: string;
  created_at: Date;
}

export async function insertTenant(args: { id: string; name: string }): Promise<Tenant> {
  const res = await pool.query<Tenant>(
    `INSERT INTO tenants (id, name) VALUES ($1, $2) RETURNING *`,
    [args.id, args.name],
  );
  const row = res.rows[0];
  if (!row) throw new Error("insertTenant returned no row");
  return row;
}

export async function listTenants(): Promise<Tenant[]> {
  const res = await pool.query<Tenant>(`SELECT * FROM tenants ORDER BY created_at DESC`);
  return res.rows;
}

export async function getTenantById(id: string): Promise<Tenant | null> {
  const res = await pool.query<Tenant>(`SELECT * FROM tenants WHERE id = $1`, [id]);
  return res.rows[0] ?? null;
}

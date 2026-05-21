-- 002: multi-tenancy, API key auth, and at-rest secret encryption.
--
-- Production note: in a real system, schema changes that drop columns or change
-- primary keys would be split across multiple releases with backfill + dual-read
-- intermediate states. This migration assumes no preserved production data —
-- it's a single dev-grade step.

CREATE TABLE IF NOT EXISTS tenants (
  id UUID PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS api_keys (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- SHA-256 of the raw key — we never store the key itself.
  key_hash CHAR(64) NOT NULL UNIQUE,
  -- First 12 chars of the raw key for human display (e.g. "whs_a1b2c3...").
  prefix VARCHAR(20) NOT NULL,
  name VARCHAR(100) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS api_keys_tenant_idx ON api_keys (tenant_id);

-- Seed a default tenant for dev convenience.
INSERT INTO tenants (id, name)
VALUES ('00000000-0000-0000-0000-000000000001', 'default')
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Add tenant_id to existing tables.
-- ---------------------------------------------------------------------------

ALTER TABLE events ADD COLUMN IF NOT EXISTS tenant_id UUID;
UPDATE events SET tenant_id = '00000000-0000-0000-0000-000000000001' WHERE tenant_id IS NULL;
ALTER TABLE events ALTER COLUMN tenant_id SET NOT NULL;
DO $$ BEGIN
  ALTER TABLE events ADD CONSTRAINT events_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS events_tenant_created_idx ON events (tenant_id, created_at DESC);

ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS tenant_id UUID;
UPDATE subscriptions SET tenant_id = '00000000-0000-0000-0000-000000000001' WHERE tenant_id IS NULL;
ALTER TABLE subscriptions ALTER COLUMN tenant_id SET NOT NULL;
DO $$ BEGIN
  ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS subscriptions_tenant_idx ON subscriptions (tenant_id);

ALTER TABLE delivery_attempts ADD COLUMN IF NOT EXISTS tenant_id UUID;
UPDATE delivery_attempts da SET tenant_id = e.tenant_id
  FROM events e WHERE da.event_id = e.id AND da.tenant_id IS NULL;
ALTER TABLE delivery_attempts ALTER COLUMN tenant_id SET NOT NULL;
DO $$ BEGIN
  ALTER TABLE delivery_attempts ADD CONSTRAINT delivery_attempts_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE dead_letter_queue ADD COLUMN IF NOT EXISTS tenant_id UUID;
UPDATE dead_letter_queue dl SET tenant_id = e.tenant_id
  FROM events e WHERE dl.event_id = e.id AND dl.tenant_id IS NULL;
ALTER TABLE dead_letter_queue ALTER COLUMN tenant_id SET NOT NULL;
DO $$ BEGIN
  ALTER TABLE dead_letter_queue ADD CONSTRAINT dead_letter_queue_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------------------------------------------------------------------------
-- Idempotency keys: composite PK (tenant_id, key) so tenants are isolated.
-- ---------------------------------------------------------------------------

ALTER TABLE idempotency_keys ADD COLUMN IF NOT EXISTS tenant_id UUID;
UPDATE idempotency_keys SET tenant_id = '00000000-0000-0000-0000-000000000001'
  WHERE tenant_id IS NULL;
ALTER TABLE idempotency_keys ALTER COLUMN tenant_id SET NOT NULL;

DO $$ BEGIN
  ALTER TABLE idempotency_keys ADD CONSTRAINT idempotency_keys_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE idempotency_keys DROP CONSTRAINT IF EXISTS idempotency_keys_pkey;
DO $$ BEGIN
  ALTER TABLE idempotency_keys ADD PRIMARY KEY (tenant_id, key);
EXCEPTION WHEN invalid_table_definition THEN NULL; END $$;

-- ---------------------------------------------------------------------------
-- Replace plaintext subscription.secret with encrypted bytea.
-- The column stores: iv(12) || authTag(16) || ciphertext  (AES-256-GCM)
-- ---------------------------------------------------------------------------

ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS secret_encrypted BYTEA;
ALTER TABLE subscriptions ALTER COLUMN secret DROP NOT NULL;
-- (We leave the old `secret` column nullable rather than dropping it, so a fresh
--  install + a re-run of this migration is safe. Future migration would drop it
--  after confirming all rows have secret_encrypted populated.)

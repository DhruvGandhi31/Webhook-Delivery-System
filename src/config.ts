import "dotenv/config";

function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing env var: ${name}`);
  return v;
}

function int(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined) return fallback;
  const n = Number.parseInt(v, 10);
  if (Number.isNaN(n)) throw new Error(`Invalid integer for ${name}: ${v}`);
  return n;
}

function bool(name: string, fallback: boolean): boolean {
  const v = process.env[name];
  if (v === undefined) return fallback;
  return v === "1" || v.toLowerCase() === "true";
}

export const config = {
  env: process.env.NODE_ENV ?? "development",
  port: int("PORT", 3000),
  logLevel: process.env.LOG_LEVEL ?? "info",
  databaseUrl: required("DATABASE_URL", "postgres://webhook:webhook@localhost:5432/webhook"),
  redis: {
    host: process.env.REDIS_HOST ?? "localhost",
    port: int("REDIS_PORT", 6379),
  },
  deliveryTimeoutMs: int("DELIVERY_TIMEOUT_MS", 10_000),
  workerConcurrency: int("WORKER_CONCURRENCY", 10),
  idempotencyTtlHours: int("IDEMPOTENCY_TTL_HOURS", 24),
  // 32 bytes hex (64 chars). For real prod, fetch from KMS / secret manager.
  // Generate with:  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  secretsEncryptionKeyHex: required(
    "SECRETS_ENCRYPTION_KEY",
    // Dev-only default — DO NOT use in production.
    "0".repeat(64),
  ),
  // Allow subscriber URLs that resolve to private / loopback / link-local IPs.
  // Required for local dev and tests against 127.0.0.1; MUST be false in production.
  allowPrivateDeliveryUrls: bool("ALLOW_PRIVATE_DELIVERY_URLS", false),
} as const;

export type AppConfig = typeof config;

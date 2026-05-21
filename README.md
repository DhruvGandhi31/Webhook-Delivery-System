# Webhook Delivery System

A reliable webhook delivery engine in TypeScript with **at-least-once delivery**, **exponential
backoff retry**, a **dead-letter queue**, **idempotency-key deduplication**, and **HMAC-SHA256
payload signing** — the core reliability patterns behind production webhook infrastructure (e.g.
Stripe).

Includes production hardening: **API key authentication**, **multi-tenant isolation**,
**at-rest encryption** of subscriber secrets (AES-256-GCM), **SSRF protection** on delivery URLs,
a multi-stage **Dockerfile**, and a **GitHub Actions CI** pipeline.

---

## Architecture

```
Producer ──Bearer <api-key>──▶  API  ──fan-out──▶  BullMQ (Redis)
                                │                       │
                                └─Postgres──┐           ▼
                                            │     Delivery Worker
                                            │     ├─ decrypt secret
                                            │     ├─ re-validate URL (SSRF)
                                            │     ├─ HMAC-sign payload
                                            │     ├─ POST with 10s timeout
                                            │     └─ on failure: backoff retry → DLQ
                                            ▼
                                      Postgres
                                  (events, attempts, DLQ,
                                   idempotency_keys,
                                   subscriptions, tenants, api_keys)
```

- **API** ([src/api/](src/api/)) — Express, gated by API key middleware, validated with zod
- **Worker** ([src/workers/delivery.worker.ts](src/workers/delivery.worker.ts)) — the delivery loop
- **Queue** ([src/queue/bullmq.ts](src/queue/bullmq.ts)) — BullMQ on Redis for delayed retries
- **Postgres** ([src/db/](src/db/)) — events, subscriptions, delivery_attempts, idempotency_keys, dead_letter_queue, tenants, api_keys
- **CLI** ([src/cli/index.ts](src/cli/index.ts)) — ops tool for tenants, API keys, events, DLQ

---

## Reliability guarantees

**At-least-once delivery.** Every event is durably persisted before acknowledgement. If a
subscriber fails or the worker crashes mid-delivery, the job is retried. Subscribers must dedupe
by the stable `X-Webhook-ID` header.

**Exponential backoff with jitter.** Failed deliveries retry on this schedule (±20% jitter):

| Attempt failed | Delay before next attempt |
| -------------- | ------------------------- |
| 1 (initial)    | 30 s                      |
| 2              | 5 min                     |
| 3              | 30 min                    |
| 4              | 2 h                       |
| 5              | **→ dead-letter queue**   |

**Idempotency keys.** `Idempotency-Key` header dedupes producer retries within 24h, scoped per
tenant — two tenants may use the same key value independently.

**HMAC-SHA256 signing.** Each subscriber registers with a shared secret (stored encrypted at
rest). Outgoing deliveries include `X-Webhook-Signature: sha256=<hex>`.

---

## Security model

**Authentication.** All `/events` and `/subscriptions` endpoints require an API key passed as
`Authorization: Bearer whs_...`. Keys are SHA-256 hashed in storage — the raw key is shown once at
issuance and never persisted. Keys can be revoked via CLI.

**Tenancy.** Every domain row (events, subscriptions, attempts, DLQ, idempotency keys) carries a
`tenant_id` and all queries are filtered by it. A tenant cannot read or address another tenant's
data. The worker also defence-in-depth-checks that a delivery job's tenant matches its event and
subscription.

**Secret encryption at rest.** Subscriber secrets are encrypted with **AES-256-GCM** using a
master key loaded from `SECRETS_ENCRYPTION_KEY`. The blob format is `[12 B IV][16 B tag][ciphertext]`,
forward-compatible with envelope encryption (KMS) — for production, swap the env-var master key
for a KMS-derived data key. Secrets are decrypted only inside the worker, at delivery time, and
never logged or returned via the API.

**SSRF protection on delivery URLs.** A subscriber URL like `http://169.254.169.254/...` (cloud
metadata) or `http://10.0.0.5/admin` would let an attacker pivot off our network. We:

1. Reject non-`http(s)` schemes.
2. Reject known cloud-metadata hostnames.
3. Resolve DNS and reject if any A/AAAA record is in a private/loopback/link-local/multicast/
   reserved range (including IPv4-mapped IPv6 like `::ffff:127.0.0.1`).
4. **Re-validate at delivery time**, not just registration — DNS-rebinding defence.

Set `ALLOW_PRIVATE_DELIVERY_URLS=true` only for local dev/tests; never in production.

---

## Running locally

```bash
# 1. Generate a master key (one-time)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# 2. Edit .env — set SECRETS_ENCRYPTION_KEY to the value above
cp .env.example .env

# 3. Start deps
docker compose up -d postgres redis

# 4. Install + migrate
npm install
npm run migrate

# 5. Create a tenant and an API key (one-time)
npm run cli -- tenants create acme
npm run cli -- api-keys create <tenant-id-from-above>
# → outputs:  key: whs_xxxx... (save this)

# 6. Run the app
npm run dev   # API on :3000 + worker
```

Or run the full stack in containers:

```bash
docker compose --profile app up -d --build
```

---

## API reference

All event/subscription endpoints require `Authorization: Bearer whs_...`.

### `POST /events`

```bash
curl -X POST http://localhost:3000/events \
  -H "Authorization: Bearer $WHS_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: client-abc-123' \
  -d '{
    "type": "payment.succeeded",
    "payload": { "amount": 5000, "currency": "aud" }
  }'
```

Response (202):
```json
{
  "event_id": "5b9e...c41",
  "status": "queued",
  "created_at": "2026-05-17T10:00:00.000Z",
  "fanout": 2
}
```

### `POST /subscriptions`

```bash
curl -X POST http://localhost:3000/subscriptions \
  -H "Authorization: Bearer $WHS_KEY" \
  -d '{
    "url": "https://example.com/hook",
    "secret": "shared-secret-min-8-chars",
    "event_types": ["payment.succeeded", "payment.failed"]
  }'
```

The response never includes the encrypted secret blob — only `has_secret: true`.

### `GET /events/:id`, `GET /events?status=&limit=`, `GET /subscriptions`, `DELETE /subscriptions/:id`

### Health endpoints (unauthenticated)

- `GET /health` — liveness; cheap, always 200 unless the process is wedged.
- `GET /ready` — readiness; pings Postgres + Redis. Returns 503 if either is unreachable. Wire to your k8s readiness probe.

---

## Delivery headers sent to subscribers

| Header                | Value                                |
| --------------------- | ------------------------------------ |
| `X-Webhook-ID`        | Stable event UUID                    |
| `X-Webhook-Event`     | Event type, e.g. `payment.succeeded` |
| `X-Webhook-Attempt`   | Attempt number, starting at 1        |
| `X-Webhook-Signature` | `sha256=<hex>` HMAC of raw body      |

### Verifying the signature (subscriber example)

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

function isValid(rawBody: string, header: string, secret: string): boolean {
  const expected = "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
}
```

---

## CLI

```bash
# Tenant + API key management
npm run cli -- tenants create <name>
npm run cli -- tenants list
npm run cli -- api-keys create <tenant-id> --name "prod"
npm run cli -- api-keys list <tenant-id>
npm run cli -- api-keys revoke <key-id>

# Event inspection (cross-tenant — ops only)
npm run cli -- events list --status=failed --limit=20
npm run cli -- events inspect <event-id>

# Dead-letter queue
npm run cli -- dlq list
npm run cli -- dlq retry <event-id>
```

---

## Testing

```bash
npm run test:unit          # hmac, backoff, crypto, safeUrl
npm run test:integration   # spins up Postgres + Redis via testcontainers
```

Integration suite covers: happy-path delivery + signature verification, retry-then-succeed,
DLQ on persistent failure, idempotency dedup, **tenant isolation**, and **auth enforcement**.

The retry test mocks `nextDelayMs` to use 10 ms delays so it runs in seconds.

---

## CI

`.github/workflows/ci.yml` runs on every push/PR:

1. Typecheck + unit tests
2. Integration tests (testcontainers spins Postgres + Redis inside the runner)
3. Docker image build (cached via `gha`)

---

## Known production gaps (deliberate)

The system implements the **reliability** and **basic security** layers fully. The following
items would also be needed for a real prod deploy and are explicit non-goals here:

- **Per-subscriber circuit breaker** — a permanently-down subscriber currently fills retry slots
  until DLQ; production wants to pause delivery to it after N consecutive failures.
- **Per-subscriber concurrency limits** — one slow subscriber can hog the global worker pool.
- **Metrics + tracing** — only structured logs today; add Prometheus + OpenTelemetry.
- **Rate limiting** on ingest — a runaway producer can saturate Postgres writes.
- **KMS** — the master encryption key currently comes from env; real prod uses KMS envelope
  encryption with rotation. The on-disk blob format is forward-compatible.



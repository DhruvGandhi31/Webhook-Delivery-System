import express, { Express } from "express";
import { AddressInfo } from "node:net";
import { v4 as uuid } from "uuid";
import request from "supertest";
import { startInfra, TestInfra } from "./setup";

// Speed up retries: every retry waits 10ms instead of 30s/5min/etc.
// Must be mocked before any module imports backoff.
jest.mock("../../src/lib/backoff", () => {
  const actual = jest.requireActual("../../src/lib/backoff");
  return {
    ...actual,
    nextDelayMs: (attempt: number) => (attempt >= actual.MAX_ATTEMPTS ? null : 10),
  };
});

interface ReceivedHook {
  id: string;
  event: string;
  attempt: number;
  signature: string;
  body: string;
}

function spawnSubscriber(handler: (hook: ReceivedHook) => { status: number; body?: string }) {
  const received: ReceivedHook[] = [];
  const app = express();
  app.use(express.text({ type: "*/*" }));
  app.post("/hook", (req, res) => {
    const hook: ReceivedHook = {
      id: String(req.header("x-webhook-id") ?? ""),
      event: String(req.header("x-webhook-event") ?? ""),
      attempt: Number(req.header("x-webhook-attempt") ?? 0),
      signature: String(req.header("x-webhook-signature") ?? ""),
      body: typeof req.body === "string" ? req.body : JSON.stringify(req.body),
    };
    received.push(hook);
    const r = handler(hook);
    res.status(r.status).send(r.body ?? "");
  });
  return new Promise<{
    url: string;
    received: ReceivedHook[];
    close: () => Promise<void>;
  }>((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${addr.port}/hook`,
        received,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 10_000, intervalMs = 50): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`waitFor: timed out after ${timeoutMs}ms`);
}

let infra: TestInfra;
let app: Express;
let pool: import("pg").Pool;
let workerHandle: { close: () => Promise<unknown> };
let apiKeyRaw: string;
let tenantId: string;

beforeAll(async () => {
  infra = await startInfra();
  const { buildApp } = await import("../../src/api/server");
  const { startDeliveryWorker } = await import("../../src/workers/delivery.worker");
  const { pool: dbPool } = await import("../../src/db/client");
  const { insertTenant } = await import("../../src/db/queries/tenants");
  const { issueApiKey } = await import("../../src/db/queries/apiKeys");
  app = buildApp();
  pool = dbPool;
  workerHandle = startDeliveryWorker();
  const t = await insertTenant({ id: uuid(), name: "test-tenant" });
  tenantId = t.id;
  const key = await issueApiKey({ id: uuid(), tenantId, name: "test" });
  apiKeyRaw = key.rawKey;
});

afterAll(async () => {
  await workerHandle.close().catch(() => undefined);
  const { closeQueue } = await import("../../src/queue/bullmq");
  await closeQueue().catch(() => undefined);
  const { closePool } = await import("../../src/db/client");
  await closePool().catch(() => undefined);
  await infra.teardown();
}, 30_000);

beforeEach(async () => {
  // Wipe everything tenant-scoped except the test tenant + key.
  await pool.query("TRUNCATE delivery_attempts, dead_letter_queue, idempotency_keys, events, subscriptions CASCADE");
});

function authed(req: request.Test): request.Test {
  return req.set("Authorization", `Bearer ${apiKeyRaw}`);
}

async function registerSubscriber(url: string, types: string[] = ["payment.succeeded"]): Promise<string> {
  const res = await authed(
    request(app).post("/subscriptions").send({ url, secret: "topsecret-shared", event_types: types }),
  );
  expect(res.status).toBe(201);
  return res.body.id;
}

async function submitEvent(extra: Record<string, unknown> = {}): Promise<request.Response> {
  return authed(
    request(app)
      .post("/events")
      .send({
        type: "payment.succeeded",
        payload: { amount: 5000, currency: "aud", customer_id: "cus_123" },
        ...extra,
      }),
  );
}

describe("authentication", () => {
  it("rejects requests without an API key", async () => {
    const res = await request(app).post("/events").send({ type: "x", payload: {} });
    expect(res.status).toBe(401);
  });

  it("rejects requests with an invalid API key", async () => {
    const res = await request(app)
      .post("/events")
      .set("Authorization", "Bearer whs_invalid")
      .send({ type: "x", payload: {} });
    expect(res.status).toBe(401);
  });

  it("allows /health and /ready without auth", async () => {
    const h = await request(app).get("/health");
    expect(h.status).toBe(200);
    const r = await request(app).get("/ready");
    expect(r.status).toBe(200);
    expect(r.body.checks.postgres).toBe(true);
    expect(r.body.checks.redis).toBe(true);
  });
});

describe("end-to-end delivery", () => {
  it("delivers successfully on the first attempt with a valid HMAC signature", async () => {
    const sub = await spawnSubscriber(() => ({ status: 200, body: "ok" }));
    try {
      await registerSubscriber(sub.url);
      const res = await submitEvent();
      expect(res.status).toBe(202);
      const eventId = res.body.event_id;

      await waitFor(async () => sub.received.length >= 1);

      const hook = sub.received[0]!;
      expect(hook.id).toBe(eventId);
      expect(hook.event).toBe("payment.succeeded");
      expect(hook.attempt).toBe(1);
      expect(hook.signature.startsWith("sha256=")).toBe(true);

      const { verifySignature } = await import("../../src/lib/hmac");
      expect(verifySignature("topsecret-shared", hook.body, hook.signature)).toBe(true);

      await waitFor(async () => {
        const r = await pool.query(`SELECT status FROM events WHERE id = $1`, [eventId]);
        return r.rows[0]?.status === "delivered";
      });
    } finally {
      await sub.close();
    }
  }, 15_000);

  it("retries on 5xx and eventually succeeds", async () => {
    let count = 0;
    const sub = await spawnSubscriber(() => {
      count++;
      return count <= 2 ? { status: 500, body: "fail" } : { status: 200, body: "ok" };
    });
    try {
      await registerSubscriber(sub.url);
      const res = await submitEvent();
      const eventId = res.body.event_id;

      await waitFor(
        async () => {
          const r = await pool.query(`SELECT status FROM events WHERE id = $1`, [eventId]);
          return r.rows[0]?.status === "delivered";
        },
        15_000,
      );

      expect(sub.received.length).toBe(3);
      expect(sub.received.map((r) => r.attempt)).toEqual([1, 2, 3]);
    } finally {
      await sub.close();
    }
  }, 30_000);

  it("dead-letters after MAX_ATTEMPTS persistent failures", async () => {
    const sub = await spawnSubscriber(() => ({ status: 500, body: "always-fails" }));
    try {
      await registerSubscriber(sub.url);
      const res = await submitEvent();
      const eventId = res.body.event_id;

      await waitFor(
        async () => {
          const r = await pool.query(`SELECT status FROM events WHERE id = $1`, [eventId]);
          return r.rows[0]?.status === "dead_lettered";
        },
        20_000,
      );

      const { MAX_ATTEMPTS } = await import("../../src/lib/backoff");
      expect(sub.received.length).toBe(MAX_ATTEMPTS);
    } finally {
      await sub.close();
    }
  }, 30_000);

  it("dedupes by Idempotency-Key header within TTL", async () => {
    const sub = await spawnSubscriber(() => ({ status: 200 }));
    try {
      await registerSubscriber(sub.url);

      const first = await authed(
        request(app)
          .post("/events")
          .set("Idempotency-Key", "client-key-abc")
          .send({ type: "payment.succeeded", payload: { amount: 1 } }),
      );
      expect(first.status).toBe(202);
      const firstId = first.body.event_id;

      const second = await authed(
        request(app)
          .post("/events")
          .set("Idempotency-Key", "client-key-abc")
          .send({ type: "payment.succeeded", payload: { amount: 999 } }),
      );
      expect(second.status).toBe(200);
      expect(second.body.event_id).toBe(firstId);
      expect(second.body.status).toBe("deduplicated");

      await waitFor(async () => {
        const r = await pool.query(`SELECT status FROM events WHERE id = $1`, [firstId]);
        return r.rows[0]?.status === "delivered";
      });
      expect(sub.received.length).toBe(1);
    } finally {
      await sub.close();
    }
  }, 15_000);

  it("isolates events between tenants", async () => {
    // Create a second tenant + key.
    const { insertTenant } = await import("../../src/db/queries/tenants");
    const { issueApiKey } = await import("../../src/db/queries/apiKeys");
    const t2 = await insertTenant({ id: uuid(), name: "other" });
    const k2 = await issueApiKey({ id: uuid(), tenantId: t2.id, name: "test" });

    const sub = await spawnSubscriber(() => ({ status: 200 }));
    try {
      await registerSubscriber(sub.url);
      const created = await submitEvent();
      const eventId = created.body.event_id;

      // Other tenant must not see it.
      const cross = await request(app)
        .get(`/events/${eventId}`)
        .set("Authorization", `Bearer ${k2.rawKey}`);
      expect(cross.status).toBe(404);

      const ours = await authed(request(app).get(`/events/${eventId}`));
      expect(ours.status).toBe(200);
    } finally {
      await sub.close();
    }
  }, 15_000);
});

// SSRF protection is covered by the unit tests in tests/unit/safeUrl.test.ts.
// Tests here run with ALLOW_PRIVATE_DELIVERY_URLS=true so they can target
// 127.0.0.1 subscribers — re-asserting the production behaviour at this layer
// would require a separate process with a different env, which isn't worth it.

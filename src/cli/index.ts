import { Command } from "commander";
import { v4 as uuid } from "uuid";
import { listEventsAllTenants, getEventByIdUnscoped } from "../db/queries/events";
import { listAttemptsForEventUnscoped } from "../db/queries/deliveryAttempts";
import {
  deleteDeadLetterById,
  findDeadLetterByEventId,
  listDeadLettersAllTenants,
} from "../db/queries/dlq";
import { getSubscriptionByIdUnscoped } from "../db/queries/subscriptions";
import { insertTenant, listTenants } from "../db/queries/tenants";
import { issueApiKey, listApiKeysForTenant, revokeApiKey } from "../db/queries/apiKeys";
import { closeQueue, enqueueDelivery } from "../queue/bullmq";
import { closePool, withTransaction } from "../db/client";
import { EventStatus } from "../types";

const program = new Command();
program.name("webhook-cli").description("Inspect and manage the webhook delivery system");

// ---------------------------------------------------------------------------
// tenants
// ---------------------------------------------------------------------------
const tenants = program.command("tenants").description("Manage tenants");

tenants
  .command("create <name>")
  .description("Create a new tenant")
  .action(async (name: string) => {
    const t = await insertTenant({ id: uuid(), name });
    console.log(`tenant created: id=${t.id} name=${t.name}`);
  });

tenants.command("list").action(async () => {
  const rows = await listTenants();
  for (const t of rows) {
    console.log(`${t.created_at.toISOString()}  ${t.id}  ${t.name}`);
  }
  console.log(`\n${rows.length} tenant(s)`);
});

// ---------------------------------------------------------------------------
// api-keys
// ---------------------------------------------------------------------------
const apiKeys = program.command("api-keys").description("Manage API keys");

apiKeys
  .command("create <tenantId>")
  .option("--name <name>", "label", "default")
  .description("Issue a new API key for a tenant (raw key shown ONCE)")
  .action(async (tenantId: string, opts: { name: string }) => {
    const issued = await issueApiKey({ id: uuid(), tenantId, name: opts.name });
    console.log("Issued — save this key now, it will not be shown again:");
    console.log(`  key: ${issued.rawKey}`);
    console.log(`  id:  ${issued.id}`);
    console.log(`  tenant: ${issued.tenant_id}`);
  });

apiKeys
  .command("list <tenantId>")
  .action(async (tenantId: string) => {
    const rows = await listApiKeysForTenant(tenantId);
    for (const k of rows) {
      const status = k.revoked_at ? "revoked" : "active";
      const lastUsed = k.last_used_at ? k.last_used_at.toISOString() : "never";
      console.log(
        `${k.created_at.toISOString()}  ${k.id}  ${k.prefix}…  ${k.name.padEnd(16)}  ${status}  used=${lastUsed}`,
      );
    }
  });

apiKeys
  .command("revoke <keyId>")
  .action(async (keyId: string) => {
    const ok = await revokeApiKey(keyId);
    console.log(ok ? "revoked" : "not found or already revoked");
    if (!ok) process.exitCode = 1;
  });

// ---------------------------------------------------------------------------
// events
// ---------------------------------------------------------------------------
const events = program.command("events").description("Inspect events");

events
  .command("list")
  .option("--status <status>", "queued | delivering | delivered | failed | dead_lettered")
  .option("--limit <n>", "max rows", "20")
  .action(async (opts: { status?: string; limit: string }) => {
    const limit = Math.min(Math.max(Number.parseInt(opts.limit, 10) || 20, 1), 500);
    const status = opts.status as EventStatus | undefined;
    const rows = await listEventsAllTenants({ status, limit });
    for (const e of rows) {
      console.log(
        `${e.created_at.toISOString()}  ${e.id}  tenant=${e.tenant_id}  ${e.type.padEnd(24)}  ${e.status}`,
      );
    }
    console.log(`\n${rows.length} event(s)`);
  });

events
  .command("inspect <id>")
  .description("Show event and all delivery attempts")
  .action(async (id: string) => {
    const event = await getEventByIdUnscoped(id);
    if (!event) {
      console.error(`event ${id} not found`);
      process.exitCode = 1;
      return;
    }
    console.log("Event:");
    console.log(JSON.stringify(event, null, 2));
    const attempts = await listAttemptsForEventUnscoped(id);
    console.log(`\nDelivery attempts (${attempts.length}):`);
    for (const a of attempts) {
      console.log(
        `  #${a.attempt_number}  ${a.attempted_at.toISOString()}  sub=${a.subscription_id}  ${a.status}  http=${a.http_status ?? "-"}  nextRetry=${a.next_retry_at?.toISOString() ?? "-"}`,
      );
      if (a.response_body) {
        const trimmed = a.response_body.replace(/\s+/g, " ").slice(0, 200);
        console.log(`     body: ${trimmed}`);
      }
    }
  });

// ---------------------------------------------------------------------------
// dlq
// ---------------------------------------------------------------------------
const dlq = program.command("dlq").description("Inspect and retry dead-lettered events");

dlq
  .command("list")
  .option("--limit <n>", "max rows", "20")
  .action(async (opts: { limit: string }) => {
    const limit = Math.min(Math.max(Number.parseInt(opts.limit, 10) || 20, 1), 500);
    const rows = await listDeadLettersAllTenants(limit);
    for (const r of rows) {
      console.log(
        `${r.moved_at.toISOString()}  event=${r.event_id}  tenant=${r.tenant_id}  sub=${r.subscription_id}  reason=${r.failure_reason}`,
      );
    }
    console.log(`\n${rows.length} dead-lettered`);
  });

dlq
  .command("retry <eventId>")
  .description("Re-enqueue a dead-lettered event for delivery")
  .action(async (eventId: string) => {
    const dead = await findDeadLetterByEventId(eventId);
    if (!dead) {
      console.error(`no dead-letter record for event ${eventId}`);
      process.exitCode = 1;
      return;
    }
    const subscription = await getSubscriptionByIdUnscoped(dead.subscription_id);
    if (!subscription || !subscription.active) {
      console.error("subscription is gone or inactive — cannot retry");
      process.exitCode = 1;
      return;
    }
    await withTransaction(async (client) => {
      await client.query(`UPDATE events SET status = 'queued' WHERE id = $1`, [eventId]);
      await deleteDeadLetterById(dead.id);
    });
    await enqueueDelivery({
      event_id: eventId,
      subscription_id: dead.subscription_id,
      attempt_number: 1,
      tenant_id: dead.tenant_id,
    });
    console.log(`re-enqueued event ${eventId} (sub ${dead.subscription_id}, tenant ${dead.tenant_id})`);
  });

async function main(): Promise<void> {
  await program.parseAsync(process.argv);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeQueue().catch(() => undefined);
    await closePool().catch(() => undefined);
  });

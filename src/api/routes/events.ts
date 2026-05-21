import { Router } from "express";
import { z } from "zod";
import { ingestEvent } from "../../services/ingest";
import { getEventById, listEvents } from "../../db/queries/events";
import { listAttemptsForEvent } from "../../db/queries/deliveryAttempts";
import { EventStatus } from "../../types";

const EVENT_STATUSES: EventStatus[] = ["queued", "delivering", "delivered", "failed", "dead_lettered"];

const submitSchema = z.object({
  type: z.string().min(1).max(100),
  payload: z.record(z.unknown()),
  idempotency_key: z.string().min(1).max(255).optional(),
});

export const eventsRouter: Router = Router();

eventsRouter.post("/", async (req, res, next) => {
  try {
    const tenantId = req.tenantId;
    if (!tenantId) {
      res.status(401).json({ error: "unauthenticated" });
      return;
    }
    const headerKey = req.header("Idempotency-Key");
    const parsed = submitSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_request", details: parsed.error.flatten() });
      return;
    }
    const idempotencyKey = headerKey ?? parsed.data.idempotency_key ?? null;
    const result = await ingestEvent({
      tenantId,
      type: parsed.data.type,
      payload: parsed.data.payload,
      idempotencyKey,
    });
    res.status(result.status === "deduplicated" ? 200 : 202).json({
      event_id: result.eventId,
      status: result.status === "deduplicated" ? "deduplicated" : "queued",
      created_at: result.createdAt.toISOString(),
      fanout: result.fanoutCount,
    });
  } catch (err) {
    next(err);
  }
});

eventsRouter.get("/:id", async (req, res, next) => {
  try {
    const tenantId = req.tenantId;
    if (!tenantId) {
      res.status(401).json({ error: "unauthenticated" });
      return;
    }
    const id = req.params.id;
    if (!id) {
      res.status(400).json({ error: "missing_id" });
      return;
    }
    const event = await getEventById(tenantId, id);
    if (!event) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const attempts = await listAttemptsForEvent(tenantId, id);
    res.json({ event, attempts });
  } catch (err) {
    next(err);
  }
});

eventsRouter.get("/", async (req, res, next) => {
  try {
    const tenantId = req.tenantId;
    if (!tenantId) {
      res.status(401).json({ error: "unauthenticated" });
      return;
    }
    const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit ?? "50"), 10) || 50, 1), 500);
    const rawStatus = req.query.status;
    let status: EventStatus | undefined;
    if (typeof rawStatus === "string" && rawStatus.length > 0) {
      if (!EVENT_STATUSES.includes(rawStatus as EventStatus)) {
        res.status(400).json({ error: "invalid_status" });
        return;
      }
      status = rawStatus as EventStatus;
    }
    const events = await listEvents({ tenantId, status, limit });
    res.json({ events });
  } catch (err) {
    next(err);
  }
});

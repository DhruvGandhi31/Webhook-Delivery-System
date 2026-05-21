import { Router } from "express";
import { v4 as uuid } from "uuid";
import { z } from "zod";
import {
  deleteSubscription,
  insertSubscription,
  listSubscriptions,
} from "../../db/queries/subscriptions";
import { encryptSecret } from "../../lib/crypto";
import { assertSafeDeliveryUrl, UnsafeUrlError } from "../../lib/safeUrl";
import { Subscription } from "../../types";

const createSchema = z.object({
  url: z.string().url(),
  secret: z.string().min(8).max(255),
  event_types: z.array(z.string().min(1).max(100)).min(1),
});

function toPublic(sub: Subscription): Omit<Subscription, "secret_encrypted"> & { has_secret: true } {
  // Never return the encrypted blob over the wire.
  const { secret_encrypted: _omit, ...rest } = sub;
  return { ...rest, has_secret: true };
}

export const subscriptionsRouter: Router = Router();

subscriptionsRouter.post("/", async (req, res, next) => {
  try {
    const tenantId = req.tenantId;
    if (!tenantId) {
      res.status(401).json({ error: "unauthenticated" });
      return;
    }
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_request", details: parsed.error.flatten() });
      return;
    }
    try {
      await assertSafeDeliveryUrl(parsed.data.url);
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        res.status(400).json({ error: "unsafe_url", message: err.message });
        return;
      }
      throw err;
    }
    const sub = await insertSubscription({
      id: uuid(),
      tenantId,
      url: parsed.data.url,
      secretEncrypted: encryptSecret(parsed.data.secret),
      eventTypes: parsed.data.event_types,
    });
    res.status(201).json(toPublic(sub));
  } catch (err) {
    next(err);
  }
});

subscriptionsRouter.get("/", async (req, res, next) => {
  try {
    const tenantId = req.tenantId;
    if (!tenantId) {
      res.status(401).json({ error: "unauthenticated" });
      return;
    }
    const subs = await listSubscriptions(tenantId);
    res.json({ subscriptions: subs.map(toPublic) });
  } catch (err) {
    next(err);
  }
});

subscriptionsRouter.delete("/:id", async (req, res, next) => {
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
    const ok = await deleteSubscription(tenantId, id);
    if (!ok) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

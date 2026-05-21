import { NextFunction, Request, Response } from "express";
import { findActiveApiKeyByHash, hashApiKey, touchApiKey } from "../../db/queries/apiKeys";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      tenantId?: string;
      apiKeyId?: string;
    }
  }
}

function extractKey(req: Request): string | null {
  const auth = req.header("Authorization");
  if (auth && auth.startsWith("Bearer ")) return auth.slice("Bearer ".length).trim();
  const direct = req.header("X-Api-Key");
  if (direct) return direct.trim();
  return null;
}

// Best-effort async touch; never blocks the request.
function fireAndForgetTouch(id: string): void {
  void touchApiKey(id).catch(() => undefined);
}

export async function requireApiKey(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const raw = extractKey(req);
  if (!raw) {
    res.status(401).json({ error: "missing_credentials", message: "Provide Authorization: Bearer <api-key>" });
    return;
  }
  try {
    const hash = hashApiKey(raw);
    const key = await findActiveApiKeyByHash(hash);
    if (!key) {
      res.status(401).json({ error: "invalid_credentials" });
      return;
    }
    req.tenantId = key.tenant_id;
    req.apiKeyId = key.id;
    fireAndForgetTouch(key.id);
    next();
  } catch (err) {
    next(err);
  }
}

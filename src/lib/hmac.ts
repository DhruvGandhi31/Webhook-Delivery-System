import { createHmac, timingSafeEqual } from "node:crypto";

export function signPayload(secret: string, rawBody: string): string {
  const hmac = createHmac("sha256", secret).update(rawBody).digest("hex");
  return `sha256=${hmac}`;
}

export function verifySignature(secret: string, rawBody: string, signature: string): boolean {
  const expected = signPayload(secret, rawBody);
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

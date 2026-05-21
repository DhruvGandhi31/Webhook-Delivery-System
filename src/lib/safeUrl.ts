import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { config } from "../config";

export class UnsafeUrlError extends Error {
  constructor(message: string, public readonly url: string) {
    super(message);
    this.name = "UnsafeUrlError";
  }
}

const FORBIDDEN_HOSTNAMES = new Set([
  "metadata.google.internal",
  "metadata",
]);

// IPv4 ranges that must never be reachable from delivery worker:
//   0.0.0.0/8           — current network
//   10.0.0.0/8          — private
//   100.64.0.0/10       — CGN
//   127.0.0.0/8         — loopback
//   169.254.0.0/16      — link-local + cloud metadata (AWS/GCP/Azure)
//   172.16.0.0/12       — private
//   192.0.0.0/24        — IETF protocol
//   192.168.0.0/16      — private
//   198.18.0.0/15       — benchmark
//   224.0.0.0/4         — multicast
//   240.0.0.0/4         — reserved
function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) return true;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIPv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === "::1") return true;       // loopback
  if (lower === "::") return true;        // unspecified
  if (lower.startsWith("fe80:")) return true; // link-local
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // unique-local
  if (lower.startsWith("ff")) return true; // multicast
  // IPv4-mapped (::ffff:a.b.c.d) — extract and re-check.
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped && mapped[1]) return isPrivateIPv4(mapped[1]);
  return false;
}

export function isPrivateIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return isPrivateIPv4(ip);
  if (family === 6) return isPrivateIPv6(ip);
  return true; // not a valid IP literal — treat as unsafe
}

export interface SafeUrlOptions {
  /** Skip the SSRF check entirely. Used in tests and local dev only. */
  allowPrivate?: boolean;
}

/**
 * Validates that `url` is safe to POST to from the delivery worker.
 *
 * Performed checks:
 *   - scheme must be http or https
 *   - hostname not in a forbidden list (cloud metadata aliases)
 *   - DNS resolves to a non-private, non-loopback, non-link-local IP
 *
 * Throws `UnsafeUrlError` on any failure. DNS lookup is done at call time —
 * subscribers should be re-validated at delivery, not just at registration
 * (DNS rebinding defense).
 */
export async function assertSafeDeliveryUrl(
  rawUrl: string,
  opts: SafeUrlOptions = {},
): Promise<void> {
  const allowPrivate = opts.allowPrivate ?? config.allowPrivateDeliveryUrls;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UnsafeUrlError("invalid URL", rawUrl);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new UnsafeUrlError(`unsupported scheme: ${parsed.protocol}`, rawUrl);
  }
  const host = parsed.hostname.toLowerCase();
  if (FORBIDDEN_HOSTNAMES.has(host)) {
    throw new UnsafeUrlError(`forbidden hostname: ${host}`, rawUrl);
  }

  if (allowPrivate) return;

  // If the hostname is already an IP literal, check it directly.
  if (isIP(host) !== 0) {
    if (isPrivateIp(host)) {
      throw new UnsafeUrlError(`URL resolves to private IP: ${host}`, rawUrl);
    }
    return;
  }

  // Otherwise resolve DNS. `lookup` with all=true returns every A/AAAA record;
  // if ANY of them is private we refuse — a partially-private result is still
  // a successful SSRF.
  let addrs: { address: string; family: number }[];
  try {
    addrs = await lookup(host, { all: true });
  } catch (err) {
    throw new UnsafeUrlError(`DNS lookup failed: ${(err as Error).message}`, rawUrl);
  }
  if (addrs.length === 0) {
    throw new UnsafeUrlError("DNS returned no addresses", rawUrl);
  }
  for (const a of addrs) {
    if (isPrivateIp(a.address)) {
      throw new UnsafeUrlError(`URL resolves to private IP: ${a.address}`, rawUrl);
    }
  }
}

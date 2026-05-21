// Retry schedule: attempt N has just failed; this returns the delay before attempt N+1.
// Attempt 1 = the initial delivery. After attempt 1 fails -> wait 30s for attempt 2, etc.
//
//   Attempt failed | Delay before next | Next attempt
//   --------------- ------------------- -------------
//   1 (initial)     30 s                2 (1st retry)
//   2               5 min               3 (2nd retry)
//   3               30 min              4 (3rd retry)
//   4               2 h                 5 (4th retry)
//   5               -> dead-letter      (none)

const BASE_DELAYS_MS = [
  30 * 1000,
  5 * 60 * 1000,
  30 * 60 * 1000,
  2 * 60 * 60 * 1000,
] as const;

export const MAX_ATTEMPTS = 5;

export interface BackoffOptions {
  jitterRatio?: number;
  random?: () => number;
}

export function nextDelayMs(failedAttempt: number, opts: BackoffOptions = {}): number | null {
  if (failedAttempt < 1) throw new Error("attempt must be >= 1");
  if (failedAttempt >= MAX_ATTEMPTS) return null;
  const base = BASE_DELAYS_MS[failedAttempt - 1];
  if (base === undefined) return null;
  const jitterRatio = opts.jitterRatio ?? 0.2;
  const random = opts.random ?? Math.random;
  const variance = base * jitterRatio;
  const offset = (random() * 2 - 1) * variance;
  return Math.max(0, Math.round(base + offset));
}

export function isFinalAttempt(failedAttempt: number): boolean {
  return failedAttempt >= MAX_ATTEMPTS;
}

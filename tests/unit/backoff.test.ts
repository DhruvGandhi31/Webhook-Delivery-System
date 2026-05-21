import { isFinalAttempt, MAX_ATTEMPTS, nextDelayMs } from "../../src/lib/backoff";

describe("backoff", () => {
  const fixed = (n: number) => () => n;

  it("returns roughly the documented schedule (with random() = 0.5 -> no jitter offset)", () => {
    // random=0.5 -> offset = 0 -> delay = base
    expect(nextDelayMs(1, { random: fixed(0.5) })).toBe(30_000);
    expect(nextDelayMs(2, { random: fixed(0.5) })).toBe(5 * 60_000);
    expect(nextDelayMs(3, { random: fixed(0.5) })).toBe(30 * 60_000);
    expect(nextDelayMs(4, { random: fixed(0.5) })).toBe(2 * 60 * 60_000);
  });

  it("returns null on the final attempt (no further retries — caller should DLQ)", () => {
    expect(nextDelayMs(MAX_ATTEMPTS)).toBeNull();
    expect(nextDelayMs(MAX_ATTEMPTS + 5)).toBeNull();
  });

  it("applies jitter within +/-20% by default", () => {
    const min = nextDelayMs(1, { random: fixed(0) }); // -1 * 20% = -20%
    const max = nextDelayMs(1, { random: fixed(1) }); //  1 * 20% = +20%
    expect(min).toBe(Math.round(30_000 * 0.8));
    expect(max).toBe(Math.round(30_000 * 1.2));
  });

  it("never goes negative", () => {
    const d = nextDelayMs(1, { random: fixed(0), jitterRatio: 5 });
    expect(d).toBeGreaterThanOrEqual(0);
  });

  it("isFinalAttempt only true at MAX_ATTEMPTS", () => {
    expect(isFinalAttempt(MAX_ATTEMPTS - 1)).toBe(false);
    expect(isFinalAttempt(MAX_ATTEMPTS)).toBe(true);
  });

  it("rejects attempt < 1", () => {
    expect(() => nextDelayMs(0)).toThrow();
  });
});

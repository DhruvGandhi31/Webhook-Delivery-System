import { assertSafeDeliveryUrl, isPrivateIp, UnsafeUrlError } from "../../src/lib/safeUrl";

describe("isPrivateIp", () => {
  it.each([
    "127.0.0.1",
    "10.0.0.5",
    "172.16.0.1",
    "172.31.255.254",
    "192.168.1.1",
    "169.254.169.254", // AWS/Azure metadata
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "fe80::1",
    "fd00::1",
    "::ffff:127.0.0.1", // IPv4-mapped loopback
  ])("rejects %s", (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it.each(["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700:4700::1111"])("allows %s", (ip) => {
    expect(isPrivateIp(ip)).toBe(false);
  });
});

describe("assertSafeDeliveryUrl", () => {
  it("rejects non-http(s) schemes", async () => {
    await expect(assertSafeDeliveryUrl("file:///etc/passwd")).rejects.toBeInstanceOf(UnsafeUrlError);
    await expect(assertSafeDeliveryUrl("ftp://example.com/")).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("rejects cloud metadata hostnames", async () => {
    await expect(assertSafeDeliveryUrl("http://metadata.google.internal/")).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("rejects literal private IPs", async () => {
    await expect(assertSafeDeliveryUrl("http://127.0.0.1/hook")).rejects.toBeInstanceOf(UnsafeUrlError);
    await expect(assertSafeDeliveryUrl("http://169.254.169.254/latest/meta-data/")).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("rejects malformed URLs", async () => {
    await expect(assertSafeDeliveryUrl("not a url")).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("allows when allowPrivate is set (used in tests/dev)", async () => {
    await expect(assertSafeDeliveryUrl("http://127.0.0.1/hook", { allowPrivate: true })).resolves.toBeUndefined();
  });
});

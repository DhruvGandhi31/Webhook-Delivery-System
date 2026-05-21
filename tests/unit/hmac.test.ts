import { signPayload, verifySignature } from "../../src/lib/hmac";

describe("hmac signing", () => {
  it("produces a sha256= prefixed signature", () => {
    const sig = signPayload("topsecret", '{"a":1}');
    expect(sig.startsWith("sha256=")).toBe(true);
    expect(sig.length).toBe("sha256=".length + 64);
  });

  it("verifies a valid signature", () => {
    const body = '{"id":"evt_1"}';
    const sig = signPayload("topsecret", body);
    expect(verifySignature("topsecret", body, sig)).toBe(true);
  });

  it("rejects a tampered body", () => {
    const body = '{"id":"evt_1"}';
    const sig = signPayload("topsecret", body);
    expect(verifySignature("topsecret", '{"id":"evt_2"}', sig)).toBe(false);
  });

  it("rejects with a wrong secret", () => {
    const sig = signPayload("topsecret", "body");
    expect(verifySignature("different", "body", sig)).toBe(false);
  });

  it("rejects malformed (different-length) signatures without throwing", () => {
    expect(verifySignature("topsecret", "body", "sha256=short")).toBe(false);
  });
});

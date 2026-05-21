process.env.SECRETS_ENCRYPTION_KEY =
  "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";

import { decryptSecret, encryptSecret } from "../../src/lib/crypto";

describe("secret encryption (AES-256-GCM)", () => {
  it("round-trips a string", () => {
    const blob = encryptSecret("shh-its-a-secret");
    expect(blob).toBeInstanceOf(Buffer);
    expect(decryptSecret(blob)).toBe("shh-its-a-secret");
  });

  it("produces different ciphertexts for the same plaintext (random IV)", () => {
    const a = encryptSecret("hello");
    const b = encryptSecret("hello");
    expect(a.equals(b)).toBe(false);
    expect(decryptSecret(a)).toBe("hello");
    expect(decryptSecret(b)).toBe("hello");
  });

  it("rejects tampered ciphertexts (auth tag fails)", () => {
    const blob = encryptSecret("hello");
    // Flip a bit somewhere in the ciphertext portion (past IV + tag).
    blob[blob.length - 1] = blob[blob.length - 1]! ^ 0x01;
    expect(() => decryptSecret(blob)).toThrow();
  });

  it("rejects truncated blobs", () => {
    expect(() => decryptSecret(Buffer.alloc(5))).toThrow();
  });
});

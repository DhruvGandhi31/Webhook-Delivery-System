import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { config } from "../config";

// AES-256-GCM with a 12-byte IV and a 16-byte auth tag.
// Stored blob format: [12 bytes IV][16 bytes tag][N bytes ciphertext]
//
// Production note: the master key here is loaded from env. A real production
// system should fetch a Data Encryption Key from a KMS (AWS KMS, GCP KMS, Vault
// Transit, etc.) and rotate it. The format below is forward-compatible with
// envelope encryption — just prepend a key-id byte and look up the right key.

const IV_LEN = 12;
const TAG_LEN = 16;

function getMasterKey(): Buffer {
  const hex = config.secretsEncryptionKeyHex;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("SECRETS_ENCRYPTION_KEY must be 64 hex chars (32 bytes)");
  }
  return Buffer.from(hex, "hex");
}

export function encryptSecret(plaintext: string): Buffer {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv("aes-256-gcm", getMasterKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]);
}

export function decryptSecret(blob: Buffer): string {
  if (blob.length < IV_LEN + TAG_LEN) {
    throw new Error("ciphertext blob too short");
  }
  const iv = blob.subarray(0, IV_LEN);
  const tag = blob.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const ciphertext = blob.subarray(IV_LEN + TAG_LEN);
  const decipher = createDecipheriv("aes-256-gcm", getMasterKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

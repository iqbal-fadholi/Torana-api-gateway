import crypto from "node:crypto";

const DEFAULT_ALIAS_SECRET = "dev-local-alias-encryption-secret-32b";

function getAliasKey(): Buffer {
  const raw = process.env.ALIAS_ENCRYPTION_KEY ?? DEFAULT_ALIAS_SECRET;
  return crypto.createHash("sha256").update(raw).digest();
}

export function generateApiKey(): string {
  return `gw_live_${crypto.randomBytes(24).toString("hex")}`;
}

export function hashApiKey(rawKey: string): string {
  const hex = crypto.createHash("sha256").update(rawKey, "utf8").digest("hex");
  return `sha256:${hex}`;
}

export function encryptAliasValue(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getAliasKey(), iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptAliasValue(stored: string): string {
  if (!stored.startsWith("enc:v1:")) {
    return stored;
  }
  const parts = stored.split(":");
  if (parts.length !== 5) {
    throw new Error("Invalid encrypted alias format");
  }
  const [, , ivHex, tagHex, cipherHex] = parts;
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    getAliasKey(),
    Buffer.from(ivHex, "hex")
  );
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(cipherHex, "hex")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

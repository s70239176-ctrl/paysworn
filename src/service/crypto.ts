// Sealed storage for session private keys: AES-256-GCM under PAYSWORN_MASTER_KEY (32 bytes, hex).
// Each ciphertext is bound (as GCM additional data) to the row it belongs to — e.g. "testnet:0xabc…:payer"
// — so a sealed key copied into another user's row fails to open.
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual, createHmac } from "node:crypto";

const VERSION = "v1";

export function masterKey(hex = process.env.PAYSWORN_MASTER_KEY): Buffer {
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex.trim())) throw new Error("PAYSWORN_MASTER_KEY must be 32 bytes of hex (64 characters)");
  return Buffer.from(hex.trim(), "hex");
}

export function seal(plaintext: string, binding: string, key: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(binding, "utf8"));
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return `${VERSION}.${Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64url")}`;
}

export function open(sealed: string, binding: string, key: Buffer): string {
  const [v, body] = sealed.split(".");
  if (v !== VERSION || !body) throw new Error("unknown sealed format");
  const raw = Buffer.from(body, "base64url");
  const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  d.setAAD(Buffer.from(binding, "utf8"));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}

/** One-time registration token: the browser gets the token, the DB keeps only its hash. */
export function newToken(): { token: string; hash: string } {
  const token = randomBytes(24).toString("base64url");
  return { token, hash: hashToken(token) };
}
export const hashToken = (t: string) => createHmac("sha256", "paysworn-registration").update(t).digest("hex");
export function tokenMatches(token: string, hash: string): boolean {
  const a = Buffer.from(hashToken(token), "hex"), b = Buffer.from(hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** HMAC-SHA256 signature for outgoing webhooks: header `x-paysworn-signature: t=<unix>,v1=<hex>`. */
export function signWebhook(secret: string, body: string, t = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

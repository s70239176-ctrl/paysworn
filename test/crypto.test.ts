import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { masterKey, newToken, open, seal, signWebhook, tokenMatches } from "../src/service/crypto.js";

const key = masterKey("11".repeat(32));

describe("sealed key storage", () => {
  it("round-trips with the right binding", () => {
    const s = seal("0xsecret", "testnet:0xabc:payer", key);
    expect(s.startsWith("v1.")).toBe(true);
    expect(open(s, "testnet:0xabc:payer", key)).toBe("0xsecret");
  });
  it("refuses a ciphertext moved to another row", () => {
    const s = seal("0xsecret", "testnet:0xabc:payer", key);
    expect(() => open(s, "testnet:0xdef:payer", key)).toThrow();
    expect(() => open(s, "testnet:0xabc:converter", key)).toThrow();
  });
  it("refuses tampering and wrong keys", () => {
    const s = seal("0xsecret", "b", key);
    const flipped = s.slice(0, -2) + (s.at(-2) === "A" ? "B" : "A") + s.at(-1);
    expect(() => open(flipped, "b", key)).toThrow();
    expect(() => open(s, "b", masterKey("22".repeat(32)))).toThrow();
  });
  it("never repeats IVs", () => {
    expect(seal("x", "b", key)).not.toBe(seal("x", "b", key));
  });
  it("validates the master key", () => {
    expect(() => masterKey("abc")).toThrow();
    expect(() => masterKey(undefined)).toThrow();
  });
});

describe("registration tokens and webhook signatures", () => {
  it("matches only the issued token", () => {
    const { token, hash } = newToken();
    expect(tokenMatches(token, hash)).toBe(true);
    expect(tokenMatches(token + "x", hash)).toBe(false);
  });
  it("signs webhooks as t=…,v1=HMAC(t.body)", () => {
    const sig = signWebhook("whsec", '{"a":1}', 1700000000);
    expect(sig).toBe(`t=1700000000,v1=${createHmac("sha256", "whsec").update('1700000000.{"a":1}').digest("hex")}`);
  });
});

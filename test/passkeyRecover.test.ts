import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { candidatePublicKeys, recoverPasskeyPublicKey, verifiesAssertion, type WebAuthnAssertion } from "../src/passkeyRecover.js";

// A real P-256 key, signing exactly what a WebAuthn authenticator signs (ES256, DER signature).
function authenticator() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const flat = `0x${Buffer.from(jwk.x!, "base64url").toString("hex")}${Buffer.from(jwk.y!, "base64url").toString("hex")}` as const;
  const assert = (): WebAuthnAssertion => {
    const authenticatorData = new Uint8Array(Buffer.concat([randomBytes(32), Buffer.from([0x05, 0, 0, 0, 7])])); // rpIdHash, flags, counter
    const clientDataJSON = new Uint8Array(Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: randomBytes(32).toString("base64url"), origin: "https://paysworn.vercel.app" })));
    const signed = Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]);
    return { authenticatorData, clientDataJSON, signature: new Uint8Array(sign("sha256", signed, privateKey)) };
  };
  return { flat: flat.toLowerCase(), assert };
}

describe("passkey public-key recovery", () => {
  it("recovers the exact key from two assertions, across many keys (covers high-s signatures)", () => {
    for (let i = 0; i < 16; i++) {
      const a = authenticator();
      const first = a.assert(), second = a.assert();
      expect(candidatePublicKeys(first)).toContain(a.flat);
      expect(recoverPasskeyPublicKey(first, second)).toBe(a.flat);
    }
  }, 120_000);

  it("refuses assertions from two different passkeys", () => {
    const a = authenticator(), b = authenticator();
    expect(() => recoverPasskeyPublicKey(a.assert(), b.assert())).toThrow(/same passkey/);
  });

  it("verifies only the signing key", () => {
    const a = authenticator(), b = authenticator();
    const s = a.assert();
    expect(verifiesAssertion(s, a.flat as `0x${string}`)).toBe(true);
    expect(verifiesAssertion(s, b.flat as `0x${string}`)).toBe(false);
  });

  it("rejects a tampered assertion", () => {
    const a = authenticator();
    const s = a.assert();
    const tampered = { ...s, clientDataJSON: new Uint8Array([...s.clientDataJSON, 0x20]) };
    expect(verifiesAssertion(tampered, a.flat as `0x${string}`)).toBe(false);
  });
});

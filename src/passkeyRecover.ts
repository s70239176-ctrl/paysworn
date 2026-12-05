// Recovers a WebAuthn passkey's P-256 public key from its own signatures (browser-safe, no secrets).
//
// Why: an Altana passkey wallet is counterfactual until its first transaction. Until then its admin key is
// not in the onchain KeyStore, so the SDK's recoverFromPasskey() cannot rebuild the signer ("has no keys
// registered in KeyStore yet"), even though the passkey still controls the wallet. ECDSA lets us recover the
// signing key instead: one signature yields up to two candidate P-256 public keys, and a second signature
// from the same credential selects the one that verifies both.
//
// WebAuthn ES256 signs SHA-256(authenticatorData || SHA-256(clientDataJSON)), DER-encoded.
import { p256 } from "@noble/curves/p256";
import { bytesToHex, concat, sha256, type Hex } from "viem";

export interface WebAuthnAssertion {
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
  /** DER-encoded ECDSA signature, as returned in AuthenticatorAssertionResponse.signature. */
  signature: Uint8Array;
}

/** The 32-byte digest an ES256 authenticator signs for this assertion. */
export function assertionDigest(a: WebAuthnAssertion): Uint8Array {
  return sha256(concat([a.authenticatorData, sha256(a.clientDataJSON, "bytes")]), "bytes");
}

/** Every P-256 public key (flat x||y, no 0x04 prefix) that could have produced this signature. */
export function candidatePublicKeys(a: WebAuthnAssertion): Hex[] {
  const digest = assertionDigest(a);
  const sig = p256.Signature.fromDER(a.signature);
  const out: Hex[] = [];
  for (const bit of [0, 1, 2, 3]) {
    try {
      const point = sig.addRecoveryBit(bit).recoverPublicKey(digest);
      const flat = bytesToHex(point.toRawBytes(false).slice(1));
      if (!out.includes(flat)) out.push(flat);
    } catch { /* this recovery bit has no valid point */ }
  }
  return out;
}

/** True if `publicKey` (flat x||y) produced this assertion's signature. Accepts high-s, as WebAuthn may. */
export function verifiesAssertion(a: WebAuthnAssertion, publicKey: Hex): boolean {
  try {
    return p256.verify(p256.Signature.fromDER(a.signature), assertionDigest(a), `04${publicKey.slice(2)}`, { lowS: false });
  } catch { return false; }
}

/**
 * The credential's public key, from two assertions by the same passkey over different challenges.
 * Throws unless exactly one candidate verifies both, so a wrong key can never be returned silently.
 */
export function recoverPasskeyPublicKey(first: WebAuthnAssertion, second: WebAuthnAssertion): Hex {
  const matches = candidatePublicKeys(first).filter((k) => verifiesAssertion(first, k) && verifiesAssertion(second, k));
  if (matches.length !== 1) throw new Error(matches.length ? "the passkey's public key is ambiguous; try again" : "these two signatures don't come from the same passkey");
  return matches[0]!;
}

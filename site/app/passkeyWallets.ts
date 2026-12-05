// Passkey wallet sign-in that works for every Paysworn passkey wallet, including ones that have never sent a
// transaction. The SDK's recoverFromPasskey() reads the passkey's public key from the onchain KeyStore, which
// is only written by a wallet's first transaction; a wallet created and funded but not yet used could not be
// opened again after a page reload. Here the public key comes from the passkey itself (two signatures, see
// src/passkeyRecover.ts), and wallets this device created are remembered so later sign-ins need one prompt.
// Everything stored is public: wallet address, credential ID, public key. The private key never leaves the
// device's passkey store.
import { signerFromPasskey, type PasskeySigner } from "@altananetwork/sdk";
import { bytesToHex, getAddress, type Address, type Hex } from "viem";
import { recoverPasskeyPublicKey, type WebAuthnAssertion } from "../../src/passkeyRecover.js";

const STORE = "paysworn:passkeys";
interface Remembered { address: Address; id: string; publicKey: Hex; createdAt: number }

const remembered = (): Remembered[] => { try { return JSON.parse(localStorage.getItem(STORE) ?? "[]"); } catch { return []; } };
function remember(r: Remembered) {
  try { localStorage.setItem(STORE, JSON.stringify([...remembered().filter((x) => x.id !== r.id), r])); } catch { /* storage blocked: sign-in still works, with one more prompt */ }
}

/** Call right after createPasskeyWallet: lets this device reopen the wallet before its first transaction. */
export function rememberPasskeyWallet(address: Address, signer: PasskeySigner) {
  const c = signer.credential;
  if (c.kind !== "webauthn") return; // in-memory test keys can't be reopened anyway
  remember({ address: getAddress(address), id: c.id, publicKey: c.publicKey, createdAt: Date.now() });
}

/** A name the OS passkey list can tell apart: each Paysworn passkey opens a different wallet. */
export const passkeyName = () => `Paysworn · ${new Date().toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`;

async function assertion(allow?: ArrayBuffer) {
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: allow ? [{ type: "public-key", id: allow }] : [],
      userVerification: "preferred",
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("No passkey selected.");
  const r = cred.response as AuthenticatorAssertionResponse;
  const handle = r.userHandle ? new Uint8Array(r.userHandle) : undefined;
  if (!handle || handle.length !== 20) throw new Error("This passkey wasn't created by Paysworn, so it doesn't open a Paysworn wallet. Choose another one.");
  const a: WebAuthnAssertion = { authenticatorData: new Uint8Array(r.authenticatorData), clientDataJSON: new Uint8Array(r.clientDataJSON), signature: new Uint8Array(r.signature) };
  return { cred, a, address: getAddress(bytesToHex(handle)) };
}

/**
 * Opens the wallet of the passkey the user picks. One prompt if this device created it; otherwise a second
 * prompt with the same passkey, from which its public key is recovered exactly.
 */
export async function signInWithPasskey(onStep: (msg: string) => void): Promise<{ wallet: { address: Address }; signer: PasskeySigner; prompts: number }> {
  onStep("Choose your Paysworn passkey…");
  const first = await assertion();
  const known = remembered().find((r) => r.id === first.cred.id && getAddress(r.address) === first.address);
  if (known) return { wallet: { address: first.address }, signer: signerFromPasskey({ kind: "webauthn", id: known.id, publicKey: known.publicKey }), prompts: 1 };

  onStep("Confirm once more with the same passkey, so Paysworn can rebuild your wallet's key…");
  const second = await assertion(first.cred.rawId);
  if (second.address !== first.address) throw new Error("The second confirmation used a different passkey. Try again and choose the same one both times.");
  const publicKey = recoverPasskeyPublicKey(first.a, second.a);
  remember({ address: first.address, id: first.cred.id, publicKey, createdAt: Date.now() });
  return { wallet: { address: first.address }, signer: signerFromPasskey({ kind: "webauthn", id: first.cred.id, publicKey }), prompts: 2 };
}

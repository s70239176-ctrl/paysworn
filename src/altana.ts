// Altana wiring: the payer's non-custodial smart wallet, and Paysworn's two split session keys.
//
//   Converter session — may call ONLY the FX reactor's fill function. It swaps the wallet's dollars
//                       into local currency at a maker-signed price; output stays in the wallet.
//   Payer session     — may call ONLY PayeeLock.pay(uint256). Funds can only reach a pact's fixed payee.
//
// Neither session may call approve/transfer. The OWNER sets bounded allowances (to the reactor and to
// PayeeLock) in an admin action; those double as lifetime caps, and revoking a session can't leave a
// stray allowance behind. Each session also carries an onchain spend cap on the token it moves.
import {
  CELO,
  CELO_SEPOLIA,
  createClient,
  deserializeSession,
  serializeSession,
  signerFromPrivateKey,
  type SerializedSession,
  type Session,
} from "@altananetwork/sdk";
import type { Address, Hex } from "viem";
import { ATTRIBUTION_CODE, type NetworkConfig } from "./config.js";
import { readKey } from "./chain.js";

export function altanaClient(net: NetworkConfig) {
  return createClient({
    chains: [net.name === "mainnet" ? CELO : CELO_SEPOLIA],
    appCode: [ATTRIBUTION_CODE], // relay-submitted intents carry "altana,<our code>"
    agentIdentity: false, // our agent's ERC-8004 identity is registered explicitly by the operator
  });
}

export function adminSigner(net: NetworkConfig) {
  return signerFromPrivateKey(readKey(net.keyEnv.altanaAdmin));
}

export async function payerWallet(net: NetworkConfig) {
  const client = altanaClient(net);
  const signer = adminSigner(net);
  const wallet = await client.createWallet({ signer }); // counterfactual: no chain I/O, same address everywhere
  return { client, signer, wallet };
}

export type SessionRole = "converter" | "payer";

export interface SessionPolicy {
  /** The one call this session may make. */
  call: { to: Address; signature: string };
  /** Onchain spend cap on the token this session moves. */
  spend: { token: Address; limit: bigint; period: "day" | "week" | "month" };
  /** Unix seconds. */
  expiry: number;
}

export function sessionPermissions(policy: SessionPolicy) {
  return {
    calls: [{ to: policy.call.to, signature: policy.call.signature }],
    spend: [{ token: policy.spend.token, limit: policy.spend.limit, period: policy.spend.period }],
  };
}

/** Persist a session via the SDK's serializer (never JSON.stringify the raw Session). The session's
 * private key is stored separately, in .env. */
export const saveSession = (s: Session) =>
  JSON.stringify(serializeSession(s), (_, v) => (typeof v === "bigint" ? v.toString() : v), 2);
export const loadSession = (json: string, sessionKey: Hex): Session =>
  deserializeSession(JSON.parse(json) as SerializedSession, signerFromPrivateKey(sessionKey));

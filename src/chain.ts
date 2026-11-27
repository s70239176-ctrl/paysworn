// Clients for the active network. The wallet client is extended with the ERC-8021 attribution tag
// at construction time, so every sendTransaction / writeContract it makes is tagged — no call site
// can forget (the failure mode the Celo attribution guide warns about).
import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { withAttribution, verifyTx } from "@celo/attribution-tags";
import { activeNetwork, ATTRIBUTION_CODE, type NetworkConfig } from "./config.js";

export function readKey(envName: string): Hex {
  const v = process.env[envName]?.trim();
  if (!v || !/^0x[0-9a-fA-F]{64}$/.test(v)) throw new Error(`${envName} missing or malformed in .env`);
  return v as Hex;
}

export function publicClient(net: NetworkConfig = activeNetwork()) {
  return createPublicClient({ chain: net.chain, transport: http(net.rpcUrl) });
}

/** A wallet client for `envName`'s key whose every transaction carries ATTRIBUTION_CODE. */
export function taggedWalletClient(envName: string, net: NetworkConfig = activeNetwork()) {
  const account = privateKeyToAccount(readKey(envName));
  return createWalletClient({ account, chain: net.chain, transport: http(net.rpcUrl) }).extend(
    withAttribution(ATTRIBUTION_CODE),
  );
}

/**
 * UNTAGGED client — use ONLY to send plain CELO to an Altana (EIP-7702) wallet. Once delegated, the
 * account treats any calldata as a function call, so a value transfer carrying the ERC-8021 suffix as
 * data reverts (observed on Celo Sepolia: 0x3c10b94e). Funding isn't product flow, so it needn't count.
 */
export function plainWalletClient(envName: string, net: NetworkConfig = activeNetwork()) {
  const account = privateKeyToAccount(readKey(envName));
  return createWalletClient({ account, chain: net.chain, transport: http(net.rpcUrl) });
}

/** Decodes the attribution codes from a mined tx; throws if our code isn't among them. */
export async function assertTagged(hash: Hex, net: NetworkConfig = activeNetwork()) {
  const result = await verifyTx({ client: publicClient(net), hash });
  if (!result?.codes.includes(ATTRIBUTION_CODE)) {
    throw new Error(`tx ${hash} is NOT tagged with ${ATTRIBUTION_CODE}: ${JSON.stringify(result)}`);
  }
  return result;
}

export const txUrl = (hash: string, net: NetworkConfig = activeNetwork()) => `${net.explorer}/tx/${hash}`;

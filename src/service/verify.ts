// Before the agent accepts a pact, it proves the setup from the chain — nothing the browser says is
// trusted. Registration is refused (with every failed check listed) unless:
//   - the pact exists, is active, belongs to this wallet, and pays a supported local currency;
//   - the wallet's Altana account holds BOTH of our session keys, unexpired and not admin;
//   - Converter may call reactor.<swap>; Payer may call PayeeLock.pay(uint256);
//   - neither key may call the dollar or local token directly, nor "any target";
//   - each key carries an onchain spend cap on the token it moves.
import { getAddress, toFunctionSelector, type Address, type Hex } from "viem";
import { getKeys, keyHashForSessionOrKey, type Session } from "@altananetwork/sdk";
import type { NetworkConfig } from "../config.js";
import { publicClient } from "../chain.js";
import { accountAbi, payeeLockAbi } from "../agent.js";
import type { Resources } from "../resources.js";

const ANY_TARGET = "0x3232323232323232323232323232323232323232";
const PAY_SELECTOR = toFunctionSelector("function pay(uint256)");

export interface Permission { to: Address; selector: Hex }
export const decodePacked = (w: Hex): Permission => ({ to: getAddress(`0x${w.slice(2, 42)}`), selector: `0x${w.slice(-8)}` as Hex });

/** Pure part of the check (unit-tested): what a key's permissions must and must not contain. */
export function checkPermissions(role: "converter" | "payer", perms: Permission[], res: Pick<Resources, "reactor" | "payeeLock" | "dollar" | "local" | "swapSignature">): string[] {
  const problems: string[] = [];
  const want = role === "converter"
    ? { to: getAddress(res.reactor), selector: toFunctionSelector(`function ${res.swapSignature}`) }
    : { to: getAddress(res.payeeLock), selector: PAY_SELECTOR };
  if (!perms.some((p) => p.to === want.to && p.selector.toLowerCase() === want.selector.toLowerCase()))
    problems.push(`${role} key may not call ${want.to} ${want.selector} (its one job)`);
  const tokens = [getAddress(res.dollar.address), getAddress(res.local.address)];
  for (const p of perms) {
    if (p.to.toLowerCase() === ANY_TARGET) problems.push(`${role} key may call ANY contract — refused`);
    if (tokens.includes(p.to)) problems.push(`${role} key may call a token contract directly (${p.to}) — refused`);
  }
  return problems;
}

export async function verifyRegistration(args: {
  net: NetworkConfig; res: Resources; wallet: Address; pactId: bigint; converter: Session; payer: Session;
}): Promise<{ problems: string[]; payee?: Address; amountPerPayment?: bigint; expiry?: number;
  keys: Partial<Record<"converter" | "payer", { expiry: number; caps: { token: Address; limit: bigint; period: number }[] }>> }> {
  const { net, res, wallet, pactId } = args;
  const pc = publicClient(net);
  const problems: string[] = [];
  const keyInfo: Partial<Record<"converter" | "payer", { expiry: number; caps: { token: Address; limit: bigint; period: number }[] }>> = {};
  const now = Number((await pc.getBlock()).timestamp);

  for (const [role, s] of [["converter", args.converter], ["payer", args.payer]] as const)
    if (getAddress(s.walletAddress) !== getAddress(wallet)) problems.push(`${role} session is for ${s.walletAddress}, not ${wallet}`);

  let pact;
  try { pact = await pc.readContract({ address: res.payeeLock, abi: payeeLockAbi, functionName: "pact", args: [pactId] }); }
  catch { return { problems: [...problems, `pact #${pactId} does not exist`], keys: keyInfo }; }
  if (getAddress(pact.payer) !== getAddress(wallet)) problems.push(`pact #${pactId} is paid by ${pact.payer}, not ${wallet}`);
  if (getAddress(pact.token) !== getAddress(res.local.address)) problems.push(`pact pays ${pact.token}, not ${res.local.symbol}`);
  if (pact.cancelled) problems.push("pact is cancelled");
  if (Number(pact.expiry) <= now) problems.push("pact has expired");

  let keys: readonly { expiry: number; isSuperAdmin: boolean }[] = [], hashes: readonly Hex[] = [];
  try { ({ keys, keyHashes: hashes } = await getKeys(pc as never, wallet)); }
  catch { problems.push(`${wallet} is not an Altana account on ${net.name}`); }

  for (const [role, s, token] of [["converter", args.converter, res.dollar], ["payer", args.payer, res.local]] as const) {
    const kh = keyHashForSessionOrKey(s);
    const i = hashes.findIndex((h) => h.toLowerCase() === kh.toLowerCase());
    if (i < 0) { problems.push(`${role} key is not authorised on the wallet (grant it first)`); continue; }
    const k = keys[i]!;
    if (k.isSuperAdmin) problems.push(`${role} key is an ADMIN key — refused`);
    if (k.expiry !== 0 && k.expiry <= now) problems.push(`${role} key has expired`);
    if (k.expiry === 0) problems.push(`${role} key never expires — Paysworn requires an expiry`);
    const [packed, spends] = await Promise.all([
      pc.readContract({ address: wallet, abi: accountAbi, functionName: "canExecutePackedInfos", args: [kh] }),
      pc.readContract({ address: wallet, abi: accountAbi, functionName: "spendInfos", args: [kh] }),
    ]);
    problems.push(...checkPermissions(role, packed.map(decodePacked), res));
    keyInfo[role] = { expiry: k.expiry, caps: spends.map((x) => ({ token: getAddress(x.token), limit: x.limit, period: Number(x.period) })) };
    if (!spends.some((x) => x.token.toLowerCase() === token.address.toLowerCase() && x.limit > 0n))
      problems.push(`${role} key has no onchain spend cap on ${token.symbol}`);
  }
  return { problems, payee: pact.payee, amountPerPayment: pact.amountPerPayment, expiry: Number(pact.expiry), keys: keyInfo };
}

// Payer onboarding, shared by the browser app (web/app) and the end-to-end test — browser-safe (no Node
// APIs). Steps, each a single owner action:
//   1. owner setup     ONE intent: bounded allowances (dollar → FX reactor, local → PayeeLock) + createPact
//   2. prepare         the agent service generates the two session keys; we receive PUBLIC keys only
//   3. grant           the owner grants Converter + Payer sessions to those public keys (caps, allowlist, expiry)
//   4. register        hand the key-free sessions + policy to the agent, which verifies all of it onchain
import { encodeFunctionData, parseAbi, parseEventLogs, type Address, type Hex, type PublicClient } from "viem";
import { publicKeyToAddress } from "viem/accounts";
import { NATIVE_TOKEN, serializeSession, type GrantSessionResult, type Signer } from "@altananetwork/sdk";

export interface NetworkInfo {
  chainId: number; payeeLock: Address; reactor: Address; swapSignature: string; approveNeedsReset: boolean;
  dollar: { address: Address; symbol: string; decimals: number };
  locals: { symbol: string; address: Address; decimals: number }[];
}

export interface PactParams {
  payee: Address;
  local: { symbol: string; address: Address; decimals: number };
  amountPerPayment: bigint; // local atomic
  intervalSeconds: number;
  durationDays: number;
  payments: number; // budgeted payments (lifetime cap)
  dollarsPerPaymentEstimate: bigint; // USD atomic at the live rate (for budgets/caps)
}

const erc20 = parseAbi(["function approve(address,uint256) returns (bool)", "function allowance(address,address) view returns (uint256)"]);
const lockAbi = parseAbi([
  "function createPact(address payee,address token,uint128 amountPerPayment,uint32 minInterval,uint64 expiry) returns (uint256)",
  "function cancelPact(uint256 pactId)",
  "event PactCreated(uint256 indexed pactId,address indexed payer,address indexed payee,address token,uint256 amountPerPayment,uint256 minInterval,uint256 expiry)",
]);
const PERIOD_SECONDS = { hour: 3600, day: 86_400, week: 7 * 86_400, month: 31 * 86_400 } as const;
export type CapPeriod = keyof typeof PERIOD_SECONDS;

/** Smallest UTC spend period that covers one interval, and how many payments can fall inside it. */
export function capPeriodFor(intervalSeconds: number): { period: CapPeriod; paymentsPerPeriod: bigint } {
  for (const p of ["hour", "day", "week", "month"] as const)
    if (PERIOD_SECONDS[p] >= intervalSeconds) return { period: p, paymentsPerPeriod: BigInt(Math.ceil(PERIOD_SECONDS[p] / intervalSeconds)) };
  return { period: "month", paymentsPerPeriod: 1n };
}

/** Everything the owner will sign, derived from the pact parameters. */
export function plan(net: NetworkInfo, p: PactParams, nowS = Math.floor(Date.now() / 1000)) {
  const expiry = nowS + p.durationDays * 86_400;
  const { period, paymentsPerPeriod } = capPeriodFor(p.intervalSeconds);
  const headroom = (x: bigint) => (x * 110n) / 100n; // rates move; +10%
  const min = (a: bigint, b: bigint) => (a < b ? a : b);
  const payBudget = p.amountPerPayment * BigInt(p.payments);
  const convertBudget = headroom(p.dollarsPerPaymentEstimate * BigInt(p.payments));
  return {
    expiry,
    payBudget,
    convertBudget,
    // A key is never allowed more per period than the pact could spend in its whole life.
    converter: {
      calls: [{ to: net.reactor, signature: net.swapSignature }],
      spend: [{ token: net.dollar.address, limit: min(headroom(p.dollarsPerPaymentEstimate * paymentsPerPeriod), convertBudget), period }],
    },
    payer: {
      calls: [{ to: net.payeeLock, signature: "pay(uint256)" }],
      spend: [{ token: p.local.address, limit: min(p.amountPerPayment * paymentsPerPeriod, payBudget), period }],
    },
    period,
  };
}

/** Step 1 calls: bounded allowances (USD₮-style tokens reset to 0 first) + createPact. */
export async function ownerSetupCalls(pc: PublicClient, net: NetworkInfo, wallet: Address, p: PactParams, pl: ReturnType<typeof plan>) {
  const approve = async (token: Address, spender: Address, value: bigint) => {
    const cur = await pc.readContract({ address: token, abi: erc20, functionName: "allowance", args: [wallet, spender] });
    const calls: { to: Address; data: Hex }[] = [];
    if (net.approveNeedsReset && cur > 0n) calls.push({ to: token, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [spender, 0n] }) });
    calls.push({ to: token, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [spender, value] }) });
    return calls;
  };
  return [
    ...(await approve(net.dollar.address, net.reactor, pl.convertBudget)),
    ...(await approve(p.local.address, net.payeeLock, pl.payBudget)),
    { to: net.payeeLock, data: encodeFunctionData({ abi: lockAbi, functionName: "createPact", args: [p.payee, p.local.address, p.amountPerPayment, p.intervalSeconds, BigInt(pl.expiry)] }) },
  ];
}

/**
 * Change payee, step 1 (one owner intent): cancel the old pact and set up the new one (bounded allowances +
 * createPact), atomically. The new pact must fit the agent keys already granted: same local token, at most the
 * old amount per payment (the Payer key's cap), and ending before the keys expire.
 */
export async function changePayeeCalls(pc: PublicClient, net: NetworkInfo, wallet: Address, fromPactId: bigint, p: PactParams, pl: ReturnType<typeof plan>) {
  return [
    { to: net.payeeLock, data: encodeFunctionData({ abi: lockAbi, functionName: "cancelPact", args: [fromPactId] }) },
    ...(await ownerSetupCalls(pc, net, wallet, p, pl)),
  ];
}

/** Longest whole-day duration for a new pact that still ends before keys expiring at `keyExpiry`. */
export const daysUntil = (keyExpiry: number, nowS = Math.floor(Date.now() / 1000)) => Math.floor((keyExpiry - nowS) / 86_400);

export function pactIdFromReceipt(logs: Parameters<typeof parseEventLogs>[0]["logs"]): bigint {
  const [ev] = parseEventLogs({ abi: lockAbi, logs, eventName: "PactCreated" });
  if (!ev) throw new Error("no PactCreated event in the setup transaction");
  return ev.args.pactId;
}

/** A signer that carries only a PUBLIC key — enough to grant a session to a key the agent holds. */
export function publicOnlySigner(publicKey: Hex): Signer {
  return {
    type: "privateKey",
    address: publicKeyToAddress(publicKey),
    publicKey,
    async signDigest() { throw new Error("public-only signer: the agent service holds this key"); },
  };
}

/**
 * Before asking for signatures: what granting BOTH sessions will cost in native CELO (relay fees +
 * Keystore registrations), from the relay's own quote. Conservative: quoting the second grant before the
 * first lands can count the wallet's one-time admin registration twice.
 */
export async function quoteGrantCost(args: {
  client: { quoteGrantSession: (o: never) => Promise<{ lines: { needed: bigint; feeToken: Address; fee?: bigint }[]; balances: { token: Address; balance: bigint }[] }> };
  wallet: unknown; signer: Signer; prep: { converter: { publicKey: Hex }; payer: { publicKey: Hex } };
  pl: ReturnType<typeof plan>; feeCapWei: bigint;
}): Promise<{ neededWei: bigint; haveWei: bigint; enough: boolean }> {
  const q = (role: "converter" | "payer") => args.client.quoteGrantSession({
    wallet: args.wallet, signer: args.signer, permissions: args.pl[role], expiry: args.pl.expiry,
    sessionSigner: publicOnlySigner(args.prep[role].publicKey), feeToken: NATIVE_TOKEN, feeSpendLimit: args.feeCapWei,
  } as never);
  const [a, b] = await Promise.all([q("converter"), q("payer")]);
  const native = (lines: { needed: bigint }[]) => lines.reduce((s, l) => s + l.needed, 0n);
  const neededWei = native(a.lines) + native(b.lines);
  const haveWei = a.balances.find((x) => x.token.toLowerCase() === NATIVE_TOKEN.toLowerCase())?.balance ?? 0n;
  return { neededWei, haveWei, enough: haveWei >= neededWei };
}

/**
 * What stopping costs: the relay fee to revoke the Payer key, in CELO. Revokes must name the fee token: left
 * unset, the relay charges "whichever accepted token the wallet holds", which on a wallet holding USD₮ and the
 * local token can be one it can't cover (seen on Celo Sepolia as "Quote has asset deficits").
 */
export async function quoteRevokeCost(args: {
  client: { quoteRevokeSession: (o: never) => Promise<{ lines: { needed: bigint }[]; balances: { token: Address; balance: bigint }[]; complete: boolean }> };
  wallet: unknown; signer: Signer; session: Hex;
}): Promise<{ neededWei: bigint; haveWei: bigint; enough: boolean; complete: boolean }> {
  const q = await args.client.quoteRevokeSession({ wallet: args.wallet, signer: args.signer, session: args.session, feeToken: NATIVE_TOKEN } as never);
  const neededWei = q.lines.reduce((s, l) => s + l.needed, 0n);
  const haveWei = q.balances.find((x) => x.token.toLowerCase() === NATIVE_TOKEN.toLowerCase())?.balance ?? 0n;
  return { neededWei, haveWei, enough: haveWei >= neededWei, complete: q.complete };
}

/** Stop payments: revoke the Payer key, paying the relay fee in CELO (see quoteRevokeCost). */
export function revokePayer<R>(args: { client: { revokeSession: (o: never) => Promise<R> }; wallet: unknown; signer: Signer; session: Hex }): Promise<R> {
  return args.client.revokeSession({ wallet: args.wallet, signer: args.signer, session: args.session, feeToken: NATIVE_TOKEN } as never);
}

/** Step 3: grant both sessions (two owner signatures). Fees in CELO, capped per day. */
export async function grantBoth(args: {
  client: { grantSession: (o: never) => Promise<GrantSessionResult> };
  wallet: unknown; signer: Signer; prep: { converter: { publicKey: Hex }; payer: { publicKey: Hex } };
  pl: ReturnType<typeof plan>; feeCapWei: bigint; onStatus?: (role: string, s: string) => void;
}) {
  const grant = (role: "converter" | "payer") => args.client.grantSession({
    wallet: args.wallet, signer: args.signer, permissions: args.pl[role], expiry: args.pl.expiry,
    sessionSigner: publicOnlySigner(args.prep[role].publicKey), feeToken: NATIVE_TOKEN, feeSpendLimit: args.feeCapWei,
    onStatus: (s: string) => args.onStatus?.(role, s),
  } as never);
  const converter = await grant("converter");
  if (converter.status !== "granted") throw new Error(`Converter grant failed: ${JSON.stringify(converter.legs)}`);
  const payer = await grant("payer");
  if (payer.status !== "granted") throw new Error(`Payer grant failed: ${JSON.stringify(payer.legs)}`);
  const ser = (s: GrantSessionResult) => JSON.parse(JSON.stringify(serializeSession(s), (_, v) => (typeof v === "bigint" ? v.toString() : v)));
  return { converter, payer, converterSession: ser(converter), payerSession: ser(payer) };
}

async function api<T>(base: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${base}${path}`, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = (await res.json().catch(() => ({}))) as T & { error?: string; details?: unknown };
  if (!res.ok) throw new Error(`${j.error ?? res.status}${j.details ? `: ${JSON.stringify(j.details)}` : ""}`);
  return j;
}
/** Local testnet rehearsals only (the public site is Celo mainnet only): the agent service's test faucet. */
export const fundTestnet = (base: string, wallet: Address) => api<{ ok: true; tUSD: number; celo: number }>(base, "/api/v1/testnet/fund", { wallet });

export const agentApi = {
  config: (base: string) => api<Record<string, NetworkInfo & { proofUrl: string; policyDefaults: { windowSeconds: number }; sessionFeeCapCelo: string; explorer: string; rpcUrl: string }>>(base, "/api/v1/config"),
  rates: (base: string, network: string, local: string, amount: number) =>
    api<{ dollarsNeeded: number; rate: number; reference: { rate: number; source: string; kind: string; vsReferencePct: number } | null }>(base, `/api/v1/rates?network=${network}&local=${local}&amount=${amount}`),
  prepare: (base: string, network: string, wallet: Address) =>
    api<{ token: string; converter: { publicKey: Hex; address: Address }; payer: { publicKey: Hex; address: Address } }>(base, "/api/v1/sessions/prepare", { network, wallet }),
  /** Change payee, step 2: the agent moves its keys from the cancelled pact to the new one, after checking onchain. */
  handover: (base: string, body: { network: string; fromPactId: string; toPactId: string; policy?: unknown; baselineCostPct?: number }) =>
    api<{ ok: true; pactId: string; replaced: string; proofUrl: string }>(base, "/api/v1/pacts/handover", body),
  register: (base: string, body: unknown) => api<{ ok: true; pactId: string; proofUrl: string; webhookSecret?: string }>(base, "/api/v1/pacts/register", body),
  pact: (base: string, network: string, pactId: string) => api<{ status: string; events: { type: string; message: string; tx: string | null; t: number }[]; receipts: Record<string, unknown>[]; nextCheckAt: number; lastDecision: string | null }>(base, `/api/v1/pacts/${network}/${pactId}`),
};

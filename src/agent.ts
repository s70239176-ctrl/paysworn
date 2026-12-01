// The Paysworn agent for one pact: snapshot → decide (pure engine) → act.
//
// snapshot  every chain read the engine needs (pact, balances, the owner's budgets, both keys' remaining
//           onchain caps and when they reset) + a FREE indicative quote for the current shortfall.
// decide    src/engine.ts — pay window, optimal stopping, owner's target/floor, limits.
// act       convert with a FIRM quote, re-checked against the same limits (a firm price can differ from
//           the preview), then pay. Every transaction is a relayed intent from the payer's own wallet and
//           is verified to carry our attribution tag.
import { encodeFunctionData, parseAbi, type Address, type Hex } from "viem";
import type { Session } from "@altananetwork/sdk";
import type { NetworkConfig } from "./config.js";
import { assertTagged, publicClient } from "./chain.js";
import { altanaClient } from "./altana.js";
import { decide, type Decision, type Observation, type PactView, type Policy, type Snapshot } from "./engine.js";
import { nextPeriodStart } from "./periods.js";
import type { Resources } from "./resources.js";
import { NoQuoteError } from "./textile.js";

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
]);
export const payeeLockAbi = parseAbi([
  "struct Pact { address payer; address payee; address token; uint128 amountPerPayment; uint32 minInterval; uint64 expiry; uint64 lastPaidAt; uint32 paymentsMade; bool cancelled; }",
  "function pact(uint256) view returns (Pact)",
  "function isPayableNow(uint256) view returns (bool)",
  "function pay(uint256)",
  "event PactPaid(uint256 indexed pactId, address indexed payee, uint256 amount, uint256 paymentNumber)",
]);
export const accountAbi = parseAbi([
  "function spendInfos(bytes32) view returns ((address token,uint8 period,uint256 limit,uint256 spent,uint256 lastUpdated,uint256 currentSpent,uint256 current)[])",
  "function canExecutePackedInfos(bytes32) view returns (bytes32[])",
]);

export interface AgentContext {
  net: NetworkConfig;
  res: Resources;
  wallet: Address;
  pactId: bigint;
  converter: Session;
  payer: Session;
  converterKeyHash: Hex;
  payerKeyHash: Hex;
  /** When Paysworn started managing this pact (the first payment is due from here). */
  startAt: number;
  /** False once the owner has revoked the Converter key: the agent may still pay from local balance. */
  converterActive?: boolean;
  /** Minimum native CELO before acting (relay fees). Default: 0.1 on testnet, 0.05 on mainnet. */
  minFeeBalance?: bigint;
  log?: (msg: string) => void;
}

export interface ConversionResult { amountIn: bigint; amountOut: bigint; tx: Hex; ref: string; venue: string }
export interface TickResult {
  decision: Decision;
  snapshot: Snapshot;
  pact: PactView & { payee: Address; token: Address };
  observedRate?: number;
  converted?: ConversionResult;
  paidTx?: Hex;
  error?: string;
}

/** Remaining amount of `token` the key may still move this period (min over its caps) and when it resets. */
export async function capState(net: NetworkConfig, wallet: Address, keyHash: Hex, token: Address, now: number) {
  const infos = await publicClient(net).readContract({ address: wallet, abi: accountAbi, functionName: "spendInfos", args: [keyHash] });
  const caps = infos.filter((i) => i.token.toLowerCase() === token.toLowerCase());
  if (!caps.length) return { left: null as bigint | null, resetAt: null as number | null };
  let left: bigint | null = null, resetAt: number | null = null;
  for (const c of caps) {
    const l = c.limit > c.currentSpent ? c.limit - c.currentSpent : 0n;
    if (left === null || l < left) { left = l; resetAt = nextPeriodStart(now, c.period); }
  }
  return { left, resetAt };
}

export const toRate = (localAtomic: bigint, localDecimals: number, dollarsAtomic: bigint) =>
  Number(localAtomic) / 10 ** localDecimals / (Number(dollarsAtomic) / 1e6);

export async function snapshot(ctx: AgentContext) {
  const { net, res, wallet, pactId } = ctx;
  const pc = publicClient(net);
  const [p, payableNow, block] = await Promise.all([
    pc.readContract({ address: res.payeeLock, abi: payeeLockAbi, functionName: "pact", args: [pactId] }),
    pc.readContract({ address: res.payeeLock, abi: payeeLockAbi, functionName: "isPayableNow", args: [pactId] }),
    pc.getBlock(),
  ]);
  if (p.payer.toLowerCase() !== wallet.toLowerCase()) throw new Error(`pact #${pactId} belongs to ${p.payer}, not ${wallet}`);
  if (p.token.toLowerCase() !== res.local.address.toLowerCase()) throw new Error(`pact #${pactId} pays ${p.token}, not ${res.local.symbol}`);
  const now = Number(block.timestamp);
  const [feeBalance, localBalance, budgetLeft, dollarBalance, conversionBudgetLeft, payCap, convCap] = await Promise.all([
    pc.getBalance({ address: wallet }),
    pc.readContract({ address: res.local.address, abi: erc20Abi, functionName: "balanceOf", args: [wallet] }),
    pc.readContract({ address: res.local.address, abi: erc20Abi, functionName: "allowance", args: [wallet, res.payeeLock] }),
    pc.readContract({ address: res.dollar.address, abi: erc20Abi, functionName: "balanceOf", args: [wallet] }),
    pc.readContract({ address: res.dollar.address, abi: erc20Abi, functionName: "allowance", args: [wallet, res.reactor] }),
    capState(net, wallet, ctx.payerKeyHash, res.local.address, now),
    capState(net, wallet, ctx.converterKeyHash, res.dollar.address, now),
  ]);
  const pact = {
    amountPerPayment: p.amountPerPayment, minInterval: p.minInterval, lastPaidAt: Number(p.lastPaidAt), expiry: Number(p.expiry),
    cancelled: p.cancelled, startAt: ctx.startAt, payee: p.payee, token: p.token,
  };
  const shortfall = p.amountPerPayment > localBalance ? p.amountPerPayment - localBalance : 0n;
  let quote: Snapshot["quote"];
  if (shortfall > 0n && payableNow) {
    const pv = await res.venue.preview({ sellToken: res.dollar.address, buyToken: res.local.address, amountOut: shortfall }).catch(() => undefined);
    if (pv && pv.dollarsNeeded > 0n) quote = { dollarsNeeded: pv.dollarsNeeded, rate: toRate(shortfall, res.local.decimals, pv.dollarsNeeded) };
  }
  const snap: Snapshot = {
    now, payableNow, localBalance, budgetLeft, payerCapLeft: payCap.left, payerCapResetAt: payCap.resetAt,
    dollarBalance, conversionBudgetLeft, converterCapLeft: convCap.left, converterCapResetAt: convCap.resetAt, quote,
    // The fee floor is also a reserve for the owner: stopping (revoking the Payer key) is a relayed intent paid
    // in CELO, measured at about 0.39 S-CELO for a passkey wallet on Celo Sepolia. The agent never spends below
    // it, so the owner can always afford to stop. Mainnet relay fees are far lower; re-check with the budget script.
    feeBalance, minFeeBalance: ctx.minFeeBalance ?? (net.name === "testnet" ? 5n * 10n ** 17n : 5n * 10n ** 16n),
  };
  return { pact, snap, shortfall };
}

/** Firm quote → re-check every limit against the FIRM price → execute via the Converter session. */
export async function convert(ctx: AgentContext, shortfall: bigint, snap: Snapshot): Promise<ConversionResult> {
  const { net, res, wallet } = ctx;
  let quote;
  for (let attempt = 1; ; attempt++) {
    try { quote = await res.venue.quoteExactOut({ taker: wallet, sellToken: res.dollar.address, buyToken: res.local.address, amountOut: shortfall }); break; }
    catch (e) {
      if (!(e instanceof NoQuoteError) || attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, e.retryAfterMs ?? 2000 * attempt));
    }
  }
  const tooMuch =
    quote.amountIn > snap.dollarBalance ? "wallet dollar balance" :
    quote.amountIn > snap.conversionBudgetLeft ? "owner's conversion budget" :
    snap.converterCapLeft !== null && quote.amountIn > snap.converterCapLeft ? "Converter key's cap" :
    quote.deadline - Date.now() / 1000 < 20 ? "time left on the quote" : null;
  if (tooMuch) {
    if (quote.rfqId && quote.claimToken && "cancel" in res.venue) await (res.venue as { cancel: (a: string, b: string) => Promise<void> }).cancel(quote.rfqId, quote.claimToken).catch(() => {});
    throw new Error(`firm quote (${Number(quote.amountIn) / 1e6} dollars) exceeds the ${tooMuch}; not sent`);
  }
  const r = await altanaClient(net).execute({ session: ctx.converter, calls: [quote.call] });
  if (r.status !== "CONFIRMED" || !r.transactionHash) throw new Error(`conversion not confirmed: ${r.status} ${r.statusCode ?? ""}`);
  await assertTagged(r.transactionHash, net);
  if (quote.rfqId && quote.claimToken && res.venue.submit)
    await res.venue.submit(quote.rfqId, quote.claimToken, r.transactionHash).catch((e: Error) => ctx.log?.(`Textile submit failed (fills are reconciled anyway): ${e.message}`));
  return { amountIn: quote.amountIn, amountOut: quote.amountOut, tx: r.transactionHash, ref: quote.ref, venue: quote.venue };
}

export async function pay(ctx: AgentContext): Promise<Hex> {
  const r = await altanaClient(ctx.net).execute({
    session: ctx.payer,
    calls: [{ to: ctx.res.payeeLock, data: encodeFunctionData({ abi: payeeLockAbi, functionName: "pay", args: [ctx.pactId] }) }],
  });
  if (r.status !== "CONFIRMED" || !r.transactionHash) throw new Error(`payment not confirmed: ${r.status} ${r.statusCode ?? ""}`);
  await assertTagged(r.transactionHash, ctx.net);
  return r.transactionHash;
}

/** One agent tick: snapshot, decide, and carry out the decision (convert, then pay in the same tick). */
export async function tick(ctx: AgentContext, policy: Policy, observations: Observation[]): Promise<TickResult> {
  const { pact, snap, shortfall } = await snapshot(ctx);
  const decision = decide(pact, policy, snap, observations);
  const out: TickResult = { decision, snapshot: snap, pact, observedRate: snap.quote?.rate };
  try {
    if (decision.action === "convert" && ctx.converterActive === false) {
      out.error = "the owner revoked the Converter key, so the agent can't buy local currency; pay from existing balance only";
    } else if (decision.action === "convert") {
      out.converted = await convert(ctx, shortfall, snap);
      out.paidTx = await pay(ctx); // the cap/budget checks that allowed conversion also cover this payment
    } else if (decision.action === "pay") {
      out.paidTx = await pay(ctx);
    }
  } catch (e) {
    out.error = (e as Error).message.split("\n")[0];
  }
  return out;
}

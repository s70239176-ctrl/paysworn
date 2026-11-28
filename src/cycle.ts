// One Paysworn pay cycle — the agent's decision logic, shared by testnet and mainnet.
//
//   1. Is the pact due? (PayeeLock rules: not cancelled/expired, interval elapsed)
//   2. Payer key: does today's onchain cap still cover one payment? Owner budget left?
//   3. Shortfall: convert ONLY what the wallet is missing for this payment (exact-output quote).
//   4. Before converting, the quote must fit EVERY limit: Converter's remaining onchain cap, the
//      owner-set allowance to the reactor, the wallet's dollar balance, and the time left on the quote.
//   5. Convert (Converter session), then pay (Payer session). Every tx is a relayed, tagged intent.
// Any "no" stops the cycle with a reason instead of sending something that would fail or overspend.
import { encodeFunctionData, parseAbi, type Address, type Hex } from "viem";
import type { Session } from "@altananetwork/sdk";
import type { NetworkConfig } from "./config.js";
import { assertTagged, publicClient, txUrl } from "./chain.js";
import { altanaClient } from "./altana.js";
import type { Resources } from "./resources.js";
import { NoQuoteError } from "./textile.js";

const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)"]);
const lockAbi = parseAbi([
  "struct Pact { address payer; address payee; address token; uint128 amountPerPayment; uint32 minInterval; uint64 expiry; uint64 lastPaidAt; uint32 paymentsMade; bool cancelled; }",
  "function pact(uint256) view returns (Pact)",
  "function isPayableNow(uint256) view returns (bool)",
  "function pay(uint256)",
]);
const spendAbi = parseAbi([
  "function spendInfos(bytes32) view returns ((address token,uint8 period,uint256 limit,uint256 spent,uint256 lastUpdated,uint256 currentSpent,uint256 current)[])",
]);

export type CycleOutcome =
  | { status: "paid"; converted?: { amountIn: bigint; amountOut: bigint; tx: Hex; ref: string }; paidTx: Hex }
  | { status: "skipped"; reason: string };

/** Remaining amount of `token` this key may still move in its current period (min over its caps). */
async function remainingCap(net: NetworkConfig, wallet: Address, keyHash: Hex, token: Address): Promise<bigint | null> {
  const infos = await publicClient(net).readContract({ address: wallet, abi: spendAbi, functionName: "spendInfos", args: [keyHash] });
  const caps = infos.filter((i) => i.token.toLowerCase() === token.toLowerCase());
  if (!caps.length) return null; // no cap on this token (Paysworn never grants that, but don't assume)
  return caps.reduce((m, c) => { const left = c.limit > c.currentSpent ? c.limit - c.currentSpent : 0n; return m === null || left < m ? left : m; }, null as bigint | null);
}

export async function runCycle(args: {
  net: NetworkConfig; res: Resources; wallet: Address; pactId: bigint;
  converter: Session; payer: Session; converterKeyHash: Hex; payerKeyHash: Hex;
  log?: (msg: string) => void; maxQuoteAttempts?: number;
}): Promise<CycleOutcome> {
  const { net, res, wallet, pactId } = args;
  const log = args.log ?? console.log;
  const pc = publicClient(net);
  const client = altanaClient(net);
  const fmt = (x: bigint, d: number) => (Number(x) / 10 ** d).toLocaleString("en-US", { maximumFractionDigits: 6 });

  // 1. Due?
  const p = await pc.readContract({ address: res.payeeLock, abi: lockAbi, functionName: "pact", args: [pactId] });
  if (p.payer.toLowerCase() !== wallet.toLowerCase()) return { status: "skipped", reason: `pact #${pactId} belongs to another wallet` };
  if (!(await pc.readContract({ address: res.payeeLock, abi: lockAbi, functionName: "isPayableNow", args: [pactId] })))
    return { status: "skipped", reason: p.cancelled ? "pact cancelled" : "not due yet (interval or expiry)" };
  const owed = p.amountPerPayment;

  // 2. Payer key + owner budget can cover one payment?
  const payCap = await remainingCap(net, wallet, args.payerKeyHash, res.local.address);
  if (payCap !== null && payCap < owed) return { status: "skipped", reason: `Payer key's cap for this period has ${fmt(payCap, res.local.decimals)} ${res.local.symbol} left; payment is ${fmt(owed, res.local.decimals)}` };
  const budget = await pc.readContract({ address: res.local.address, abi: erc20, functionName: "allowance", args: [wallet, res.payeeLock] });
  if (budget < owed) return { status: "skipped", reason: `owner budget to PayeeLock is ${fmt(budget, res.local.decimals)} ${res.local.symbol}; payer must approve more` };

  // 3. Convert only the shortfall.
  let converted: Extract<CycleOutcome, { status: "paid" }>["converted"];
  const have = await pc.readContract({ address: res.local.address, abi: erc20, functionName: "balanceOf", args: [wallet] });
  if (have < owed) {
    const shortfall = owed - have;
    let quote;
    for (let attempt = 1; ; attempt++) {
      try { quote = await res.venue.quoteExactOut({ taker: wallet, sellToken: res.dollar.address, buyToken: res.local.address, amountOut: shortfall }); break; }
      catch (e) {
        if (!(e instanceof NoQuoteError) || attempt >= (args.maxQuoteAttempts ?? 3)) throw e;
        const wait = e.retryAfterMs ?? 2000 * attempt;
        log(`  no quote (${e.reason}); retrying in ${wait} ms`);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    // 4. Fit every limit before sending.
    const [convCap, reactorAllowance, dollars] = await Promise.all([
      remainingCap(net, wallet, args.converterKeyHash, res.dollar.address),
      pc.readContract({ address: res.dollar.address, abi: erc20, functionName: "allowance", args: [wallet, res.reactor] }),
      pc.readContract({ address: res.dollar.address, abi: erc20, functionName: "balanceOf", args: [wallet] }),
    ]);
    const why =
      convCap !== null && quote.amountIn > convCap ? `quote needs ${fmt(quote.amountIn, res.dollar.decimals)} ${res.dollar.symbol}; Converter cap has ${fmt(convCap, res.dollar.decimals)} left this period` :
      quote.amountIn > reactorAllowance ? `quote needs ${fmt(quote.amountIn, res.dollar.decimals)} ${res.dollar.symbol}; owner's conversion budget is ${fmt(reactorAllowance, res.dollar.decimals)}` :
      quote.amountIn > dollars ? `quote needs ${fmt(quote.amountIn, res.dollar.decimals)} ${res.dollar.symbol}; wallet holds ${fmt(dollars, res.dollar.decimals)}` :
      quote.deadline - Date.now() / 1000 < 20 ? "quote too close to expiry" : null;
    if (why) return { status: "skipped", reason: `refused to convert: ${why}` };

    const r = await client.execute({ session: args.converter, calls: [quote.call] });
    if (r.status !== "CONFIRMED" || !r.transactionHash) return { status: "skipped", reason: `conversion not confirmed: ${r.status} ${r.statusCode ?? ""}` };
    await assertTagged(r.transactionHash, net);
    if (quote.rfqId && quote.claimToken && res.venue.submit)
      await res.venue.submit(quote.rfqId, quote.claimToken, r.transactionHash).catch((e: Error) => log(`  submit to Textile failed (fills are reconciled anyway): ${e.message}`));
    converted = { amountIn: quote.amountIn, amountOut: quote.amountOut, tx: r.transactionHash, ref: quote.ref };
    log(`  converted ${fmt(quote.amountIn, res.dollar.decimals)} ${res.dollar.symbol} → ${fmt(quote.amountOut, res.local.decimals)} ${res.local.symbol} (${quote.venue} ${quote.ref}) ${txUrl(r.transactionHash, net)}`);
  }

  // 5. Pay.
  const r = await client.execute({ session: args.payer, calls: [{ to: res.payeeLock, data: encodeFunctionData({ abi: lockAbi, functionName: "pay", args: [pactId] }) }] });
  if (r.status !== "CONFIRMED" || !r.transactionHash) return { status: "skipped", reason: `payment not confirmed: ${r.status} ${r.statusCode ?? ""}` };
  await assertTagged(r.transactionHash, net);
  log(`  paid ${fmt(owed, res.local.decimals)} ${res.local.symbol} to ${p.payee} ${txUrl(r.transactionHash, net)}`);
  return { status: "paid", converted, paidTx: r.transactionHash };
}

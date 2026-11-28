// FX venue abstraction. Paysworn asks for an EXACT-OUTPUT quote ("deliver ₦X to this wallet") and gets
// back the single call the Converter session will execute, plus what it costs in dollars.
//   testnet: MockReactor — the operator signs quotes as the maker (Textile has no Celo testnet).
//   mainnet: Textile FX RFQ v2 — firm quote via the live partner key; we execute `transactions.swap`.
import { encodeFunctionData, encodePacked, keccak256, encodeAbiParameters, parseAbi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export interface FxQuote {
  /** The one call to execute from the payer wallet (via the Converter session). */
  call: { to: Address; data: Hex; value: bigint };
  sellToken: Address;
  buyToken: Address;
  /** Dollars debited (atomic). */
  amountIn: bigint;
  /** Local currency delivered (atomic) — exactly what was asked for. */
  amountOut: bigint;
  /** Unix seconds after which the quote can't be filled. */
  deadline: number;
  venue: "mock" | "textile";
  ref: string;
  /** Textile only: report the fill with these (POST /rfq/{id}/submit). */
  rfqId?: string;
  claimToken?: string;
}

export interface FxVenue {
  /** Firm, executable exact-output quote bound to `taker`. */
  quoteExactOut(args: { taker: Address; sellToken: Address; buyToken: Address; amountOut: bigint }): Promise<FxQuote>;
  /** Indicative exact-output price (free; reserves nothing). Undefined when no maker is pricing. */
  preview(args: { sellToken: Address; buyToken: Address; amountOut: bigint }): Promise<{ dollarsNeeded: bigint } | undefined>;
}

/** Textile's public indicative price for exactly `amountOut` of `buyToken` on Celo mainnet. */
export async function textilePreview(sellToken: Address, buyToken: Address, amountOut: bigint, fetcher: typeof fetch = fetch) {
  const res = await fetcher("https://api.textilecredit.com/v2/rfq/preview", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chainId: 42220, sellToken, buyToken, buyAmount: amountOut.toString() }),
    signal: AbortSignal.timeout(20_000),
  });
  const d = ((await res.json().catch(() => ({}))) as { data?: { status?: string; takerPays?: string } }).data;
  return d?.status === "preview" && d.takerPays ? { dollarsNeeded: BigInt(d.takerPays) } : undefined;
}

const MAINNET_USDT = "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e" as const;
const MAINNET_CNGN = "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f" as const;

export const mockReactorAbi = parseAbi([
  "struct Quote { address taker; address tokenIn; address tokenOut; uint256 amountIn; uint256 amountOut; uint256 deadline; uint256 nonce; }",
  "function fill(Quote q, bytes sig)",
  "function quoteDigest(Quote q) view returns (bytes32)",
]);

/**
 * TESTNET maker, signing quotes the way MockReactor expects. With `livePricing`, it prices exactly as
 * Textile prices USD₮→cNGN on Celo mainnet right now (tNGN and cNGN are both 6 dp), so rehearsals see
 * real rate movement; otherwise (or if Textile is unreachable) it uses the fixed `ratePerDollarE6`.
 */
export function mockVenue(opts: {
  reactor: Address; makerKey: Hex; chainId: number; ratePerDollarE6: bigint; ttlSeconds?: number; livePricing?: boolean; fetcher?: typeof fetch;
}): FxVenue {
  const maker = privateKeyToAccount(opts.makerKey);
  const fixed = (amountOut: bigint) => (amountOut * 10n ** 6n + opts.ratePerDollarE6 - 1n) / opts.ratePerDollarE6; // maker rounds up
  async function price(amountOut: bigint): Promise<bigint> {
    if (opts.livePricing) {
      const live = await textilePreview(MAINNET_USDT, MAINNET_CNGN, amountOut, opts.fetcher).catch(() => undefined);
      if (live) return live.dollarsNeeded;
    }
    return fixed(amountOut);
  }
  return {
    async preview({ amountOut }) {
      return { dollarsNeeded: await price(amountOut) };
    },
    async quoteExactOut({ taker, sellToken, buyToken, amountOut }) {
      const amountIn = await price(amountOut);
      const deadline = Math.floor(Date.now() / 1000) + (opts.ttlSeconds ?? 120);
      const nonce = BigInt(keccak256(encodePacked(["address", "uint256", "uint256"], [taker, BigInt(Date.now()), amountOut])));
      const q = { taker, tokenIn: sellToken, tokenOut: buyToken, amountIn, amountOut, deadline: BigInt(deadline), nonce };
      const inner = keccak256(
        encodeAbiParameters(
          [{ type: "uint256" }, { type: "address" }, { type: "tuple", components: [
            { name: "taker", type: "address" }, { name: "tokenIn", type: "address" }, { name: "tokenOut", type: "address" },
            { name: "amountIn", type: "uint256" }, { name: "amountOut", type: "uint256" }, { name: "deadline", type: "uint256" },
            { name: "nonce", type: "uint256" }] }],
          [BigInt(opts.chainId), opts.reactor, q],
        ),
      );
      const sig = await maker.signMessage({ message: { raw: inner } }); // EIP-191, matches MockReactor.quoteDigest
      return {
        call: { to: opts.reactor, data: encodeFunctionData({ abi: mockReactorAbi, functionName: "fill", args: [q, sig] }), value: 0n },
        sellToken, buyToken, amountIn, amountOut, deadline, venue: "mock", ref: `mock:${nonce.toString(16).slice(0, 12)}`,
      };
    },
  };
}

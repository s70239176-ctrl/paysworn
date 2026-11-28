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
  quoteExactOut(args: { taker: Address; sellToken: Address; buyToken: Address; amountOut: bigint }): Promise<FxQuote>;
}

export const mockReactorAbi = parseAbi([
  "struct Quote { address taker; address tokenIn; address tokenOut; uint256 amountIn; uint256 amountOut; uint256 deadline; uint256 nonce; }",
  "function fill(Quote q, bytes sig)",
  "function quoteDigest(Quote q) view returns (bytes32)",
]);

/** TESTNET maker: prices at a fixed rate (local units per 1 dollar, scaled 1e6) and signs like MockReactor expects. */
export function mockVenue(opts: { reactor: Address; makerKey: Hex; chainId: number; ratePerDollarE6: bigint; ttlSeconds?: number }): FxVenue {
  const maker = privateKeyToAccount(opts.makerKey);
  return {
    async quoteExactOut({ taker, sellToken, buyToken, amountOut }) {
      // amountIn = ceil(amountOut / rate) — both tokens 6 dp on testnet; maker rounds in its favour.
      const amountIn = (amountOut * 10n ** 6n + opts.ratePerDollarE6 - 1n) / opts.ratePerDollarE6;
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

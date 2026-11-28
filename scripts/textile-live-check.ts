// Live, no-spend check of the Textile venue on Celo mainnet:
//  1. preview (indicative) for each corridor Paysworn supports, exact-output
//  2. firm request through textileVenue for an EMPTY taker → must fail with insufficient_funds
//     (proves auth + request shape + error handling without reserving any liquidity)
// Run: npx tsx --env-file=.env scripts/textile-live-check.ts
import { randomBytes } from "node:crypto";
import { getAddress } from "viem";
import { NETWORKS } from "../src/config.js";
import { textileVenue, TextileError, NoQuoteError } from "../src/textile.js";

const net = NETWORKS.mainnet;
const key = process.env.TEXTILE_API_KEY?.trim();
if (!key?.startsWith("tx_live_")) throw new Error("TEXTILE_API_KEY (tx_live_) missing in .env");

const wants = { cNGN: 5_000n * 10n ** 6n, IDRX: 100_000n * 10n ** 2n, wARS: 10_000n * 10n ** 18n, wBRL: 30n * 10n ** 18n } as const;
for (const [sym, amountOut] of Object.entries(wants)) {
  const t = net.locals[sym as keyof typeof net.locals]!;
  const r = await fetch("https://api.textilecredit.com/v2/rfq/preview", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chainId: 42220, sellToken: net.usdt, buyToken: t.address, buyAmount: amountOut.toString() }),
  }).then((x) => x.json());
  const d = r.data ?? {};
  console.log(`preview USD₮→${sym.padEnd(4)} exact-out ${(Number(amountOut) / 10 ** t.decimals).toLocaleString()}: ${d.status}` +
    (d.status === "preview" ? ` takerPays ${(Number(d.takerPays) / 1e6).toFixed(4)} USD₮` : ` ${d.reason ?? JSON.stringify(r.error ?? {})}`));
}

const venue = textileVenue({ apiKey: key, chainId: 42220, reactor: net.textileReactor! });
const emptyTaker = getAddress("0x" + randomBytes(20).toString("hex"));
try {
  await venue.quoteExactOut({ taker: emptyTaker, sellToken: net.usdt!, buyToken: net.locals.cNGN!.address, amountOut: 1_500n * 10n ** 6n });
  console.log("UNEXPECTED: firm quote issued for an empty taker");
} catch (e) {
  if (e instanceof TextileError) console.log(`firm request (empty taker): ${e.status} ${e.code} reason=${e.details?.reason ?? "-"} → ${e.details?.reason === "insufficient_funds" ? "PASS" : "CHECK"}`);
  else if (e instanceof NoQuoteError) console.log(`firm request: ${e.message}`);
  else throw e;
}

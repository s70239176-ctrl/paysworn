// Independent market reference rates (local units per 1 USD), so every payment receipt can show how
// the Textile rate compares with the outside market. Every rate carries its source.
//
//   1. Agent402 /api/exchange-rates (CoinGecko market crosses), paid per call over x402 in USDC on
//      Celo mainnet ($0.005, listed in buy's catalogue). Used when REFRATE_X402_KEY is set.
//   2. Free fallbacks: open.er-api.com, then fawazahmed0/currency-api (both official mid-market).
// One fetch returns all four Paysworn currencies; results are cached for 10 minutes.
import type { Hex } from "viem";

export type Fiat = "NGN" | "IDR" | "ARS" | "BRL";
export const FIATS: Fiat[] = ["NGN", "IDR", "ARS", "BRL"];
export const LOCAL_TO_FIAT: Record<string, Fiat> = { cNGN: "NGN", tNGN: "NGN", IDRX: "IDR", wARS: "ARS", wBRL: "BRL" };

export interface RefRates {
  rates: Partial<Record<Fiat, number>>;
  source: "agent402-coingecko" | "open-er-api" | "fawazahmed0-currency-api";
  kind: "market-cross" | "official-mid";
  fetchedAt: number;
  /** Set when the rate was bought over x402. */
  payment?: { network: string; asset: "USDC"; amountAtomic?: string; transaction: string; payer?: string };
}

type Fetcher = typeof fetch;
let cache: RefRates | undefined;
const TTL = 600;

/** Parse Agent402 /api/exchange-rates?base=usd&type=fiat. Exported for tests. */
export function parseAgent402(body: unknown): Partial<Record<Fiat, number>> {
  const out: Partial<Record<Fiat, number>> = {};
  const rows: unknown[] = Array.isArray(body) ? body
    : Array.isArray((body as { rates?: unknown })?.rates) ? (body as { rates: unknown[] }).rates
    : Array.isArray((body as { data?: unknown })?.data) ? (body as { data: unknown[] }).data
    : Object.entries((body as { rates?: Record<string, unknown> })?.rates ?? {}).map(([code, v]) => ({ code, ...(typeof v === "object" ? v : { rate: v }) }));
  for (const r of rows as Array<Record<string, unknown>>) {
    const code = String(r.code ?? r.unit ?? r.symbol ?? r.currency ?? "").toUpperCase() as Fiat;
    const rate = Number(r.rate);
    if (FIATS.includes(code) && Number.isFinite(rate) && rate > 0) out[code] = rate;
  }
  return out;
}

export function parseErApi(body: { rates?: Record<string, number> }): Partial<Record<Fiat, number>> {
  const out: Partial<Record<Fiat, number>> = {};
  for (const f of FIATS) if (body.rates?.[f] && body.rates[f]! > 0) out[f] = body.rates[f];
  return out;
}

export function parseFawaz(body: { usd?: Record<string, number> }): Partial<Record<Fiat, number>> {
  const out: Partial<Record<Fiat, number>> = {};
  for (const f of FIATS) { const v = body.usd?.[f.toLowerCase()]; if (v && v > 0) out[f] = v; }
  return out;
}

const complete = (r: Partial<Record<Fiat, number>>) => FIATS.every((f) => typeof r[f] === "number");

export async function referenceRates(opts: { x402Key?: Hex; fetcher?: Fetcher; now?: number; log?: (m: string) => void } = {}): Promise<RefRates> {
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (cache && now - cache.fetchedAt < TTL) return cache;
  const f = opts.fetcher ?? fetch;
  const log = opts.log ?? (() => {});

  if (opts.x402Key) {
    try {
      const { payFetch, lastPayment } = await x402Fetch(opts.x402Key);
      const res = await payFetch("https://agent402.tools/api/exchange-rates?base=usd&type=fiat&currencies=ngn,idr,ars,brl");
      if (res.ok) {
        const rates = parseAgent402(await res.json());
        if (complete(rates)) return (cache = { rates, source: "agent402-coingecko", kind: "market-cross", fetchedAt: now, payment: lastPayment() });
        log(`agent402 response missing currencies: ${JSON.stringify(rates)}`);
      } else log(`agent402 HTTP ${res.status}`);
    } catch (e) {
      log(`agent402 x402 failed: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  try {
    const rates = parseErApi(await (await f("https://open.er-api.com/v6/latest/USD")).json());
    if (complete(rates)) return (cache = { rates, source: "open-er-api", kind: "official-mid", fetchedAt: now });
  } catch (e) { log(`open.er-api failed: ${(e as Error).message}`); }
  const rates = parseFawaz(await (await f("https://latest.currency-api.pages.dev/v1/currencies/usd.min.json")).json());
  if (!complete(rates)) throw new Error("no reference rate source available");
  return (cache = { rates, source: "fawazahmed0-currency-api", kind: "official-mid", fetchedAt: now });
}

export function clearRefRateCache() { cache = undefined; }

/** x402 buyer paying USDC on Celo mainnet, hard-capped at $0.01 per call. */
async function x402Fetch(key: Hex) {
  const [{ x402Client, wrapFetchWithPayment, decodePaymentResponseHeader }, { ExactEvmScheme }, { privateKeyToAccount }] = await Promise.all([
    import("@x402/fetch") as Promise<any>, import("@x402/evm/exact/client") as Promise<any>, import("viem/accounts"),
  ]);
  const client = new x402Client();
  client.setSpendControls({ maxAmountPerPayment: "$0.01" });
  client.register("eip155:42220", new ExactEvmScheme(privateKeyToAccount(key), { rpcUrl: "https://forno.celo.org" }));
  let paid: RefRates["payment"];
  const base = wrapFetchWithPayment(fetch, client);
  const payFetch = async (url: string) => {
    const res: Response = await base(url);
    const hdr = res.headers.get("payment-response") ?? res.headers.get("x-payment-response");
    if (hdr) {
      try {
        const d = decodePaymentResponseHeader(hdr) as { success: boolean; transaction: string; network: string; payer?: string; amount?: string };
        if (d.success) paid = { network: String(d.network), asset: "USDC", amountAtomic: d.amount, transaction: d.transaction, payer: d.payer };
      } catch { /* the receipt is informational; the rate itself is still valid */ }
    }
    return res;
  };
  return { payFetch, lastPayment: () => paid };
}

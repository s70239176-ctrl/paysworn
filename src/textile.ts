// Textile FX RFQ v2 venue (Celo mainnet). Exact-output firm quotes via the live partner key — partner
// keys are exempt from takerProof, so the taker can be the payer's own Altana smart wallet (verified
// 27 Nov: a firm request for an arbitrary taker returns insufficient_funds, not 401).
//
// Every quote is checked against what the Converter session is allowed to do BEFORE it is returned:
// swap target = the configured reactor (= quote.spender), selector = executeBatch((bytes,bytes)[])
// (the only method seen on the mainnet reactor), value 0, right chain, bound to our taker, delivering
// at least the exact amount asked for, with time left before expiry. Anything else is refused.
import { getAddress, toFunctionSelector, type Address, type Hex } from "viem";
import { textilePreview, type FxQuote, type FxVenue } from "./fx.js";

const API = "https://api.textilecredit.com/v2";
export const TEXTILE_SWAP_SIGNATURE = "executeBatch((bytes,bytes)[])";
export const TEXTILE_SWAP_SELECTOR = toFunctionSelector(`function ${TEXTILE_SWAP_SIGNATURE}`); // 0x0d7a16c3

export class TextileError extends Error {
  constructor(message: string, readonly code: string, readonly status: number, readonly details?: Record<string, unknown>) {
    super(message);
  }
}
export class NoQuoteError extends Error {
  constructor(readonly reason: string, readonly retryAfterMs?: number, readonly available?: string) {
    super(`no_quote: ${reason}${retryAfterMs ? ` (retry after ${retryAfterMs} ms)` : ""}`);
  }
}

export interface TextileQuote extends FxQuote {
  rfqId: string;
  claimToken: string;
  feeAmount: bigint;
  rateRay: string;
}

/** Textile returns timestamps as strings; accept unix seconds, unix ms, or ISO-8601. */
export function parseTextileTime(v: string): number {
  if (/^\d+$/.test(v)) { const n = Number(v); return n > 1e12 ? Math.floor(n / 1000) : n; }
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new Error(`unparseable Textile time: ${v}`);
  return Math.floor(t / 1000);
}

export function textileVenue(opts: { apiKey: string; chainId: number; reactor: Address; minSecondsLeft?: number }): FxVenue & {
  quoteExactOut(args: { taker: Address; sellToken: Address; buyToken: Address; amountOut: bigint }): Promise<TextileQuote>;
  submit(rfqId: string, claimToken: string, txHash: Hex): Promise<void>;
  status(rfqId: string, claimToken: string): Promise<string>;
  cancel(rfqId: string, claimToken: string): Promise<void>;
} {
  const headers = { "content-type": "application/json", authorization: `Bearer ${opts.apiKey}` };
  const reactor = getAddress(opts.reactor);
  const minLeft = opts.minSecondsLeft ?? 20;

  async function call(path: string, init: RequestInit & { claim?: string } = {}) {
    const res = await fetch(`${API}${path}`, {
      ...init,
      headers: { ...headers, ...(init.claim ? { "x-rfq-claim": init.claim } : {}) },
      signal: AbortSignal.timeout(75_000), // Textile: firm requests can block up to ~70 s
    });
    const body = (await res.json().catch(() => ({}))) as { data?: any; error?: { code: string; message: string; details?: Record<string, unknown> } };
    if (!res.ok) throw new TextileError(body.error?.message ?? `HTTP ${res.status}`, body.error?.code ?? "http_error", res.status, body.error?.details);
    return body.data;
  }

  return {
    async preview({ sellToken, buyToken, amountOut }) {
      return textilePreview(sellToken, buyToken, amountOut);
    },
    async quoteExactOut({ taker, sellToken, buyToken, amountOut }) {
      const d = await call("/rfq/request", {
        method: "POST",
        body: JSON.stringify({ chainId: opts.chainId, sellToken, buyToken, buyAmount: amountOut.toString(), taker }),
        // includeAttribution left OFF: our own tag (appCode) must be the only one (Loops House FAQ).
      });
      if (d.status === "no_quote") throw new NoQuoteError(d.reason ?? "unknown", d.retryAfterMs, d.availableBuyAmount);
      if (d.status !== "quoted" || !d.quote || !d.transactions?.swap) throw new TextileError(`unexpected RFQ shape (status ${d.status}, route ${d.route ?? "-"})`, "unexpected_shape", 200);

      const q = d.quote, swap = d.transactions.swap;
      const refuse = (why: string) => { void call(`/rfq/${d.rfqId}/cancel`, { method: "POST", claim: d.claimToken }).catch(() => {}); return new TextileError(`refused quote ${d.rfqId}: ${why}`, "refused", 200); };
      if (getAddress(swap.to) !== reactor) throw refuse(`swap target ${swap.to} is not the allowlisted reactor`);
      if (getAddress(q.spender ?? q.reactor) !== reactor) throw refuse(`spender ${q.spender} is not the reactor (vault fill?)`);
      if (!String(swap.data).startsWith(TEXTILE_SWAP_SELECTOR)) throw refuse(`selector ${String(swap.data).slice(0, 10)} is not executeBatch`);
      if (String(swap.value ?? "0") !== "0") throw refuse(`non-zero value ${swap.value}`);
      if (Number(swap.chainId ?? opts.chainId) !== opts.chainId) throw refuse(`wrong chain ${swap.chainId}`);
      if (getAddress(q.taker) !== getAddress(taker)) throw refuse(`quote bound to ${q.taker}, not ${taker}`);
      if (BigInt(q.buyAmount) < amountOut) throw refuse(`delivers ${q.buyAmount} < ${amountOut} asked`);
      const deadline = parseTextileTime(q.expiresAt);
      if (deadline - Date.now() / 1000 < minLeft) throw refuse(`only ${Math.round(deadline - Date.now() / 1000)} s left before expiry`);

      return {
        call: { to: reactor, data: swap.data as Hex, value: 0n },
        sellToken, buyToken,
        amountIn: BigInt(q.takerPays), // exact debit incl. the 2 bps fee
        amountOut: BigInt(q.buyAmount),
        deadline, venue: "textile", ref: d.rfqId,
        rfqId: d.rfqId, claimToken: d.claimToken, feeAmount: BigInt(q.feeAmount ?? 0), rateRay: q.rateRay,
      };
    },
    async submit(rfqId, claimToken, txHash) {
      await call(`/rfq/${rfqId}/submit`, { method: "POST", claim: claimToken, body: JSON.stringify({ txHash }) });
    },
    async status(rfqId, claimToken) {
      return (await call(`/rfq/${rfqId}`, { claim: claimToken })).status;
    },
    async cancel(rfqId, claimToken) {
      await call(`/rfq/${rfqId}/cancel`, { method: "POST", claim: claimToken });
    },
  };
}

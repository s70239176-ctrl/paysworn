// Per-payment receipt: what the payer spent, what the payee got, and how the rate compares with an
// independent market reference and with the payer's own previous way of paying. Pure (tested).

export interface ReceiptInput {
  dollarsSpent: bigint; // USD₮ atomic (6 dp), all fees included
  localDelivered: bigint; // local stablecoin atomic
  localDecimals: number;
  referenceRate: number; // local per 1 USD
  referenceSource: string;
  referenceKind: "market-cross" | "official-mid";
  /** Payer's stated all-in cost of their previous method, as a % over the reference rate (e.g. 3.5). */
  baselineCostPct?: number;
}

export interface Receipt {
  dollarsSpent: number;
  localDelivered: number;
  effectiveRate: number; // local per 1 USD actually achieved
  referenceRate: number;
  referenceSource: string;
  referenceKind: string;
  /** + means the payer got MORE local currency per dollar than the reference rate. */
  vsReferencePct: number;
  /** Dollars the same delivery would cost at the reference rate. */
  dollarsAtReference: number;
  baselineCostPct?: number;
  /** Dollars the payer's previous method would have cost for the same delivery. */
  dollarsAtBaseline?: number;
  /** Baseline cost − actual cost (positive = saved). */
  savedVsBaselineUsd?: number;
}

const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;

export function computeReceipt(i: ReceiptInput): Receipt {
  if (i.dollarsSpent <= 0n || i.localDelivered <= 0n) throw new Error("receipt needs positive amounts");
  if (!(i.referenceRate > 0)) throw new Error("receipt needs a positive reference rate");
  const dollars = Number(i.dollarsSpent) / 1e6;
  const local = Number(i.localDelivered) / 10 ** i.localDecimals;
  const effectiveRate = local / dollars;
  const dollarsAtReference = local / i.referenceRate;
  const r: Receipt = {
    dollarsSpent: round(dollars, 6),
    localDelivered: round(local, i.localDecimals),
    effectiveRate: round(effectiveRate, 4),
    referenceRate: round(i.referenceRate, 4),
    referenceSource: i.referenceSource,
    referenceKind: i.referenceKind,
    vsReferencePct: round((effectiveRate / i.referenceRate - 1) * 100, 3),
    dollarsAtReference: round(dollarsAtReference, 6),
  };
  if (i.baselineCostPct !== undefined) {
    const dollarsAtBaseline = dollarsAtReference * (1 + i.baselineCostPct / 100);
    r.baselineCostPct = i.baselineCostPct;
    r.dollarsAtBaseline = round(dollarsAtBaseline, 6);
    r.savedVsBaselineUsd = round(dollarsAtBaseline - dollars, 6);
  }
  return r;
}

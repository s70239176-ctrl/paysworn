import { beforeEach, describe, expect, it } from "vitest";
import { computeReceipt } from "../src/receipt.js";
import { clearRefRateCache, parseAgent402, parseErApi, parseFawaz, referenceRates } from "../src/refrate.js";

describe("computeReceipt", () => {
  const base = { dollarsSpent: 3_472_900n, localDelivered: 5_000_000_000n, localDecimals: 6, referenceRate: 1_361.2345, referenceSource: "open-er-api", referenceKind: "official-mid" as const };
  it("computes the effective rate and its gap to the reference", () => {
    const r = computeReceipt(base);
    expect(r.effectiveRate).toBeCloseTo(1_439.719, 2);
    expect(r.vsReferencePct).toBeCloseTo(5.766, 2);
    expect(r.dollarsAtReference).toBeCloseTo(3.673135, 5);
  });
  it("computes savings against the payer's stated baseline cost", () => {
    const r = computeReceipt({ ...base, baselineCostPct: 3.5 });
    expect(r.dollarsAtBaseline).toBeCloseTo(3.673135 * 1.035, 5);
    expect(r.savedVsBaselineUsd).toBeCloseTo(3.673135 * 1.035 - 3.4729, 5);
  });
  it("handles 18- and 2-decimal local tokens", () => {
    expect(computeReceipt({ ...base, localDelivered: 10_000n * 10n ** 18n, localDecimals: 18, referenceRate: 1_600, dollarsSpent: 5_721_400n }).effectiveRate).toBeCloseTo(1_747.82, 1);
    expect(computeReceipt({ ...base, localDelivered: 10_000_000n, localDecimals: 2, referenceRate: 18_322, dollarsSpent: 5_412_400n }).effectiveRate).toBeCloseTo(18_476.0, 0);
  });
  it("rejects nonsense", () => {
    expect(() => computeReceipt({ ...base, dollarsSpent: 0n })).toThrow();
    expect(() => computeReceipt({ ...base, referenceRate: 0 })).toThrow();
  });
});

describe("reference-rate parsers", () => {
  it("parses Agent402 rows in several shapes", () => {
    expect(parseAgent402([{ code: "ngn", rate: 1400 }, { code: "eur", rate: 0.9 }])).toEqual({ NGN: 1400 });
    expect(parseAgent402({ rates: [{ unit: "idr", rate: 18000 }] })).toEqual({ IDR: 18000 });
    expect(parseAgent402({ rates: { ars: { rate: 1700 }, brl: 5.6 } })).toEqual({ ARS: 1700, BRL: 5.6 });
  });
  it("parses the free sources", () => {
    expect(parseErApi({ rates: { NGN: 1361, IDR: 18322, ARS: 1600, BRL: 5.58, EUR: 0.9 } })).toEqual({ NGN: 1361, IDR: 18322, ARS: 1600, BRL: 5.58 });
    expect(parseFawaz({ usd: { ngn: 1356, idr: 18339, ars: 1601, brl: 5.65 } })).toEqual({ NGN: 1356, IDR: 18339, ARS: 1601, BRL: 5.65 });
  });
});

describe("referenceRates fallback chain", () => {
  beforeEach(() => clearRefRateCache());
  const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body)));
  it("uses open.er-api first, then the fawazahmed0 mirror, and caches", async () => {
    let calls = 0;
    const fetcher = (async (url: string) => {
      calls++;
      if (url.includes("er-api")) throw new Error("down");
      return json({ usd: { ngn: 1356, idr: 18339, ars: 1601, brl: 5.65 } });
    }) as unknown as typeof fetch;
    const r = await referenceRates({ fetcher, now: 1000 });
    expect(r.source).toBe("fawazahmed0-currency-api");
    expect(r.rates.NGN).toBe(1356);
    await referenceRates({ fetcher, now: 1100 });
    expect(calls).toBe(2); // second call served from cache
  });
  it("throws when no source has all currencies", async () => {
    const fetcher = (async () => json({ rates: { NGN: 1 } })) as unknown as typeof fetch;
    await expect(referenceRates({ fetcher, now: 5000 })).rejects.toThrow();
  });
});

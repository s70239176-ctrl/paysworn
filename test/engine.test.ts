import { describe, expect, it } from "vitest";
import { decide, dueAt, EXPLORE_FRACTION, tickSeconds, windowBounds, type Observation, type PactView, type Policy, type Snapshot } from "../src/engine.js";

const T0 = 1_800_000_000;
const NGN = (n: number) => BigInt(n) * 10n ** 6n;
const USD = NGN;
const pact = (over: Partial<PactView> = {}): PactView => ({
  amountPerPayment: NGN(5_000), minInterval: 86_400, lastPaidAt: 0, expiry: T0 + 30 * 86_400, cancelled: false, startAt: T0, ...over,
});
const policy = (over: Partial<Policy> = {}): Policy => ({ windowSeconds: 6 * 3600, ...over });
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  now: T0, payableNow: true, localBalance: 0n, budgetLeft: NGN(15_000), payerCapLeft: NGN(5_000), payerCapResetAt: T0 + 86_400,
  dollarBalance: USD(20), conversionBudgetLeft: USD(10), converterCapLeft: USD(5), converterCapResetAt: T0 + 86_400,
  quote: { rate: 1_440, dollarsNeeded: 3_472_222n }, ...over,
});
const W = windowBounds(pact(), policy());

describe("due time and window", () => {
  it("first payment is due at startAt, later ones lastPaidAt + interval", () => {
    expect(dueAt(pact())).toBe(T0);
    expect(dueAt(pact({ lastPaidAt: T0 + 5 }))).toBe(T0 + 5 + 86_400);
  });
  it("explore phase is 1/e of the window; guard is 10% clamped to 60 s–30 min", () => {
    expect(W.exploreEnd - W.start).toBe(Math.floor(6 * 3600 * EXPLORE_FRACTION));
    expect(W.guard).toBe(1800);
    expect(windowBounds(pact(), policy({ windowSeconds: 120 })).guard).toBe(60);
  });
  it("ticks are 1/20 of the window, between 15 s and 10 min", () => {
    expect(tickSeconds(policy({ windowSeconds: 120 }))).toBe(15);
    expect(tickSeconds(policy({ windowSeconds: 6 * 3600 }))).toBe(600);
  });
});

describe("stops and waits before the window", () => {
  it("stops on cancelled or expired pacts", () => {
    expect(decide(pact({ cancelled: true }), policy(), snap(), []).action).toBe("stop");
    expect(decide(pact({ expiry: T0 }), policy(), snap(), []).action).toBe("stop");
  });
  it("waits until due", () => {
    const d = decide(pact({ lastPaidAt: T0 }), policy(), snap({ now: T0 + 100 }), []);
    expect(d).toMatchObject({ action: "wait", phase: "not-due", until: T0 + 86_400 });
  });
  it("defers to PayeeLock when the chain says not payable", () => {
    expect(decide(pact(), policy(), snap({ payableNow: false }), [])).toMatchObject({ action: "wait", phase: "not-due" });
  });
});

describe("limits are checked before anything is sent", () => {
  it("stops (and re-checks within the hour) when the wallet is low on CELO for fees", () => {
    const d = decide(pact(), policy(), snap({ feeBalance: 10n, minFeeBalance: 100n }), []);
    expect(d).toMatchObject({ action: "stop", until: T0 + 3600 });
    expect(decide(pact(), policy(), snap({ feeBalance: 100n, minFeeBalance: 100n, localBalance: NGN(5_000) }), []).action).toBe("pay");
  });
  it("stops when the owner's payment budget is used up", () => {
    expect(decide(pact(), policy(), snap({ budgetLeft: NGN(4_999) }), []).action).toBe("stop");
  });
  it("waits for the Payer key's cap to reset", () => {
    expect(decide(pact(), policy(), snap({ payerCapLeft: 0n }), [])).toMatchObject({ action: "wait", phase: "limits", until: T0 + 86_400 });
  });
  it("pays straight away when local currency is already in the wallet", () => {
    expect(decide(pact(), policy(), snap({ localBalance: NGN(5_000) }), []).action).toBe("pay");
  });
  it("stops when dollars or the conversion budget fall short", () => {
    expect(decide(pact(), policy(), snap({ dollarBalance: 1n }), []).action).toBe("stop");
    expect(decide(pact(), policy(), snap({ conversionBudgetLeft: 1n }), []).action).toBe("stop");
  });
  it("waits for the Converter key's cap to reset", () => {
    expect(decide(pact(), policy(), snap({ converterCapLeft: 1n }), [])).toMatchObject({ action: "wait", phase: "limits" });
  });
  it("retries later when there is no live quote", () => {
    expect(decide(pact(), policy(), snap({ quote: undefined }), [])).toMatchObject({ action: "wait", phase: "commit" });
  });
});

describe("owner rules win", () => {
  it("converts at once when the target is hit, even while exploring", () => {
    expect(decide(pact(), policy({ targetRate: 1_430 }), snap({ now: W.start + 10 }), [])).toMatchObject({ action: "convert", trigger: "target" });
  });
  it("never converts below the floor, even at the deadline", () => {
    const d = decide(pact(), policy({ floorRate: 1_500 }), snap({ now: W.end - 10 }), []);
    expect(d).toMatchObject({ action: "wait" });
  });
  it("stops and reports once the whole window stayed below the floor", () => {
    expect(decide(pact(), policy({ floorRate: 1_500 }), snap({ now: W.end + 1 }), []).action).toBe("stop");
  });
  it("converts at once with no window", () => {
    expect(decide(pact(), policy({ windowSeconds: 0 }), snap(), [])).toMatchObject({ action: "convert", trigger: "no-window" });
  });
});

describe("optimal-stopping inside the window", () => {
  const explore: Observation[] = [
    { t: W.start + 60, rate: 1_436 },
    { t: W.start + 600, rate: 1_441 }, // best while exploring
    { t: W.start + 1_200, rate: 1_438 },
  ];
  it("only watches during the explore phase", () => {
    expect(decide(pact(), policy(), snap({ now: W.start + 300, quote: { rate: 1_460, dollarsNeeded: 3_400_000n } }), explore)).toMatchObject({ action: "wait", phase: "explore" });
  });
  it("after exploring, converts at the first rate >= best seen while exploring", () => {
    const now = W.exploreEnd + 30;
    expect(decide(pact(), policy(), snap({ now, quote: { rate: 1_441, dollarsNeeded: 3_470_000n } }), explore)).toMatchObject({ action: "convert", trigger: "best-so-far" });
  });
  it("after exploring, keeps waiting while the rate is worse", () => {
    const now = W.exploreEnd + 30;
    const d = decide(pact(), policy(), snap({ now, quote: { rate: 1_439, dollarsNeeded: 3_475_000n } }), explore);
    expect(d).toMatchObject({ action: "wait", phase: "commit" });
    if (d.action === "wait") expect(d.until).toBeLessThanOrEqual(W.end - W.guard);
  });
  it("converts at the deadline whatever the rate (above the floor)", () => {
    expect(decide(pact(), policy(), snap({ now: W.end - W.guard, quote: { rate: 1_400, dollarsNeeded: 3_600_000n } }), explore)).toMatchObject({ action: "convert", trigger: "deadline" });
  });
  it("falls back to rates seen so far if the agent started after the explore phase", () => {
    const late: Observation[] = [{ t: W.exploreEnd + 10, rate: 1_442 }];
    expect(decide(pact(), policy(), snap({ now: W.exploreEnd + 20, quote: { rate: 1_442, dollarsNeeded: 1n } }), late).action).toBe("convert");
    expect(decide(pact(), policy(), snap({ now: W.exploreEnd + 20, quote: { rate: 1_442, dollarsNeeded: 1n } }), []).action).toBe("wait");
  });
  it("ignores observations from previous windows", () => {
    const old: Observation[] = [{ t: W.start - 1_000, rate: 9_999 }];
    const d = decide(pact(), policy(), snap({ now: W.exploreEnd + 20, quote: { rate: 1_440, dollarsNeeded: 1n } }), old);
    expect(d).toMatchObject({ action: "wait", phase: "commit" });
  });
});

// Paysworn's decision engine — a PURE function: same snapshot in, same decision out. No I/O, so every
// branch is unit-tested (test/engine.test.ts) and every decision is explainable in the event log.
//
// The pay window. When a payment falls due, the agent has `windowSeconds` to buy the local currency.
// It uses the classic optimal-stopping ("secretary") rule, which maximises the chance of converting at
// the best rate the window offers when rates arrive in unknown order:
//   1. explore — watch live Textile rates for the first 1/e (~37%) of the window, without converting;
//   2. commit  — convert at the first rate at least as good as the best rate seen while exploring;
//   3. deadline — if nothing qualified, convert before the window closes (payments are never late
//      because of the rate rule).
// The owner's own rules always win: convert at once when the rate reaches `targetRate`; never convert
// below `floorRate` (then the agent waits and, if the window ends, stops and asks the owner).
//
// Rates are "local units per 1 dollar, all fees included" — higher is better for the payer.

export interface PactView {
  amountPerPayment: bigint;
  minInterval: number; // seconds
  lastPaidAt: number; // unix seconds, 0 = never paid
  expiry: number; // unix seconds
  cancelled: boolean;
  /** When the agent started managing this pact (first payment is due from here). */
  startAt: number;
}

export interface Policy {
  /** Seconds after a payment falls due during which the agent may pick its moment. 0 = convert at once. */
  windowSeconds: number;
  /** Convert immediately once the rate is at least this (owner's limit order). */
  targetRate?: number;
  /** Never convert below this rate. */
  floorRate?: number;
  /** Seconds before the window closes at which the agent stops waiting. Default: 10% of the window, 60 s–30 min. */
  deadlineGuardSeconds?: number;
}

export interface Snapshot {
  now: number;
  payableNow: boolean; // PayeeLock.isPayableNow
  localBalance: bigint;
  budgetLeft: bigint; // owner allowance to PayeeLock
  payerCapLeft: bigint | null; // Payer key's remaining onchain cap this period (null = no cap)
  payerCapResetAt: number | null;
  dollarBalance: bigint;
  conversionBudgetLeft: bigint; // owner allowance to the FX reactor
  converterCapLeft: bigint | null;
  converterCapResetAt: number | null;
  /** Live indicative quote for the current shortfall (absent if the venue had none). */
  quote?: { rate: number; dollarsNeeded: bigint };
  /** Native CELO the wallet holds for relay fees, and the minimum the agent wants before acting. */
  feeBalance?: bigint;
  minFeeBalance?: bigint;
}

export interface Observation {
  t: number;
  rate: number;
}

export type Decision =
  | { action: "wait"; until: number; reason: string; phase?: "not-due" | "explore" | "commit" | "limits" }
  | { action: "pay"; reason: string }
  | { action: "convert"; trigger: "target" | "best-so-far" | "deadline" | "no-window"; reason: string }
  | { action: "stop"; reason: string; until?: number };

export const EXPLORE_FRACTION = 1 / Math.E;

export function dueAt(p: PactView): number {
  return p.lastPaidAt === 0 ? p.startAt : p.lastPaidAt + p.minInterval;
}

export function windowBounds(p: PactView, policy: Policy) {
  const start = dueAt(p);
  const end = start + Math.max(0, policy.windowSeconds);
  const guard = policy.deadlineGuardSeconds ?? Math.min(1800, Math.max(60, Math.floor(policy.windowSeconds * 0.1)));
  const exploreEnd = start + Math.floor(policy.windowSeconds * EXPLORE_FRACTION);
  return { start, end, guard, exploreEnd };
}

/** How often the scheduler should look again while inside a window. */
export function tickSeconds(policy: Policy): number {
  return Math.min(600, Math.max(15, Math.floor(policy.windowSeconds / 20) || 15));
}

const fmtRate = (r: number) => r.toLocaleString("en-US", { maximumFractionDigits: 4 });

export function decide(p: PactView, policy: Policy, s: Snapshot, observations: Observation[]): Decision {
  const owed = p.amountPerPayment;
  if (p.cancelled) return { action: "stop", reason: "the payer cancelled this pact" };
  if (s.now >= p.expiry) return { action: "stop", reason: "the pact has expired" };

  const w = windowBounds(p, policy);
  if (s.now < w.start) return { action: "wait", phase: "not-due", until: w.start, reason: "next payment is not due yet" };
  if (!s.payableNow) return { action: "wait", phase: "not-due", until: s.now + 60, reason: "PayeeLock does not allow a payment yet" };

  // Limits that must hold before anything is sent.
  if (s.feeBalance !== undefined && s.minFeeBalance !== undefined && s.feeBalance < s.minFeeBalance)
    return { action: "stop", until: s.now + 3600, reason: "the wallet is low on CELO for network fees — the payer must add a little CELO" };
  if (s.budgetLeft < owed) return { action: "stop", reason: "the payer's approved payment budget is used up — the payer must approve more" };
  if (s.payerCapLeft !== null && s.payerCapLeft < owed)
    return { action: "wait", phase: "limits", until: s.payerCapResetAt ?? s.now + 3600, reason: "the Payer key's spending limit for this period is used up; it resets then" };

  // Already holding enough local currency (e.g. a previous conversion): just pay.
  if (s.localBalance >= owed) return { action: "pay", reason: "the wallet already holds this payment in local currency" };

  if (!s.quote) return { action: "wait", phase: "commit", until: s.now + tickSeconds(policy), reason: "no live quote right now; trying again shortly" };
  const { rate, dollarsNeeded } = s.quote;

  if (dollarsNeeded > s.dollarBalance) return { action: "stop", reason: "the wallet doesn't hold enough dollars for this payment — the payer must top it up" };
  if (dollarsNeeded > s.conversionBudgetLeft) return { action: "stop", reason: "the payer's approved conversion budget is used up — the payer must approve more" };
  if (s.converterCapLeft !== null && dollarsNeeded > s.converterCapLeft)
    return { action: "wait", phase: "limits", until: s.converterCapResetAt ?? s.now + 3600, reason: "the Converter key's spending limit for this period is used up; it resets then" };

  const deadline = s.now >= w.end - w.guard;
  if (policy.floorRate !== undefined && rate < policy.floorRate) {
    if (s.now >= w.end)
      return { action: "stop", until: s.now + tickSeconds(policy), reason: `the rate (${fmtRate(rate)}) stayed below your floor (${fmtRate(policy.floorRate)}) for the whole window — waiting for it to recover; payment is late` };
    return { action: "wait", phase: "commit", until: s.now + tickSeconds(policy), reason: `rate ${fmtRate(rate)} is below your floor ${fmtRate(policy.floorRate)}` };
  }
  if (policy.targetRate !== undefined && rate >= policy.targetRate)
    return { action: "convert", trigger: "target", reason: `rate ${fmtRate(rate)} reached your target ${fmtRate(policy.targetRate)}` };
  if (policy.windowSeconds <= 0) return { action: "convert", trigger: "no-window", reason: "no pay window set: convert as soon as payment is due" };
  if (deadline) return { action: "convert", trigger: "deadline", reason: `the pay window closes soon — converting at ${fmtRate(rate)}` };

  if (s.now < w.exploreEnd)
    return { action: "wait", phase: "explore", until: Math.min(w.exploreEnd, s.now + tickSeconds(policy)), reason: "watching rates before committing (first 37% of the window)" };

  const explored = observations.filter((o) => o.t >= w.start && o.t < w.exploreEnd);
  const pool = explored.length ? explored : observations.filter((o) => o.t >= w.start && o.t < s.now);
  if (!pool.length) return { action: "wait", phase: "commit", until: s.now + tickSeconds(policy), reason: "no rates observed yet in this window" };
  const best = Math.max(...pool.map((o) => o.rate));
  if (rate >= best) return { action: "convert", trigger: "best-so-far", reason: `rate ${fmtRate(rate)} matches or beats the best seen while watching (${fmtRate(best)})` };
  return { action: "wait", phase: "commit", until: Math.min(w.end - w.guard, s.now + tickSeconds(policy)), reason: `rate ${fmtRate(rate)} is below the best seen while watching (${fmtRate(best)})` };
}

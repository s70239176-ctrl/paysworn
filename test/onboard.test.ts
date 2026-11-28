import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { capPeriodFor, plan, publicOnlySigner, type NetworkInfo } from "../src/onboard.js";

const net: NetworkInfo = {
  chainId: 42220, payeeLock: "0x00000000000000000000000000000000000000aa", reactor: "0x00000000000000000000000000000000000000bb",
  swapSignature: "executeBatch((bytes,bytes)[])", approveNeedsReset: true,
  dollar: { address: "0x00000000000000000000000000000000000000cc", symbol: "USD₮", decimals: 6 },
  locals: [{ symbol: "cNGN", address: "0x00000000000000000000000000000000000000dd", decimals: 6 }],
};

describe("cap periods", () => {
  it("picks the smallest UTC period covering one interval", () => {
    expect(capPeriodFor(120)).toEqual({ period: "hour", paymentsPerPeriod: 30n });
    expect(capPeriodFor(86_400)).toEqual({ period: "day", paymentsPerPeriod: 1n });
    expect(capPeriodFor(2 * 86_400)).toEqual({ period: "week", paymentsPerPeriod: 4n });
    expect(capPeriodFor(30 * 86_400)).toEqual({ period: "month", paymentsPerPeriod: 2n });
  });
});

describe("plan", () => {
  const p = { payee: "0x00000000000000000000000000000000000000ee" as const, local: net.locals[0]!, amountPerPayment: 5_000_000_000n,
    intervalSeconds: 86_400, durationDays: 30, payments: 4, dollarsPerPaymentEstimate: 3_480_000n };
  const pl = plan(net, p, 1_000);
  it("bounds lifetime budgets (+10% FX headroom on dollars)", () => {
    expect(pl.payBudget).toBe(20_000_000_000n);
    expect(pl.convertBudget).toBe((3_480_000n * 4n * 110n) / 100n);
    expect(pl.expiry).toBe(1_000 + 30 * 86_400);
  });
  it("gives each key exactly one call and a cap on the one token it moves", () => {
    expect(pl.converter.calls).toEqual([{ to: net.reactor, signature: net.swapSignature }]);
    expect(pl.converter.spend).toEqual([{ token: net.dollar.address, limit: (3_480_000n * 110n) / 100n, period: "day" }]);
    expect(pl.payer.calls).toEqual([{ to: net.payeeLock, signature: "pay(uint256)" }]);
    expect(pl.payer.spend).toEqual([{ token: p.local.address, limit: 5_000_000_000n, period: "day" }]);
  });
});

describe("caps never exceed the lifetime budget", () => {
  it("clamps per-period caps for frequent, short pacts", () => {
    const short = plan(net, { payee: "0x00000000000000000000000000000000000000ee", local: net.locals[0]!, amountPerPayment: 2_000_000_000n,
      intervalSeconds: 300, durationDays: 2, payments: 4, dollarsPerPaymentEstimate: 1_389_000n }, 0);
    expect(short.period).toBe("hour");
    expect(short.payer.spend[0]!.limit).toBe(8_000_000_000n); // not 12 × 2,000
    expect(short.converter.spend[0]!.limit).toBe(short.convertBudget);
  });
});

describe("publicOnlySigner", () => {
  it("derives the same address as the private key, and refuses to sign", async () => {
    const acct = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
    const s = publicOnlySigner(acct.publicKey);
    expect(s.address).toBe(acct.address);
    await expect(s.signDigest("0x00")).rejects.toThrow(/agent service holds this key/);
  });
});

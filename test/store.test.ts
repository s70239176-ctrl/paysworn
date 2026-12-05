import { describe, expect, it } from "vitest";
import { dbUrl, Store } from "../src/service/db.js";

const prep = (token_hash: string, created_at = 1000) => ({
  token_hash, network: "testnet", wallet: "0xW", converter_pub: "0xc", converter_addr: "0xC", converter_sealed: "v1.c",
  payer_pub: "0xp", payer_addr: "0xP", payer_sealed: "v1.p", created_at,
});
const pact = (pact_id: string, next_check_at: number) => ({
  network: "testnet", pact_id, wallet: "0xW", local_symbol: "cNGN", converter_session: "{}", payer_session: "{}",
  converter_sealed: "v1.c", payer_sealed: "v1.p", policy: '{"windowSeconds":60}', baseline_pct: 3.5, webhook_url: null,
  webhook_secret_sealed: null, start_at: 1, created_at: 1, next_check_at,
});

describe("Store (libSQL)", () => {
  it("maps paths and URLs to libSQL URLs", () => {
    expect(dbUrl("./data/x.db")).toBe("file:./data/x.db");
    expect(dbUrl("libsql://db.turso.io")).toBe("libsql://db.turso.io");
    expect(dbUrl(":memory:")).toBe("file::memory:");
  });

  it("consumes a one-time registration token exactly once, and can give it back", async () => {
    const s = await Store.open(":memory:");
    await s.insertPrep(prep("t1"));
    const [a, b] = await Promise.all([s.claimPrep("t1"), s.claimPrep("t1")]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect((await s.getPrep("t1"))?.used).toBe(1);
    await s.releasePrep("t1");
    expect(await s.claimPrep("t1")).toBe(true);
    expect(await s.claimPrep("missing")).toBe(false);
  });

  it("prunes only unused, stale preparations", async () => {
    const s = await Store.open(":memory:");
    await s.insertPrep(prep("old", 0)); await s.insertPrep(prep("used", 0)); await s.insertPrep(prep("fresh", 90_000));
    await s.claimPrep("used");
    await s.prunePrep(90_000);
    expect(await s.getPrep("old")).toBeUndefined();
    expect(await s.getPrep("used")).toBeDefined();
    expect(await s.getPrep("fresh")).toBeDefined();
  });

  it("schedules due pacts, tracks status, and keeps events and receipts in order", async () => {
    const s = await Store.open(":memory:");
    await s.insertPact(pact("1", 100)); await s.insertPact(pact("2", 50)); await s.insertPact(pact("3", 500));
    expect((await s.duePacts(200)).map((r) => r.pact_id)).toEqual(["2", "1"]);
    expect(await s.duePacts(200, ["mainnet"])).toEqual([]); // a mainnet-only host never touches testnet pacts
    expect((await s.duePacts(200, ["testnet", "mainnet"])).map((r) => r.pact_id)).toEqual(["2", "1"]);
    await s.schedule("testnet", "2", 999, "wait", 0);
    await s.setStatus("testnet", "1", "stopped", "revoked");
    expect(await s.activeCount()).toBe(2);
    expect((await s.duePacts(200)).map((r) => r.pact_id)).toEqual([]);
    const row = await s.getPact("testnet", "1");
    expect(row).toMatchObject({ status: "stopped", status_reason: "revoked", baseline_pct: 3.5 });

    const ids = [await s.addEvent({ network: "testnet", pact_id: "1", t: 1, type: "converted", message: "a", data: null, tx: "0x1" }),
      await s.addEvent({ network: "testnet", pact_id: "1", t: 2, type: "paid", message: "b", data: null, tx: "0x2" })];
    expect(ids[1]).toBeGreaterThan(ids[0]!);
    expect((await s.events("testnet", "1")).map((e) => e.type)).toEqual(["paid", "converted"]);

    const r = { network: "testnet", pact_id: "1", t: 5, convert_tx: "0xc", pay_tx: "0xpay", receipt: "{}" };
    await s.addReceipt(r); await s.addReceipt(r); // same payment twice: stored once
    expect(await s.receipts("testnet", "1")).toHaveLength(1);
    await s.addObservation("testnet", "1", 10, 1448.1); await s.addObservation("testnet", "1", 20, 1449.2);
    expect(await s.observations("testnet", "1", 15)).toEqual([{ t: 20, rate: 1449.2 }]);
  });
});

describe("handover claim", () => {
  it("lets exactly one handover claim an active pact, also after the scheduler ended it as cancelled", async () => {
    const { CANCELLED_REASON } = await import("../src/service/db.js");
    const s = await Store.open(":memory:");
    await s.insertPact(pact("1", 100));
    const [a, b] = await Promise.all([s.claimForHandover("testnet", "1", "replaced by pact #2"), s.claimForHandover("testnet", "1", "replaced by pact #3")]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect((await s.getPact("testnet", "1"))?.status).toBe("ended");
    expect(await s.claimForHandover("testnet", "1", "again")).toBe(false); // already handed over

    await s.insertPact(pact("4", 100));
    await s.setStatus("testnet", "4", "ended", CANCELLED_REASON); // the scheduler noticed the onchain cancel first
    expect(await s.claimForHandover("testnet", "4", "replaced by pact #5")).toBe(true);

    await s.insertPact(pact("6", 100));
    await s.setStatus("testnet", "6", "stopped", "the owner revoked the Payer key");
    expect(await s.claimForHandover("testnet", "6", "replaced")).toBe(false); // revoked keys can't be moved
  });
});

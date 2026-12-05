// The agent's heartbeat. Every few seconds it picks the pacts whose next check is due and, one at a time
// (Textile allows 4 outstanding RFQs per key; relayed intents per wallet must not race):
//   1. confirms the owner hasn't revoked our keys (Payer revoked ⇒ the pact is stopped for good);
//   2. runs an agent tick (snapshot → decide → act);
//   3. records the observed rate for the pay-window rule;
//   4. logs an event only when the decision changes, not on every "still waiting";
//   5. on payment, writes a receipt against an independent reference rate;
//   6. sends a signed webhook if the owner set one;
//   7. reschedules: the engine's own "until", or exponential back-off after an error.
import { accountHasKey, keyHashForSessionOrKey } from "@altananetwork/sdk";
import type { Address, Hex } from "viem";
import { NETWORKS, type NetworkName } from "../config.js";
import { publicClient, txUrl } from "../chain.js";
import { loadSession } from "../altana.js";
import { resources } from "../resources.js";
import { payeeLockAbi, tick, type TickResult } from "../agent.js";
import { dueAt, tickSeconds, windowBounds } from "../engine.js";
import { computeReceipt } from "../receipt.js";
import { LOCAL_TO_FIAT, referenceRates } from "../refrate.js";
import type { PayswornState } from "../state.js";
import { open, signWebhook } from "./crypto.js";
import { parsePolicy, type PactRow, type Store } from "./db.js";

export interface SchedulerDeps {
  store: Store;
  masterKey: Buffer;
  state: (net: NetworkName) => PayswornState;
  refRateKey?: Hex;
  /** Networks this service serves; pacts on any other network are left alone (not processed). */
  networks?: readonly NetworkName[];
  log: (level: "info" | "warn" | "error", msg: string, data?: Record<string, unknown>) => void;
  now?: () => number;
}

export const MAX_SLEEP_S = 600;
export const sealedBinding =(network: string, pactId: string, role: "converter" | "payer") => `${network}:pact:${pactId}:${role}`;
const describe = (r: TickResult) => `${r.decision.action}:${r.decision.reason}`;

export class Scheduler {
  private timer?: NodeJS.Timeout;
  private running = false;
  private writes: Promise<unknown> = Promise.resolve();
  constructor(private deps: SchedulerDeps) {}

  start(intervalMs = 5_000) {
    this.timer = setInterval(() => void this.runOnce(), intervalMs);
    void this.runOnce();
  }
  stop() { if (this.timer) clearInterval(this.timer); }

  async runOnce() {
    if (this.running) return; // never overlap passes
    this.running = true;
    try {
      const now = this.deps.now?.() ?? Math.floor(Date.now() / 1000);
      await this.deps.store.prunePrep(now);
      for (const row of await this.deps.store.duePacts(now, this.deps.networks)) await this.process(row).catch((e) => this.deps.log("error", "pact processing crashed", { pact: row.pact_id, error: String(e) }));
    } finally { this.running = false; }
  }

  private event(row: PactRow, type: string, message: string, data?: unknown, tx?: string) {
    const t = Math.floor(Date.now() / 1000);
    // Event writes go through one ordered queue: callers stay synchronous and the feed keeps its order.
    const e = { network: row.network, pact_id: row.pact_id, t, type, message, data: data ? JSON.stringify(data, (_, v) => (typeof v === "bigint" ? v.toString() : v)) : null, tx: tx ?? null };
    this.writes = this.writes.then(() => this.deps.store.addEvent(e)).catch((err) => this.deps.log("error", "event write failed", { pact: row.pact_id, error: String(err) }));
    this.deps.log("info", `[${row.network} #${row.pact_id}] ${type}: ${message}`);
    if (row.webhook_url && row.webhook_secret_sealed) void this.webhook(row, { type, message, data, tx, t });
  }

  private async webhook(row: PactRow, payload: unknown) {
    try {
      const secret = open(row.webhook_secret_sealed!, `${row.network}:pact:${row.pact_id}:webhook`, this.deps.masterKey);
      const body = JSON.stringify({ network: row.network, pactId: row.pact_id, ...(payload as object) }, (_, v) => (typeof v === "bigint" ? v.toString() : v));
      await fetch(row.webhook_url!, { method: "POST", headers: { "content-type": "application/json", "x-paysworn-signature": signWebhook(secret, body) }, body, signal: AbortSignal.timeout(5_000) });
    } catch (e) { this.deps.log("warn", "webhook delivery failed", { pact: row.pact_id, error: String(e) }); }
  }

  async process(row: PactRow) {
    const { store, masterKey } = this.deps;
    const net = NETWORKS[row.network as NetworkName];
    const res = resources(net, this.deps.state(net.name), row.local_symbol);
    const converter = loadSession(row.converter_session, open(row.converter_sealed, sealedBinding(row.network, row.pact_id, "converter"), masterKey) as Hex);
    const payer = loadSession(row.payer_session, open(row.payer_sealed, sealedBinding(row.network, row.pact_id, "payer"), masterKey) as Hex);
    const wallet = converter.walletAddress as Address;
    const pc = publicClient(net);
    const converterKeyHash = keyHashForSessionOrKey(converter), payerKeyHash = keyHashForSessionOrKey(payer);
    const policy = parsePolicy(row.policy);
    const now = Math.floor(Date.now() / 1000);

    // 1. Has the owner revoked our keys?
    const [payerHeld, converterHeld] = await Promise.all([accountHasKey(pc as never, wallet, payerKeyHash), accountHasKey(pc as never, wallet, converterKeyHash)]);
    if (!payerHeld) {
      await store.setStatus(row.network, row.pact_id, "stopped", "the owner revoked the Payer key");
      this.event(row, "stopped", "the owner revoked the Payer key — Paysworn can no longer pay this pact");
      return;
    }

    // 2. Tick.
    const p0 = await pc.readContract({ address: res.payeeLock, abi: payeeLockAbi, functionName: "pact", args: [BigInt(row.pact_id)] });
    const view = { amountPerPayment: p0.amountPerPayment, minInterval: p0.minInterval, lastPaidAt: Number(p0.lastPaidAt), expiry: Number(p0.expiry), cancelled: p0.cancelled, startAt: row.start_at };
    const w = windowBounds(view, policy);
    const obs = await store.observations(row.network, row.pact_id, w.start);
    let r: TickResult;
    try {
      r = await tick({ net, res, wallet, pactId: BigInt(row.pact_id), converter, payer, converterKeyHash, payerKeyHash, startAt: row.start_at, converterActive: converterHeld },
        policy, obs);
    } catch (e) {
      const fails = row.fail_count + 1;
      const backoff = Math.min(3600, 30 * 2 ** Math.min(fails, 7));
      await store.schedule(row.network, row.pact_id, now + backoff, row.last_decision, fails);
      if (fails === 1 || fails % 5 === 0) this.event(row, "error", `couldn't read the chain or venue (attempt ${fails}); retrying in ${backoff}s`, { error: String(e).slice(0, 300) });
      return;
    }

    // 3. Observation (only inside the window, where the rule uses it).
    if (r.observedRate !== undefined && r.snapshot.now >= dueAt(view)) await store.addObservation(row.network, row.pact_id, r.snapshot.now, r.observedRate);

    // 4–6. Events, receipts, webhooks.
    const label = describe(r);
    if (r.converted) this.event(row, "converted", `bought ${Number(r.converted.amountOut) / 10 ** res.local.decimals} ${res.local.symbol} for ${Number(r.converted.amountIn) / 1e6} ${res.dollar.symbol} (${r.decision.reason})`, { ...r.converted, url: txUrl(r.converted.tx, net) }, r.converted.tx);
    if (r.paidTx) {
      let receipt;
      if (r.converted) {
        try {
          const ref = await referenceRates({ x402Key: this.deps.refRateKey, log: (m) => this.deps.log("warn", m) });
          const fiat = LOCAL_TO_FIAT[res.local.symbol]!;
          receipt = { ...computeReceipt({ dollarsSpent: r.converted.amountIn, localDelivered: r.converted.amountOut, localDecimals: res.local.decimals,
            referenceRate: ref.rates[fiat]!, referenceSource: ref.source, referenceKind: ref.kind, baselineCostPct: row.baseline_pct ?? undefined }), referencePayment: ref.payment };
        } catch (e) { this.deps.log("warn", "receipt reference rate unavailable", { error: String(e) }); }
      }
      await store.addReceipt({ network: row.network, pact_id: row.pact_id, t: r.snapshot.now, convert_tx: r.converted?.tx ?? null, pay_tx: r.paidTx,
        receipt: JSON.stringify(receipt ?? { note: "paid from local currency already in the wallet" }) });
      this.event(row, "paid", `paid ${Number(r.pact.amountPerPayment) / 10 ** res.local.decimals} ${res.local.symbol} to ${r.pact.payee}`, { receipt, url: txUrl(r.paidTx, net) }, r.paidTx);
    }
    if (r.error) this.event(row, "error", r.error);
    else if (!r.paidTx && label !== row.last_decision) this.event(row, r.decision.action, r.decision.reason, { rate: r.observedRate });

    // 7. Reschedule.
    const d = r.decision;
    if (d.action === "stop" && /cancelled|expired/.test(d.reason)) {
      await store.setStatus(row.network, row.pact_id, "ended", d.reason);
      return;
    }
    const next = r.error ? now + Math.min(3600, 60 * 2 ** Math.min(row.fail_count + 1, 6))
      : d.action === "wait" ? Math.max(now + 5, d.until)
      : d.action === "stop" ? (d.until ?? now + 3600)
      : now + tickSeconds(policy);
    // Never sleep longer than MAX_SLEEP: a revoke, a cancel or a top-up by the owner is then reflected
    // within minutes (status page, webhooks), not only when the next payment falls due.
    await store.schedule(row.network, row.pact_id, Math.min(next, now + MAX_SLEEP_S), label, r.error ? row.fail_count + 1 : 0);
  }
}

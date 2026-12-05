// "Change who you pay": a pact's payee is fixed onchain, so the owner cancels the pact and creates a new one for
// the new person in ONE passkey-signed intent (fee paid in CELO). The agent then moves the keys it already holds
// to the new pact (it checks onchain that the old pact is cancelled and the new one is this wallet's), so no new
// keys, and no new key-registration fees. The new pact must fit those keys: same currency and schedule, at most
// the old amount per payment, ending before the keys expire.
import type { PasskeySigner } from "@altananetwork/sdk";
import { formatUnits, getAddress, isAddress, parseAbi, parseUnits, type Address, type PublicClient } from "viem";
import { agentApi, changePayeeCalls, daysUntil, pactIdFromReceipt, plan, type NetworkInfo, type PactParams } from "../../src/onboard.js";
import { $, confirmDialog, day, esc, every, explain, icon, money, pct, short, toast, txLink, usd } from "../shared/ui.js";

/** What the app gives this panel (kept narrow on purpose). */
export interface ChangePayeeDeps {
  api: string;
  network: string;
  net: NetworkInfo & { explorer: string };
  wallet: { address: Address };
  signer: PasskeySigner | undefined;
  pc: () => PublicClient;
  execute: (calls: { to: Address; data: `0x${string}` }[]) => Promise<{ status: string; transactionHash?: `0x${string}` }>;
  progress: StoredPact;
  save: (p: StoredPact) => void;
  banner: (kind: "ok" | "warn" | "bad" | "info", ic: Parameters<typeof icon>[0], html: string) => string;
  busy: (b: HTMLButtonElement, on: boolean) => void;
  reload: () => void;
  minConversionUsd: number;
}
export interface StoredPact {
  params?: Omit<PactParams, "amountPerPayment" | "dollarsPerPaymentEstimate"> & { amountPerPayment: string; dollarsPerPaymentEstimate: string };
  policy?: { windowSeconds: number; targetRate?: number; floorRate?: number };
  baselineCostPct?: number;
  pactId?: string;
  setupTx?: string;
  proofUrl?: string;
  revokedTx?: string;
  /** Set between the owner's change intent and the agent's handover, so a failed handover can be finished later. */
  pendingHandover?: { from: string; to: string; tx: string; params: StoredPact["params"]; policy: StoredPact["policy"] };
  [k: string]: unknown;
}

const lockAbi = parseAbi(["function pact(uint256) view returns ((address payer,address payee,address token,uint128 amountPerPayment,uint32 minInterval,uint64 expiry,uint64 lastPaidAt,uint32 paymentsMade,bool cancelled))"]);
const WINDOWS: [number, string][] = [[0, "Pay when due"], [3600, "Up to 1 hour"], [6 * 3600, "Up to 6 hours"], [12 * 3600, "Up to 12 hours"]];

/** HTML for the panel; mountChangePayee wires it. Hidden once the Payer key is revoked (nothing to move). */
export function changePayeeSection(p: StoredPact) {
  if (p.revokedTx) return "";
  return `<section class="change" id="change">
    <div class="change-head">
      <div><div class="label">${icon("user")} Change who you pay</div>
        <p class="small muted">The payee is fixed onchain, so this cancels pact #${esc(p.pactId)} and creates a new pact for the new person, in one passkey signature. The agent keeps its keys, so there are no new key fees.</p></div>
      <button class="btn" id="change-open" type="button">${icon("pen")} Change payee</button>
    </div>
    <div id="change-body"></div>
  </section>`;
}

export function mountChangePayee(d: ChangePayeeDeps) {
  const p = d.progress;
  const body = document.getElementById("change-body");
  if (!body) return;
  if (p.pendingHandover) return finishHandover(d, body);
  const open = document.getElementById("change-open") as HTMLButtonElement | null;
  if (open) open.onclick = () => { open.hidden = true; void showForm(d, body); };
}

async function handover(d: ChangePayeeDeps, ph: NonNullable<StoredPact["pendingHandover"]>) {
  const r = await agentApi.handover(d.api, { network: d.network, fromPactId: ph.from, toPactId: ph.to, policy: ph.policy, baselineCostPct: d.progress.baselineCostPct });
  d.save({ ...d.progress, params: ph.params, policy: ph.policy, pactId: ph.to, setupTx: ph.tx, proofUrl: r.proofUrl, pendingHandover: undefined });
  toast(`Pact #${ph.to} is live for the new payee`);
  d.reload();
}

function finishHandover(d: ChangePayeeDeps, body: HTMLElement) {
  const ph = d.progress.pendingHandover!;
  (document.getElementById("change-open") as HTMLButtonElement | null)?.setAttribute("hidden", "");
  body.innerHTML = `${d.banner("warn", "warn", `<p><b>One step left.</b> Pact #${esc(ph.from)} is cancelled and pact #${esc(ph.to)} was created (${txLink(d.net.explorer, ph.tx, "transaction")}), but the agent hasn't taken it over yet.</p>`)}
    <div class="actions"><button class="btn btn-primary" id="finish" type="button">${icon("refresh")} Hand the new pact to the agent</button></div><div id="change-msg" class="status-line"></div>`;
  $("#finish").onclick = async () => {
    const b = $<HTMLButtonElement>("#finish"); d.busy(b, true);
    try { await handover(d, ph); } catch (e) { $("#change-msg").innerHTML = d.banner("bad", "alert", `<p>${esc(explain(e))}</p>`); d.busy(b, false); }
  };
}

async function showForm(d: ChangePayeeDeps, body: HTMLElement) {
  const p = d.progress, params = p.params!;
  body.innerHTML = `<div class="status-line"><span class="spinner"></span>Reading your current pact…</div>`;
  const old = await d.pc().readContract({ address: d.net.payeeLock, abi: lockAbi, functionName: "pact", args: [BigInt(p.pactId!)] });
  const days = daysUntil(Number(old.expiry));
  const interval = Number(old.minInterval);
  if (days < 1 || days * 86_400 < interval) {
    body.innerHTML = d.banner("info", "info", `<p>Your agent keys expire on ${esc(day(old.expiry))}, too soon for a new pact on this schedule. Set up a new pact with new keys instead.</p>`);
    return;
  }
  const sym = params.local.symbol, dec = params.local.decimals;
  const maxAmount = Number(formatUnits(old.amountPerPayment, dec));
  const window0 = Math.min(p.policy?.windowSeconds ?? 0, Math.max(0, interval - 60));
  body.innerHTML = `<form id="change-form" novalidate class="change-form">
      <div class="field"><label class="label" for="cp-payee">New recipient's Celo wallet address <span class="hint">payments can only ever go here</span></label>
        <div class="input-group"><span class="affix">${icon("user")}</span><input class="input mono" id="cp-payee" placeholder="0x…" autocomplete="off" spellcheck="false"></div>
        <div class="field-msg" id="cp-payee-msg"></div></div>
      <div class="field-row">
        <div class="field"><label class="label" for="cp-amount">Amount per payment <span class="hint">up to ${esc(money(maxAmount, sym))}, your agent key's limit</span></label>
          <div class="input-group"><input class="input" id="cp-amount" inputmode="decimal" value="${esc(maxAmount)}"><span class="affix">${esc(sym)}</span></div></div>
        <div class="field"><label class="label" for="cp-payments">Payments to budget</label>
          <div class="input-group"><input class="input" id="cp-payments" inputmode="numeric" value="1"><span class="affix">payments</span></div></div>
      </div>
      <div class="field"><span class="label">Pay window</span>
        <fieldset class="seg" id="cp-window"><legend class="sr-only">Pay window</legend>${WINDOWS.filter(([s]) => s <= interval - 60 || s === 0).map(([s, l], i) =>
          `<input type="radio" name="cp-window" id="cpw-${i}" value="${s}"${s === window0 ? " checked" : ""}><label for="cpw-${i}">${esc(l)}</label>`).join("")}</fieldset></div>
      <p class="small muted">Same schedule as now: at most once every ${esc(every(interval))}. Ends on ${esc(day(Number(old.expiry) - (Number(old.expiry) - Math.floor(Date.now() / 1000)) % 86_400))} at the latest, before your agent keys expire.</p>
      <div class="quote" id="cp-quote"></div>
      <div id="change-msg" role="alert"></div>
      <div class="actions"><button class="btn btn-ghost" id="cp-cancel" type="button">Cancel</button><span class="spacer"></span><button class="btn btn-primary" id="cp-go" type="submit">${icon("fingerprint")} Review and sign</button></div>
    </form>`;
  $("#cp-cancel").onclick = () => d.reload();
  const val = (id: string) => $<HTMLInputElement>(id).value.trim();
  $("#cp-payee").addEventListener("input", () => {
    const v = val("#cp-payee"), m = $("#cp-payee-msg");
    const bad = !v ? "" : !isAddress(v) ? "That isn't a valid Celo address." : getAddress(v) === getAddress(d.wallet.address) ? "The recipient can't be your own wallet." : getAddress(v) === getAddress(old.payee) ? "That's the current payee." : "";
    m.className = `field-msg ${bad ? "bad" : v ? "ok" : ""}`;
    m.innerHTML = bad ? `${icon("alert")} ${esc(bad)}` : v ? `${icon("checkCircle")} Valid address · ${esc(short(getAddress(v)))}` : "";
  });

  $("#change-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const go = $<HTMLButtonElement>("#cp-go");
    const payee = val("#cp-payee"), amount = Number(val("#cp-amount")), payments = Number(val("#cp-payments"));
    const windowSeconds = Number(document.querySelector<HTMLInputElement>('input[name="cp-window"]:checked')?.value ?? 0);
    const errs = [
      !isAddress(payee) && "Enter the new recipient's Celo wallet address.",
      isAddress(payee) && getAddress(payee) === getAddress(d.wallet.address) && "The recipient can't be your own wallet.",
      isAddress(payee) && getAddress(payee) === getAddress(old.payee) && "That's the current payee.",
      !(amount > 0) && "Enter an amount.",
      amount > maxAmount && `The amount can be at most ${money(maxAmount, sym)}, your agent key's limit.`,
      !(Number.isInteger(payments) && payments >= 1 && payments <= 120) && "Payments to budget must be a whole number from 1 to 120.",
    ].filter((x): x is string => !!x);
    if (errs.length) { $("#change-msg").innerHTML = d.banner("bad", "alert", `<ul class="errs">${errs.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`); return; }
    if (!d.signer) { $("#change-msg").innerHTML = d.banner("warn", "warn", `<p>Sign in with your passkey first.</p>`); return; }
    d.busy(go, true); $("#change-msg").innerHTML = "";
    try {
      const q = await agentApi.rates(d.api, d.network, sym, amount);
      if (q.dollarsNeeded < d.minConversionUsd) throw new Error(`Each payment must convert at least $1 (Textile's minimum). Raise the amount to at least ${money(Math.ceil(d.minConversionUsd * q.rate), sym, 0)}.`);
      $("#cp-quote").innerHTML = `<div class="quote-row small">${icon("trend")} ${esc(money(amount, sym))} costs ${esc(usd(q.dollarsNeeded, 2))} right now${q.reference ? `, ${esc(pct(q.reference.vsReferencePct))} vs the official rate` : ""}.</div>`;
      const newParams: PactParams = { payee: getAddress(payee), local: params.local, amountPerPayment: parseUnits(String(amount), dec), intervalSeconds: interval, durationDays: days, payments,
        dollarsPerPaymentEstimate: parseUnits(q.dollarsNeeded.toFixed(6), 6) };
      const pl = plan(d.net, newParams);
      d.busy(go, false);
      const ok = await confirmDialog({ title: "Change who you pay?", confirm: "Sign with passkey",
        body: `<p>In one transaction:</p><ul class="errs"><li><b>Cancels pact #${esc(p.pactId)}</b>: no more payments to <span class="mono">${esc(short(old.payee))}</span>.</li>
          <li><b>Creates a new pact</b>: ${esc(money(amount, sym))} to <span class="mono">${esc(short(getAddress(payee)))}</span>, at most once every ${esc(every(interval))}, ${payments} payment${payments === 1 ? "" : "s"}, until ${esc(day(pl.expiry))}.</li></ul>
          <p>The agent keeps its keys, so there are no new key fees. The network fee is a few cents, paid in CELO.</p>` });
      if (!ok) return;
      d.busy(go, true); $("#change-msg").innerHTML = `<div class="status-line"><span class="spinner"></span>Confirm with your passkey…</div>`;
      const r = await d.execute(await changePayeeCalls(d.pc(), d.net, d.wallet.address, BigInt(p.pactId!), newParams, pl));
      if (r.status !== "CONFIRMED" || !r.transactionHash) throw new Error(`the transaction didn't confirm (${r.status})`);
      const newId = pactIdFromReceipt((await d.pc().waitForTransactionReceipt({ hash: r.transactionHash })).logs).toString();
      const stored = { ...newParams, amountPerPayment: newParams.amountPerPayment.toString(), dollarsPerPaymentEstimate: newParams.dollarsPerPaymentEstimate.toString() };
      const ph = { from: p.pactId!, to: newId, tx: r.transactionHash, params: stored, policy: { ...p.policy, windowSeconds } };
      d.save({ ...p, pendingHandover: ph }); // a failed handover can be finished later without re-signing
      $("#change-msg").innerHTML = `<div class="status-line"><span class="spinner"></span>Handing pact #${esc(newId)} to the agent; it checks everything onchain…</div>`;
      await handover({ ...d, progress: { ...p, pendingHandover: ph } }, ph);
    } catch (e) {
      $("#change-msg").innerHTML = d.banner("bad", "alert", `<p>${esc(explain(e))}</p>`);
      d.busy(go, false);
    }
  });
}


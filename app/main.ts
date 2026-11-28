// Paysworn onboarding app — a guided, resumable flow on top of src/onboard.ts (the same code the e2e test
// runs). Nothing secret is stored in the browser: the passkey lives in the OS keychain, session private
// keys live (sealed) in the agent service, and localStorage keeps only progress (addresses, pact id, the
// one-time registration token, key-free sessions).
import { CELO, CELO_SEPOLIA, createClient, createHeadlessPasskey, type PasskeySigner } from "@altananetwork/sdk";
import { createPublicClient, formatEther, formatUnits, getAddress, http, isAddress, parseAbi, parseEther, parseUnits, type Address, type Hex } from "viem";
import { agentApi, grantBoth, ownerSetupCalls, pactIdFromReceipt, plan, quoteGrantCost, type NetworkInfo, type PactParams } from "../src/onboard.js";

const API = (import.meta.env.VITE_API_BASE as string | undefined) ?? "http://127.0.0.1:5181";
const ATTRIBUTION_CODE = "celo_5dd113c1f89b";
const STEPS = ["Wallet", "Fund", "Pact", "Sign", "Done"] as const;
type Step = (typeof STEPS)[number];
type Cfg = Awaited<ReturnType<typeof agentApi.config>>[string];

// ---------- tiny view helpers ----------
const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const explain = (e: unknown) => {
  const x = e as { statement?: string; action?: string; message?: string };
  return esc(x.statement ? `${x.statement}${x.action ? ` ${x.action}` : ""}` : (x.message ?? String(e)).split("\n")[0]);
};

// ---------- state ----------
let cfgAll: Record<string, Cfg> = {};
let network = "testnet";
let step: Step = "Wallet";
let client: ReturnType<typeof createClient> | undefined;
let wallet: Awaited<ReturnType<NonNullable<typeof client>["createPasskeyWallet"]>> | undefined;
let signer: PasskeySigner | undefined;

interface Progress {
  params?: Omit<PactParams, "amountPerPayment" | "dollarsPerPaymentEstimate"> & { amountPerPayment: string; dollarsPerPaymentEstimate: string };
  policy?: { windowSeconds: number; targetRate?: number; floorRate?: number };
  baselineCostPct?: number;
  pactId?: string;
  setupTx?: string;
  prep?: { token: string; converter: { publicKey: Hex; address: Address }; payer: { publicKey: Hex; address: Address } };
  grants?: { converterSession: unknown; payerSession: unknown; converterTx?: string; payerTx?: string };
  proofUrl?: string;
  revokedTx?: string;
}
const pKey = () => `paysworn:${network}:${wallet?.address ?? "none"}`;
const loadProgress = (): Progress => { try { return JSON.parse(localStorage.getItem(pKey()) ?? "{}"); } catch { return {}; } };
const saveProgress = (p: Progress) => { try { localStorage.setItem(pKey(), JSON.stringify(p)); } catch { /* private mode: flow still works, just not resumable */ } };
const cfg = () => cfgAll[network]!;
const pc = () => createPublicClient({ transport: http(cfg().rpcUrl) });
const netInfo = (): NetworkInfo => cfg();
const paramsOf = (p: Progress): PactParams => ({ ...p.params!, amountPerPayment: BigInt(p.params!.amountPerPayment), dollarsPerPaymentEstimate: BigInt(p.params!.dollarsPerPaymentEstimate) });

function renderSteps() {
  const i = STEPS.indexOf(step);
  $("#steps").innerHTML = STEPS.map((s, j) => `<li class="${j === i ? "on" : j < i ? "done" : ""}">${j < i ? "✓ " : ""}${s}</li>`).join("");
}
function show(html: string) { renderSteps(); $("#view").innerHTML = html; }
function go(s: Step) { step = s; void render(); }

// ---------- boot ----------
async function boot() {
  try { cfgAll = await agentApi.config(API); }
  catch (e) { show(`<h2>Can't reach the Paysworn agent</h2><p class="bad">${explain(e)}</p><p class="muted">Service: <code>${esc(API)}</code></p>`); return; }
  const nets = Object.keys(cfgAll).filter((n) => !(cfgAll[n] as unknown as { unavailable?: string }).unavailable);
  const sel = $<HTMLSelectElement>("#network");
  sel.innerHTML = nets.map((n) => `<option value="${n}">${n === "mainnet" ? "Celo mainnet" : "Celo Sepolia (testnet)"}</option>`).join("");
  network = nets.includes(new URLSearchParams(location.search).get("net") ?? "") ? new URLSearchParams(location.search).get("net")! : nets[0]!;
  sel.value = network;
  sel.onchange = () => { network = sel.value; client = undefined; wallet = undefined; signer = undefined; go("Wallet"); };
  void render();
}

async function render() {
  if (!wallet && step !== "Wallet") step = "Wallet";
  if (step === "Wallet") return viewWallet();
  if (step === "Fund") return viewFund();
  if (step === "Pact") return viewPact();
  if (step === "Sign") return viewSign();
  return viewDone();
}

// ---------- 1. wallet ----------
function altana() {
  client ??= createClient({ chains: [network === "mainnet" ? CELO : CELO_SEPOLIA], appCode: [ATTRIBUTION_CODE], agentIdentity: false });
  return client;
}
function viewWallet() {
  show(`<h2>Your wallet</h2>
    <p>Paysworn pays from <b>your own</b> smart wallet. It's protected by a passkey on this device (Face ID, fingerprint or PIN) — there's no seed phrase, and nobody else, including Paysworn, can move your money.</p>
    <div class="actions">
      <button class="primary" id="create">Create a wallet with a passkey</button>
      <button id="signin">I already have one — sign in</button>
    </div>
    ${network === "testnet" ? `<p class="muted">Just trying the testnet demo? <button class="ghost" id="temp">Use a temporary test wallet</button><br><span class="hint">Testnet only. Its key lives in this tab's memory and is gone when you close it — never use one for real money.</span></p>` : ""}
    <p class="muted" id="msg"></p>
    <div id="passkey-warn"></div>`);
  // Not every browser can create passkeys (e.g. embedded webviews). Say so up front instead of failing later.
  void (async () => {
    const pk = (window as { PublicKeyCredential?: { isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean> } }).PublicKeyCredential;
    const platform = pk?.isUserVerifyingPlatformAuthenticatorAvailable ? await pk.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false) : false;
    if (!pk) $("#passkey-warn").innerHTML = `<div class="banner bad">This browser can't use passkeys. Open this page in Chrome, Safari, Edge or Firefox on your phone or computer.</div>`;
    else if (!platform) $("#passkey-warn").innerHTML = `<div class="banner warn">This browser has no built-in passkey (Windows Hello, Touch ID, Face ID or Android). You can still continue with a phone or security key when prompted — or open this page on your phone.</div>`;
  })();
  const busy = (t: string) => { $("#msg").innerHTML = esc(t); $<HTMLButtonElement>("#create").disabled = $<HTMLButtonElement>("#signin").disabled = true; };
  const fail = (e: unknown) => { $("#msg").innerHTML = `<span class="bad">${explain(e)}</span>`; $<HTMLButtonElement>("#create").disabled = $<HTMLButtonElement>("#signin").disabled = false; };
  $("#create").onclick = async () => {
    busy("Follow your device's passkey prompt…");
    try { const r = await altana().createPasskeyWallet({ name: "Paysworn" }); wallet = r; signer = r.signer; go("Fund"); } catch (e) { fail(e); }
  };
  if (network === "testnet") $("#temp").onclick = async () => {
    busy("Creating a temporary testnet wallet…");
    try {
      const s = createHeadlessPasskey(); // in-memory P256 key; testnet demo only
      const w = await altana().createWallet({ signer: s });
      wallet = { ...w, signer: s } as typeof wallet; signer = s; go("Fund");
    } catch (e) { fail(e); }
  };
  $("#signin").onclick = async () => {
    busy("Choose your Paysworn passkey…");
    try { const r = await altana().recoverFromPasskey(); wallet = r; signer = r.signer; const p = loadProgress(); go(p.proofUrl ? "Done" : p.pactId || p.params ? "Sign" : "Fund"); } catch (e) { fail(e); }
  };
}

// ---------- 2. fund ----------
let balTimer: number | undefined;
async function viewFund() {
  const c = cfg();
  const testnet = network === "testnet";
  show(`<h2>Add funds</h2>
    <p>Your wallet address on Celo:</p>
    <div class="box"><span class="mono" id="addr">${esc(wallet!.address)}</span> <button class="ghost" id="copy">Copy</button></div>
    ${testnet
      ? `<p>On testnet, Paysworn can send you test dollars and gas.</p><div class="actions"><button id="faucet">Get test funds</button></div>`
      : `<ul><li>Send <b>${esc(c.dollar.symbol)}</b> for the payments (on the <b>Celo</b> network).</li>
         <li>Send about <b>2 CELO</b> for one-time setup fees (Keystore registrations, $0.50 each) and network fees.</li>
         <li>Use a plain transfer from any wallet or exchange that supports Celo.</li></ul>`}
    <h3>Balances</h3>
    <dl id="bal"><dt>CELO</dt><dd>…</dd><dt>${esc(c.dollar.symbol)}</dt><dd>…</dd></dl>
    <div class="actions"><button class="primary" id="next" disabled>Continue</button></div>
    <p class="muted" id="msg"></p>`);
  $("#copy").onclick = () => navigator.clipboard?.writeText(wallet!.address);
  $("#next").onclick = () => { clearInterval(balTimer); go("Pact"); };
  if (testnet) $("#faucet").onclick = async () => {
    $<HTMLButtonElement>("#faucet").disabled = true; $("#msg").textContent = "Sending test funds…";
    try { const r = await agentApi.fundTestnet(API, wallet!.address); $("#msg").textContent = `Sent ${r.tUSD} tUSD${r.celo ? ` and ${r.celo} CELO` : ""}. Balances update in a few seconds.`; }
    catch (e) { $("#msg").innerHTML = `<span class="bad">${explain(e)}</span>`; $<HTMLButtonElement>("#faucet").disabled = false; }
  };
  const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);
  const refresh = async () => {
    if (step !== "Fund") return clearInterval(balTimer);
    try {
      const [celo, usd] = await Promise.all([pc().getBalance({ address: wallet!.address }), pc().readContract({ address: c.dollar.address, abi: erc20, functionName: "balanceOf", args: [wallet!.address] })]);
      $("#bal").innerHTML = `<dt>CELO</dt><dd>${Number(formatEther(celo)).toFixed(4)}</dd><dt>${esc(c.dollar.symbol)}</dt><dd>${Number(formatUnits(usd, 6)).toFixed(2)}</dd>`;
      $<HTMLButtonElement>("#next").disabled = !(celo >= parseEther("0.5") && usd > 0n);
    } catch { /* transient RPC error: next poll */ }
  };
  clearInterval(balTimer); balTimer = window.setInterval(refresh, 5000); void refresh();
}

// ---------- 3. pact ----------
function viewPact() {
  const c = cfg(), testnet = network === "testnet", p = loadProgress();
  const intervals = testnet ? [[300, "every 5 minutes"], [900, "every 15 minutes"], [3600, "hourly"]] : [[86_400, "daily"], [2 * 86_400, "every 2 days"], [7 * 86_400, "weekly"], [30 * 86_400, "monthly (30 days)"]];
  const windows = testnet ? [[0, "as soon as due"], [60, "within 1 minute"], [120, "within 2 minutes"]] : [[0, "as soon as due"], [3600, "within 1 hour"], [6 * 3600, "within 6 hours"], [12 * 3600, "within 12 hours"]];
  show(`<h2>Who do you pay?</h2>
    <label>Recipient's wallet address <span class="hint">— their Celo wallet; payments can only ever go here</span></label>
    <input id="payee" placeholder="0x…" value="${esc(p.params?.payee ?? "")}" autocomplete="off">
    <div class="row">
      <div><label>Currency</label><select id="local" class="full">${c.locals.map((l) => `<option value="${esc(l.symbol)}">${esc(l.symbol)}</option>`).join("")}</select></div>
      <div><label>Amount per payment</label><input id="amount" inputmode="decimal" value="${esc(p.params ? formatUnits(BigInt(p.params.amountPerPayment), p.params.local.decimals) : testnet ? "2000" : "5000")}"></div>
    </div>
    <div class="row">
      <div><label>How often</label><select id="interval" class="full">${intervals.map(([s, l]) => `<option value="${s}">${l}</option>`).join("")}</select></div>
      <div><label>Pay window <span class="hint">— time the agent may wait for a better rate</span></label><select id="window" class="full">${windows.map(([s, l]) => `<option value="${s}">${l}</option>`).join("")}</select></div>
    </div>
    <div class="row">
      <div><label>For how long (days)</label><input id="days" inputmode="numeric" value="${esc(p.params?.durationDays ?? (testnet ? 2 : 30))}"></div>
      <div><label>Payments to budget <span class="hint">— a hard lifetime cap</span></label><input id="payments" inputmode="numeric" value="${esc(p.params?.payments ?? 4)}"></div>
    </div>
    <div class="box" id="quote">Getting a live price…</div>
    <details><summary>Optional: rate rules and your current cost</summary>
      <div class="row">
        <div><label>Convert at once if the rate reaches <span class="hint">(per $1)</span></label><input id="target" inputmode="decimal" placeholder="none"></div>
        <div><label>Never convert below <span class="hint">(per $1)</span></label><input id="floor" inputmode="decimal" placeholder="none"></div>
      </div>
      <label>What does paying this person cost you today? <span class="hint">— % over the official rate, for your savings receipts (e.g. 3.5)</span></label>
      <input id="baseline" inputmode="decimal" placeholder="optional" value="${esc(p.baselineCostPct ?? "")}">
    </details>
    <div class="actions"><button class="ghost" id="back">Back</button><button class="primary" id="next" disabled>Review</button></div>
    <p class="muted" id="msg"></p>`);
  if (p.params) { $<HTMLSelectElement>("#local").value = p.params.local.symbol; $<HTMLSelectElement>("#interval").value = String(p.params.intervalSeconds); }
  if (p.policy) $<HTMLSelectElement>("#window").value = String(p.policy.windowSeconds);
  $("#back").onclick = () => go("Fund");
  let live: { dollarsNeeded: number; rate: number } | undefined;
  const local = () => c.locals.find((l) => l.symbol === $<HTMLSelectElement>("#local").value)!;
  let t: number | undefined;
  const requote = () => {
    clearTimeout(t); $<HTMLButtonElement>("#next").disabled = true; live = undefined;
    t = window.setTimeout(async () => {
      const amount = Number($<HTMLInputElement>("#amount").value);
      if (!(amount > 0)) { $("#quote").innerHTML = `<span class="bad">Enter an amount.</span>`; return; }
      try {
        const r = await agentApi.rates(API, network, local().symbol, amount);
        live = r;
        const ref = r.reference ? ` · <span class="${r.reference.vsReferencePct >= 0 ? "ok" : "warn"}">${r.reference.vsReferencePct >= 0 ? "+" : ""}${r.reference.vsReferencePct.toFixed(2)}% vs the official rate</span> (${esc(r.reference.source)})` : "";
        $("#quote").innerHTML = `Right now <b>${esc(amount.toLocaleString())} ${esc(local().symbol)}</b> costs <b>$${r.dollarsNeeded.toFixed(4)}</b> — ${r.rate.toLocaleString(undefined, { maximumFractionDigits: 2 })} per $1, fees included${ref}.`;
        $<HTMLButtonElement>("#next").disabled = false;
      } catch (e) { $("#quote").innerHTML = `<span class="bad">${explain(e)}</span>`; }
    }, 350);
  };
  for (const id of ["#amount", "#local"]) $(id).addEventListener("input", requote);
  requote();
  $("#next").onclick = () => {
    const payee = $<HTMLInputElement>("#payee").value.trim();
    const days = Number($<HTMLInputElement>("#days").value), payments = Number($<HTMLInputElement>("#payments").value);
    const interval = Number($<HTMLSelectElement>("#interval").value), windowSeconds = Number($<HTMLSelectElement>("#window").value);
    const num = (id: string) => { const v = $<HTMLInputElement>(id).value.trim(); return v === "" ? undefined : Number(v); };
    const target = num("#target"), floor = num("#floor"), baseline = num("#baseline");
    const errs = [
      !isAddress(payee) && "the recipient address isn't valid",
      isAddress(payee) && getAddress(payee) === getAddress(wallet!.address) && "the recipient can't be your own wallet",
      !(days >= 1 && days <= 365) && "duration must be 1–365 days",
      !(Number.isInteger(payments) && payments >= 1 && payments <= 120) && "payments must be a whole number from 1 to 120",
      days * 86_400 < interval && "the pact must last at least one payment interval",
      windowSeconds > interval - 60 && "the pay window must be shorter than the interval",
      target !== undefined && !(target > 0) && "target rate must be positive",
      floor !== undefined && !(floor > 0) && "floor rate must be positive",
      target !== undefined && floor !== undefined && target < floor && "target rate must be at least the floor",
      baseline !== undefined && !(baseline >= 0 && baseline <= 50) && "your current cost must be 0–50%",
      !live && "wait for the live price",
    ].filter(Boolean);
    if (errs.length) { $("#msg").innerHTML = `<span class="bad">Please fix: ${esc(errs.join("; "))}.</span>`; return; }
    const l = local();
    saveProgress({
      ...loadProgress(),
      params: { payee: getAddress(payee), local: l, amountPerPayment: parseUnits($<HTMLInputElement>("#amount").value, l.decimals).toString(), intervalSeconds: interval,
        durationDays: days, payments, dollarsPerPaymentEstimate: parseUnits(live!.dollarsNeeded.toFixed(6), 6).toString() },
      policy: { windowSeconds, targetRate: target, floorRate: floor },
      baselineCostPct: baseline,
    });
    go("Sign");
  };
}

// ---------- 4. review & sign ----------
type TaskState = "todo" | "run" | "ok" | "fail";
function viewSign() {
  const p = loadProgress();
  if (!p.params) return go("Pact");
  const params = paramsOf(p), c = cfg(), pl = plan(netInfo(), params);
  const fmtL = (x: bigint) => `${Number(formatUnits(x, params.local.decimals)).toLocaleString()} ${params.local.symbol}`;
  const fmtD = (x: bigint) => `${Number(formatUnits(x, 6)).toFixed(2)} ${c.dollar.symbol}`;
  const every = (s: number) => (s % 86_400 === 0 ? `${s / 86_400} day${s === 86_400 ? "" : "s"}` : s % 3600 === 0 ? `${s / 3600} h` : `${s / 60} min`);
  show(`<h2>Review what you'll sign</h2>
    <dl>
      <dt>Pays</dt><dd><b>${fmtL(params.amountPerPayment)}</b> to <span class="mono">${esc(params.payee)}</span>, at most once every ${every(params.intervalSeconds)}</dd>
      <dt>Ends</dt><dd>${new Date(pl.expiry * 1000).toLocaleString()} — both agent keys expire then too</dd>
      <dt>Budget</dt><dd>at most ${fmtL(pl.payBudget)} paid out and ${fmtD(pl.convertBudget)} converted, ever (you can't be charged more)</dd>
      <dt>Agent key 1</dt><dd><b>Converter</b> — can only fill Textile FX quotes; at most ${fmtD(pl.converter.spend[0]!.limit)} per ${pl.period}</dd>
      <dt>Agent key 2</dt><dd><b>Payer</b> — can only pay this pact; at most ${fmtL(pl.payer.spend[0]!.limit)} per ${pl.period}</dd>
      <dt>Pay window</dt><dd>${p.policy!.windowSeconds ? `the agent may wait up to ${every(p.policy!.windowSeconds)} for a better rate` : "convert as soon as each payment is due"}</dd>
    </dl>
    <ul class="tasks" id="tasks"></ul>
    <div class="actions"><button class="ghost" id="back">Edit</button><button class="primary" id="go">Sign with passkey</button></div>
    <p class="muted" id="msg">You'll confirm three times with your passkey: create the pact, then grant each agent key.</p>`);
  const tasks: [string, string, TaskState, string?][] = [
    ["pact", "Create the pact and its budgets (passkey)", p.pactId ? "ok" : "todo"],
    ["prep", "Paysworn prepares its two keys (you get only their public keys)", p.prep ? "ok" : "todo"],
    ["cost", "Check your wallet covers the one-time setup fees", p.grants ? "ok" : "todo"],
    ["grant", "Grant the Converter and Payer keys (passkey, twice)", p.grants ? "ok" : "todo"],
    ["reg", "Hand over to the agent (it verifies everything onchain)", p.proofUrl ? "ok" : "todo"],
  ];
  const draw = () => { $("#tasks").innerHTML = tasks.map(([, label, s, note]) => `<li><span class="icon">${{ todo: "○", run: "◌", ok: "✓", fail: "✕" }[s]}</span><span class="${s === "ok" ? "ok" : s === "fail" ? "bad" : ""}">${esc(label)}${note ? ` — ${note}` : ""}</span></li>`).join(""); };
  const set = (id: string, s: TaskState, note?: string) => { const t = tasks.find((x) => x[0] === id)!; t[2] = s; t[3] = note; draw(); };
  draw();
  $("#back").onclick = () => go("Pact");
  $("#go").onclick = async () => {
    const btn = $<HTMLButtonElement>("#go"); btn.disabled = true; $<HTMLButtonElement>("#back").disabled = true;
    const link = (tx: string) => `<a href="${esc(c.explorer)}/tx/${esc(tx)}" target="_blank" rel="noopener">view</a>`;
    let cur = "pact";
    try {
      let prog = loadProgress();
      if (!prog.pactId) {
        set("pact", "run", "confirm with your passkey");
        const r = await altana().execute({ wallet: wallet!, signer: signer!, calls: await ownerSetupCalls(pc() as never, netInfo(), wallet!.address, params, pl) });
        if (r.status !== "CONFIRMED" || !r.transactionHash) throw new Error(`the setup transaction didn't confirm (${r.status})`);
        const pactId = pactIdFromReceipt((await pc().waitForTransactionReceipt({ hash: r.transactionHash })).logs);
        prog = { ...prog, pactId: pactId.toString(), setupTx: r.transactionHash }; saveProgress(prog);
      }
      set("pact", "ok", `pact #${esc(prog.pactId)} ${prog.setupTx ? link(prog.setupTx) : ""}`);
      cur = "prep";
      if (!prog.prep) { set("prep", "run"); prog = { ...prog, prep: await agentApi.prepare(API, network, wallet!.address) }; saveProgress(prog); }
      set("prep", "ok");
      cur = "cost";
      if (!prog.grants) {
        set("cost", "run");
        const q = await quoteGrantCost({ client: altana() as never, wallet: wallet!, signer: signer!, prep: prog.prep!, pl, feeCapWei: parseEther(c.sessionFeeCapCelo) });
        if (!q.enough) {
          set("cost", "fail", `needs about ${Number(formatEther(q.neededWei)).toFixed(3)} CELO; you have ${Number(formatEther(q.haveWei)).toFixed(3)}. Add CELO, then press Sign again.`);
          btn.disabled = false; $<HTMLButtonElement>("#back").disabled = false; return;
        }
        set("cost", "ok", `about ${Number(formatEther(q.neededWei)).toFixed(3)} CELO`);
        cur = "grant";
        set("grant", "run", "confirm with your passkey (twice)");
        const g = await grantBoth({ client: altana() as never, wallet: wallet!, signer: signer!, prep: prog.prep!, pl, feeCapWei: parseEther(c.sessionFeeCapCelo) });
        prog = { ...prog, grants: { converterSession: g.converterSession, payerSession: g.payerSession, converterTx: g.converter.transactionHash, payerTx: g.payer.transactionHash } }; saveProgress(prog);
      }
      set("cost", "ok"); set("grant", "ok");
      cur = "reg";
      if (!prog.proofUrl) {
        set("reg", "run");
        const r = await agentApi.register(API, { network, token: prog.prep!.token, pactId: prog.pactId, converterSession: prog.grants!.converterSession, payerSession: prog.grants!.payerSession, policy: prog.policy, baselineCostPct: prog.baselineCostPct });
        prog = { ...prog, proofUrl: r.proofUrl }; saveProgress(prog);
      }
      set("reg", "ok");
      go("Done");
    } catch (e) {
      set(cur, "fail", explain(e));
      $("#msg").textContent = "Nothing was lost — fix the issue and press Sign again to continue from this step.";
      btn.disabled = false; $<HTMLButtonElement>("#back").disabled = false;
    }
  };
}

// ---------- 5. done ----------
let statusTimer: number | undefined;
function viewDone() {
  const p = loadProgress(), c = cfg();
  if (!p.proofUrl) return go("Sign");
  show(`<h2>You're set ✓</h2>
    <p>Paysworn's agent now handles pact <b>#${esc(p.pactId)}</b>. Send this link to the person you pay — it proves, straight from the chain, what they'll receive and that it's funded:</p>
    <div class="box"><a class="mono" href="${esc(p.proofUrl)}" target="_blank" rel="noopener">${esc(p.proofUrl)}</a> <button class="ghost" id="copy">Copy</button></div>
    <h3>Agent activity</h3><div id="feed" class="muted">Loading…</div>
    <h3>Receipts</h3><div id="receipts" class="muted">No payments yet.</div>
    <h3>Stop payments</h3>
    <p class="muted">Revoking the Payer key stops all future payments in one transaction. It can't be undone — you'd set up a new pact to start again.</p>
    <div class="actions"><button class="danger" id="revoke" ${p.revokedTx ? "disabled" : ""}>${p.revokedTx ? "Payer key revoked" : "Stop payments (revoke Payer key)"}</button></div>
    <p id="msg">${p.revokedTx ? `<span class="ok">Revoked — <a href="${esc(c.explorer)}/tx/${esc(p.revokedTx)}" target="_blank" rel="noopener">transaction</a>.</span>` : ""}</p>`);
  $("#copy").onclick = () => navigator.clipboard?.writeText(p.proofUrl!);
  $("#revoke").onclick = async () => {
    if (!signer) { $("#msg").innerHTML = `<span class="bad">Sign in with your passkey first.</span>`; return; }
    if (!confirm("Stop all future payments under this pact? This can't be undone.")) return;
    $<HTMLButtonElement>("#revoke").disabled = true; $("#msg").textContent = "Confirm with your passkey…";
    try {
      const r = await altana().revokeSession({ wallet: wallet!, signer: signer!, session: p.prep!.payer.publicKey });
      saveProgress({ ...loadProgress(), revokedTx: r.transactionHash });
      $("#msg").innerHTML = `<span class="ok">Payer key revoked${r.transactionHash ? ` — <a href="${esc(c.explorer)}/tx/${esc(r.transactionHash)}" target="_blank" rel="noopener">transaction</a>` : ""}. The agent stops at its next check.</span>`;
    } catch (e) { $("#msg").innerHTML = `<span class="bad">${explain(e)}</span>`; $<HTMLButtonElement>("#revoke").disabled = false; }
  };
  const refresh = async () => {
    if (step !== "Done") return clearInterval(statusTimer);
    try {
      const s = await agentApi.pact(API, network, p.pactId!);
      const status = s.status === "active" ? `<span class="ok">active</span>` : `<span class="bad">${esc(s.status)}</span>`;
      $("#feed").innerHTML = `<p>Status: ${status}${s.nextCheckAt ? ` · next check ${new Date(s.nextCheckAt * 1000).toLocaleTimeString()}` : ""}</p>
        <table><tr><th>When</th><th>What</th></tr>${s.events.slice(0, 12).map((e) => `<tr><td>${new Date(e.t * 1000).toLocaleString()}</td><td><b>${esc(e.type)}</b> ${esc(e.message)}${e.tx ? ` <a href="${esc(c.explorer)}/tx/${esc(e.tx)}" target="_blank" rel="noopener">tx</a>` : ""}</td></tr>`).join("")}</table>`;
      const rs = s.receipts as Array<{ t: number; dollarsSpent?: number; localDelivered?: number; effectiveRate?: number; vsReferencePct?: number; savedVsBaselineUsd?: number; payTx: string }>;
      if (rs.length) $("#receipts").innerHTML = `<table><tr><th>When</th><th>Paid</th><th>Cost</th><th>Rate vs official</th><th>Saved</th></tr>${rs.map((r) =>
        `<tr><td>${new Date(r.t * 1000).toLocaleString()}</td><td>${esc(r.localDelivered?.toLocaleString() ?? "—")}</td><td>${r.dollarsSpent !== undefined ? `$${r.dollarsSpent.toFixed(4)}` : "—"}</td>
         <td>${r.vsReferencePct !== undefined ? `${r.vsReferencePct >= 0 ? "+" : ""}${r.vsReferencePct.toFixed(2)}%` : "—"}</td><td>${r.savedVsBaselineUsd !== undefined ? `$${r.savedVsBaselineUsd.toFixed(4)}` : "—"}</td></tr>`).join("")}</table>`;
    } catch (e) { $("#feed").innerHTML = `<span class="bad">${explain(e)}</span>`; }
  };
  clearInterval(statusTimer); statusTimer = window.setInterval(refresh, 10_000); void refresh();
}

void boot();

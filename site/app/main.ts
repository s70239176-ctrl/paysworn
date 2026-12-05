// Paysworn onboarding app: a guided, resumable flow on top of src/onboard.ts (the same code the e2e test
// runs). Nothing secret is stored in the browser: the passkey lives in the OS keychain, session private keys
// live (sealed) in the agent service, and localStorage keeps only progress (addresses, pact id, the one-time
// registration token, key-free sessions).
import { CELO, CELO_SEPOLIA, createClient, createHeadlessPasskey, type PasskeySigner } from "@altananetwork/sdk";
import { createPublicClient, formatEther, formatUnits, getAddress, http, isAddress, parseAbi, parseEther, parseUnits, type Address, type Hex } from "viem";
import { passkeyName, relayKnowsWallet, rememberPasskeyWallet, signInWithPasskey } from "./passkeyWallets.js";
import { agentApi, grantBoth, ownerSetupCalls, pactIdFromReceipt, plan, quoteGrantCost, quoteRevokeCost, revokePayer, type NetworkInfo, type PactParams } from "../../src/onboard.js";
import {
  $, AGENT_API, addrLink, confirmDialog, REPO, SAMPLE_PROOF, copyButton, currency, day, esc, every, explain, icon, money, mountChrome, pct, qrSvg, rateFmt, relative, seal,
  short, toast, txLink, usd, when, type IconName,
} from "../shared/ui.js";
import "./app.css";

const API = AGENT_API ?? "";
const ATTRIBUTION_CODE = "celo_5dd113c1f89b";
/** Textile's minimum conversion is $1; 3% headroom so a rate move before payment can't drop under it. */
const MIN_CONVERSION_USD = 1.03;
const STEPS = [["Wallet", "wallet"], ["Fund", "coins"], ["Pact", "scroll"], ["Sign", "pen"], ["Done", "badge"]] as const satisfies readonly (readonly [string, IconName])[];
type Step = (typeof STEPS)[number][0];
type Cfg = Awaited<ReturnType<typeof agentApi.config>>[string];

mountChrome("app", `<label class="sr-only" for="network">Network</label><select class="select select-sm" id="network" aria-label="Network" hidden></select>`);

// ---------------------------------------------------------------- state
let cfgAll: Record<string, Cfg> = {};
let network = "testnet";
let step: Step = "Wallet";
let client: ReturnType<typeof createClient> | undefined;
let wallet: Awaited<ReturnType<NonNullable<typeof client>["createPasskeyWallet"]>> | undefined;
let signer: PasskeySigner | undefined;
let agentStatus: string | undefined;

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
const saveProgress = (p: Progress) => { try { localStorage.setItem(pKey(), JSON.stringify(p)); } catch { /* private mode: the flow still works, just not resumable */ } };
const cfg = () => cfgAll[network]!;
const pc = () => createPublicClient({ transport: http(cfg().rpcUrl) });
const netInfo = (): NetworkInfo => cfg();
const paramsOf = (p: Progress): PactParams => ({ ...p.params!, amountPerPayment: BigInt(p.params!.amountPerPayment), dollarsPerPaymentEstimate: BigInt(p.params!.dollarsPerPaymentEstimate) });
const isTestnet = () => network === "testnet";

// ---------------------------------------------------------------- shell
function renderSteps() {
  const i = STEPS.findIndex(([s]) => s === step);
  $("#steps").innerHTML = STEPS.map(([s], j) =>
    `<li class="${j === i ? "on" : j < i ? "done" : ""}"${j === i ? ` aria-current="step"` : ""}><span class="sr-only">Step ${j + 1} of ${STEPS.length}: </span><span class="l">${s}</span>${j < i ? `<span class="sr-only"> (done)</span>` : ""}</li>`).join("");
}
function show(html: string) {
  renderSteps();
  const v = $("#view");
  v.innerHTML = html;
  v.classList.remove("enter"); void v.offsetWidth; v.classList.add("enter");
  renderSummary();
}
function go(s: Step) { step = s; void render(); scrollTo({ top: 0, behavior: "smooth" }); }
const head = (eyebrow: string, title: string, lede?: string) =>
  `<p class="eyebrow">${esc(eyebrow)}</p><h1 class="view-title" id="view-title">${esc(title)}</h1>${lede ? `<p class="view-lede">${lede}</p>` : ""}`;
const banner = (kind: "ok" | "warn" | "bad" | "info", ic: IconName, html: string) => `<div class="banner ${kind}">${icon(ic)}<div>${html}</div></div>`;
const busy = (b: HTMLButtonElement, on: boolean) => { b.classList.toggle("is-busy", on); b.disabled = on; b.setAttribute("aria-busy", String(on)); };

// ---------------------------------------------------------------- live pact summary (the aside)
interface Draft { payee?: string; local?: string; amount?: number; interval?: number; window?: number; days?: number; payments?: number; dollars?: number }
let draft: Draft = {};
function renderSummary() {
  const p = loadProgress();
  const d: Draft = { ...draft };
  if (p.params && step !== "Pact") {
    d.payee = p.params.payee; d.local = p.params.local.symbol; d.amount = Number(formatUnits(BigInt(p.params.amountPerPayment), p.params.local.decimals));
    d.interval = p.params.intervalSeconds; d.days = p.params.durationDays; d.payments = p.params.payments; d.window = p.policy?.windowSeconds;
    d.dollars = Number(formatUnits(BigInt(p.params.dollarsPerPaymentEstimate), 6));
  }
  const stopped = !!p.revokedTx || (agentStatus !== undefined && agentStatus !== "active");
  const status = stopped ? ["bad", "Stopped"] : p.proofUrl ? ["ok", "Active"] : p.pactId ? ["info", "Signing"] : p.params ? ["info", "Ready to sign"] : ["", "Draft"];
  const ph = (t: string) => `<span class="placeholder">${t}</span>`;
  const sym = d.local ?? cfgAll[network]?.locals[0]?.symbol ?? "cNGN";
  const amount = d.amount && d.amount > 0 ? money(d.amount, sym) : null;
  const expiry = d.days ? Math.floor(Date.now() / 1000) + d.days * 86_400 : null;
  $("#summary").innerHTML = `
    <div class="cert summary-cert">
      ${seal(stopped ? "bad" : p.proofUrl ? "ok" : "pending", p.proofUrl && !stopped ? "Sworn onchain · Enforced by Celo · " : "Paysworn pact · Not yet signed · ")}
      <div class="row" style="gap:8px"><span class="eyebrow">Your pact${p.pactId ? ` #${esc(p.pactId)}` : ""}</span></div>
      <span class="badge ${status[0]}" style="margin-top:10px">${esc(status[1])}</span>
      <div class="cert-amount" style="margin-top:18px">${amount ? esc(amount) : `<span class="placeholder" style="font-size:28px">Amount</span>`}${d.interval ? `<small>every ${esc(every(d.interval))}</small>` : ""}</div>
      <dl class="cert-rows">
        <div><dt>To</dt><dd>${d.payee && isAddress(d.payee) ? `<span class="mono">${esc(short(getAddress(d.payee)))}</span> <span class="muted">(fixed)</span>` : ph("Recipient's wallet")}</dd></div>
        <div><dt>From</dt><dd>${wallet ? `<span class="mono">${esc(short(wallet.address))}</span> <span class="muted">(your wallet)</span>` : ph("Your wallet")}</dd></div>
        <div><dt>Currency</dt><dd>${esc(currency(sym).name)} <span class="muted">(${esc(sym)})</span></dd></div>
        <div><dt>Until</dt><dd>${expiry ? `${esc(day(expiry))}${d.payments ? ` <span class="muted">· max ${d.payments} payments</span>` : ""}` : ph("End date")}</dd></div>
        <div><dt>Est. cost</dt><dd>${d.dollars ? `${esc(usd(d.dollars, 2))} per payment <span class="muted">at today's rate</span>` : ph("Live quote")}</dd></div>
      </dl>
    </div>
    <div class="card card-pad trust">
      <h2 class="section-title">${icon("shield")} What the agent can do</h2>
      <ul class="trust-list">
        <li class="yes">${icon("check")}<span>Convert your dollars to ${esc(sym)} through Textile FX, within a cap per period</span></li>
        <li class="yes">${icon("check")}<span>Pay <b>this pact only</b>: the fixed person, the fixed amount, on schedule</span></li>
        <li class="no">${icon("ban")}<span>Send your money anywhere else, approve spending, or go past a cap</span></li>
        <li class="no">${icon("ban")}<span>Act after the pact ends, or after you press Stop</span></li>
      </ul>
      <p class="tiny muted" style="margin-top:12px">These limits are written into your wallet and enforced by the chain, not by Paysworn's servers.</p>
    </div>`;
}

// ---------------------------------------------------------------- boot
async function boot() {
  if (!AGENT_API) return viewPreview();
  // A free host may be waking the service from sleep (about a minute): keep trying, and say so, before failing.
  const t0 = Date.now();
  let lastError: unknown;
  for (let attempt = 0; ; attempt++) {
    try { cfgAll = await agentApi.config(API); lastError = undefined; break; }
    catch (e) { lastError = e; }
    if (Date.now() - t0 > 90_000) break;
    if (attempt === 0) $("#view").innerHTML = `${head("Connecting", "Waking up the agent…")}<p class="view-lede">The Paysworn agent runs on free hosting, which can take up to a minute to wake. This page continues on its own.</p><div class="status-line"><span class="spinner"></span>Connecting to the agent service…</div>`;
    await new Promise((r) => setTimeout(r, 5000));
  }
  if (lastError) {
    show(`${head("Connection", "Can't reach the Paysworn agent")}
      ${banner("bad", "alert", `<p><b>${esc(explain(lastError))}</b></p><p>The agent service at <code>${esc(API)}</code> didn't answer. It may be restarting; try again in a moment.</p>`)}
      <div class="actions"><button class="btn btn-primary" id="retry">${icon("refresh")} Try again</button></div>`);
    $("#retry").onclick = () => location.reload();
    return;
  }
  const nets = Object.keys(cfgAll).filter((n) => !(cfgAll[n] as unknown as { unavailable?: string }).unavailable);
  const sel = $<HTMLSelectElement>("#network");
  sel.innerHTML = nets.map((n) => `<option value="${n}">${n === "mainnet" ? "Celo mainnet" : "Testnet"}</option>`).join("");
  sel.hidden = false;
  const want = new URLSearchParams(location.search).get("net") ?? "";
  network = nets.includes(want) ? want : nets[0]!;
  sel.value = network;
  sel.onchange = () => { network = sel.value; client = undefined; wallet = undefined; signer = undefined; draft = {}; agentStatus = undefined; go("Wallet"); };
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

// Production build without a hosted agent service: say so plainly and point to what works today.
function viewPreview() {
  show(`${head("Preview", "The hosted app opens with mainnet")}
    <p class="view-lede">Paysworn's agent service runs every pact it manages, so the app needs it online. The hosted service goes live with the mainnet launch. Until then, everything below works today.</p>
    <div class="options">
      <a class="option primary" href="${SAMPLE_PROOF}" style="text-decoration:none">
        <span class="oi">${icon("eye")}</span><span class="ot">See a real testnet pact ${icon("arrow")}</span>
        <span class="od">Paid by the agent on Celo Sepolia, then stopped by its owner. Read straight from the chain.</span></a>
      <a class="option" href="${REPO}#try-it" target="_blank" rel="noopener" style="text-decoration:none">
        <span class="oi">${icon("code")}</span><span class="ot">Run the full app locally ${icon("arrow")}</span>
        <span class="od">The agent service and this app run end to end on testnet with test funds. Setup takes a few commands.</span></a>
    </div>
    <div style="margin-top:20px">${banner("info", "info", `<p>Every step of this app has been run on Celo Sepolia: wallet, funding, pact, signing, conversion, payment and Stop payments. <a href="${REPO}/blob/main/docs/REHEARSAL.md" target="_blank" rel="noopener">Read the evidence</a>.</p>`)}</div>`);
  $("#steps").innerHTML = "";
}

// ---------------------------------------------------------------- 1. wallet
function altana() {
  client ??= createClient({ chains: [isTestnet() ? CELO_SEPOLIA : CELO], appCode: [ATTRIBUTION_CODE], agentIdentity: false });
  return client;
}
function viewWallet() {
  const netNote = isTestnet()
    ? banner("warn", "warn", `<p><b>You're on the testnet.</b> Wallets made here use test money only and can't hold real funds. For real payments, switch the network (top right) to <b>Celo mainnet</b> first.</p>`)
    : banner("info", "info", `<p><b>You're on Celo mainnet:</b> real money. Each wallet works only on the network it was created on.</p>`);
  show(`${head("Step 1 · Wallet", "Your own dollar wallet", "Paysworn pays from <b>your</b> smart wallet. A passkey on this device protects it: Face ID, a fingerprint, Windows Hello or a PIN. There's no seed phrase, and nobody else can move your money, Paysworn included.")}
    <div class="options">
      <button class="option primary" id="create" type="button">
        <span class="oi">${icon("fingerprint")}</span>
        <span class="ot">Create a wallet ${icon("arrow")}</span>
        <span class="od">Make a new passkey wallet on Celo. Takes a few seconds.</span>
      </button>
      <button class="option" id="signin" type="button">
        <span class="oi">${icon("key")}</span>
        <span class="ot">Sign in ${icon("arrow")}</span>
        <span class="od">Use the passkey you made before, and pick up where you left off. Each Paysworn passkey opens its own wallet.</span>
      </button>
    </div>
    <div style="margin-top:16px">${netNote}</div>
    <div id="passkey-warn" class="stack" style="margin-top:12px"></div>
    <div id="msg" class="status-line" role="status"></div>
    ${isTestnet() ? `<div class="testnet-box">
      <div><p class="small"><b>Just trying the testnet demo?</b></p><p class="small muted">A temporary wallet lives only in this tab's memory and disappears when you close it. Never use one for real money.</p></div>
      <button class="btn btn-sm" id="temp" type="button">Use a temporary wallet</button></div>` : ""}`);

  // Not every browser can create passkeys (embedded webviews, for example). Say so up front.
  void (async () => {
    const pk = (window as { PublicKeyCredential?: { isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean> } }).PublicKeyCredential;
    const platform = pk?.isUserVerifyingPlatformAuthenticatorAvailable ? await pk.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false) : false;
    const box = document.getElementById("passkey-warn");
    if (!box) return;
    if (!pk) box.innerHTML = banner("bad", "alert", `<p><b>This browser can't use passkeys.</b></p><p>Open this page in Chrome, Safari, Edge or Firefox on your phone or computer.</p>`);
    else if (!platform) box.innerHTML = banner("warn", "warn", `<p><b>No built-in passkey on this device.</b></p><p>You can still continue with your phone or a security key when prompted, or open this page on your phone.</p>`);
  })();

  const buttons = () => [$<HTMLButtonElement>("#create"), $<HTMLButtonElement>("#signin"), document.querySelector<HTMLButtonElement>("#temp")].filter(Boolean) as HTMLButtonElement[];
  const working = (t: string) => { $("#msg").innerHTML = `<span class="spinner"></span>${esc(t)}`; buttons().forEach((b) => (b.disabled = true)); };
  const fail = (e: unknown) => { $("#msg").innerHTML = banner("bad", "alert", `<p>${esc(explain(e))}</p>`); buttons().forEach((b) => (b.disabled = false)); };
  $("#create").onclick = async () => {
    working("Follow your device's passkey prompt…");
    try {
      const r = await altana().createPasskeyWallet({ name: passkeyName() });
      rememberPasskeyWallet(r.address, r.signer); // so this device can reopen it before its first transaction
      wallet = r; signer = r.signer; toast("Wallet created"); go("Fund");
    } catch (e) { fail(e); }
  };
  if (isTestnet()) $("#temp").onclick = async () => {
    working("Creating a temporary testnet wallet…");
    try {
      const s = createHeadlessPasskey(); // in-memory P256 key; testnet demo only
      const w = await altana().createWallet({ signer: s });
      wallet = { ...w, signer: s } as typeof wallet; signer = s; go("Fund");
    } catch (e) { fail(e); }
  };
  $("#signin").onclick = async () => {
    try {
      const r = await signInWithPasskey(working);
      wallet = { ...r.wallet, signer: r.signer } as typeof wallet; signer = r.signer;
      const p = loadProgress(); toast(`Signed in to wallet ${short(r.wallet.address)}`);
      go(p.proofUrl ? "Done" : p.pactId || p.params ? "Sign" : "Fund");
    } catch (e) { fail(e); }
  };
}

// ---------------------------------------------------------------- 2. fund
let balTimer: number | undefined;
async function viewFund() {
  const c = cfg();
  const sym = c.dollar.symbol;
  if (!isTestnet()) {
    // Never show a funding address for a wallet the mainnet relay doesn't know: funds sent there are stranded.
    show(`${head("Step 2 · Fund", "Checking your wallet…")}<div class="status-line"><span class="spinner"></span>Checking this wallet is set up for Celo mainnet before you send anything…</div>`);
    const known = await relayKnowsWallet(CELO.relayUrl ?? "https://relay.altana.network", c.chainId, wallet!.address);
    if (step !== "Fund") return;
    if (known === "unknown") {
      show(`${head("Step 2 · Fund", "Don't fund this wallet on mainnet")}
        ${banner("bad", "stop", `<p><b>Wallet <span class="mono">${esc(short(wallet!.address))}</span> isn't set up for Celo mainnet.</b> It was most likely created while the app was on testnet. A wallet's address looks the same on every network, but its setup only exists on the network it was made on, so <b>money sent to it on mainnet can't be used or moved</b>.</p><p>Create a new wallet with the network set to <b>Celo mainnet</b>, and fund that one instead.</p>`)}
        <div class="actions"><button class="btn btn-primary btn-lg" id="new-wallet" type="button">${icon("fingerprint")} Create a mainnet wallet</button></div>`);
      $("#new-wallet").onclick = () => { client = undefined; wallet = undefined; signer = undefined; go("Wallet"); };
      return;
    }
    if (known === "error") toast("Couldn't confirm this wallet with Altana's relay. Check the address carefully before sending.", "bad");
  }
  show(`${head("Step 2 · Fund", "Add funds to your wallet", isTestnet() ? "On testnet, Paysworn can send you test dollars and CELO for fees." : `Send ${esc(sym)} for the payments and a little CELO for one-time setup and network fees, on the <b>Celo</b> network.`)}
    <div class="fund">
      <div class="qr" aria-label="QR code of your wallet address" role="img">${qrSvg(wallet!.address)}</div>
      <div class="fund-info">
        <div class="field"><span class="label">Your wallet address on Celo</span>
          <div class="addr-box"><span class="mono">${esc(wallet!.address)}</span>${copyButton(wallet!.address, "Copy address")}</div></div>
        ${isTestnet()
          ? `${banner("warn", "warn", `<p><b>Testnet wallet: test money only.</b> Never send real CELO or USD₮ to this address. It only works on the Celo Sepolia testnet.</p>`)}
             <button class="btn" id="faucet" type="button">${icon("zap")} Get test funds</button>`
          : `<ul class="checklist small">
              <li>${icon("coins")}<span><b>${esc(sym)}</b> for the payments. Textile's minimum is $1 per conversion.</span></li>
              <li>${icon("key")}<span><b>About $2 of CELO</b> for setup: three one-time key registrations at $0.50 each, plus network fees. The exact amount is checked before you sign.</span></li>
              <li>${icon("send")}<span>A plain transfer from any wallet or exchange that supports <b>Celo</b> works.</span></li></ul>`}
      </div>
    </div>
    <div class="section-title" style="margin-top:28px">${icon("activity")} Balances <span class="live-note"><span class="dot live ok-text"></span> updating live</span></div>
    <div class="tiles" id="bal">
      <div class="tile" id="t-celo"><div class="k">CELO <span class="tiny">for fees</span></div><div class="v"><span class="skeleton" style="width:80px;height:24px"></span></div><div class="s">Need at least 0.5 to continue</div></div>
      <div class="tile" id="t-usd"><div class="k">${esc(sym)} <span class="tiny">for payments</span></div><div class="v"><span class="skeleton" style="width:80px;height:24px"></span></div><div class="s">Any amount to start</div></div>
    </div>
    <div id="msg" class="status-line" role="status"></div>
    <div class="actions"><span class="spacer"></span><button class="btn btn-primary btn-lg" id="next" disabled>Continue ${icon("arrow")}</button></div>`);
  $("#next").onclick = () => { clearInterval(balTimer); go("Pact"); };
  if (isTestnet()) $("#faucet").onclick = async () => {
    const b = $<HTMLButtonElement>("#faucet"); busy(b, true); $("#msg").innerHTML = `<span class="spinner"></span>Sending test funds. This takes about ten seconds…`;
    try {
      const r = await agentApi.fundTestnet(API, wallet!.address);
      $("#msg").innerHTML = banner("ok", "checkCircle", `<p>Sent ${r.tUSD} tUSD${r.celo ? ` and ${r.celo} CELO` : ""}. Balances update in a few seconds.</p>`);
      busy(b, false); b.disabled = true; void refresh();
    } catch (e) { $("#msg").innerHTML = banner("bad", "alert", `<p>${esc(explain(e))}</p>`); busy(b, false); }
  };
  const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);
  const tile = (id: string, value: string, ok: boolean, note: string) => {
    const t = document.getElementById(id); if (!t) return;
    t.className = `tile ${ok ? "ok" : ""}`;
    t.querySelector(".v")!.innerHTML = esc(value);
    t.querySelector(".s")!.innerHTML = `${ok ? icon("checkCircle") : icon("pending")} ${esc(note)}`;
  };
  const refresh = async () => {
    if (step !== "Fund") return clearInterval(balTimer);
    try {
      const [celo, dollars] = await Promise.all([pc().getBalance({ address: wallet!.address }), pc().readContract({ address: c.dollar.address, abi: erc20, functionName: "balanceOf", args: [wallet!.address] })]);
      const celoOk = celo >= parseEther("0.5"), usdOk = dollars > 0n;
      tile("t-celo", Number(formatEther(celo)).toLocaleString(undefined, { maximumFractionDigits: 4 }), celoOk, celoOk ? "Enough to continue" : "Need at least 0.5 to continue");
      tile("t-usd", Number(formatUnits(dollars, 6)).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }), usdOk, usdOk ? "Ready for payments" : "Any amount to start");
      $<HTMLButtonElement>("#next").disabled = !(celoOk && usdOk);
    } catch { /* transient RPC error: next poll */ }
  };
  clearInterval(balTimer); balTimer = window.setInterval(refresh, 5000); void refresh();
}

// ---------------------------------------------------------------- 3. pact
function viewPact() {
  const c = cfg(), p = loadProgress();
  const intervals: [number, string][] = isTestnet() ? [[300, "Every 5 min"], [900, "Every 15 min"], [3600, "Hourly"]] : [[86_400, "Daily"], [2 * 86_400, "Every 2 days"], [7 * 86_400, "Weekly"], [30 * 86_400, "Every 30 days"]];
  const windows: [number, string][] = isTestnet() ? [[0, "Pay when due"], [60, "Up to 1 min"], [120, "Up to 2 min"]] : [[0, "Pay when due"], [3600, "Up to 1 hour"], [6 * 3600, "Up to 6 hours"], [12 * 3600, "Up to 12 hours"]];
  const local0 = p.params?.local.symbol ?? c.locals[0]!.symbol;
  const interval0 = p.params?.intervalSeconds ?? intervals[isTestnet() ? 0 : 2]![0];
  const window0 = p.policy?.windowSeconds ?? (isTestnet() ? 60 : 6 * 3600);
  const radios = (name: string, items: [number | string, string][], checked: number | string, extra?: (v: number | string) => string) =>
    `<fieldset class="seg" id="${name}-group"><legend class="sr-only">${name}</legend>${items.map(([v, l], i) =>
      `<input type="radio" name="${name}" id="${name}-${i}" value="${esc(v)}"${String(v) === String(checked) ? " checked" : ""}><label for="${name}-${i}">${extra ? extra(v) : ""}${esc(l)}</label>`).join("")}</fieldset>`;

  show(`${head("Step 3 · Pact", "Who do you pay, and how much?", "Set the terms once. They're written into a contract the agent can't change.")}
    <form id="pact-form" novalidate>
      <div class="field">
        <label class="label" for="payee">Recipient's wallet address <span class="hint">Their Celo wallet. Payments can only ever go here.</span></label>
        <div class="input-group"><span class="affix">${icon("user")}</span><input class="input mono" id="payee" placeholder="0x…" value="${esc(p.params?.payee ?? "")}" autocomplete="off" spellcheck="false" aria-describedby="payee-msg"></div>
        <div class="field-msg" id="payee-msg" aria-live="polite"></div>
      </div>
      <div class="field">
        <span class="label" id="local-label">Currency they receive</span>
        ${radios("local", c.locals.map((l) => [l.symbol, `${currency(l.symbol).name}`]), local0, (v) => `<span class="sym">${esc(currency(String(v)).sym)}</span>`)}
      </div>
      <div class="field">
        <label class="label" for="amount">Amount per payment <span class="hint">Exactly this much arrives, every time.</span></label>
        <div class="input-group big"><span class="affix" id="amount-sym">₦</span><input class="input" id="amount" inputmode="decimal" autocomplete="off" value="${esc(p.params ? formatUnits(BigInt(p.params.amountPerPayment), p.params.local.decimals) : isTestnet() ? "2000" : "5000")}"><span class="affix" id="amount-code"></span></div>
      </div>
      <div class="quote" id="quote" aria-live="polite"></div>
      <div class="field">
        <span class="label">How often</span>
        ${radios("interval", intervals, interval0)}
      </div>
      <div class="field">
        <span class="label">Pay window <span class="hint">How long the agent may watch the rate for a better price after a payment falls due.</span></span>
        ${radios("window", windows, window0)}
      </div>
      <div class="field-row">
        <div class="field"><label class="label" for="days">Runs for <span class="hint">days, 1–365</span></label><div class="input-group"><input class="input" id="days" inputmode="numeric" value="${esc(p.params?.durationDays ?? (isTestnet() ? 2 : 30))}"><span class="affix">days</span></div></div>
        <div class="field"><label class="label" for="payments">Payments to budget <span class="hint">a hard lifetime cap</span></label><div class="input-group"><input class="input" id="payments" inputmode="numeric" value="${esc(p.params?.payments ?? 4)}"><span class="affix">payments</span></div></div>
      </div>
      <details class="disclosure" style="margin-top:22px"${p.policy?.targetRate || p.policy?.floorRate || p.baselineCostPct !== undefined ? " open" : ""}>
        <summary>${icon("trend")} Rate rules and your current cost <span class="hint">optional</span>${icon("chevron", "chev")}</summary>
        <div class="body">
          <div class="field-row">
            <div class="field"><label class="label" for="target">Convert at once if the rate reaches <span class="hint">per $1</span></label><input class="input" id="target" inputmode="decimal" placeholder="No target" value="${esc(p.policy?.targetRate ?? "")}"></div>
            <div class="field"><label class="label" for="floor">Never convert below <span class="hint">per $1</span></label><input class="input" id="floor" inputmode="decimal" placeholder="No floor" value="${esc(p.policy?.floorRate ?? "")}"></div>
          </div>
          <div class="field" style="margin-top:18px"><label class="label" for="baseline">What does paying this person cost you today? <span class="hint">% above the official rate, for example 3.5. Your receipts show savings against it.</span></label>
            <div class="input-group" style="max-width:220px"><input class="input" id="baseline" inputmode="decimal" placeholder="Optional" value="${esc(p.baselineCostPct ?? "")}"><span class="affix">%</span></div></div>
        </div>
      </details>
      <div id="msg" role="alert"></div>
      <div class="actions"><button class="btn btn-ghost" id="back" type="button">${icon("back")} Back</button><span class="spacer"></span><button class="btn btn-primary btn-lg" id="next" type="submit" disabled>Review ${icon("arrow")}</button></div>
    </form>`);
  $("#back").onclick = () => go("Fund");

  const val = (id: string) => $<HTMLInputElement>(id).value.trim();
  const radio = (name: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)!.value;
  const local = () => c.locals.find((l) => l.symbol === radio("local"))!;
  let live: { dollarsNeeded: number; rate: number } | undefined;

  const syncDraft = () => {
    draft = { payee: val("#payee"), local: radio("local"), amount: Number(val("#amount")), interval: Number(radio("interval")), window: Number(radio("window")),
      days: Number(val("#days")) || undefined, payments: Number(val("#payments")) || undefined, dollars: live?.dollarsNeeded };
    renderSummary();
  };
  const syncCurrency = () => {
    const cur = currency(local().symbol);
    $("#amount-sym").textContent = cur.sym; $("#amount-code").textContent = local().symbol;
  };
  const checkPayee = () => {
    const v = val("#payee"), msg = $("#payee-msg"), input = $<HTMLInputElement>("#payee");
    if (!v) { msg.className = "field-msg"; msg.innerHTML = ""; input.removeAttribute("aria-invalid"); return; }
    const bad = !isAddress(v) ? "That isn't a valid Celo address." : getAddress(v) === getAddress(wallet!.address) ? "The recipient can't be your own wallet." : null;
    input.setAttribute("aria-invalid", String(!!bad));
    msg.className = `field-msg ${bad ? "bad" : "ok"}`;
    msg.innerHTML = bad ? `${icon("alert")} ${esc(bad)}` : `${icon("checkCircle")} Valid address · ${esc(short(getAddress(v)))}`;
  };

  let t: number | undefined, seq = 0;
  const requote = () => {
    clearTimeout(t); $<HTMLButtonElement>("#next").disabled = true; live = undefined;
    const amount = Number(val("#amount"));
    if (!(amount > 0)) { $("#quote").innerHTML = `<div class="quote-row bad-text small">${icon("alert")} Enter an amount.</div>`; syncDraft(); return; }
    $("#quote").innerHTML = `<div class="quote-row"><span class="spinner"></span><span class="muted small">Getting a live Textile price…</span></div>`;
    const mine = ++seq;
    t = window.setTimeout(async () => {
      try {
        const r = await agentApi.rates(API, network, local().symbol, amount);
        if (mine !== seq) return;
        live = r;
        const ref = r.reference;
        $("#quote").innerHTML = `<div class="quote-main">
            <div><div class="quote-k">Costs you now</div><div class="quote-v num">${esc(usd(r.dollarsNeeded, 4))}</div><div class="quote-s">per payment, all fees included</div></div>
            <div><div class="quote-k">Rate</div><div class="quote-v num">${esc(rateFmt(r.rate))}</div><div class="quote-s">${esc(local().symbol)} per $1</div></div>
            ${ref ? `<div><div class="quote-k">vs official rate</div><div class="quote-v num ${ref.vsReferencePct >= 0 ? "ok-text" : "warn-text"}">${esc(pct(ref.vsReferencePct))}</div><div class="quote-s">${esc(ref.source)}</div></div>` : ""}
          </div><p class="tiny muted quote-foot">${icon("info")} Live Textile FX quote. The agent re-quotes at payment time and only converts within your limits.</p>`;
        // Textile fills conversions of at least $1. Ask for a 3% margin so a small rate move by payment time
        // can't push the conversion under the minimum (the quote would then be refused when the payment is due).
        if (!isTestnet() && r.dollarsNeeded < MIN_CONVERSION_USD) {
          const minLocal = Math.ceil(MIN_CONVERSION_USD * r.rate);
          $("#quote").insertAdjacentHTML("beforeend", `<div style="margin-top:10px">${banner("warn", "warn", `<p><b>Below Textile's minimum.</b> Each conversion must be at least $1, so pay at least <b>${esc(money(minLocal, local().symbol, 0))}</b> per payment.</p>`)}</div>`);
          $<HTMLButtonElement>("#next").disabled = true;
          syncDraft();
          return;
        }
        $<HTMLButtonElement>("#next").disabled = false;
        syncDraft();
      } catch (e) { if (mine === seq) $("#quote").innerHTML = `<div class="quote-row bad-text small">${icon("alert")} ${esc(explain(e))}</div>`; }
    }, 350);
  };

  syncCurrency(); checkPayee(); requote();
  $("#amount").addEventListener("input", requote);
  $("#local-group").addEventListener("change", () => { syncCurrency(); requote(); });
  $("#payee").addEventListener("input", () => { checkPayee(); syncDraft(); });
  for (const id of ["#days", "#payments"]) $(id).addEventListener("input", syncDraft);
  for (const id of ["#interval-group", "#window-group"]) $(id).addEventListener("change", syncDraft);

  $("#pact-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const payee = val("#payee");
    const days = Number(val("#days")), payments = Number(val("#payments"));
    const interval = Number(radio("interval")), windowSeconds = Number(radio("window"));
    const num = (id: string) => { const v = val(id); return v === "" ? undefined : Number(v); };
    const target = num("#target"), floor = num("#floor"), baseline = num("#baseline");
    const errs = [
      !isAddress(payee) && "Enter the recipient's Celo wallet address.",
      isAddress(payee) && getAddress(payee) === getAddress(wallet!.address) && "The recipient can't be your own wallet.",
      !(days >= 1 && days <= 365) && "The pact must run for 1 to 365 days.",
      !(Number.isInteger(payments) && payments >= 1 && payments <= 120) && "Payments to budget must be a whole number from 1 to 120.",
      days * 86_400 < interval && "The pact must last at least one payment interval.",
      windowSeconds > interval - 60 && "The pay window must be shorter than the interval.",
      target !== undefined && !(target > 0) && "The target rate must be a positive number.",
      floor !== undefined && !(floor > 0) && "The floor rate must be a positive number.",
      target !== undefined && floor !== undefined && target < floor && "The target rate must be at least the floor.",
      baseline !== undefined && !(baseline >= 0 && baseline <= 50) && "Your current cost must be between 0 and 50%.",
      !live && "Wait for the live price.",
      !isTestnet() && live && live.dollarsNeeded < MIN_CONVERSION_USD && "Each payment must convert at least $1 (Textile's minimum): raise the amount.",
    ].filter((x): x is string => !!x);
    if (errs.length) {
      $("#msg").innerHTML = `<div style="margin-top:18px">${banner("bad", "alert", `<p><b>Please fix ${errs.length === 1 ? "this" : "these"} first:</b></p><ul class="errs">${errs.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`)}</div>`;
      if (!isAddress(payee)) $("#payee").focus();
      return;
    }
    const l = local();
    saveProgress({
      ...loadProgress(),
      params: { payee: getAddress(payee), local: l, amountPerPayment: parseUnits(val("#amount"), l.decimals).toString(), intervalSeconds: interval,
        durationDays: days, payments, dollarsPerPaymentEstimate: parseUnits(live!.dollarsNeeded.toFixed(6), 6).toString() },
      policy: { windowSeconds, targetRate: target, floorRate: floor },
      baselineCostPct: baseline,
    });
    draft = {};
    go("Sign");
  });
}

// ---------------------------------------------------------------- 4. review & sign
type TaskState = "todo" | "run" | "ok" | "fail";
function viewSign() {
  const p = loadProgress();
  if (!p.params) return go("Pact");
  const params = paramsOf(p), c = cfg(), pl = plan(netInfo(), params);
  const sym = params.local.symbol;
  const fmtL = (x: bigint) => money(Number(formatUnits(x, params.local.decimals)), sym);
  const fmtD = (x: bigint) => `${Number(formatUnits(x, 6)).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${c.dollar.symbol}`;
  const clause = (ic: IconName, title: string, body: string) => `<li><span class="cl-ic">${icon(ic)}</span><div><div class="cl-t">${title}</div><div class="cl-b">${body}</div></div></li>`;
  show(`${head("Step 4 · Sign", "Review your mandate", "This is exactly what you'll sign. Every line is enforced onchain, by the PayeeLock contract and by your own wallet.")}
    <article class="mandate">
      <header><div><p class="eyebrow">Payment mandate${p.pactId ? ` · pact #${esc(p.pactId)}` : ""}</p><h2>${esc(fmtL(params.amountPerPayment))} every ${esc(every(params.intervalSeconds))}</h2></div>${seal("pending", "Paysworn mandate · For signature · ")}</header>
      <ol class="clauses">
        ${clause("send", "Pays one fixed person", `${esc(fmtL(params.amountPerPayment))} to ${addrLink(c.explorer, params.payee)}, at most once every ${esc(every(params.intervalSeconds))}. Nobody can change the recipient or the amount.`)}
        ${clause("calendar", "Ends on a fixed date", `${esc(when(pl.expiry))}. Both agent keys expire then too.`)}
        ${clause("lock", "Can never spend more than you approve", `At most <b>${esc(fmtL(pl.payBudget))}</b> paid out and <b>${esc(fmtD(pl.convertBudget))}</b> converted, ever.`)}
        ${clause("swap", "Converter key", `Can only fill Textile FX quotes into your own wallet, at most <b>${esc(fmtD(pl.converter.spend[0]!.limit))} per ${esc(pl.period)}</b>.`)}
        ${clause("key", "Payer key", `Can only pay this pact, at most <b>${esc(fmtL(pl.payer.spend[0]!.limit))} per ${esc(pl.period)}</b>.`)}
        ${clause("timer", "Pay window", p.policy!.windowSeconds ? `The agent may watch the rate for up to ${esc(every(p.policy!.windowSeconds))} after each payment falls due, then converts at the best moment. It's never late.` : "The agent converts as soon as each payment falls due.")}
        ${clause("stop", "You can stop it anytime", "One transaction revokes the Payer key and all future payments stop.")}
      </ol>
    </article>
    <div class="section-title" style="margin-top:28px">${icon("fingerprint")} What happens when you sign</div>
    <ul class="tasks" id="tasks"></ul>
    <div id="msg" class="status-line" role="status"></div>
    <div class="actions"><button class="btn btn-ghost" id="back" type="button">${icon("back")} Edit</button><span class="spacer"></span><button class="btn btn-primary btn-lg" id="go" type="button">${icon("fingerprint")} ${p.pactId || p.prep ? "Continue signing" : "Sign with passkey"}</button></div>
    <p class="tiny muted" style="margin-top:10px;text-align:right">You'll confirm three times: create the pact, then grant each agent key.</p>`);

  const tasks: [string, string, string, TaskState, string?][] = [
    ["pact", "Create the pact and its budgets", "One passkey confirmation", p.pactId ? "ok" : "todo"],
    ["prep", "Paysworn prepares its two keys", "You only ever see their public keys", p.prep ? "ok" : "todo"],
    ["cost", "Check your wallet covers setup fees", "Three one-time key registrations", p.grants ? "ok" : "todo"],
    ["grant", "Grant the Converter and Payer keys", "Two passkey confirmations", p.grants ? "ok" : "todo"],
    ["reg", "Hand over to the agent", "It verifies everything onchain before it starts", p.proofUrl ? "ok" : "todo"],
  ];
  const mark = (s: TaskState, n: number) => s === "ok" ? icon("check") : s === "fail" ? icon("x") : s === "run" ? icon("loader") : String(n);
  const draw = () => {
    $("#tasks").innerHTML = tasks.map(([, label, sub, s, note], i) =>
      `<li class="task ${s}"><span class="mark">${mark(s, i + 1)}</span><div><div class="t">${esc(label)}</div><div class="d">${note ?? esc(sub)}</div></div></li>`).join("");
  };
  const set = (id: string, s: TaskState, note?: string) => { const t = tasks.find((x) => x[0] === id)!; t[3] = s; t[4] = note; draw(); };
  draw();
  $("#back").onclick = () => go("Pact");
  $("#go").onclick = async () => {
    const btn = $<HTMLButtonElement>("#go"), back = $<HTMLButtonElement>("#back");
    busy(btn, true); back.disabled = true; $("#msg").innerHTML = "";
    const link = (tx: string) => txLink(c.explorer, tx, "transaction");
    let cur = "pact";
    try {
      let prog = loadProgress();
      if (!prog.pactId) {
        set("pact", "run", "Confirm with your passkey…");
        const r = await altana().execute({ wallet: wallet!, signer: signer!, calls: await ownerSetupCalls(pc() as never, netInfo(), wallet!.address, params, pl) });
        if (r.status !== "CONFIRMED" || !r.transactionHash) throw new Error(`the setup transaction didn't confirm (${r.status})`);
        const pactId = pactIdFromReceipt((await pc().waitForTransactionReceipt({ hash: r.transactionHash })).logs);
        prog = { ...prog, pactId: pactId.toString(), setupTx: r.transactionHash }; saveProgress(prog); renderSummary();
      }
      set("pact", "ok", `Pact #${esc(prog.pactId)} created${prog.setupTx ? ` · ${link(prog.setupTx)}` : ""}`);
      cur = "prep";
      if (!prog.prep) { set("prep", "run", "Generating keys in the agent service…"); prog = { ...prog, prep: await agentApi.prepare(API, network, wallet!.address) }; saveProgress(prog); }
      set("prep", "ok", `Converter ${esc(short(prog.prep!.converter.address))} · Payer ${esc(short(prog.prep!.payer.address))}`);
      cur = "cost";
      if (!prog.grants) {
        set("cost", "run", "Asking the Altana relay for a quote…");
        const q = await quoteGrantCost({ client: altana() as never, wallet: wallet!, signer: signer!, prep: prog.prep!, pl, feeCapWei: parseEther(c.sessionFeeCapCelo) });
        if (!q.enough) {
          set("cost", "fail", `Needs about ${Number(formatEther(q.neededWei)).toFixed(3)} CELO; your wallet has ${Number(formatEther(q.haveWei)).toFixed(3)}. Add CELO, then press Continue signing.`);
          busy(btn, false); back.disabled = false; return;
        }
        set("cost", "ok", `About ${Number(formatEther(q.neededWei)).toFixed(3)} CELO, covered`);
        cur = "grant";
        set("grant", "run", "Confirm with your passkey, twice…");
        const g = await grantBoth({ client: altana() as never, wallet: wallet!, signer: signer!, prep: prog.prep!, pl, feeCapWei: parseEther(c.sessionFeeCapCelo) });
        prog = { ...prog, grants: { converterSession: g.converterSession, payerSession: g.payerSession, converterTx: g.converter.transactionHash, payerTx: g.payer.transactionHash } }; saveProgress(prog);
      }
      set("cost", "ok");
      set("grant", "ok", [prog.grants!.converterTx && `Converter ${link(prog.grants!.converterTx)}`, prog.grants!.payerTx && `Payer ${link(prog.grants!.payerTx)}`].filter(Boolean).join(" · ") || undefined);
      cur = "reg";
      if (!prog.proofUrl) {
        set("reg", "run", "The agent is checking your wallet onchain…");
        const r = await agentApi.register(API, { network, token: prog.prep!.token, pactId: prog.pactId, converterSession: prog.grants!.converterSession, payerSession: prog.grants!.payerSession, policy: prog.policy, baselineCostPct: prog.baselineCostPct });
        prog = { ...prog, proofUrl: r.proofUrl }; saveProgress(prog);
      }
      set("reg", "ok", "Verified and running");
      toast("Your pact is live");
      go("Done");
    } catch (e) {
      set(cur, "fail", esc(explain(e)));
      $("#msg").innerHTML = banner("info", "info", `<p><b>Nothing was lost.</b> Finished steps are saved. Fix the issue, then press Continue signing to resume from here.</p>`);
      busy(btn, false); back.disabled = false;
      btn.innerHTML = `${icon("fingerprint")} Continue signing`;
    }
  };
}

// ---------------------------------------------------------------- 5. done
let statusTimer: number | undefined;
type ReceiptView = { t: number; dollarsSpent?: number; localDelivered?: number; effectiveRate?: number; vsReferencePct?: number; savedVsBaselineUsd?: number; referenceSource?: string; payTx?: string; convertTx?: string };
function viewDone() {
  const p = loadProgress(), c = cfg();
  if (!p.proofUrl) return go("Sign");
  const sym = p.params?.local.symbol ?? "";
  show(`<div class="done-hero">
      <div class="done-seal">${seal("ok")}</div>
      <div>${head("Step 5 · Done", "Your pact is live", `Paysworn's agent now handles pact <b>#${esc(p.pactId)}</b>. It converts and pays on schedule, within the limits you signed.`)}</div>
    </div>
    <div class="share">
      <div class="share-text"><div class="label">${icon("eye")} Send this link to the person you pay</div><p class="small muted">It proves, straight from the chain, what they'll receive, that it's funded and who may pay it.</p></div>
      <div class="share-link"><span class="mono">${esc(p.proofUrl)}</span>
        <div class="row" style="gap:6px"><button class="btn btn-sm" type="button" data-copy="${esc(p.proofUrl)}">${icon("copy")} Copy link</button><a class="btn btn-sm" href="${esc(p.proofUrl)}" target="_blank" rel="noopener">${icon("external")} Open</a></div></div>
    </div>
    <div class="done-grid">
      <section>
        <div class="section-title">${icon("activity")} Agent activity <span id="agent-pill"></span></div>
        <div id="feed"><span class="skeleton" style="height:44px"></span><span class="skeleton" style="height:44px;margin-top:10px"></span></div>
      </section>
      <section>
        <div class="section-title">${icon("receipt")} Receipts</div>
        <div id="receipts"><div class="empty-small">${icon("receipt")}<span>No payments yet. Each payment gets a receipt with the rate you got against the official rate.</span></div></div>
      </section>
    </div>
    <section class="danger">
      <div><div class="label">${icon("stop")} Stop payments</div><p class="small muted">Revokes the Payer key in one transaction, and all future payments stop. To start again you'd set up a new pact.</p></div>
      <button class="btn btn-danger-outline" id="revoke" type="button" ${p.revokedTx ? "disabled" : ""}>${p.revokedTx ? `${icon("check")} Payer key revoked` : `${icon("stop")} Stop payments`}</button>
      <div id="msg" class="status-line" role="status">${p.revokedTx ? banner("ok", "checkCircle", `<p>Payer key revoked · ${txLink(c.explorer, p.revokedTx)}</p>`) : ""}</div>
    </section>`);

  $("#revoke").onclick = async () => {
    if (!signer) { $("#msg").innerHTML = banner("warn", "warn", `<p>Sign in with your passkey first.</p>`); return; }
    const b = $<HTMLButtonElement>("#revoke"), session = p.prep!.payer.publicKey;
    // Price the revoke first, so a wallet short of CELO hears that before any signature, not after.
    busy(b, true); $("#msg").innerHTML = `<span class="spinner"></span>Checking the network fee…`;
    let fee = "";
    try {
      const q = await quoteRevokeCost({ client: altana() as never, wallet: wallet!, signer: signer!, session });
      const celo = (w: bigint) => Number(formatEther(w)).toLocaleString(undefined, { maximumFractionDigits: 4 });
      if (!q.enough) {
        busy(b, false);
        $("#msg").innerHTML = banner("warn", "warn", `<p><b>Your wallet needs more CELO to stop payments.</b> The network fee is about ${celo(q.neededWei)} CELO and the wallet holds ${celo(q.haveWei)}.</p><p>Send CELO to <span class="mono">${esc(short(wallet!.address))}</span>${copyButton(wallet!.address, "Copy address")}, then press Stop payments again.${isTestnet() ? ` <button class="link-btn" id="topup" type="button">Get test funds</button>` : ""}</p>`);
        document.getElementById("topup")?.addEventListener("click", async (e) => {
          const t = e.currentTarget as HTMLButtonElement; t.disabled = true; t.textContent = "Sending…";
          try { await agentApi.fundTestnet(API, wallet!.address); t.textContent = "Sent. Try Stop payments again in a few seconds."; }
          catch (err) { t.textContent = explain(err); }
        });
        return;
      }
      fee = `<p>Network fee: about <b>${celo(q.neededWei)} CELO</b>, paid from your wallet.</p>`;
    } catch { fee = ""; /* the quote is advisory: if it fails, the revoke itself still reports a precise error */ }
    busy(b, false); $("#msg").innerHTML = "";
    const ok = await confirmDialog({ title: "Stop all future payments?", danger: true, confirm: "Stop payments",
      body: `<p>This revokes the Payer key for pact <b>#${esc(p.pactId)}</b> in one transaction. The agent stops at its next check, and the payee's proof page will say so.</p><p>It can't be undone. To pay again, you'd set up a new pact.</p>${fee}` });
    if (!ok) return;
    busy(b, true); $("#msg").innerHTML = `<span class="spinner"></span>Confirm with your passkey…`;
    try {
      const r = await revokePayer({ client: altana() as never, wallet: wallet!, signer: signer!, session }) as { transactionHash?: Hex };
      saveProgress({ ...loadProgress(), revokedTx: r.transactionHash });
      busy(b, false); b.disabled = true; b.innerHTML = `${icon("check")} Payer key revoked`;
      $("#msg").innerHTML = banner("ok", "checkCircle", `<p>Payer key revoked${r.transactionHash ? ` · ${txLink(c.explorer, r.transactionHash)}` : ""}. The agent stops at its next check.</p>`);
      renderSummary(); toast("Payments stopped");
    } catch (e) { $("#msg").innerHTML = banner("bad", "alert", `<p>${esc(explain(e))}</p>`); busy(b, false); }
  };

  const EVENT: Record<string, [IconName, string]> = { registered: ["badge", "Registered"], wait: ["hourglass", "Waiting"], converted: ["swap", "Converted"], paid: ["send", "Paid"], stopped: ["stop", "Stopped"], error: ["alert", "Problem"] };
  const refresh = async () => {
    if (step !== "Done") return clearInterval(statusTimer);
    try {
      const s = await agentApi.pact(API, network, p.pactId!);
      if (agentStatus !== s.status) { agentStatus = s.status; renderSummary(); }
      $("#agent-pill").innerHTML = s.status === "active"
        ? `<span class="badge ok"><span class="dot live"></span> Active</span>`
        : `<span class="badge bad">${esc(s.status[0]!.toUpperCase() + s.status.slice(1))}</span>`;
      const next = s.status === "active" && s.nextCheckAt ? `<div class="next-check">${icon("clock")} Next check ${esc(relative(s.nextCheckAt))} <span class="muted">· ${esc(new Date(s.nextCheckAt * 1000).toLocaleTimeString(undefined, { timeStyle: "short" }))}</span></div>` : "";
      $("#feed").innerHTML = next + (s.events.length
        ? `<ol class="timeline">${s.events.slice(0, 12).map((e) => {
            const [ic, label] = EVENT[e.type] ?? ["activity", e.type[0]!.toUpperCase() + e.type.slice(1)];
            return `<li class="${esc(e.type)}"><span class="ti">${icon(ic)}</span><div><div class="tt">${esc(label)} <span class="tm">${esc(relative(e.t))}</span></div><div class="td">${esc(e.message)}${e.tx ? ` · ${txLink(c.explorer, e.tx, "tx")}` : ""}</div></div></li>`;
          }).join("")}</ol>`
        : `<div class="empty-small">${icon("hourglass")}<span>Waiting for the first payment to fall due.</span></div>`);
      const rs = s.receipts as ReceiptView[];
      if (rs.length) {
        const tot = rs.reduce((a, r) => ({ local: a.local + (r.localDelivered ?? 0), usd: a.usd + (r.dollarsSpent ?? 0), saved: a.saved + (r.savedVsBaselineUsd ?? 0) }), { local: 0, usd: 0, saved: 0 });
        const anySaved = rs.some((r) => r.savedVsBaselineUsd !== undefined);
        $("#receipts").innerHTML = `<div class="tiles" style="margin-bottom:12px">
            <div class="tile"><div class="k">Delivered</div><div class="v">${esc(money(tot.local, sym))}</div><div class="s">${rs.length} payment${rs.length === 1 ? "" : "s"}</div></div>
            <div class="tile"><div class="k">Cost</div><div class="v">${esc(usd(tot.usd, 2))}</div><div class="s">all fees included</div></div>
            ${anySaved ? `<div class="tile ok"><div class="k">Saved</div><div class="v">${esc(usd(tot.saved, 2))}</div><div class="s">vs your old method</div></div>` : ""}
          </div>
          <div class="receipts">${rs.map((r) => `<article class="receipt">
            <div class="rc-top"><span class="rc-amt num">${esc(r.localDelivered !== undefined ? money(r.localDelivered, sym) : "—")}</span>${r.vsReferencePct !== undefined ? `<span class="badge ${r.vsReferencePct >= 0 ? "ok" : "warn"}">${icon("trend")} ${esc(pct(r.vsReferencePct))} vs official</span>` : ""}</div>
            <div class="rc-meta small muted">${esc(when(r.t))}${r.dollarsSpent !== undefined ? ` · cost ${esc(usd(r.dollarsSpent, 4))}` : ""}${r.effectiveRate !== undefined ? ` · ${esc(rateFmt(r.effectiveRate))} per $1` : ""}${r.savedVsBaselineUsd !== undefined ? ` · saved ${esc(usd(r.savedVsBaselineUsd, 2))}` : ""}</div>
            <div class="rc-links small">${r.convertTx ? txLink(c.explorer, r.convertTx, "Conversion") : ""}${r.payTx ? txLink(c.explorer, r.payTx, "Payment") : ""}</div>
          </article>`).join("")}</div>`;
      }
    } catch (e) { $("#feed").innerHTML = banner("warn", "warn", `<p>Couldn't load agent activity: ${esc(explain(e))}</p>`); }
  };
  clearInterval(statusTimer); statusTimer = window.setInterval(refresh, 10_000); void refresh();
}

void boot();

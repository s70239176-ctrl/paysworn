// Payee proof page: reads a PayeeLock pact, the payer's Altana agent keys and their onchain limits, the
// funding, and the payment history, straight from Celo. No Paysworn server is involved.
import { createPublicClient, formatUnits, getAddress, http, isAddress, parseAbi, parseAbiItem, toFunctionSelector, zeroAddress, type Hex } from "viem";
import { celo } from "viem/chains";
import { $, addrLink, copyButton, currency, day, esc, every, icon, mountChrome, relative, seal, short, txLink, when, type SealKind } from "../shared/ui.js";
import "./proof.css";

mountChrome("proof");
for (const [id, ic, t] of [["pact-title", "scroll", "The pact"], ["keys-title", "key", "Who may pay you"], ["hist-title", "receipt", "Payments received"],
  ["glance-title", "gauge", "At a glance"], ["human-title", "fingerprint", "Who runs the agent"], ["lookup-title", "search", "Check another pact"], ["how-title", "shield", "How this is verified"]] as const)
  $(`#${id}`).innerHTML = `${icon(ic)} ${t}`;

// ---------------------------------------------------------------- networks & official deployments
// Paysworn runs on Celo mainnet only. The official PayeeLock is compiled in from deployments/mainnet.json.
import mainnetDeployment from "../../deployments/mainnet.json";
const NET = { chain: celo, rpc: "https://forno.celo.org", explorer: "https://celoscan.io", label: "Celo mainnet",
  lock: mainnetDeployment.payeeLock as string, fromBlock: BigInt(mainnetDeployment.payeeLockBlock) };

const q = new URLSearchParams(location.search);
// Old links may name another network; this page reads Celo mainnet only and says so instead of guessing.
const otherNetwork = q.has("net") && q.get("net") !== "mainnet";
const lockParam = q.get("lock");
const LOCK = lockParam && isAddress(lockParam) ? getAddress(lockParam) : getAddress(NET.lock);
const unofficial = !!LOCK && !!NET.lock && LOCK !== getAddress(NET.lock);
const pactParam = q.get("pact");
const PACT = pactParam && /^\d{1,30}$/.test(pactParam) ? BigInt(pactParam) : null;
const pc = createPublicClient({ chain: NET.chain, transport: http(NET.rpc, { batch: true, retryCount: 2 }) });

// ---------------------------------------------------------------- Self Agent ID: a verified human behind the agent
// Paysworn's agent is registered with Self Agent ID. Its operator proved with a passport, in zero knowledge, that they
// are one real person over 18 and not on the OFAC list. This reads the Self registry directly; nothing is taken on trust.
import selfAgent from "../../deployments/self-agent.mainnet.json";
const selfAbi = parseAbi(["function isVerifiedAgent(bytes32) view returns (bool)", "function getAgentId(bytes32) view returns (uint256)", "function isProofFresh(uint256) view returns (bool)"]);
async function showHuman() {
  const key = `0x${selfAgent.agentAddress.slice(2).toLowerCase().padStart(64, "0")}` as Hex;
  const reg = selfAgent.registry as Hex;
  const link = `https://agent-api.self.xyz/api/agent/info/42220/${selfAgent.agentId}`;
  try {
    const [verified, id] = await Promise.all([
      pc.readContract({ address: reg, abi: selfAbi, functionName: "isVerifiedAgent", args: [key] }),
      pc.readContract({ address: reg, abi: selfAbi, functionName: "getAgentId", args: [key] }),
    ]);
    const fresh = id > 0n ? await pc.readContract({ address: reg, abi: selfAbi, functionName: "isProofFresh", args: [id] }) : false;
    const ok = verified && fresh && id === BigInt(selfAgent.agentId);
    $("#human").innerHTML = `
      <p class="row" style="gap:8px;margin:0 0 10px"><span class="badge ${ok ? "ok" : "bad"}">${icon(ok ? "badge" : "shieldAlert")} ${ok ? "Verified human operator" : "Not verified right now"}</span></p>
      <p class="small" style="margin:0">${ok
        ? `Paysworn's agent is registered with <b>Self Agent ID #${esc(id)}</b>. Its operator proved with a passport, in zero knowledge, that they are one real person over 18 and not on the OFAC sanctions list. No name or nationality is shared.`
        : `The Self registry doesn't currently show a fresh human proof for Paysworn's agent. The pact checks above don't depend on it.`}</p>
      <p class="tiny muted" style="margin:10px 0 0">Agent ${addrLink(NET.explorer, selfAgent.agentAddress)} · registry ${addrLink(NET.explorer, reg)} · <a href="${link}" target="_blank" rel="noopener">Self record ${icon("external")}</a></p>`;
  } catch {
    $("#human").innerHTML = `<p class="small muted" style="margin:0">Couldn't read the Self registry just now. <a href="${link}" target="_blank" rel="noopener">See Self Agent ID #${esc(selfAgent.agentId)} ${icon("external")}</a></p>`;
  }
}
showHuman();

if (PACT !== null) $<HTMLInputElement>("#lk-pact").value = String(PACT);
$("#lookup").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = new FormData(e.target as HTMLFormElement);
  const pact = String(f.get("pact") ?? "").trim();
  if (!/^\d+$/.test(pact)) return $<HTMLInputElement>("#lk-pact").setAttribute("aria-invalid", "true");
  location.href = `${location.pathname}?pact=${pact}`;
});

// ---------------------------------------------------------------- chain ABIs
const lockAbi = parseAbi([
  "struct Pact { address payer; address payee; address token; uint128 amountPerPayment; uint32 minInterval; uint64 expiry; uint64 lastPaidAt; uint32 paymentsMade; bool cancelled; }",
  "function pact(uint256) view returns (Pact)",
  "function isPayableNow(uint256) view returns (bool)",
]);
const paidEvent = parseAbiItem("event PactPaid(uint256 indexed pactId, address indexed payee, uint256 amount, uint256 paymentNumber)");
const erc20 = parseAbi(["function symbol() view returns (string)", "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)"]);
// Altana account reads (verified against @altananetwork/sdk 1.2.0).
const accountAbi = [
  { name: "getKeys", type: "function", stateMutability: "view", inputs: [], outputs: [
    { name: "keys", type: "tuple[]", components: [{ name: "expiry", type: "uint40" }, { name: "keyType", type: "uint8" }, { name: "isSuperAdmin", type: "bool" }, { name: "publicKey", type: "bytes" }] },
    { name: "keyHashes", type: "bytes32[]" }] },
  ...parseAbi([
    "function canExecutePackedInfos(bytes32) view returns (bytes32[])",
    "function spendInfos(bytes32) view returns ((address token,uint8 period,uint256 limit,uint256 spent,uint256 lastUpdated,uint256 currentSpent,uint256 current)[])",
  ]),
] as const;
const PAY_SEL = toFunctionSelector("pay(uint256)");
const ANY_FN = "0x32323232";
const PERIODS = ["minute", "hour", "day", "week", "month", "year"];

// Spend periods are UTC-aligned, weeks start Monday (as the Altana account computes them).
const periodStart = (t: number, per: number) => {
  const d = new Date(t * 1000);
  if (per === 0) return t - (t % 60);
  if (per === 1) return t - (t % 3600);
  if (per === 2) return t - (t % 86400);
  if (per === 3) { const dayStart = t - (t % 86400); return dayStart - ((d.getUTCDay() + 6) % 7) * 86400; }
  if (per === 4) return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
  return Date.UTC(d.getUTCFullYear(), 0, 1) / 1000;
};
const nextPeriodStart = (t: number, per: number) => {
  const s = periodStart(t, per), d = new Date(s * 1000);
  return [s + 60, s + 3600, s + 86400, s + 7 * 86400, Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000, Date.UTC(d.getUTCFullYear() + 1, 0, 1) / 1000][per]!;
};

// ---------------------------------------------------------------- verdict
function verdict(kind: SealKind, badge: string, title: string, text: string, block?: bigint) {
  const v = $("#verdict");
  v.className = `verdict card ${kind}`;
  $("#verdict-seal").innerHTML = seal(kind, kind === "ok" ? "Mandate active · Read from Celo · " : kind === "bad" ? "Not payable · Read from Celo · " : kind === "warn" ? "Check needed · Read from Celo · " : "Reading the chain · Celo · ");
  const badgeIcon = kind === "ok" ? "badge" : kind === "bad" ? "stop" : kind === "warn" ? "warn" : "loader";
  $("#verdict-badge").className = `badge ${kind === "pending" ? "" : kind}`;
  $("#verdict-badge").innerHTML = `${icon(badgeIcon)} ${esc(badge)}`;
  $("#verdict-title").textContent = title;
  $("#verdict-text").innerHTML = text;
  $("#verdict-where").innerHTML = [esc(NET.label), PACT !== null ? `pact #${PACT}` : "", LOCK ? `PayeeLock ${addrLink(NET.explorer, LOCK)}` : "",
    block ? `block ${block.toLocaleString()} · ${new Date().toLocaleTimeString(undefined, { timeStyle: "short" })}` : ""].filter(Boolean).join(" · ");
  const r = $<HTMLButtonElement>("#refresh");
  r.hidden = !block; r.innerHTML = `${icon("refresh")} Refresh`;
}
$("#refresh").addEventListener("click", () => location.reload());

if (unofficial) $("#lock-warning").innerHTML = `<div class="banner bad" role="alert">${icon("shieldAlert")}<div><p><b>This link points to a contract that is not Paysworn's official PayeeLock.</b></p>
  <p>Official ${esc(NET.label)} PayeeLock: ${addrLink(NET.explorer, NET.lock!)}. This page is reading ${addrLink(NET.explorer, LOCK!)}. Don't rely on what it shows unless you trust whoever sent the link. <a href="?${PACT !== null ? `pact=${PACT}` : ""}">Check the official contract instead</a>.</p></div></div>`;

// ---------------------------------------------------------------- main read
async function main() {
  if (otherNetwork) {
    $("#pact-card").hidden = true;
    return verdict("warn", "Mainnet only", "This link is for another network", "Paysworn runs on Celo mainnet only, and this page reads mainnet pacts. The link you opened points to a pact on a different network, so it isn't shown here. Ask the payer for a mainnet link, or enter a mainnet pact number.");
  }
  if (PACT === null) {
    $("#pact-card").hidden = true;
    verdict("pending", "Enter a pact", "Verify a payment pact", "Enter the pact number from the link the payer sent you. This page then reads the mandate, the agent's authority and the payment history straight from Celo.");
    $("#verdict-badge").innerHTML = `${icon("search")} Ready`;
    $<HTMLInputElement>("#lk-pact").focus();
    return;
  }
  const lock = LOCK;

  const p = await pc.readContract({ address: lock, abi: lockAbi, functionName: "pact", args: [PACT] }).catch(() => null);
  if (!p || p.payer === zeroAddress) {
    $("#pact-card").hidden = true;
    return verdict("bad", "Not found", `Pact #${PACT} doesn't exist on ${NET.label}`, "Check the link or the pact number you were given, and the network.");
  }

  const [symbol, decimals, block] = await Promise.all([
    pc.readContract({ address: p.token, abi: erc20, functionName: "symbol" }),
    pc.readContract({ address: p.token, abi: erc20, functionName: "decimals" }),
    pc.getBlock(),
  ]);
  const now = block.timestamp, nowN = Number(now);
  const cur = currency(symbol);
  const fmt = (x: bigint) => {
    const n = Number(formatUnits(x, decimals)).toLocaleString(undefined, { maximumFractionDigits: 2 });
    return cur.prefix ? (/[a-z]$/i.test(cur.sym) ? `${cur.sym} ${n}` : `${cur.sym}${n}`) : `${n} ${symbol}`;
  };
  const amt = fmt(p.amountPerPayment);
  const expired = now >= p.expiry;

  // Agent keys on the payer's wallet that may call PayeeLock.pay
  type K = { expiry: number; isSuperAdmin: boolean };
  let keys: readonly K[] = [], hashes: readonly Hex[] = [];
  try { [keys, hashes] = (await pc.readContract({ address: p.payer, abi: accountAbi, functionName: "getKeys" })) as unknown as [K[], Hex[]]; } catch { /* not an Altana account */ }
  const payKeys = (await Promise.all(hashes.map(async (h, i) => {
    const k = keys[i]!;
    if (k.isSuperAdmin) return null;
    const [perms, spends] = await Promise.all([
      pc.readContract({ address: p.payer, abi: accountAbi, functionName: "canExecutePackedInfos", args: [h] }).catch(() => [] as readonly Hex[]),
      pc.readContract({ address: p.payer, abi: accountAbi, functionName: "spendInfos", args: [h] }).catch(() => []),
    ]);
    const calls = perms.map((w) => ({ to: getAddress(`0x${w.slice(2, 42)}`), sel: `0x${w.slice(-8)}` }));
    if (!calls.some((c) => c.to === lock && (c.sel === PAY_SEL || c.sel === ANY_FN))) return null;
    const live = k.expiry === 0 || BigInt(k.expiry) > now;
    return { k, h, calls, spends: spends.filter((s) => s.token.toLowerCase() === p.token.toLowerCase()), live };
  }))).filter((x) => x !== null);
  const activeKeys = payKeys.filter((x) => x.live);

  const [bal, allow] = await Promise.all([
    pc.readContract({ address: p.token, abi: erc20, functionName: "balanceOf", args: [p.payer] }),
    pc.readContract({ address: p.token, abi: erc20, functionName: "allowance", args: [p.payer, lock] }),
  ]);
  const covered = allow / p.amountPerPayment;

  // Earliest time the next payment can really happen: the pact's interval AND some active key's spending
  // period both have to allow it.
  let capReadyAt: number | null = null;
  for (const { spends } of activeKeys) {
    const blocked = spends.filter((s) => s.limit - (s.limit > s.currentSpent ? s.currentSpent : s.limit) < p.amountPerPayment);
    const t = blocked.length ? Math.max(...blocked.map((s) => nextPeriodStart(nowN, s.period))) : nowN;
    capReadyAt = capReadyAt === null ? t : Math.min(capReadyAt, t);
  }
  const intervalReadyAt = p.lastPaidAt === 0n ? nowN : Number(p.lastPaidAt) + p.minInterval;
  const nextAt = capReadyAt === null ? null : Math.max(intervalReadyAt, capReadyAt);
  const live = !p.cancelled && !expired;

  // ---- the pact
  $("#pact").innerHTML = `
    <div class="pact-amount"><span class="num">${esc(amt)}</span><span class="muted">every ${esc(every(p.minInterval))}, at most</span></div>
    <dl class="kv">
      <dt>Pays</dt><dd><b>${esc(amt)}</b> in ${esc(cur.name)} <span class="muted">(${esc(symbol)} ${addrLink(NET.explorer, p.token)})</span></dd>
      <dt>To</dt><dd>${addrLink(NET.explorer, p.payee)} <span class="badge" style="margin-left:4px">${icon("lock")} Fixed</span></dd>
      <dt>From</dt><dd>${addrLink(NET.explorer, p.payer)} <span class="muted small">the payer's own wallet</span></dd>
      <dt>Valid until</dt><dd>${esc(when(p.expiry))} ${expired ? `<span class="badge bad">Expired</span>` : `<span class="muted small">${esc(relative(p.expiry, nowN))}</span>`}</dd>
      <dt>Payments so far</dt><dd class="num">${p.paymentsMade}${p.lastPaidAt ? ` <span class="muted small">· last ${esc(when(p.lastPaidAt))}</span>` : ""}</dd>
      <dt>Status</dt><dd>${p.cancelled ? `<span class="badge bad">${icon("ban")} Cancelled by the payer</span>` : expired ? `<span class="badge bad">Expired</span>` : `<span class="badge ok"><span class="dot live"></span> Active</span>`}</dd>
    </dl>`;

  // ---- keys
  $("#keys").innerHTML = payKeys.length ? payKeys.map(({ k, h, calls, spends, live: kl }) => {
    const callList = calls.map((c) => {
      const isLock = c.to === lock;
      const fn = c.sel === PAY_SEL ? "pay(pactId) only" : c.sel === ANY_FN ? "any function" : `function ${c.sel}`;
      return isLock
        ? `<li class="perm ok">${icon("check")}<span><b>PayeeLock</b> · ${esc(fn)}</span></li>`
        : `<li class="perm neutral">${icon("info")}<span>${addrLink(NET.explorer, c.to)} · ${esc(fn)}<br><span class="muted tiny">Added by the Altana relay when the key was granted; its purpose isn't documented yet. The ${esc(symbol)} spending limit below applies to every call this key makes.</span></span></li>`;
    }).join("");
    const caps = spends.map((s) => {
      const left = s.limit > s.currentSpent ? s.limit - s.currentSpent : 0n;
      const used = s.limit ? Number((s.currentSpent * 1000n) / s.limit) / 10 : 0;
      const cls = left < p.amountPerPayment ? "warn" : "";
      return `<div class="cap">
        <div class="cap-head"><span>Spending limit <b>${esc(fmt(s.limit))} per ${esc(PERIODS[s.period] ?? "period")}</b> <span class="muted tiny">(UTC)</span></span><span class="num small"><b>${esc(fmt(left))}</b> left</span></div>
        <div class="meter ${cls}" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${used.toFixed(0)}" aria-label="Spending limit used"><span style="width:${Math.min(100, used)}%"></span></div>
        <div class="muted tiny">Used ${esc(fmt(s.currentSpent))} this ${esc(PERIODS[s.period] ?? "period")}${left < p.amountPerPayment ? ` · resets ${esc(relative(nextPeriodStart(nowN, s.period), nowN))}` : ""}</div></div>`;
    }).join("") || `<div class="banner warn">${icon("warn")}<span>No onchain spending limit on ${esc(symbol)} for this key.</span></div>`;
    return `<article class="keycard ${kl ? "" : "dead"}">
      <header><div class="kc-id"><span class="kc-icon">${icon("key")}</span><div><div class="kc-name">Payer key</div><div class="addr">${esc(short(h, 6))}${copyButton(h, "Copy key hash")}</div></div></div>
        <span class="badge ${kl ? "ok" : "bad"}">${kl ? `<span class="dot live"></span> Active` : "Expired"}</span></header>
      <div class="kc-sub muted small">${icon("hourglass")} ${k.expiry ? `Expires ${esc(when(k.expiry))}` : "Never expires"}</div>
      <div class="kc-label">Allowed to call</div><ul class="perms">${callList}</ul>${caps}</article>`;
  }).join("") : `<div class="banner bad">${icon("stop")}<div><p><b>No agent key can pay this pact.</b></p><p>The payer has revoked the agent's key, or never granted one. No payments can be made until they grant a new one.</p></div></div>`;
  $("#keys-card").hidden = false;

  // ---- at a glance
  const nextText = !live ? "No more payments" : nextAt === null ? "No active key" : nextAt <= nowN ? "Can be paid now" : relative(nextAt, nowN);
  const nextSub = !live || nextAt === null ? "" : nextAt <= nowN ? "The agent pays within its pay window" : `${when(nextAt)}${capReadyAt !== null && capReadyAt > intervalReadyAt ? " · when the agent's spending limit resets" : ""}`;
  $("#glance").innerHTML = `
    <div class="g-row"><span class="g-ic">${icon("calendar")}</span><div><div class="g-k">Next payment</div><div class="g-v">${esc(nextText)}</div>${nextSub ? `<div class="g-s">${esc(nextSub)}</div>` : ""}</div></div>
    <div class="g-row"><span class="g-ic">${icon("coins")}</span><div><div class="g-k">Approved budget</div><div class="g-v num">${covered} more payment${covered === 1n ? "" : "s"}</div><div class="g-s">${esc(fmt(allow))} the payer approved for PayeeLock: a lifetime cap</div></div></div>
    <div class="g-row"><span class="g-ic">${icon("wallet")}</span><div><div class="g-k">Payer's ${esc(symbol)} on hand</div><div class="g-v num">${esc(fmt(bal))}</div><div class="g-s">The agent converts dollars into ${esc(symbol)} just before each payment, so this is often zero</div></div></div>
    <div class="g-row"><span class="g-ic">${icon("repeat")}</span><div><div class="g-k">Payments made</div><div class="g-v num">${p.paymentsMade}</div></div></div>`;
  $("#glance-card").hidden = false;

  // ---- verdict (before the slow history scan)
  const head = `${esc(amt)} every ${esc(every(p.minInterval))}`;
  if (p.cancelled) verdict("bad", "Cancelled", "This pact was cancelled by the payer", "No further payments will be made under it.", block.number);
  else if (expired) verdict("bad", "Expired", "This pact has ended", `It expired on ${esc(when(p.expiry))}. No further payments will be made under it.`, block.number);
  else if (!activeKeys.length) verdict("bad", "Agent stopped", "The payer has stopped the agent", "The pact still exists, but no agent key can pay it right now. Contact the payer if you expected another payment.", block.number);
  else if (covered === 0n && p.paymentsMade > 0) verdict("ok", "Paid in full", "You've received every payment approved so far",
    `${p.paymentsMade} payment${p.paymentsMade === 1 ? "" : "s"} of ${esc(amt)}, from ${esc(short(p.payer))}. The agent stays authorised until ${esc(day(p.expiry))}; more payments go out if the payer approves a bigger budget.`, block.number);
  else if (covered === 0n) verdict("warn", "Budget used up", "The agent is authorised, but the budget is spent", "The payer needs to approve more before the next payment can go out.", block.number);
  else verdict(unofficial ? "warn" : "ok", unofficial ? "Unofficial contract" : "Mandate active", `You're set to receive ${amt}`,
    `${head}, from ${esc(short(p.payer))}, until ${esc(day(p.expiry))}. An active agent key is authorised to pay you and the payer has approved a budget for <b>${covered} more payment${covered === 1n ? "" : "s"}</b>. ` +
    (nextAt !== null && nextAt > nowN ? `Next payment: ${esc(relative(nextAt, nowN))}.` : "The next payment can go out now."), block.number);

  // ---- history (chunked log scan from the PayeeLock deployment block, a few chunks at a time; Celo's public
  // RPC allows at most 5,000 blocks per log query)
  $("#hist-card").hidden = false;
  $("#hist").innerHTML = `<div class="row muted small"><span class="spinner"></span><span id="hist-progress">Scanning payment history…</span></div>`;
  const latest = block.number, step = 5_000n, ranges: [bigint, bigint][] = [];
  for (let from = NET.fromBlock; from <= latest; from += step) ranges.push([from, from + step - 1n > latest ? latest : from + step - 1n]);
  const logs: { blockNumber: bigint; transactionHash: Hex; args: { amount?: bigint; paymentNumber?: bigint } }[] = [];
  let done = 0, failed = 0;
  const getLogs = (r: [bigint, bigint]) => pc.getLogs({ address: lock, event: paidEvent, args: { pactId: PACT }, fromBlock: r[0], toBlock: r[1] });
  const worker = async () => {
    for (let r = ranges.shift(); r; r = ranges.shift()) {
      const chunk = await getLogs(r).catch(() => getLogs(r)).catch(() => { failed++; return []; }); // one retry, then count it
      logs.push(...chunk);
      done++; const el = document.getElementById("hist-progress"); if (el) el.textContent = `Scanning payment history… ${Math.round((done / (done + ranges.length)) * 100)}%`;
    }
  };
  try {
    await Promise.all(Array.from({ length: 6 }, worker));
    logs.sort((a, b) => Number(b.blockNumber - a.blockNumber));
    // Public RPCs only serve recent block headers, so older timestamps are derived from Celo's fixed one-second
    // block time (marked ≈). The latest payment's exact time comes from the contract (lastPaidAt).
    const times = await Promise.all(logs.map(async (l) => {
      if (l.args.paymentNumber === BigInt(p.paymentsMade) && p.lastPaidAt) return { t: Number(p.lastPaidAt), exact: true };
      const b = await pc.getBlock({ blockNumber: l.blockNumber }).catch(() => null);
      return b ? { t: Number(b.timestamp), exact: true } : { t: nowN - Number(latest - l.blockNumber), exact: false };
    }));
    const warn = failed ? `<div class="banner warn" style="margin-top:14px">${icon("warn")}<span>${failed} block range${failed === 1 ? "" : "s"} couldn't be read from the public RPC, so this list may be incomplete. Refresh to try again.</span></div>` : "";
    $("#hist").innerHTML = (logs.length
      ? `<div class="table-wrap"><table class="table"><thead><tr><th>#</th><th>Amount</th><th>When</th><th class="r">Transaction</th></tr></thead><tbody>${logs.map((l, i) =>
          `<tr><td class="num">${l.args.paymentNumber}</td><td class="num"><b>${esc(fmt(l.args.amount ?? 0n))}</b></td><td>${times[i]!.exact ? "" : `<span title="Estimated from the block number">≈ </span>`}${esc(when(times[i]!.t))}</td><td class="r">${txLink(NET.explorer, l.transactionHash, short(l.transactionHash))}</td></tr>`).join("")}</tbody></table></div>`
      : `<div class="empty">${icon("receipt")}<p>No payments yet.</p><p class="muted small">Payments appear here as soon as they're made.</p></div>`) + warn;
  } catch (e) {
    $("#hist").innerHTML = `<div class="banner warn">${icon("warn")}<span>Couldn't load the payment history: ${esc(String((e as Error).message ?? e).split("\n")[0]!.slice(0, 160))}. The checks above are unaffected.</span></div>`;
  }
}

verdict("pending", "Checking", "Reading the mandate from the chain", "Every value on this page comes from a public contract read on Celo. No Paysworn server is involved.");
main().catch((e) => verdict("bad", "Couldn't read the chain", "The network didn't answer", `${esc(String((e as Error).message ?? e).split("\n")[0]!.slice(0, 200))}. Try refreshing in a moment.`));

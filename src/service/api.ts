// Paysworn agent-service HTTP API (Hono).
//
//   GET  /api/v1/health                         liveness + active pact count
//   GET  /api/v1/config                         per-network contracts, currencies, session-policy shape
//   GET  /api/v1/rates?network&local&amount     live Textile price for an exact local amount + market reference
//   POST /api/v1/sessions/prepare               agent generates the two session keys; ONLY public keys leave
//   POST /api/v1/pacts/register                 one-time token + onchain verification ⇒ the agent takes over
//   GET  /api/v1/pacts/:network/:pactId         status, policy, next check, events, receipts
//   POST /api/v1/testnet/fund                   testnet only: test dollars + gas for a new wallet
//
// Trust model: the browser is never trusted. Registration needs the one-time token returned by prepare
// (only the browser that prepared knows it) AND verifyRegistration() must prove from the chain that the
// owner granted exactly our keys with the right limits. Private keys are generated here, stored sealed,
// and never sent anywhere.
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { getAddress, isAddress, parseEther, parseAbi, parseUnits, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { keyHashForSessionOrKey, type SerializedSession } from "@altananetwork/sdk";
import { NETWORKS, type NetworkName } from "../config.js";
import { plainWalletClient, publicClient, taggedWalletClient } from "../chain.js";
import { loadSession } from "../altana.js";
import { resources, supportedLocals } from "../resources.js";
import { toRate } from "../agent.js";
import { LOCAL_TO_FIAT, referenceRates } from "../refrate.js";
import { EXPLORE_FRACTION, type Policy } from "../engine.js";
import type { PayswornState } from "../state.js";
import { newToken, open, seal, hashToken } from "./crypto.js";
import { CANCELLED_REASON, parsePolicy, type Store } from "./db.js";
import { sealedBinding } from "./scheduler.js";
import { verifyRegistration } from "./verify.js";

export interface ApiDeps {
  store: Store;
  masterKey: Buffer;
  networks: NetworkName[];
  state: (net: NetworkName) => PayswornState;
  allowedOrigins: string[];
  proofBaseUrl: string;
  log: (level: "info" | "warn" | "error", msg: string, data?: Record<string, unknown>) => void;
}

class HttpError extends Error { constructor(readonly status: 400 | 403 | 404 | 409 | 422 | 429 | 503, msg: string, readonly details?: unknown) { super(msg); } }

/** Sliding-window limiter, per key (IP or wallet). In-memory: one service instance. */
function limiter(max: number, windowS: number) {
  const hits = new Map<string, number[]>();
  /** Counts a hit; the returned function gives it back (used when the request failed on our side). */
  return (key: string) => {
    const now = Date.now() / 1000;
    const arr = (hits.get(key) ?? []).filter((t) => now - t < windowS);
    if (arr.length >= max) throw new HttpError(429, "too many requests; slow down");
    arr.push(now); hits.set(key, arr);
    return () => { const a = hits.get(key); const i = a?.lastIndexOf(now) ?? -1; if (i >= 0) a!.splice(i, 1); };
  };
}

/** Serialises async jobs (one operator nonce lane). A failed job doesn't block the next. */
let operatorTail: Promise<unknown> = Promise.resolve();
function operatorQueue<T>(job: () => Promise<T>): Promise<T> {
  const run = operatorTail.then(job, job);
  operatorTail = run.catch(() => undefined);
  return run;
}

// The client's IP, for rate limits. Behind a proxy that sets a trustworthy header (overwriting any copy the
// client sent), name it in CLIENT_IP_HEADER; otherwise the first X-Forwarded-For entry is used.
const CLIENT_IP_HEADER = process.env.CLIENT_IP_HEADER?.trim().toLowerCase();
const ip = (c: Context) => (CLIENT_IP_HEADER && c.req.header(CLIENT_IP_HEADER)?.split(",")[0]?.trim())
  || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip") || "local";
const addr = (v: unknown, name: string): Address => { if (typeof v !== "string" || !isAddress(v)) throw new HttpError(400, `${name} must be an address`); return getAddress(v); };
const num = (v: unknown, name: string, min: number, max: number, optional = false): number | undefined => {
  if (v === undefined || v === null || v === "") { if (optional) return undefined; throw new HttpError(400, `${name} is required`); }
  const n = Number(v); if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${name} must be between ${min} and ${max}`); return n;
};

export function buildApi(d: ApiDeps) {
  const app = new Hono();
  const handoverLimit = limiter(10, 60), prepLimit = limiter(10, 60), fundIpLimit = limiter(3, 3600), fundWalletLimit = limiter(2, 86_400), ratesLimit = limiter(60, 60);
  app.use("/api/*", cors({ origin: (o) => (d.allowedOrigins.includes(o) ? o : null), allowMethods: ["GET", "POST"], maxAge: 600 }));
  app.onError((e, c) => {
    if (e instanceof HttpError) return c.json({ error: e.message, details: e.details }, e.status);
    d.log("error", "unhandled API error", { error: String(e), path: c.req.path });
    return c.json({ error: "internal error" }, 500);
  });
  const netOf = (v: unknown): NetworkName => { if (typeof v !== "string" || !d.networks.includes(v as NetworkName)) throw new HttpError(400, `network must be one of ${d.networks.join(", ")}`); return v as NetworkName; };

  // Off by default. When a deployment sets DEBUG_IP_HEADERS=1, echoes the caller's own forwarding headers, to
  // find which one the host's proxy sets reliably (then named in CLIENT_IP_HEADER). Returns only the caller's data.
  if (process.env.DEBUG_IP_HEADERS === "1") app.get("/api/v1/debug/ip", (c) => c.json(Object.fromEntries(
    ["x-forwarded-for", "x-real-ip", "cf-connecting-ip", "true-client-ip", "x-client-ip", "forwarded"].map((h) => [h, c.req.header(h) ?? null]))));
  app.get("/api/v1/health", async (c) => c.json({ ok: true, networks: d.networks, activePacts: await d.store.activeCount(d.networks) }));

  app.get("/api/v1/config", (c) => {
    const out: Record<string, unknown> = {};
    for (const name of d.networks) {
      const net = NETWORKS[name], st = d.state(name);
      try {
        const locals = supportedLocals(net).map((sym) => { const r = resources(net, st, sym); return { symbol: sym, address: r.local.address, decimals: r.local.decimals }; });
        const r = resources(net, st, locals[0]!.symbol);
        out[name] = {
          chainId: net.chain.id, rpcUrl: net.rpcUrl, explorer: net.explorer, payeeLock: r.payeeLock, reactor: r.reactor, swapSignature: r.swapSignature,
          dollar: r.dollar, locals, approveNeedsReset: r.approveNeedsReset,
          policyDefaults: { windowSeconds: name === "testnet" ? 120 : 6 * 3600, exploreFraction: EXPLORE_FRACTION },
          sessionFeeCapCelo: "0.5", proofUrl: `${d.proofBaseUrl}?net=${name}&lock=${r.payeeLock}`,
        };
      } catch (e) { out[name] = { unavailable: String((e as Error).message) }; }
    }
    return c.json(out);
  });

  app.get("/api/v1/rates", async (c) => {
    ratesLimit(ip(c));
    const name = netOf(c.req.query("network"));
    const net = NETWORKS[name];
    const local = c.req.query("local") ?? supportedLocals(net)[0]!;
    if (!supportedLocals(net).includes(local)) throw new HttpError(400, `local must be one of ${supportedLocals(net).join(", ")}`);
    const res = resources(net, d.state(name), local);
    const amount = num(c.req.query("amount"), "amount", 0.000001, 1e12)!;
    const amountOut = parseUnits(String(amount), res.local.decimals);
    const pv = await res.venue.preview({ sellToken: res.dollar.address, buyToken: res.local.address, amountOut });
    if (!pv) throw new HttpError(503, "no live price right now (no makers online for this size)");
    const rate = toRate(amountOut, res.local.decimals, pv.dollarsNeeded);
    const ref = await referenceRates().catch(() => undefined);
    const refRate = ref?.rates[LOCAL_TO_FIAT[local]!];
    return c.json({ network: name, local, amount, dollarsNeeded: Number(pv.dollarsNeeded) / 1e6, rate,
      reference: refRate ? { rate: refRate, source: ref!.source, kind: ref!.kind, vsReferencePct: (rate / refRate - 1) * 100 } : null });
  });

  app.post("/api/v1/sessions/prepare", async (c) => {
    prepLimit(ip(c));
    const body = await c.req.json().catch(() => ({}));
    const network = netOf(body.network);
    const wallet = addr(body.wallet, "wallet");
    const keys = { converter: generatePrivateKey(), payer: generatePrivateKey() };
    const pub = (k: Hex) => { const a = privateKeyToAccount(k); return { publicKey: a.publicKey, address: a.address }; };
    const { token, hash } = newToken();
    const now = Math.floor(Date.now() / 1000);
    await d.store.insertPrep({
      token_hash: hash, network, wallet, created_at: now,
      converter_pub: pub(keys.converter).publicKey, converter_addr: pub(keys.converter).address, converter_sealed: seal(keys.converter, `${network}:prep:${wallet}:converter`, d.masterKey),
      payer_pub: pub(keys.payer).publicKey, payer_addr: pub(keys.payer).address, payer_sealed: seal(keys.payer, `${network}:prep:${wallet}:payer`, d.masterKey),
    });
    return c.json({ token, expiresInSeconds: 86_400, converter: pub(keys.converter), payer: pub(keys.payer) });
  });

  app.post("/api/v1/pacts/register", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const network = netOf(body.network);
    const net = NETWORKS[network];
    if (typeof body.token !== "string") throw new HttpError(400, "token is required");
    const prep = await d.store.getPrep(hashToken(body.token));
    if (!prep || prep.network !== network) throw new HttpError(403, "unknown or expired registration token");
    if (prep.used) throw new HttpError(409, "this registration token was already used");
    const pactId = String(num(body.pactId, "pactId", 0, Number.MAX_SAFE_INTEGER));
    if (await d.store.getPact(network, pactId)) throw new HttpError(409, `pact #${pactId} is already managed by Paysworn`);
    const wallet = getAddress(prep.wallet);
    const ser = (s: unknown, role: "converter" | "payer") => {
      const o = typeof s === "string" ? JSON.parse(s) : s;
      if (!o || typeof o !== "object") throw new HttpError(400, `${role}Session is required`);
      const want = role === "converter" ? prep.converter_pub : prep.payer_pub;
      if ((o as SerializedSession).publicKey?.toLowerCase() !== want.toLowerCase()) throw new HttpError(422, `${role}Session is not for the key Paysworn prepared`);
      return JSON.stringify(o);
    };
    const convJson = ser(body.converterSession, "converter"), payJson = ser(body.payerSession, "payer");
    const convKey = open(prep.converter_sealed, `${network}:prep:${wallet}:converter`, d.masterKey) as Hex;
    const payKey = open(prep.payer_sealed, `${network}:prep:${wallet}:payer`, d.masterKey) as Hex;
    const converter = loadSession(convJson, convKey), payer = loadSession(payJson, payKey);

    // Which currency does the pact pay? Verify it against the chain, not the request.
    const st = d.state(network);
    const p = await publicClient(net).readContract({ address: resources(net, st, supportedLocals(net)[0]).payeeLock, abi: parseAbi(["function pact(uint256) view returns ((address payer,address payee,address token,uint128 amountPerPayment,uint32 minInterval,uint64 expiry,uint64 lastPaidAt,uint32 paymentsMade,bool cancelled))"]), functionName: "pact", args: [BigInt(pactId)] }).catch(() => null);
    if (!p) throw new HttpError(422, `pact #${pactId} does not exist`);
    const localSymbol = supportedLocals(net).find((s) => resources(net, st, s).local.address.toLowerCase() === p.token.toLowerCase());
    if (!localSymbol) throw new HttpError(422, `pact pays ${p.token}, which Paysworn does not support on ${network}`);
    const res = resources(net, st, localSymbol);

    const { problems } = await verifyRegistration({ net, res, wallet, pactId: BigInt(pactId), converter, payer });
    if (problems.length) throw new HttpError(422, "onchain verification failed", problems);

    const interval = Number(p.minInterval);
    const policy: Policy = {
      windowSeconds: num(body.policy?.windowSeconds, "policy.windowSeconds", 0, Math.max(0, interval - 60))!,
      targetRate: num(body.policy?.targetRate, "policy.targetRate", 0, 1e12, true),
      floorRate: num(body.policy?.floorRate, "policy.floorRate", 0, 1e12, true),
    };
    if (policy.targetRate !== undefined && policy.floorRate !== undefined && policy.targetRate < policy.floorRate) throw new HttpError(400, "targetRate must be ≥ floorRate");
    const baseline = num(body.baselineCostPct, "baselineCostPct", 0, 50, true);
    let webhookUrl: string | null = null, webhookSecret: string | undefined;
    if (body.webhookUrl) {
      const u = new URL(String(body.webhookUrl));
      if (u.protocol !== "https:") throw new HttpError(400, "webhookUrl must be https");
      webhookUrl = u.toString(); webhookSecret = newToken().token;
    }
    const now = Math.floor(Date.now() / 1000);
    // Consume the one-time token atomically: of two racing registrations, only one gets past here.
    if (!(await d.store.claimPrep(prep.token_hash))) throw new HttpError(409, "this registration token was already used");
    await d.store.insertPact({
      network, pact_id: pactId, wallet, local_symbol: localSymbol,
      converter_session: convJson, payer_session: payJson,
      converter_sealed: seal(convKey, sealedBinding(network, pactId, "converter"), d.masterKey),
      payer_sealed: seal(payKey, sealedBinding(network, pactId, "payer"), d.masterKey),
      policy: JSON.stringify(policy), baseline_pct: baseline ?? null,
      webhook_url: webhookUrl, webhook_secret_sealed: webhookSecret ? seal(webhookSecret, `${network}:pact:${pactId}:webhook`, d.masterKey) : null,
      start_at: now, created_at: now, next_check_at: now,
    }).catch(async (e) => { await d.store.releasePrep(prep.token_hash); throw e; });
    await d.store.addEvent({ network, pact_id: pactId, t: now, type: "registered", message: `Paysworn now manages this pact (${localSymbol}, pay window ${policy.windowSeconds}s)`,
      data: JSON.stringify({ converterKey: keyHashForSessionOrKey(converter), payerKey: keyHashForSessionOrKey(payer) }), tx: null });
    d.log("info", "pact registered", { network, pactId, wallet });
    return c.json({ ok: true, network, pactId, localSymbol, policy, proofUrl: `${d.proofBaseUrl}?net=${network}&pact=${pactId}&lock=${res.payeeLock}`, webhookSecret });
  });

  // Change payee. A pact's payee is fixed onchain, so changing who gets paid means a new pact. The agent keys
  // the owner granted are not tied to one pact (Payer may call PayeeLock.pay for pacts THIS wallet pays), so
  // instead of granting (and paying to register) two new keys, the agent moves its keys to the new pact.
  // Authorisation comes from the chain, not the request: the old pact must be CANCELLED (only its payer can do
  // that) and the new one must be paid by the same wallet; then the usual onchain verification runs against
  // the new pact, plus the keys' caps and expiry must cover it. Only one handover per old pact can succeed.
  app.post("/api/v1/pacts/handover", async (c) => {
    handoverLimit(ip(c));
    const body = await c.req.json().catch(() => ({}));
    const network = netOf(body.network);
    const net = NETWORKS[network];
    const fromId = String(num(body.fromPactId, "fromPactId", 0, Number.MAX_SAFE_INTEGER));
    const toId = String(num(body.toPactId, "toPactId", 0, Number.MAX_SAFE_INTEGER));
    if (fromId === toId) throw new HttpError(400, "the new pact must differ from the old one");
    const row = await d.store.getPact(network, fromId);
    if (!row) throw new HttpError(404, `Paysworn does not manage pact #${fromId}`);
    if (row.status === "stopped") throw new HttpError(409, `pact #${fromId}'s agent keys were revoked; set up the new pact with new keys`);
    if (await d.store.getPact(network, toId)) throw new HttpError(409, `pact #${toId} is already managed by Paysworn`);
    const wallet = getAddress(row.wallet);

    const st = d.state(network);
    const lock = resources(net, st, row.local_symbol).payeeLock;
    const pactAbi = parseAbi(["function pact(uint256) view returns ((address payer,address payee,address token,uint128 amountPerPayment,uint32 minInterval,uint64 expiry,uint64 lastPaidAt,uint32 paymentsMade,bool cancelled))"]);
    const pc = publicClient(net);
    // The owner calls this seconds after their transaction; public RPCs can lag a block or two behind it, so
    // re-read for up to ~15 s before deciding the old pact isn't cancelled or the new one doesn't exist.
    const read = () => Promise.all([
      pc.readContract({ address: lock, abi: pactAbi, functionName: "pact", args: [BigInt(fromId)] }).catch(() => null),
      pc.readContract({ address: lock, abi: pactAbi, functionName: "pact", args: [BigInt(toId)] }).catch(() => null),
    ]);
    let [oldP, newP] = await read();
    for (let i = 0; i < 5 && !(oldP?.cancelled && newP && getAddress(newP.payer) !== "0x0000000000000000000000000000000000000000"); i++) {
      await new Promise((r) => setTimeout(r, 3000));
      [oldP, newP] = await read();
    }
    if (!oldP || getAddress(oldP.payer) !== wallet) throw new HttpError(422, `pact #${fromId} is not paid by ${wallet}`);
    if (!oldP.cancelled) throw new HttpError(422, `pact #${fromId} is not cancelled onchain; the payer cancels it in the same transaction that creates the new pact`);
    if (!newP || getAddress(newP.payer) === "0x0000000000000000000000000000000000000000") throw new HttpError(422, `pact #${toId} does not exist`);
    if (getAddress(newP.payer) !== wallet) throw new HttpError(422, `pact #${toId} is paid by ${newP.payer}, not ${wallet}`);
    const localSymbol = supportedLocals(net).find((s) => resources(net, st, s).local.address.toLowerCase() === newP.token.toLowerCase());
    if (!localSymbol) throw new HttpError(422, `pact #${toId} pays ${newP.token}, which Paysworn does not support on ${network}`);
    const res = resources(net, st, localSymbol);

    const convKey = open(row.converter_sealed, sealedBinding(network, fromId, "converter"), d.masterKey) as Hex;
    const payKey = open(row.payer_sealed, sealedBinding(network, fromId, "payer"), d.masterKey) as Hex;
    const converter = loadSession(row.converter_session, convKey), payer = loadSession(row.payer_session, payKey);
    const v = await verifyRegistration({ net, res, wallet, pactId: BigInt(toId), converter, payer });
    const problems = [...v.problems];
    // The existing keys must cover the new pact: same token caps, enough per period, and alive until it ends.
    const payCap = v.keys.payer?.caps.find((x) => x.token.toLowerCase() === res.local.address.toLowerCase());
    if (payCap && payCap.limit < newP.amountPerPayment) problems.push(`the Payer key's cap (${payCap.limit}) is below the new amount (${newP.amountPerPayment}); lower the amount or set up new keys`);
    for (const role of ["converter", "payer"] as const) {
      const e = v.keys[role]?.expiry;
      if (e && Number(newP.expiry) > e) problems.push(`the new pact ends after the ${role} key expires (${new Date(e * 1000).toISOString()}); end it by then`);
    }
    if (problems.length) throw new HttpError(422, "onchain verification failed", problems);

    const interval = Number(newP.minInterval);
    const old = parsePolicy(row.policy);
    const policy: Policy = {
      windowSeconds: num(body.policy?.windowSeconds ?? Math.min(old.windowSeconds, Math.max(0, interval - 60)), "policy.windowSeconds", 0, Math.max(0, interval - 60))!,
      targetRate: num(body.policy?.targetRate ?? old.targetRate, "policy.targetRate", 0, 1e12, true),
      floorRate: num(body.policy?.floorRate ?? old.floorRate, "policy.floorRate", 0, 1e12, true),
    };
    if (policy.targetRate !== undefined && policy.floorRate !== undefined && policy.targetRate < policy.floorRate) throw new HttpError(400, "targetRate must be ≥ floorRate");
    const baseline = num(body.baselineCostPct ?? row.baseline_pct ?? undefined, "baselineCostPct", 0, 50, true);
    const webhookSecret = row.webhook_secret_sealed ? open(row.webhook_secret_sealed, `${network}:pact:${fromId}:webhook`, d.masterKey) : null;

    const now = Math.floor(Date.now() / 1000);
    if (!(await d.store.claimForHandover(network, fromId, `replaced by pact #${toId}`))) throw new HttpError(409, `pact #${fromId} was already handed over`);
    await d.store.insertPact({
      network, pact_id: toId, wallet, local_symbol: localSymbol,
      converter_session: row.converter_session, payer_session: row.payer_session,
      converter_sealed: seal(convKey, sealedBinding(network, toId, "converter"), d.masterKey),
      payer_sealed: seal(payKey, sealedBinding(network, toId, "payer"), d.masterKey),
      policy: JSON.stringify(policy), baseline_pct: baseline ?? null,
      webhook_url: row.webhook_url, webhook_secret_sealed: webhookSecret ? seal(webhookSecret, `${network}:pact:${toId}:webhook`, d.masterKey) : null,
      start_at: now, created_at: now, next_check_at: now,
    }).catch(async (e) => { await d.store.setStatus(network, fromId, "ended", CANCELLED_REASON); throw e; });
    await d.store.addEvent({ network, pact_id: fromId, t: now, type: "stopped", message: `the payer replaced this pact with pact #${toId} (new payee); no further payments here`, data: null, tx: null });
    await d.store.addEvent({ network, pact_id: toId, t: now, type: "registered", message: `Paysworn now manages this pact with the agent keys moved from pact #${fromId} (${localSymbol}, pay window ${policy.windowSeconds}s)`, data: null, tx: null });
    d.log("info", "pact handed over", { network, from: fromId, to: toId, wallet });
    return c.json({ ok: true, network, pactId: toId, replaced: fromId, localSymbol, policy, proofUrl: `${d.proofBaseUrl}?net=${network}&pact=${toId}&lock=${res.payeeLock}` });
  });

  app.get("/api/v1/pacts/:network/:pactId", async (c) => {
    const network = netOf(c.req.param("network"));
    const row = await d.store.getPact(network, c.req.param("pactId"));
    if (!row) throw new HttpError(404, "Paysworn does not manage this pact");
    return c.json({
      network, pactId: row.pact_id, wallet: row.wallet, local: row.local_symbol, status: row.status, statusReason: row.status_reason,
      policy: parsePolicy(row.policy), baselineCostPct: row.baseline_pct, nextCheckAt: row.next_check_at, lastDecision: row.last_decision,
      events: (await d.store.events(network, row.pact_id, 50)).map((e) => ({ ...e, data: e.data ? JSON.parse(e.data) : null })),
      receipts: (await d.store.receipts(network, row.pact_id)).map((r) => ({ t: r.t, convertTx: r.convert_tx, payTx: r.pay_tx, ...JSON.parse(r.receipt) })),
    });
  });

  app.post("/api/v1/testnet/fund", async (c) => {
    if (!d.networks.includes("testnet")) throw new HttpError(404, "testnet is not enabled");
    const body = await c.req.json().catch(() => ({}));
    const wallet = addr(body.wallet, "wallet");
    // A failure on our side (operator short of gas, RPC error) gives both hits back, so the user can retry.
    const releaseIp = fundIpLimit(ip(c)), releaseWallet = fundWalletLimit(wallet.toLowerCase());
    const net = NETWORKS.testnet, st = d.state("testnet"), pc = publicClient(net);
    const mint = parseAbi(["function mint(address,uint256)"]);
    // The operator has ONE nonce lane: every operator tx goes through `operatorQueue`, one at a time, each
    // with an explicit pending nonce and awaited to its receipt (fixes "nonce too low" between two clients).
    const out = await operatorQueue(async () => {
      const tagged = taggedWalletClient(net.keyEnv.operator, net), plain = plainWalletClient(net.keyEnv.operator, net);
      const nonce = () => pc.getTransactionCount({ address: tagged.account.address, blockTag: "pending" });
      const minted = await tagged.writeContract({ address: st.deployments.tUSD!, abi: mint, functionName: "mint", args: [wallet, parseUnits("20", 6)], nonce: await nonce() });
      await pc.waitForTransactionReceipt({ hash: minted });
      let gas: Hex | undefined;
      if ((await pc.getBalance({ address: wallet })) < parseEther("2.5")) {
        gas = await plain.sendTransaction({ to: wallet, value: parseEther("3"), nonce: await nonce() }); // untagged: Altana wallets reject tagged native transfers
        await pc.waitForTransactionReceipt({ hash: gas });
      }
      return { minted, gas };
    }).catch((e) => { releaseIp(); releaseWallet(); throw e; });
    return c.json({ ok: true, tUSD: 20, celo: out.gas ? 3 : 0, txs: { mint: out.minted, gas: out.gas ?? null } });
  });

  return app;
}

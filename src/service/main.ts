// Paysworn agent service: HTTP API + scheduler in one long-running process.
// Env: PAYSWORN_MASTER_KEY (required), PAYSWORN_NETWORKS ("testnet,mainnet"), PORT (default 5181),
//      PAYSWORN_DB (default ./data/paysworn.db), PAYSWORN_APP_ORIGINS (comma list),
//      PAYSWORN_PROOF_URL (public proof page base), REFRATE_X402_KEY (optional, pays the reference rate).
// Run: npx tsx --env-file=.env src/service/main.ts
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { serve } from "@hono/node-server";
import type { Hex } from "viem";
import type { NetworkName } from "../config.js";
import { loadState } from "../state.js";
import { NETWORKS } from "../config.js";
import { masterKey } from "./crypto.js";
import { Store } from "./db.js";
import { Scheduler } from "./scheduler.js";
import { buildApi } from "./api.js";

const log = (level: "info" | "warn" | "error", msg: string, data?: Record<string, unknown>) =>
  console[level === "info" ? "log" : level](JSON.stringify({ t: new Date().toISOString(), level, msg, ...data }));

const key = masterKey();
const networks = (process.env.PAYSWORN_NETWORKS ?? "testnet").split(",").map((s) => s.trim()).filter(Boolean) as NetworkName[];
for (const n of networks) if (!NETWORKS[n]) throw new Error(`unknown network ${n}`);
// PAYSWORN_DB: a local path (development) or a hosted libSQL/Turso URL with PAYSWORN_DB_TOKEN (production, so
// state survives hosts whose disks are wiped on restart).
const dbPath = process.env.PAYSWORN_DB?.trim() || "./data/paysworn.db";
const hostedDb = /^(libsql|https?|wss?):/.test(dbPath);
if (!hostedDb) mkdirSync(dirname(dbPath.replace(/^file:/, "")), { recursive: true });
const store = await Store.open(dbPath, process.env.PAYSWORN_DB_TOKEN?.trim());
const states = new Map<NetworkName, ReturnType<typeof loadState>>();
const state = (n: NetworkName) => { if (!states.has(n)) states.set(n, loadState(NETWORKS[n])); return states.get(n)!; };

const scheduler = new Scheduler({ store, masterKey: key, state, log, networks, refRateKey: process.env.REFRATE_X402_KEY?.trim() as Hex | undefined });
const app = buildApi({
  store, masterKey: key, networks, state, log,
  allowedOrigins: (process.env.PAYSWORN_APP_ORIGINS ?? "http://localhost:5182,http://127.0.0.1:5182").split(",").map((s) => s.trim()),
  proofBaseUrl: process.env.PAYSWORN_PROOF_URL ?? "http://127.0.0.1:5182/proof/",
});
const port = Number(process.env.PORT ?? 5181);
serve({ fetch: app.fetch, port, hostname: process.env.HOST ?? "127.0.0.1" }, () => log("info", "paysworn agent service up", { port, networks, db: hostedDb ? "hosted" : dbPath }));
scheduler.start(Number(process.env.PAYSWORN_TICK_MS ?? 5000));

// Keep-alive for hosts that idle a service without inbound traffic (Render's free tier sleeps after 15 minutes,
// which would stop the agent mid-schedule). The service calls its own public health URL every 10 minutes.
// KEEPALIVE_URL overrides; on Render, RENDER_EXTERNAL_URL is set automatically. Off when neither is set.
const keepAliveUrl = process.env.KEEPALIVE_URL?.trim() || (process.env.RENDER_EXTERNAL_URL ? `${process.env.RENDER_EXTERNAL_URL.replace(/\/$/, "")}/api/v1/health` : "");
if (keepAliveUrl) {
  // Each ping logs its outcome, so the host's log shows the service staying awake without anyone else calling it.
  const ping = async () => {
    const t0 = Date.now();
    try { const r = await fetch(keepAliveUrl, { signal: AbortSignal.timeout(20_000) }); log(r.ok ? "info" : "warn", "keep-alive ping", { status: r.status, ms: Date.now() - t0 }); }
    catch (e) { log("warn", "keep-alive ping failed", { error: String(e), ms: Date.now() - t0 }); }
  };
  setInterval(ping, 10 * 60_000).unref();
  log("info", "keep-alive on", { everyMinutes: 10 });
}
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { scheduler.stop(); store.db.close(); process.exit(0); });

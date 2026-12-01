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
const dbPath = process.env.PAYSWORN_DB ?? "./data/paysworn.db";
mkdirSync(dirname(dbPath), { recursive: true });
const store = new Store(dbPath);
const states = new Map<NetworkName, ReturnType<typeof loadState>>();
const state = (n: NetworkName) => { if (!states.has(n)) states.set(n, loadState(NETWORKS[n])); return states.get(n)!; };

const scheduler = new Scheduler({ store, masterKey: key, state, log, refRateKey: process.env.REFRATE_X402_KEY?.trim() as Hex | undefined });
const app = buildApi({
  store, masterKey: key, networks, state, log,
  allowedOrigins: (process.env.PAYSWORN_APP_ORIGINS ?? "http://localhost:5182,http://127.0.0.1:5182").split(",").map((s) => s.trim()),
  proofBaseUrl: process.env.PAYSWORN_PROOF_URL ?? "http://127.0.0.1:5182/proof/",
});
const port = Number(process.env.PORT ?? 5181);
serve({ fetch: app.fetch, port, hostname: process.env.HOST ?? "127.0.0.1" }, () => log("info", "paysworn agent service up", { port, networks, db: dbPath }));
scheduler.start(Number(process.env.PAYSWORN_TICK_MS ?? 5000));
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { scheduler.stop(); store.db.close(); process.exit(0); });

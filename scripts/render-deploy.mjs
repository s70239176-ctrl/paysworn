// Deploys the Paysworn agent service (testnet) to Render's free tier, from the public GitHub repo.
// Creates the web service on the first run; later runs replace its environment and redeploy.
// State lives in a hosted libSQL (Turso) database because free Render instances have no persistent disk.
//
// Needs in .env: RENDER_API_KEY, TURSO_DATABASE_URL, TURSO_AUTH_TOKEN, TESTNET_OPERATOR_PRIVATE_KEY, TEXTILE_API_KEY.
// Generates RENDER_PAYSWORN_MASTER_KEY into .env on first use (keep it: it unseals the hosted session keys).
// Never prints a secret. Run: node --env-file=.env scripts/render-deploy.mjs
import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";

const NAME = "paysworn-agent";
const REPO = "https://github.com/s70239176-ctrl/paysworn";
const SITE = "https://paysworn.vercel.app";
const API = "https://api.render.com/v1";

const need = (k) => { const v = process.env[k]?.trim(); if (!v) { console.error(`missing ${k} in .env`); process.exit(1); } return v; };
const token = need("RENDER_API_KEY");
let master = process.env.RENDER_PAYSWORN_MASTER_KEY?.trim();
if (!master) {
  master = randomBytes(32).toString("hex");
  const env = readFileSync(".env", "utf8");
  appendFileSync(".env", `${env.endsWith("\n") ? "" : "\n"}# Seals session keys on the hosted (Render) agent. Losing it orphans hosted pacts.\nRENDER_PAYSWORN_MASTER_KEY=${master}\n`);
  console.log("generated a new hosted master key → .env (RENDER_PAYSWORN_MASTER_KEY)");
}

const envVars = [
  ["NODE_VERSION", "24"],
  ["HOST", "0.0.0.0"],
  ["PAYSWORN_NETWORKS", process.env.RENDER_NETWORKS?.trim() || "testnet"], // mainnet needs no private key on the host
  ["PAYSWORN_APP_ORIGINS", SITE],
  ["PAYSWORN_PROOF_URL", `${SITE}/proof/`],
  ["PAYSWORN_DB", need("TURSO_DATABASE_URL")],
  ["PAYSWORN_DB_TOKEN", need("TURSO_AUTH_TOKEN")],
  ["PAYSWORN_MASTER_KEY", master],
  // The testnet operator key is only sent when the host serves testnet (its faucet and mock maker need it).
  ["TEXTILE_API_KEY", need("TEXTILE_API_KEY")],
  ...(process.env.RENDER_CLIENT_IP_HEADER?.trim() ? [["CLIENT_IP_HEADER", process.env.RENDER_CLIENT_IP_HEADER.trim()]] : []),
  ...(process.env.DEBUG_IP_HEADERS === "1" ? [["DEBUG_IP_HEADERS", "1"]] : []),
].filter(Boolean).map(([key, value]) => ({ key, value }));
if ((process.env.RENDER_NETWORKS?.trim() || "testnet").split(",").map((x) => x.trim()).includes("testnet")) envVars.push({ key: "TESTNET_OPERATOR_PRIVATE_KEY", value: need("TESTNET_OPERATOR_PRIVATE_KEY") });

async function call(method, path, body) {
  let r;
  for (let i = 0; ; i++) { // retry brief network failures (DNS, resets); HTTP errors are not retried
    try { r = await fetch(`${API}${path}`, { method, headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }); break; }
    catch (e) { if (i >= 4) throw e; await new Promise((res) => setTimeout(res, 3000 * (i + 1))); }
  }
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

const owners = await call("GET", "/owners?limit=20");
if (!owners?.length) throw new Error("no Render workspace found for this API key");
const ownerId = owners[0].owner.id;
console.log(`workspace: ${owners[0].owner.name}`);

const existing = (await call("GET", `/services?name=${NAME}&ownerId=${ownerId}&limit=20`)).find((x) => x.service.name === NAME)?.service;
let serviceId, deployId;
if (!existing) {
  const res = await call("POST", "/services", {
    type: "web_service", name: NAME, ownerId, repo: REPO, branch: "main", autoDeploy: "no", envVars,
    serviceDetails: {
      runtime: "node", plan: "free", region: "frankfurt", numInstances: 1, healthCheckPath: "/api/v1/health",
      envSpecificDetails: { buildCommand: "npm ci --include=dev", startCommand: "node --no-warnings --import tsx src/service/main.ts" },
    },
  });
  serviceId = res.service.id; deployId = res.deployId;
  console.log(`created ${NAME} (${serviceId}) → ${res.service.serviceDetails?.url ?? "url pending"}`);
} else {
  serviceId = existing.id;
  await call("PUT", `/services/${serviceId}/env-vars`, envVars);
  deployId = (await call("POST", `/services/${serviceId}/deploys`, { clearCache: "do_not_clear" }))?.id;
  console.log(`updated ${NAME} (${serviceId}) environment; deploy triggered`);
}

const service = await call("GET", `/services/${serviceId}`);
const url = service.serviceDetails?.url;
const terminal = new Set(["live", "build_failed", "update_failed", "canceled", "pre_deploy_failed", "deactivated"]);
let status = "";
for (let i = 0; i < 120 && deployId; i++) {
  const d = await call("GET", `/services/${serviceId}/deploys/${deployId}`);
  if (d.status !== status) { status = d.status; console.log(`deploy ${deployId}: ${status}`); }
  if (terminal.has(status)) break;
  await new Promise((r) => setTimeout(r, 10_000));
}
console.log(`service url: ${url}`);
if (status !== "live") process.exit(1);

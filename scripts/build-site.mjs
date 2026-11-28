// Builds the public site into dist/:
//   dist/index.html        payee proof page (static, reads the chain)
//   dist/app/              onboarding app (Vite)
//   dist/agent/            logo + ERC-8004 registration files
//   dist/networks.json     contract addresses per network, generated from deployments/*.json
// Also writes web/networks.json so the proof page works when served from the repo during development.
// Run: npm run build:site
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";

const read = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {});
const t = read("deployments/testnet.json"), m = read("deployments/mainnet.json");
const networks = {
  testnet: { payeeLock: t.payeeLock ?? null, fromBlock: String(t.payeeLockBlock ?? "42536645") },
  mainnet: { payeeLock: m.payeeLock ?? null, fromBlock: String(m.payeeLockBlock ?? "0") },
};
const json = JSON.stringify(networks, null, 2) + "\n";
writeFileSync("web/networks.json", json);

rmSync("dist", { recursive: true, force: true });
execSync("npx vite build app --logLevel warn", { stdio: "inherit" });
mkdirSync("dist", { recursive: true });
cpSync("web/index.html", "dist/index.html");
cpSync("agent", "dist/agent", { recursive: true });
writeFileSync("dist/networks.json", json);
console.log("site built → dist/ (proof page at /, onboarding app at /app/)", networks);

// Builds the public site into dist/ (Vite, multi-page; see site/vite.config.ts):
//   dist/index.html        landing page
//   dist/app/              onboarding app
//   dist/proof/            payee proof page (static, reads the chain; contract addresses are compiled in
//                          from deployments/{testnet,mainnet}.json, so a mainnet deploy only needs a rebuild)
//   dist/agent/            logo + ERC-8004 registration files at a stable path
// Run: npm run build:site
import { cpSync, rmSync } from "node:fs";
import { execSync } from "node:child_process";

rmSync("dist", { recursive: true, force: true });
execSync("npx vite build site --logLevel warn", { stdio: "inherit" });
cpSync("agent", "dist/agent", { recursive: true });
// The site is Celo mainnet only: publish no testnet artifacts (the testnet ERC-8004 card stays in the repo,
// where its onchain URI points).
for (const f of ["dist/registration.testnet.json", "dist/agent/registration.testnet.json"]) rmSync(f, { force: true });
console.log("site built → dist/ (landing at /, app at /app/, proof page at /proof/)");

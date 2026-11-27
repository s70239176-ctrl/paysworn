// Generates the team's test keys into .env (only if not already set) and prints ADDRESSES only.
// Private keys never go to stdout, git, or anywhere but the gitignored .env.
// Run: node scripts/gen-wallets.mjs
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const ENV = new URL("../.env", import.meta.url);
if (!existsSync(ENV)) throw new Error(".env not found — copy .env.example first");
let env = readFileSync(ENV, "utf8");

// `--testnet` generates separate keys (never reuse testnet keys on mainnet, per Celo docs).
const testnet = process.argv.includes("--testnet");
const p = testnet ? "TESTNET_" : "";
const roles = [
  [`${p}OPERATOR_PRIVATE_KEY`, `${testnet ? "[TESTNET] " : ""}Operator (plain EOA): fund this one; owns the ERC-8004 identity`],
  [`${p}ALTANA_ADMIN_PRIVATE_KEY`, `${testnet ? "[TESTNET] " : ""}Altana admin (team demo wallet): funded by the operator`],
];

for (const [name, label] of roles) {
  const existing = env.match(new RegExp(`^${name}=(0x[0-9a-fA-F]{64})\\s*$`, "m"))?.[1];
  const pk = existing ?? generatePrivateKey();
  if (!existing) {
    env = env.replace(new RegExp(`^${name}=.*$\\n?`, "m"), "");
    env = env.trimEnd() + `\n${name}=${pk}\n`;
  }
  console.log(`${label}\n  ${privateKeyToAccount(pk).address}${existing ? "  (already existed)" : "  (new)"}`);
}

writeFileSync(ENV, env);

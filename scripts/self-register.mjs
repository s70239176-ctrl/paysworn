// Registers Paysworn's agent with Self Agent ID on Celo mainnet (wallet-free mode: Self generates the agent key;
// the operator's passport proof binds it to one real, unique human). Discloses only: over 18, not on the OFAC list.
// Shows the QR / deep link, waits for the Self app scan, then writes the agent key to .env (never printed) and the
// public agentId/address to deployments/self-agent.mainnet.json.
// Run: node scripts/self-register.mjs
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { requestRegistration } from "@selfxyz/agent-sdk";

const env = readFileSync(".env", "utf8");
if (/^SELF_AGENT_PRIVATE_KEY=/m.test(env)) { console.error("SELF_AGENT_PRIVATE_KEY is already in .env; refusing to overwrite it."); process.exit(1); }

const session = await requestRegistration({ mode: "wallet-free", network: "mainnet", disclosures: { minimumAge: 18, ofac: true } });
writeFileSync("self-session.url", `${session.deepLink}\n${session.scanUrl}\n`);
console.log("agent address:", session.agentAddress);
console.log("QR code (PNG):", session.scanUrl);
console.log("deep link:", session.deepLink);
console.log("expires:", session.expiresAt);
for (const line of session.humanInstructions ?? []) console.log(" -", line);
console.log("waiting for the Self app scan…");

const res = await session.waitForCompletion({ timeoutMs: 30 * 60_000, pollIntervalMs: 5000 });
const key = await session.exportKey();
appendFileSync(".env", `\n# Self Agent ID (mainnet), agentId ${res.agentId}, agent ${res.agentAddress}\nSELF_AGENT_PRIVATE_KEY=${key}\n`);
writeFileSync("deployments/self-agent.mainnet.json", JSON.stringify({ agentId: res.agentId, agentAddress: res.agentAddress, registry: "0xaC3DF9ABf80d0F5c020C06B04Cced27763355944", chainId: 42220, disclosures: { minimumAge: 18, ofac: true }, mode: "wallet-free" }, null, 2) + "\n");
console.log(`registered: agentId ${res.agentId}, agent ${res.agentAddress}; key saved to .env, details in deployments/self-agent.mainnet.json`);
console.log(`check: https://agent-api.self.xyz/api/agent/info/42220/${res.agentId}`);

// Read-only: after "Stop payments", checks the wallet's keys onchain (Payer key gone, Converter key still there),
// finds the revoke transaction among the wallet's recent transactions, checks its attribution tag, and reads
// what the hosted agent reports for the pact. Run: npx tsx scripts/verify-revoke.ts <pactId> [wallet]
import { getKeys } from "@altananetwork/sdk";
import { createPublicClient, http } from "viem";
import { celo } from "viem/chains";
import { NETWORKS } from "../src/config.js";
import { assertTagged } from "../src/chain.js";
import { agentApi } from "../src/onboard.js";

const pactId = process.argv[2] ?? "1";
const W = (process.argv[3] ?? "0x8f4A37d585f03771f6A0538E5a33391936216a65") as `0x${string}`;
const pc = createPublicClient({ chain: celo, transport: http("https://forno.celo.org", { retryCount: 5 }) });

const { keys, keyHashes } = await getKeys(pc as never, W);
console.log(`wallet ${W} keys now: ${keyHashes.length}`);
keyHashes.forEach((h, i) => console.log(`  ${h.slice(0, 12)}… ${keys[i]!.isSuperAdmin ? "admin" : "session"} · expires ${keys[i]!.expiry ? new Date(keys[i]!.expiry * 1000).toISOString().slice(0, 16) + "Z" : "never"}`));

// Recent transactions touching the wallet (Blockscout), newest first.
const r = await fetch(`https://celo.blockscout.com/api/v2/addresses/${W}/transactions`).then((x) => x.json()).catch(() => null) as { items?: { hash: string; timestamp: string; method: string | null; to?: { hash: string } }[] } | null;
const recent = (r?.items ?? []).slice(0, 6);
console.log("recent transactions:");
for (const t of recent) {
  let tag = "";
  try { tag = JSON.stringify((await assertTagged(t.hash as `0x${string}`, NETWORKS.mainnet)).codes); } catch { tag = "no attribution tag"; }
  console.log(`  ${t.timestamp.slice(5, 16)} ${t.hash} · ${t.method ?? "?"} → ${t.to?.hash?.slice(0, 10) ?? "?"} · ${tag}`);
}

const s = await agentApi.pact("https://paysworn-agent.onrender.com", "mainnet", pactId) as Awaited<ReturnType<typeof agentApi.pact>> & { statusReason?: string };
console.log(`agent, pact #${pactId}: ${s.status}${s.statusReason ? ` (${s.statusReason})` : ""} · next check ${new Date(s.nextCheckAt * 1000).toISOString().slice(11, 16)}Z`);
for (const e of s.events.slice(0, 3)) console.log(`  [${new Date(e.t * 1000).toISOString().slice(5, 16)}] ${e.type.padEnd(9)} ${e.message.slice(0, 110)}`);

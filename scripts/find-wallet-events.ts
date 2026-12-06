// Read-only: lists the events a wallet contract emitted in the last N blocks (default 3,000), with each
// transaction's attribution tag. Finds relayed intents (sent by the relay, so they don't list the wallet as
// sender). Run: npx tsx scripts/find-wallet-events.ts [wallet] [blocks]
import { createPublicClient, http } from "viem";
import { celo } from "viem/chains";
import { NETWORKS } from "../src/config.js";
import { assertTagged } from "../src/chain.js";

const W = (process.argv[2] ?? "0x8f4A37d585f03771f6A0538E5a33391936216a65") as `0x${string}`;
const span = BigInt(process.argv[3] ?? "3000");
const pc = createPublicClient({ chain: celo, transport: http("https://forno.celo.org", { retryCount: 5 }) });
const latest = await pc.getBlockNumber();
const logs = await pc.getLogs({ address: W, fromBlock: latest - span, toBlock: latest });
const byTx = new Map<string, { block: bigint; topics: string[] }>();
for (const l of logs) { const e = byTx.get(l.transactionHash) ?? { block: l.blockNumber, topics: [] }; e.topics.push(l.topics[0]!.slice(0, 10)); byTx.set(l.transactionHash, e); }
console.log(`${W}: ${logs.length} event(s) in the last ${span} blocks`);
for (const [hash, e] of byTx) {
  const b = await pc.getBlock({ blockNumber: e.block });
  let tag = ""; try { tag = JSON.stringify((await assertTagged(hash as `0x${string}`, NETWORKS.mainnet)).codes); } catch { tag = "no attribution tag"; }
  console.log(`  ${new Date(Number(b.timestamp) * 1000).toISOString().slice(11, 19)}Z ${hash} · events ${e.topics.join(",")} · ${tag}`);
}

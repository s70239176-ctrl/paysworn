// Read-only: checks the ERC-8021 attribution tag on mainnet transactions, plus the PayeeLock event behind each
// pact (who created it, in which tx). Run: npx tsx scripts/verify-tags.ts <txHash>...
import { createPublicClient, http, parseAbiItem } from "viem";
import { celo } from "viem/chains";
import { NETWORKS } from "../src/config.js";
import { assertTagged } from "../src/chain.js";

const net = NETWORKS.mainnet;
const pc = createPublicClient({ chain: celo, transport: http("https://forno.celo.org", { retryCount: 5 }) });
const LOCK = "0x67cfb876be035437816a01e1522d6813d7237ba3";
const created = parseAbiItem("event PactCreated(uint256 indexed pactId,address indexed payer,address indexed payee,address token,uint256 amountPerPayment,uint256 minInterval,uint256 expiry)");
const fromBlock = BigInt((await import("../deployments/mainnet.json", { with: { type: "json" } })).default.payeeLockBlock);
const latest = await pc.getBlockNumber();
const logs = [];
for (let b = fromBlock; b <= latest; b += 5_000n) logs.push(...await pc.getLogs({ address: LOCK, event: created, fromBlock: b, toBlock: b + 4_999n > latest ? latest : b + 4_999n }));
const setupTxs = logs.map((l) => ({ label: `pact #${l.args.pactId} created`, hash: l.transactionHash }));
const given = process.argv.slice(2).map((h, i) => ({ label: `tx ${i + 1}`, hash: h as `0x${string}` }));
for (const { label, hash } of [...setupTxs, ...given]) {
  try {
    const t = await assertTagged(hash, net);
    console.log(`${label.padEnd(18)} ${hash} → tagged ${JSON.stringify(t.codes)}`);
  } catch (e) { console.log(`${label.padEnd(18)} ${hash} → NOT VERIFIED: ${(e as Error).message.split("\n")[0]}`); }
}

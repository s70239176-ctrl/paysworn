// Read-only: every mainnet PayeeLock pact, what the hosted agent says about each (events, receipts), and the
// payer wallet's balances. Run: npx tsx scripts/verify-mainnet-pacts.ts [payerWallet]
import { createPublicClient, formatEther, formatUnits, http, parseAbi } from "viem";
import { celo } from "viem/chains";
import { agentApi } from "../src/onboard.js";

const pc = createPublicClient({ chain: celo, transport: http("https://forno.celo.org", { retryCount: 5 }) });
const LOCK = "0x67cfb876be035437816a01e1522d6813d7237ba3";
const AGENT = "https://paysworn-agent.onrender.com";
const W = (process.argv[2] ?? "0x8f4A37d585f03771f6A0538E5a33391936216a65") as `0x${string}`;
const abi = parseAbi([
  "struct Pact { address payer; address payee; address token; uint128 amountPerPayment; uint32 minInterval; uint64 expiry; uint64 lastPaidAt; uint32 paymentsMade; bool cancelled; }",
  "function pact(uint256) view returns (Pact)", "function pactCount() view returns (uint256)",
]);
const erc = parseAbi(["function balanceOf(address) view returns (uint256)"]);

const n = await pc.readContract({ address: LOCK, abi, functionName: "pactCount" });
console.log(`PayeeLock mainnet: ${n} pact(s)`);
for (let id = 0n; id < n; id++) {
  const p = await pc.readContract({ address: LOCK, abi, functionName: "pact", args: [id] });
  const bal = await pc.readContract({ address: p.token, abi: erc, functionName: "balanceOf", args: [p.payee] });
  console.log(`  #${id}: ${p.cancelled ? "CANCELLED" : "active"} · payer ${p.payer.slice(0, 8)}… → payee ${p.payee} · ₦${formatUnits(p.amountPerPayment, 6)} · payments made ${p.paymentsMade} · ends ${new Date(Number(p.expiry) * 1000).toISOString().slice(0, 10)} · payee holds ₦${formatUnits(bal, 6)}`);
}
for (let id = 0n; id < n; id++) {
  const s = await agentApi.pact(AGENT, "mainnet", id.toString()).catch((e) => ({ error: (e as Error).message }) as const);
  if ("error" in s) { console.log(`agent pact #${id}: ${s.error}`); continue; }
  const st = s as typeof s & { statusReason?: string };
  console.log(`agent pact #${id}: ${st.status}${st.statusReason ? ` (${st.statusReason})` : ""}`);
  for (const e of s.events.slice(0, 6)) console.log(`   [${new Date(e.t * 1000).toISOString().slice(5, 16)}] ${e.type.padEnd(10)} ${e.message.slice(0, 120)}${e.tx ? ` · ${e.tx}` : ""}`);
  for (const r of s.receipts as { localDelivered: number; dollarsSpent: number; vsReferencePct?: number; convertTx: string; payTx: string }[])
    console.log(`   RECEIPT: ₦${r.localDelivered} for $${r.dollarsSpent} · ${r.vsReferencePct !== undefined ? `${r.vsReferencePct >= 0 ? "+" : ""}${r.vsReferencePct.toFixed(2)}%` : "?"} vs official · convert ${r.convertTx} · pay ${r.payTx}`);
}
const [c, u] = await Promise.all([pc.getBalance({ address: W }), pc.readContract({ address: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e", abi: erc, functionName: "balanceOf", args: [W] })]);
console.log(`wallet ${W}: ${formatEther(c)} CELO · ${formatUnits(u, 6)} USD₮`);

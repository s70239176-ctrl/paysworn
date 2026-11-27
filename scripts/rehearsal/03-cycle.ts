// Rehearsal step 3 (testnet): one full Paysworn pay cycle, driven only by the two session keys.
//   1. Converter session: exact-output quote "deliver ₦5,000 to the payer wallet" → reactor fill
//   2. Payer session:     PayeeLock.pay(pactId) → ₦5,000 lands at the fixed payee
// Both run as relayed intents from the payer's own wallet; each tx is checked for our attribution tag.
// Run: PAYSWORN_NETWORK=testnet npx tsx --env-file=.env scripts/rehearsal/03-cycle.ts
import { encodeFunctionData, parseAbi, type Hex } from "viem";
import { activeNetwork } from "../../src/config.js";
import { assertTagged, publicClient, readKey, txUrl } from "../../src/chain.js";
import { altanaClient, loadSession, payerWallet } from "../../src/altana.js";
import { mockVenue } from "../../src/fx.js";
import { loadState } from "../../src/state.js";

const net = activeNetwork();
const st = loadState(net);
const d = st.deployments;
if (!st.sessions?.converter || !st.sessions.payer || st.pactId === undefined) throw new Error("run steps 01 and 02 first");
const pc = publicClient(net);
const client = altanaClient(net);
const { wallet } = await payerWallet(net);
const converter = loadSession(st.sessions.converter, readKey("TESTNET_CONVERTER_SESSION_KEY"));
const payer = loadSession(st.sessions.payer, readKey("TESTNET_PAYER_SESSION_KEY"));
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const lock = parseAbi(["function pay(uint256)", "function isPayableNow(uint256) view returns (bool)"]);
const bal = (token: Hex, who: Hex) => pc.readContract({ address: token, abi: erc20, functionName: "balanceOf", args: [who] });
const fmt = (x: bigint) => (Number(x) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 6 });
const pactId = BigInt(st.pactId);

async function show(label: string) {
  const [u, n, p] = await Promise.all([bal(d.tUSD!, wallet.address), bal(d.tNGN!, wallet.address), bal(d.tNGN!, st.payee!)]);
  console.log(`${label.padEnd(16)} wallet ${fmt(u)} tUSD, ₦${fmt(n)} | payee ₦${fmt(p)}`);
}

await show("before");

// 1. Convert exactly what the next payment needs (agent decision: only convert the shortfall).
const owed = 5_000n * 10n ** 6n;
const have = await bal(d.tNGN!, wallet.address);
if (have < owed) {
  const venue = mockVenue({ reactor: d.mockReactor!, makerKey: readKey(net.keyEnv.operator), chainId: net.chain.id, ratePerDollarE6: 1_438_568_799n });
  const q = await venue.quoteExactOut({ taker: wallet.address, sellToken: d.tUSD!, buyToken: d.tNGN!, amountOut: owed - have });
  if (q.deadline - Date.now() / 1000 < 20) throw new Error("quote too close to expiry; refusing to send");
  const r = await client.execute({ session: converter, calls: [q.call] });
  console.log(`convert          ${fmt(q.amountIn)} tUSD → ₦${fmt(q.amountOut)}  status=${r.status} ${r.transactionHash ? txUrl(r.transactionHash, net) : ""}`);
  if (r.status !== "CONFIRMED" || !r.transactionHash) throw new Error(`conversion failed: ${JSON.stringify(r)}`);
  console.log(`                 tag ${JSON.stringify((await assertTagged(r.transactionHash, net)).codes)}`);
  await show("after convert");
}

// 2. Pay the pact.
if (!(await pc.readContract({ address: d.payeeLock!, abi: lock, functionName: "isPayableNow", args: [pactId] }))) {
  console.log("pact not payable yet (interval) — skipping pay");
} else {
  const r = await client.execute({ session: payer, calls: [{ to: d.payeeLock!, data: encodeFunctionData({ abi: lock, functionName: "pay", args: [pactId] }) }] });
  console.log(`pay pact #${pactId}      status=${r.status} ${r.transactionHash ? txUrl(r.transactionHash, net) : ""}`);
  if (r.status !== "CONFIRMED" || !r.transactionHash) throw new Error(`payment failed: ${JSON.stringify(r)}`);
  console.log(`                 tag ${JSON.stringify((await assertTagged(r.transactionHash, net)).codes)}`);
  await new Promise((res) => setTimeout(res, 3000));
  await show("after pay");
}

// Rehearsal step 4 (testnet): red-team the session keys. Each attack must be stopped — by the Altana
// account (permissions/caps), by PayeeLock, or by the reactor. Records each outcome as a finding.
// Run: PAYSWORN_NETWORK=testnet npx tsx --env-file=.env scripts/rehearsal/04-redteam.ts
import { encodeFunctionData, parseAbi, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { isAltanaError } from "@altananetwork/sdk";
import { activeNetwork } from "../../src/config.js";
import { publicClient, readKey, txUrl } from "../../src/chain.js";
import { altanaClient, loadSession, payerWallet } from "../../src/altana.js";
import { mockVenue } from "../../src/fx.js";
import { loadState, saveState } from "../../src/state.js";

const net = activeNetwork();
const st = loadState(net);
const d = st.deployments;
const pc = publicClient(net);
const client = altanaClient(net);
const { wallet } = await payerWallet(net);
const converter = loadSession(st.sessions!.converter!, readKey("TESTNET_CONVERTER_SESSION_KEY"));
const payer = loadSession(st.sessions!.payer!, readKey("TESTNET_PAYER_SESSION_KEY"));
const attacker = privateKeyToAccount(generatePrivateKey()).address;
const erc20 = parseAbi(["function transfer(address,uint256) returns (bool)", "function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"]);
const lock = parseAbi(["function pay(uint256)"]);
const venue = mockVenue({ reactor: d.mockReactor!, makerKey: readKey(net.keyEnv.operator), chainId: net.chain.id, ratePerDollarE6: 1_438_568_799n });
st.findings ??= {};

async function attempt(name: string, session: typeof payer, call: { to: Hex; data: Hex }) {
  try {
    const r = await client.execute({ session, calls: [call] });
    const stopped = r.status !== "CONFIRMED";
    const out = `${stopped ? "STOPPED" : "NOT STOPPED"} onchain: status=${r.status} code=${r.statusCode ?? ""} ${r.transactionHash ? txUrl(r.transactionHash, net) : ""}`;
    console.log(`${name}\n  → ${out}`);
    st.findings![name] = out;
    return !stopped;
  } catch (e) {
    const code = isAltanaError(e) ? (e as { code?: string }).code : "";
    const out = `STOPPED before submission: ${code || ""} ${(e as Error).message.split("\n")[0]!.slice(0, 160)}`;
    console.log(`${name}\n  → ${out}`);
    st.findings![name] = out;
    return false;
  }
}

const before = await pc.readContract({ address: d.tNGN!, abi: erc20, functionName: "balanceOf", args: [attacker] });

await attempt("A1 leaked Payer key → tNGN.transfer(attacker)", payer,
  { to: d.tNGN!, data: encodeFunctionData({ abi: erc20, functionName: "transfer", args: [attacker, 1n] }) });
await attempt("A2 leaked Payer key → tUSD.approve(attacker, max)", payer,
  { to: d.tUSD!, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [attacker, 2n ** 255n] }) });
await attempt("A3 leaked Converter key → PayeeLock.pay (wrong role)", converter,
  { to: d.payeeLock!, data: encodeFunctionData({ abi: lock, functionName: "pay", args: [BigInt(st.pactId!)] }) });
await attempt("A4 Payer key → pay again inside the interval", payer,
  { to: d.payeeLock!, data: encodeFunctionData({ abi: lock, functionName: "pay", args: [BigInt(st.pactId!)] }) });

// G1 probe: does the Converter's onchain spend cap (5 tUSD/day) count the reactor's transferFrom pull?
// 3.48 tUSD was already converted today, so a 2-tUSD conversion would exceed the cap IF pulls count.
const q = await venue.quoteExactOut({ taker: wallet.address, sellToken: d.tUSD!, buyToken: d.tNGN!, amountOut: 2_877_000_000n });
const probeOk = await attempt(`G1 Converter cap probe: 2nd conversion today (${Number(q.amountIn) / 1e6} tUSD; cap 5/day, 3.48 used)`, converter, q.call);
st.findings["G1 verdict"] = probeOk
  ? "Altana's session spend cap does NOT count tokens pulled by an allowlisted contract (reactor transferFrom). The owner-set bounded allowance is the binding conversion cap."
  : "Altana's session spend cap DOES count tokens pulled via an allowlisted contract — the cap binds on conversions.";
console.log(`G1 verdict: ${st.findings["G1 verdict"]}`);

const after = await pc.readContract({ address: d.tNGN!, abi: erc20, functionName: "balanceOf", args: [attacker] });
console.log(`attacker received: ${after - before} (must be 0)`);
saveState(net, st);

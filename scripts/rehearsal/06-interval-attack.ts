// Red-team A4, isolated: right after a real payment, the Payer key tries to pay the same pact AGAIN.
// PayeeLock must refuse with TooSoon — before any token moves, so the spend cap never even matters.
// Needs the Payer key's cap to have room for one payment (it resets on the UTC period boundary).
// Run: PAYSWORN_NETWORK=testnet npx tsx --env-file=.env scripts/rehearsal/06-interval-attack.ts
import { encodeFunctionData, parseAbi } from "viem";
import { isAltanaError, keyHashForSessionOrKey } from "@altananetwork/sdk";
import { activeNetwork } from "../../src/config.js";
import { readKey, txUrl } from "../../src/chain.js";
import { altanaClient, loadSession, payerWallet } from "../../src/altana.js";
import { resources } from "../../src/resources.js";
import { runCycle } from "../../src/cycle.js";
import { loadState, saveState } from "../../src/state.js";

const net = activeNetwork();
const st = loadState(net);
const res = resources(net, st);
const prefix = net.name === "testnet" ? "TESTNET_" : "";
const converter = loadSession(st.sessions!.converter!, readKey(`${prefix}CONVERTER_SESSION_KEY`));
const payer = loadSession(st.sessions!.payer!, readKey(`${prefix}PAYER_SESSION_KEY`));
const { wallet } = await payerWallet(net);
const pactId = BigInt(st.pactId!);

const first = await runCycle({
  net, res, wallet: wallet.address, pactId, converter, payer,
  converterKeyHash: keyHashForSessionOrKey(converter), payerKeyHash: keyHashForSessionOrKey(payer),
});
if (first.status !== "paid") {
  const nextUtc = new Date(Math.ceil(Date.now() / 86_400_000) * 86_400_000).toISOString();
  console.log(`cannot run A4 yet: ${first.reason}\nre-run after the cap resets (${nextUtc})`);
  process.exit(2);
}
console.log(`legit payment ${txUrl(first.paidTx, net)} — now the Payer key immediately tries again…`);

const lock = parseAbi(["function pay(uint256)", "error TooSoon(uint256 nextPayableAt)"]);
let outcome: string;
try {
  const r = await altanaClient(net).execute({ session: payer, calls: [{ to: res.payeeLock, data: encodeFunctionData({ abi: lock, functionName: "pay", args: [pactId] }) }] });
  outcome = r.status === "CONFIRMED" ? `NOT STOPPED?! ${r.transactionHash}` : `STOPPED onchain: ${r.status} ${r.statusCode ?? ""}`;
} catch (e) {
  const msg = (e as Error).message;
  outcome = `STOPPED before submission: ${isAltanaError(e) ? (e as { code?: string }).code : ""} ${msg.split("\n")[0]!.slice(0, 160)}`;
}
const tooSoon = /TooSoon|0x[0-9a-f]{8}/i.test(outcome);
console.log(`A4 → ${outcome}${tooSoon ? "" : "  (check: expected TooSoon)"}`);
st.findings ??= {};
st.findings["A4 Payer key → pay again right after a payment"] = outcome;
saveState(net, st);

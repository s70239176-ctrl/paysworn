// Step 3: run ONE Paysworn pay cycle with the agent's decision logic (src/cycle.ts), on the active network.
// Run: PAYSWORN_NETWORK=testnet npx tsx --env-file=.env scripts/rehearsal/03-cycle.ts
import { keyHashForSessionOrKey } from "@altananetwork/sdk";
import { activeNetwork } from "../../src/config.js";
import { readKey } from "../../src/chain.js";
import { loadSession, payerWallet } from "../../src/altana.js";
import { resources } from "../../src/resources.js";
import { runCycle } from "../../src/cycle.js";
import { loadState } from "../../src/state.js";

const net = activeNetwork();
const st = loadState(net);
if (!st.sessions?.converter || !st.sessions.payer || st.pactId === undefined) throw new Error("run steps 01 and 02 first");
const prefix = net.name === "testnet" ? "TESTNET_" : "";
const converter = loadSession(st.sessions.converter, readKey(`${prefix}CONVERTER_SESSION_KEY`));
const payer = loadSession(st.sessions.payer, readKey(`${prefix}PAYER_SESSION_KEY`));
const { wallet } = await payerWallet(net);

console.log(`[${net.name}] cycle for pact #${st.pactId} from ${wallet.address}`);
const out = await runCycle({
  net, res: resources(net, st), wallet: wallet.address, pactId: BigInt(st.pactId),
  converter, payer, converterKeyHash: keyHashForSessionOrKey(converter), payerKeyHash: keyHashForSessionOrKey(payer),
});
console.log(out.status === "paid" ? "RESULT: paid" : `RESULT: skipped — ${out.reason}`);

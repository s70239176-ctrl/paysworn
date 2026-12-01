// Rehearsal step 5 (testnet): the owner revokes ONLY the Payer session in one transaction, then:
//   - the Payer key is refused (agent stopped);
//   - the Converter key keeps working (split duties: revoking one role doesn't stop the other);
//   - the Keystore shows the payer key as no longer valid (what the payee proof page reads).
// The revoked key is retired in .env; re-run 02 to grant a fresh Payer session.
// Run: PAYSWORN_NETWORK=testnet npx tsx --env-file=.env scripts/rehearsal/05-revoke.ts
import { encodeFunctionData, parseAbi } from "viem";
import { accountHasKey, isAltanaError, keyHashForSessionOrKey, NATIVE_TOKEN } from "@altananetwork/sdk";
import { activeNetwork } from "../../src/config.js";
import { publicClient, readKey, txUrl, assertTagged } from "../../src/chain.js";
import { altanaClient, loadSession, payerWallet } from "../../src/altana.js";
import { mockVenue } from "../../src/fx.js";
import { loadState, retireSecret, saveState } from "../../src/state.js";

const net = activeNetwork();
const st = loadState(net);
const d = st.deployments;
const pc = publicClient(net);
const { client, signer, wallet } = await payerWallet(net);
const payer = loadSession(st.sessions!.payer!, readKey("TESTNET_PAYER_SESSION_KEY"));
const converter = loadSession(st.sessions!.converter!, readKey("TESTNET_CONVERTER_SESSION_KEY"));
const lock = parseAbi(["function pay(uint256)"]);
st.findings ??= {};

const keyState = async (label: string) => {
  const [p, c] = await Promise.all([
    accountHasKey(pc as never, wallet.address, keyHashForSessionOrKey(payer)),
    accountHasKey(pc as never, wallet.address, keyHashForSessionOrKey(converter)),
  ]);
  console.log(`${label}: account holds payer key=${p}, converter key=${c}`);
};
await keyState("before revoke");

// 1. Owner revokes the Payer session — one transaction.
const rev = await client.revokeSession({ wallet, signer, session: payer, feeToken: NATIVE_TOKEN }); // name the fee token: see quoteRevokeCost in src/onboard.ts
console.log(`revoke payer: status=${rev.status} ${rev.transactionHash ? txUrl(rev.transactionHash, net) : ""}`);
if (rev.transactionHash) console.log(`  tag ${JSON.stringify(await assertTagged(rev.transactionHash, net).then((t) => t.codes).catch(() => "not tagged"))}`);
st.findings["revoke tx"] = `${rev.status} ${rev.transactionHash ?? ""}`;

// 2. The revoked Payer key is stopped.
try {
  const r = await client.execute({ session: payer, calls: [{ to: d.payeeLock!, data: encodeFunctionData({ abi: lock, functionName: "pay", args: [BigInt(st.pactId!)] }) }] });
  st.findings["after revoke: payer key"] = `NOT STOPPED?! status=${r.status}`;
} catch (e) {
  st.findings["after revoke: payer key"] = `STOPPED: ${isAltanaError(e) ? (e as { code?: string }).code : ""} ${(e as Error).message.split("\n")[0]!.slice(0, 140)}`;
}
console.log(`payer key after revoke → ${st.findings["after revoke: payer key"]}`);

// 3. The Converter key still works (small conversion inside today's remaining cap).
const venue = mockVenue({ reactor: d.mockReactor!, makerKey: readKey(net.keyEnv.operator), chainId: net.chain.id, ratePerDollarE6: 1_438_568_799n });
const q = await venue.quoteExactOut({ taker: wallet.address, sellToken: d.tUSD!, buyToken: d.tNGN!, amountOut: 1_000n * 10n ** 6n });
const r = await client.execute({ session: converter, calls: [q.call] });
st.findings["after revoke: converter key"] = `status=${r.status} ${r.transactionHash ?? ""}`;
console.log(`converter key after payer revoke → ${r.status} (${Number(q.amountIn) / 1e6} tUSD → ₦1,000) ${r.transactionHash ? txUrl(r.transactionHash, net) : ""}`);

await keyState("after revoke");

// Retire the revoked key so 02 can grant a fresh Payer session.
retireSecret("TESTNET_PAYER_SESSION_KEY");
delete st.sessions!.payer;
saveState(net, st);

// Rehearsal step 2 (testnet): grant Paysworn's two split session keys on the payer's wallet.
//   converter: may call ONLY reactor.fill(...)         cap: 5 tUSD / day   expires in 7 days
//   payer:     may call ONLY PayeeLock.pay(uint256)    cap: ₦5,000 / day   expires in 7 days
// Each session also gets a small daily CELO cap to pay its own relay fees.
// Keys are generated here, stored ONLY in .env; the serialized (key-free) sessions go to the state file.
// Idempotent. Run: PAYSWORN_NETWORK=testnet npx tsx --env-file=.env scripts/rehearsal/02-grant-sessions.ts
import { NATIVE_TOKEN, signerFromPrivateKey } from "@altananetwork/sdk";
import { parseEther, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { activeNetwork } from "../../src/config.js";
import { assertTagged, txUrl } from "../../src/chain.js";
import { payerWallet, saveSession, sessionPermissions, type SessionPolicy } from "../../src/altana.js";
import { loadState, saveState, storeSecret } from "../../src/state.js";

const net = activeNetwork();
if (net.name !== "testnet") throw new Error("rehearsal runs on testnet");
const st = loadState(net);
const d = st.deployments;
const { client, signer, wallet } = await payerWallet(net);
const expiry = Math.floor(Date.now() / 1000) + 7 * 86400;

const policies: Record<"converter" | "payer", SessionPolicy> = {
  converter: {
    call: { to: d.mockReactor!, signature: "fill((address,address,address,uint256,uint256,uint256,uint256),bytes)" },
    spend: { token: d.tUSD!, limit: 5n * 10n ** 6n, period: "day" },
    expiry,
  },
  payer: {
    call: { to: d.payeeLock!, signature: "pay(uint256)" },
    spend: { token: d.tNGN!, limit: 5_000n * 10n ** 6n, period: "day" },
    expiry,
  },
};

st.sessions ??= {};
for (const role of ["converter", "payer"] as const) {
  if (st.sessions[role]) { console.log(`${role}: already granted`); continue; }
  const envName = `TESTNET_${role.toUpperCase()}_SESSION_KEY`;
  storeSecret(envName, generatePrivateKey());
  const sessionSigner = signerFromPrivateKey(process.env[envName] as Hex);
  const res = await client.grantSession({
    wallet,
    signer,
    permissions: sessionPermissions(policies[role]),
    expiry,
    sessionSigner,
    feeToken: NATIVE_TOKEN, // the session pays its own relay fees in CELO…
    feeSpendLimit: parseEther("0.5"), // …capped at 0.5 CELO/day
  });
  console.log(`${role}: status=${res.status} keyId=${res.keyId.slice(0, 18)}… ${res.transactionHash ? txUrl(res.transactionHash, net) : ""}`);
  if (res.status !== "granted") throw new Error(`${role} grant failed: ${JSON.stringify(res.legs)}`);
  if (res.transactionHash) {
    const tag = await assertTagged(res.transactionHash, net).then((t) => t.codes).catch(() => "not tagged");
    console.log(`  grant tx tag: ${JSON.stringify(tag)}`);
  }
  st.sessions[role] = saveSession(res);
  saveState(net, st);
}
console.log("sessions saved (key-free) to deployments/testnet-state.json; keys only in .env");

// Rehearsal step 2 (testnet): grant Paysworn's two split session keys on the payer's wallet.
//   converter: may call ONLY reactor.fill(...)         cap: 5 tUSD / day   expires in 7 days
//   payer:     may call ONLY PayeeLock.pay(uint256)    cap: ₦5,000 / day   expires in 7 days
// Each session also gets a small daily CELO cap to pay its own relay fees.
// Keys are generated here, stored ONLY in .env; the serialized (key-free) sessions go to the state file.
// Idempotent. Run: PAYSWORN_NETWORK=testnet npx tsx --env-file=.env scripts/rehearsal/02-grant-sessions.ts
import { NATIVE_TOKEN, signerFromPrivateKey } from "@altananetwork/sdk";
import { parseEther, parseUnits, type Hex } from "viem";
import { resources } from "../../src/resources.js";
import { generatePrivateKey } from "viem/accounts";
import { activeNetwork } from "../../src/config.js";
import { assertTagged, txUrl } from "../../src/chain.js";
import { payerWallet, saveSession, sessionPermissions, type SessionPolicy } from "../../src/altana.js";
import { loadState, saveState, storeSecret } from "../../src/state.js";

const net = activeNetwork();
const st = loadState(net);
const res = resources(net, st);
const { client, signer, wallet } = await payerWallet(net);
const env = (k: string, d: string) => process.env[k]?.trim() || d;
const expiry = Math.floor(Date.now() / 1000) + Number(env("PAYSWORN_DAYS", "7")) * 86400;
const period = env("PAYSWORN_CAP_PERIOD", "day") as "day" | "week" | "month";

const policies: Record<"converter" | "payer", SessionPolicy> = {
  converter: {
    call: { to: res.reactor, signature: res.swapSignature },
    spend: { token: res.dollar.address, limit: parseUnits(env("PAYSWORN_CONVERT_CAP", "5"), res.dollar.decimals), period },
    expiry,
  },
  payer: {
    call: { to: res.payeeLock, signature: "pay(uint256)" },
    spend: { token: res.local.address, limit: parseUnits(env("PAYSWORN_PAY_CAP", env("PAYSWORN_AMOUNT", "5000")), res.local.decimals), period },
    expiry,
  },
};

st.sessions ??= {};
for (const role of ["converter", "payer"] as const) {
  if (st.sessions[role]) { console.log(`${role}: already granted`); continue; }
  const envName = `${net.name === "testnet" ? "TESTNET_" : ""}${role.toUpperCase()}_SESSION_KEY`;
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

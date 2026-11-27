// Shows the payer wallet's address and what granting Paysworn's two sessions will cost (relay quote).
// Nothing is signed or sent. Run: PAYSWORN_NETWORK=testnet npx tsx --env-file=.env scripts/altana-quote.ts
import { readFileSync } from "node:fs";
import { createPrivateKeySigner } from "@altananetwork/sdk";
import { formatEther, type Address } from "viem";
import { activeNetwork } from "../src/config.js";
import { publicClient } from "../src/chain.js";
import { payerWallet, sessionPermissions } from "../src/altana.js";

const net = activeNetwork();
const dep = JSON.parse(readFileSync(new URL(`../deployments/${net.name}.json`, import.meta.url), "utf8")) as Record<string, Address>;
const { client, signer, wallet } = await payerWallet(net);
console.log(`payer wallet ${wallet.address} (admin ${signer.address})`);
console.log(`balance ${formatEther(await publicClient(net).getBalance({ address: wallet.address }))} CELO`);

const expiry = Math.floor(Date.now() / 1000) + 30 * 86400;
const converter = sessionPermissions({
  call: { to: dep.mockReactor!, signature: "fill((address,address,address,uint256,uint256,uint256,uint256),bytes)" },
  spend: { token: dep.tUSD!, limit: 50n * 10n ** 6n, period: "week" },
  expiry,
});
const q = await client.quoteGrantSession({ wallet, signer, permissions: converter, expiry, sessionSigner: createPrivateKeySigner() });
for (const l of q.lines) console.log(" ", JSON.stringify(l, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
console.log("balances", JSON.stringify(q.balances, (_, v) => (typeof v === "bigint" ? v.toString() : v)), "complete", q.complete);

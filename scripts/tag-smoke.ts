// Proves end-to-end tagging: send a 0-value tx through the tagged client, then decode the
// tag back from the mined transaction with the official verifier.
// Run: PAYSWORN_NETWORK=testnet npx tsx --env-file=.env scripts/tag-smoke.ts
import { activeNetwork } from "../src/config.js";
import { assertTagged, publicClient, taggedWalletClient, txUrl } from "../src/chain.js";

const net = activeNetwork();
const wallet = taggedWalletClient(net.keyEnv.operator, net);
console.log(`network=${net.name} sender=${wallet.account.address}`);

const hash = await wallet.sendTransaction({ to: wallet.account.address, value: 0n });
const receipt = await publicClient(net).waitForTransactionReceipt({ hash });
console.log(`mined status=${receipt.status} ${txUrl(hash, net)}`);

const tag = await assertTagged(hash, net);
console.log(`PASS: onchain codes=${JSON.stringify(tag.codes)} schema=${tag.schemaId}`);

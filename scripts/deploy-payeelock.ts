// Deploys PayeeLock on the active network from the operator wallet, as a TAGGED creation tx
// (sendTransaction, not deployContract — see REHEARSAL.md #5). Records it in deployments/<net>.json.
// Idempotent. Run: cd contracts && forge build && cd .. &&
//   PAYSWORN_NETWORK=mainnet npx tsx --env-file=.env scripts/deploy-payeelock.ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { encodeDeployData, formatEther } from "viem";
import { activeNetwork } from "../src/config.js";
import { assertTagged, publicClient, taggedWalletClient, txUrl } from "../src/chain.js";

const net = activeNetwork();
const pc = publicClient(net);
const wallet = taggedWalletClient(net.keyEnv.operator, net);
mkdirSync(new URL("../deployments/", import.meta.url), { recursive: true });
const file = new URL(`../deployments/${net.name}.json`, import.meta.url);
const dep = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};

if (dep.payeeLock && (await pc.getCode({ address: dep.payeeLock }))) {
  console.log(`[${net.name}] PayeeLock already at ${dep.payeeLock}`);
  process.exit(0);
}
const j = JSON.parse(readFileSync(new URL("../contracts/out/PayeeLock.sol/PayeeLock.json", import.meta.url), "utf8"));
console.log(`[${net.name}] deployer ${wallet.account.address}, balance ${formatEther(await pc.getBalance({ address: wallet.account.address }))} CELO`);
const hash = await wallet.sendTransaction({ data: encodeDeployData({ abi: j.abi, bytecode: j.bytecode.object, args: [] }) });
const r = await pc.waitForTransactionReceipt({ hash });
if (r.status !== "success" || !r.contractAddress) throw new Error(`deploy failed ${txUrl(hash, net)}`);
dep.payeeLock = r.contractAddress;
dep.payeeLockBlock = r.blockNumber.toString();
writeFileSync(file, JSON.stringify(dep, null, 2) + "\n");
console.log(`PayeeLock ${r.contractAddress} ${txUrl(hash, net)} tag ${JSON.stringify((await assertTagged(hash, net)).codes)}`);

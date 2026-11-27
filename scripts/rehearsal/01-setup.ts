// Rehearsal step 1 (testnet): fund the payer's Altana wallet and run the OWNER's one-time setup.
//   - operator sends gas CELO + test dollars (tUSD) to the payer wallet   [tagged EOA txs]
//   - owner (admin key) executes ONE batched intent through the Altana relay:
//       tUSD.approve(reactor, 10)            bounded allowance = lifetime conversion cap
//       tNGN.approve(PayeeLock, 3 × ₦5,000)  bounded allowance = lifetime payout cap
//       PayeeLock.createPact(payee, tNGN, ₦5,000, every 2 min, 7 days)
// Idempotent. Run: PAYSWORN_NETWORK=testnet npx tsx --env-file=.env scripts/rehearsal/01-setup.ts
import { encodeFunctionData, formatEther, parseAbi, parseEther, parseEventLogs, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { activeNetwork } from "../../src/config.js";
import { assertTagged, publicClient, taggedWalletClient, txUrl } from "../../src/chain.js";
import { payerWallet } from "../../src/altana.js";
import { loadState, saveState } from "../../src/state.js";

const net = activeNetwork();
if (net.name !== "testnet") throw new Error("rehearsal runs on testnet");
const st = loadState(net);
const d = st.deployments;
const pc = publicClient(net);
const operator = taggedWalletClient(net.keyEnv.operator, net);
const { client, signer, wallet } = await payerWallet(net);
const erc20 = parseAbi([
  "function mint(address,uint256)",
  "function approve(address,uint256) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
]);
const lockAbi = parseAbi([
  "function createPact(address payee,address token,uint128 amountPerPayment,uint32 minInterval,uint64 expiry) returns (uint256)",
  "event PactCreated(uint256 indexed pactId,address indexed payer,address indexed payee,address token,uint256 amountPerPayment,uint256 minInterval,uint256 expiry)",
]);
const NGN = (n: number) => BigInt(n) * 10n ** 6n;
const USD = NGN;
console.log(`payer wallet ${wallet.address}`);

// 1. Gas for the wallet's own relay fees and Keystore registrations.
const bal = await pc.getBalance({ address: wallet.address });
if (bal < parseEther("1")) {
  const hash = await operator.sendTransaction({ to: wallet.address, value: parseEther("2") });
  await pc.waitForTransactionReceipt({ hash });
  await assertTagged(hash, net);
  console.log(`sent 2 CELO to payer wallet (tagged)  ${txUrl(hash, net)}`);
} else console.log(`payer wallet has ${formatEther(bal)} CELO`);

// 2. Test dollars (stand-in for the payer's own USD₮).
const usd = await pc.readContract({ address: d.tUSD!, abi: erc20, functionName: "balanceOf", args: [wallet.address] });
if (usd < USD(10)) {
  const hash = await operator.writeContract({ address: d.tUSD!, abi: erc20, functionName: "mint", args: [wallet.address, USD(20)] });
  await pc.waitForTransactionReceipt({ hash });
  console.log(`minted 20 tUSD to payer wallet  ${txUrl(hash, net)}`);
}

// 3. Owner setup in ONE relayed intent, signed by the admin key.
if (st.pactId === undefined) {
  st.payee ??= privateKeyToAccount(generatePrivateKey()).address as Address; // stand-in payee for the rehearsal
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 7 * 86400);
  const res = await client.execute({
    wallet,
    signer,
    calls: [
      { to: d.tUSD!, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [d.mockReactor!, USD(10)] }) },
      { to: d.tNGN!, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [d.payeeLock!, 3n * NGN(5_000)] }) },
      { to: d.payeeLock!, data: encodeFunctionData({ abi: lockAbi, functionName: "createPact", args: [st.payee, d.tNGN!, NGN(5_000), 120, expiry] }) },
    ],
  });
  console.log(`owner setup intent: status=${res.status} code=${res.statusCode ?? ""} ${res.transactionHash ? txUrl(res.transactionHash, net) : ""}`);
  if (res.status !== "CONFIRMED" || !res.transactionHash) throw new Error(`owner setup did not confirm: ${JSON.stringify(res)}`);
  const receipt = await pc.waitForTransactionReceipt({ hash: res.transactionHash });
  const [ev] = parseEventLogs({ abi: lockAbi, logs: receipt.logs, eventName: "PactCreated" });
  if (!ev) throw new Error("no PactCreated event");
  st.pactId = ev.args.pactId.toString();
  const tag = await assertTagged(res.transactionHash, net).catch((e) => ({ codes: [`NOT TAGGED: ${e.message}`] }));
  console.log(`pact #${st.pactId}: ₦5,000 every 2 min to ${st.payee}; tag ${JSON.stringify(tag.codes)}`);
  saveState(net, st);
} else console.log(`pact #${st.pactId} already exists`);

const [aR, aL] = await Promise.all([
  pc.readContract({ address: d.tUSD!, abi: erc20, functionName: "allowance", args: [wallet.address, d.mockReactor!] }),
  pc.readContract({ address: d.tNGN!, abi: erc20, functionName: "allowance", args: [wallet.address, d.payeeLock!] }),
]);
console.log(`allowances: reactor ${aR / 10n ** 6n} tUSD, PayeeLock ₦${aL / 10n ** 6n}`);

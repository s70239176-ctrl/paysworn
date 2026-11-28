// Step 1: fund the payer's Altana wallet (testnet only) and run the OWNER's one-time setup as ONE
// relayed intent signed by the admin key:
//   dollar.approve(reactor, CONVERT_BUDGET)        bounded allowance = lifetime conversion cap
//   local.approve(PayeeLock, PAY_BUDGET)           bounded allowance = lifetime payout cap
//   PayeeLock.createPact(payee, local, amount, interval, expiry)
// USD₮-style tokens need approve(0) first when an allowance already exists.
//
// Settings (env):  PAYSWORN_PAYEE (required on mainnet), PAYSWORN_AMOUNT (local units per payment),
//   PAYSWORN_INTERVAL (seconds), PAYSWORN_DAYS (pact lifetime), PAYSWORN_PAYMENTS (budgeted payments),
//   PAYSWORN_CONVERT_BUDGET (dollar units), PAYSWORN_LOCAL (mainnet corridor: cNGN | IDRX | wARS | wBRL)
// Idempotent. Run: PAYSWORN_NETWORK=testnet npx tsx --env-file=.env scripts/rehearsal/01-setup.ts
import { encodeFunctionData, formatEther, getAddress, parseAbi, parseEther, parseEventLogs, parseUnits, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { activeNetwork } from "../../src/config.js";
import { assertTagged, plainWalletClient, publicClient, taggedWalletClient, txUrl } from "../../src/chain.js";
import { payerWallet } from "../../src/altana.js";
import { resources } from "../../src/resources.js";
import { loadState, saveState } from "../../src/state.js";

const net = activeNetwork();
const st = loadState(net);
const res = resources(net, st);
const pc = publicClient(net);
const { client, signer, wallet } = await payerWallet(net);
const env = (k: string, d?: string) => process.env[k]?.trim() || d;
const erc20 = parseAbi([
  "function mint(address,uint256)", "function approve(address,uint256) returns (bool)",
  "function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)",
]);
const lockAbi = parseAbi([
  "function createPact(address payee,address token,uint128 amountPerPayment,uint32 minInterval,uint64 expiry) returns (uint256)",
  "event PactCreated(uint256 indexed pactId,address indexed payer,address indexed payee,address token,uint256 amountPerPayment,uint256 minInterval,uint256 expiry)",
]);
const testnet = net.name === "testnet";
const amount = parseUnits(env("PAYSWORN_AMOUNT", testnet ? "5000" : "")!, res.local.decimals);
const interval = Number(env("PAYSWORN_INTERVAL", testnet ? "120" : "86400"));
const days = Number(env("PAYSWORN_DAYS", "7"));
const payments = BigInt(env("PAYSWORN_PAYMENTS", "3")!);
const convertBudget = parseUnits(env("PAYSWORN_CONVERT_BUDGET", "10")!, res.dollar.decimals);
console.log(`[${net.name}] payer wallet ${wallet.address} · ${res.dollar.symbol} → ${res.local.symbol}`);

if (testnet) {
  // Gas + test dollars from the operator. Funding a delegated Altana wallet must be UNTAGGED (see REHEARSAL.md #4).
  const bal = await pc.getBalance({ address: wallet.address });
  if (bal < parseEther("1")) {
    const hash = await plainWalletClient(net.keyEnv.operator, net).sendTransaction({ to: wallet.address, value: parseEther("2") });
    await pc.waitForTransactionReceipt({ hash });
    console.log(`sent 2 CELO to payer wallet ${txUrl(hash, net)}`);
  } else console.log(`payer wallet has ${formatEther(bal)} CELO`);
  const usd = await pc.readContract({ address: res.dollar.address, abi: erc20, functionName: "balanceOf", args: [wallet.address] });
  if (usd < parseUnits("10", 6)) {
    const hash = await taggedWalletClient(net.keyEnv.operator, net).writeContract({ address: res.dollar.address, abi: erc20, functionName: "mint", args: [wallet.address, parseUnits("20", 6)] });
    await pc.waitForTransactionReceipt({ hash });
    console.log(`minted 20 tUSD to payer wallet ${txUrl(hash, net)}`);
  }
}

if (st.pactId !== undefined) {
  console.log(`pact #${st.pactId} already exists`);
} else {
  if (!testnet && !env("PAYSWORN_PAYEE")) throw new Error("set PAYSWORN_PAYEE (the real recipient) for mainnet");
  st.payee = getAddress(env("PAYSWORN_PAYEE") ?? privateKeyToAccount(generatePrivateKey()).address) as Address;
  const expiry = BigInt(Math.floor(Date.now() / 1000) + days * 86400);
  const approveCalls = async (token: Address, spender: Address, value: bigint) => {
    const cur = await pc.readContract({ address: token, abi: erc20, functionName: "allowance", args: [wallet.address, spender] });
    const calls = [];
    if (res.approveNeedsReset && cur > 0n) calls.push({ to: token, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [spender, 0n] }) });
    calls.push({ to: token, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [spender, value] }) });
    return calls;
  };
  const calls = [
    ...(await approveCalls(res.dollar.address, res.reactor, convertBudget)),
    ...(await approveCalls(res.local.address, res.payeeLock, payments * amount)),
    { to: res.payeeLock, data: encodeFunctionData({ abi: lockAbi, functionName: "createPact", args: [st.payee, res.local.address, amount, interval, expiry] }) },
  ];
  const r = await client.execute({ wallet, signer, calls });
  console.log(`owner setup intent: ${r.status} ${r.transactionHash ? txUrl(r.transactionHash, net) : ""}`);
  if (r.status !== "CONFIRMED" || !r.transactionHash) throw new Error(`owner setup did not confirm: ${JSON.stringify(r)}`);
  const receipt = await pc.waitForTransactionReceipt({ hash: r.transactionHash });
  const [ev] = parseEventLogs({ abi: lockAbi, logs: receipt.logs, eventName: "PactCreated" });
  if (!ev) throw new Error("no PactCreated event");
  st.pactId = ev.args.pactId.toString();
  console.log(`pact #${st.pactId}: ${env("PAYSWORN_AMOUNT", "5000")} ${res.local.symbol} every ${interval}s to ${st.payee}; tag ${JSON.stringify((await assertTagged(r.transactionHash, net)).codes)}`);
  saveState(net, st);
}

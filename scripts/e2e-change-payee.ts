// End-to-end test of "change payee" against a RUNNING agent service on Celo Sepolia (local rehearsal stack),
// using exactly the code the app uses (src/onboard.ts) and a headless passkey wallet as the user:
//   pact A set up and paid by the agent → ONE owner intent cancels A and creates B for a new payee →
//   the agent hands its existing keys over to B (verified onchain) → the agent pays B's payee with the same keys.
// Also checks that a second handover of A is refused, and that no new key was granted.
// Run (local service with testnet up): npx tsx --env-file=.env scripts/e2e-change-payee.ts [serviceUrl]
import { CELO_SEPOLIA, createClient, createHeadlessPasskey, getKeys } from "@altananetwork/sdk";
import { createPublicClient, formatEther, http, parseAbi, parseEther, parseEventLogs, parseUnits, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { celoSepolia } from "viem/chains";
import { ATTRIBUTION_CODE } from "../src/config.js";
import { agentApi, changePayeeCalls, daysUntil, fundTestnet, grantBoth, ownerSetupCalls, pactIdFromReceipt, plan, quoteGrantCost } from "../src/onboard.js";

const base = process.argv[2] ?? "http://127.0.0.1:5181";
const step = (s: string) => console.log(`\n▶ ${s}`);
const pc = createPublicClient({ chain: celoSepolia, transport: http("https://forno.celo-sepolia.celo-testnet.org", { retryCount: 5 }) });
const lockAbi = parseAbi(["function pact(uint256) view returns ((address payer,address payee,address token,uint128 amountPerPayment,uint32 minInterval,uint64 expiry,uint64 lastPaidAt,uint32 paymentsMade,bool cancelled))"]);
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);

async function waitForReceipt(pactId: bigint, label: string) {
  const seen = new Set<string>();
  for (let i = 0; i < 72; i++) {
    const s = await agentApi.pact(base, "testnet", pactId.toString()).catch(() => null);
    for (const e of [...(s?.events ?? [])].reverse()) {
      const k = `${e.t}:${e.type}:${e.message}`;
      if (!seen.has(k)) { seen.add(k); console.log(`  [${new Date(e.t * 1000).toISOString().slice(11, 19)}] ${e.type.padEnd(10)} ${e.message.slice(0, 140)}`); }
    }
    if (s?.receipts.length) return s.receipts[0] as { payTx: string; localDelivered: number };
    await new Promise((r) => setTimeout(r, 5000));
  }
  throw new Error(`no payment on ${label} within 6 minutes`);
}

const cfg = (await agentApi.config(base)).testnet!;
const local = cfg.locals[0]!;
const client = createClient({ chains: [CELO_SEPOLIA], appCode: [ATTRIBUTION_CODE], agentIdentity: false });
const signer = createHeadlessPasskey();
const wallet = await client.createWallet({ signer });
step(`user wallet ${wallet.address}; test funds`);
console.log(" ", await fundTestnet(base, wallet.address));
for (let i = 0; i < 30 && (await pc.getBalance({ address: wallet.address })) < parseEther("0.5"); i++) await new Promise((r) => setTimeout(r, 2000));

step("pact A: owner setup, keys, grants, register (pay when due)");
const ratesA = await agentApi.rates(base, "testnet", local.symbol, 2000);
const payeeA = privateKeyToAccount(generatePrivateKey()).address as Address;
const paramsA = { payee: payeeA, local, amountPerPayment: parseUnits("2000", local.decimals), intervalSeconds: 300, durationDays: 2, payments: 3,
  dollarsPerPaymentEstimate: parseUnits(ratesA.dollarsNeeded.toFixed(6), 6) };
const plA = plan(cfg, paramsA);
const setupA = await client.execute({ wallet, signer, calls: await ownerSetupCalls(pc as never, cfg, wallet.address, paramsA, plA) });
if (setupA.status !== "CONFIRMED" || !setupA.transactionHash) throw new Error(`setup A failed ${JSON.stringify(setupA)}`);
const pactA = pactIdFromReceipt((await pc.waitForTransactionReceipt({ hash: setupA.transactionHash })).logs);
const prep = await agentApi.prepare(base, "testnet", wallet.address);
const cost = await quoteGrantCost({ client: client as never, wallet, signer, prep, pl: plA, feeCapWei: parseEther(cfg.sessionFeeCapCelo) });
if (!cost.enough) throw new Error(`wallet short of CELO for grants: needs ${formatEther(cost.neededWei)}`);
const g = await grantBoth({ client: client as never, wallet, signer, prep, pl: plA, feeCapWei: parseEther(cfg.sessionFeeCapCelo) });
await agentApi.register(base, { network: "testnet", token: prep.token, pactId: pactA.toString(), converterSession: g.converterSession, payerSession: g.payerSession, policy: { windowSeconds: 0 } });
console.log(`  pact #${pactA} → ${payeeA}`);
const rA = await waitForReceipt(pactA, `pact #${pactA}`);
console.log(`  PAID pact #${pactA}: ${rA.localDelivered} ${local.symbol} · ${rA.payTx}`);
const keysBefore = (await getKeys(pc as never, wallet.address)).keyHashes.length;

step("change payee: ONE owner intent cancels A and creates B");
const ratesB = await agentApi.rates(base, "testnet", local.symbol, 1500);
const payeeB = privateKeyToAccount(generatePrivateKey()).address as Address;
const keyExpiry = plA.expiry;
const paramsB = { payee: payeeB, local, amountPerPayment: parseUnits("1500", local.decimals), intervalSeconds: 300, durationDays: daysUntil(keyExpiry), payments: 2,
  dollarsPerPaymentEstimate: parseUnits(ratesB.dollarsNeeded.toFixed(6), 6) };
if (paramsB.durationDays < 1) throw new Error("keys expire within a day");
const plB = plan(cfg, paramsB);
const change = await client.execute({ wallet, signer, calls: await changePayeeCalls(pc as never, cfg, wallet.address, pactA, paramsB, plB) });
if (change.status !== "CONFIRMED" || !change.transactionHash) throw new Error(`change failed ${JSON.stringify(change)}`);
const changeReceipt = await pc.waitForTransactionReceipt({ hash: change.transactionHash });
const pactB = pactIdFromReceipt(changeReceipt.logs);
// Prove the cancel from the transaction's own events (state reads can lag the receipt by a block).
const cancelled = parseEventLogs({ abi: parseAbi(["event PactCancelled(uint256 indexed pactId)"]), logs: changeReceipt.logs }).some((l) => l.args.pactId === pactA);
console.log(`  same transaction: PactCancelled(#${pactA}) ${cancelled} · PactCreated(#${pactB} → ${payeeB}) (${cfg.explorer}/tx/${change.transactionHash})`);
if (!cancelled) throw new Error("A not cancelled in the change transaction");

step("handover: the agent moves its keys to B (verified onchain)");
const h = await agentApi.handover(base, { network: "testnet", fromPactId: pactA.toString(), toPactId: pactB.toString() });
console.log(`  ok · proof ${h.proofUrl}`);
const again = await agentApi.handover(base, { network: "testnet", fromPactId: pactA.toString(), toPactId: pactB.toString() }).then(() => "ACCEPTED", (e) => `refused: ${(e as Error).message}`);
console.log(`  second handover: ${again}`);
if (again === "ACCEPTED") throw new Error("a second handover must be refused");

const rB = await waitForReceipt(pactB, `pact #${pactB}`);
const keysAfter = (await getKeys(pc as never, wallet.address)).keyHashes.length;
const balB = await pc.readContract({ address: local.address, abi: erc20, functionName: "balanceOf", args: [payeeB] });
const stA = await agentApi.pact(base, "testnet", pactA.toString());
console.log(`\nPASS: pact #${pactB} paid ${rB.localDelivered} ${local.symbol} to the new payee (balance ${balB}), with the same agent keys (wallet keys before ${keysBefore}, after ${keysAfter}); old pact #${pactA} is ${stA.status}`);
if (keysAfter !== keysBefore) throw new Error("new keys were granted");

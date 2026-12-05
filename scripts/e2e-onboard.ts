// End-to-end test of multi-tenant onboarding against a RUNNING agent service (testnet), using exactly the
// code the browser app uses (src/onboard.ts) and a brand-new headless passkey wallet as the "user".
//   wallet → testnet funds → owner setup (pact) → prepare keys → grant both → register → watch it pay.
// Run (service must be up): npx tsx --env-file=.env scripts/e2e-onboard.ts [serviceUrl]
import { CELO_SEPOLIA, createClient, createHeadlessPasskey } from "@altananetwork/sdk";
import { createPublicClient, formatEther, http, parseEther, parseUnits, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { celoSepolia } from "viem/chains";
import { ATTRIBUTION_CODE } from "../src/config.js";
import { agentApi, grantBoth, ownerSetupCalls, pactIdFromReceipt, plan, quoteGrantCost, fundTestnet } from "../src/onboard.js";

const base = process.argv[2] ?? "http://127.0.0.1:5181";
const step = (s: string) => console.log(`\n▶ ${s}`);
const pc = createPublicClient({ chain: celoSepolia, transport: http("https://forno.celo-sepolia.celo-testnet.org") });

step("service config");
const cfg = (await agentApi.config(base)).testnet!;
console.log(`  PayeeLock ${cfg.payeeLock} · reactor ${cfg.reactor} · locals ${cfg.locals.map((l) => l.symbol).join(",")}`);

step("new user: headless passkey wallet");
const client = createClient({ chains: [CELO_SEPOLIA], appCode: [ATTRIBUTION_CODE], agentIdentity: false });
const signer = createHeadlessPasskey();
const wallet = await client.createWallet({ signer });
console.log(`  wallet ${wallet.address}`);

step("testnet funds (test dollars + gas)");
console.log(" ", await fundTestnet(base, wallet.address));
for (let i = 0; i < 20 && (await pc.getBalance({ address: wallet.address })) < parseEther("0.5"); i++) await new Promise((r) => setTimeout(r, 2000));

step("live price for ₦2,000");
const local = cfg.locals[0]!;
const rates = await agentApi.rates(base, "testnet", local.symbol, 2000);
console.log(`  rate ${rates.rate.toFixed(2)} per $ · $${rates.dollarsNeeded} · reference ${rates.reference?.rate} (${rates.reference?.source}) → ${rates.reference?.vsReferencePct.toFixed(2)}% vs reference`);

step("owner setup: allowances + pact (one passkey signature)");
const payee = privateKeyToAccount(generatePrivateKey()).address as Address;
const params = { payee, local, amountPerPayment: parseUnits("2000", local.decimals), intervalSeconds: 300, durationDays: 2, payments: 3,
  dollarsPerPaymentEstimate: parseUnits(rates.dollarsNeeded.toFixed(6), 6) };
const pl = plan(cfg, params);
const setup = await client.execute({ wallet, signer, calls: await ownerSetupCalls(pc as never, cfg, wallet.address, params, pl) });
if (setup.status !== "CONFIRMED" || !setup.transactionHash) throw new Error(`setup failed ${JSON.stringify(setup)}`);
const pactId = pactIdFromReceipt((await pc.waitForTransactionReceipt({ hash: setup.transactionHash })).logs);
console.log(`  pact #${pactId} → ${payee} · ${cfg.explorer}/tx/${setup.transactionHash}`);

step("agent prepares keys (public keys only reach the 'browser')");
const prep = await agentApi.prepare(base, "testnet", wallet.address);
console.log(`  converter ${prep.converter.address} · payer ${prep.payer.address}`);

step("cost check before asking for signatures");
const cost = await quoteGrantCost({ client: client as never, wallet, signer, prep, pl, feeCapWei: parseEther(cfg.sessionFeeCapCelo) });
console.log(`  grants need ~${formatEther(cost.neededWei)} CELO · wallet holds ${formatEther(cost.haveWei)} · ${cost.enough ? "OK" : "SHORT"}`);
if (!cost.enough) throw new Error("wallet needs more CELO before granting (the app shows this to the user)");

step("owner grants both sessions");
const g = await grantBoth({ client: client as never, wallet, signer, prep, pl, feeCapWei: parseEther(cfg.sessionFeeCapCelo) });
console.log(`  converter ${g.converter.transactionHash} · payer ${g.payer.transactionHash}`);

step("register with the agent (verified onchain)");
const reg = await agentApi.register(base, {
  network: "testnet", token: prep.token, pactId: pactId.toString(), converterSession: g.converterSession, payerSession: g.payerSession,
  policy: { windowSeconds: 120 }, baselineCostPct: 3.5,
});
console.log(`  ok · proof ${reg.proofUrl}`);

step("watch the agent (pay window 120 s: watch 37%, then commit)");
const seen = new Set<string>();
for (let i = 0; i < 60; i++) {
  const s = await agentApi.pact(base, "testnet", pactId.toString());
  for (const e of [...s.events].reverse()) {
    const k = `${e.t}:${e.type}:${e.message}`;
    if (!seen.has(k)) { seen.add(k); console.log(`  [${new Date(e.t * 1000).toISOString().slice(11, 19)}] ${e.type.padEnd(10)} ${e.message}${e.tx ? ` (${e.tx.slice(0, 12)}…)` : ""}`); }
  }
  if (s.receipts.length) { console.log("\n  RECEIPT", JSON.stringify(s.receipts[0], null, 2)); break; }
  await new Promise((r) => setTimeout(r, 5000));
}

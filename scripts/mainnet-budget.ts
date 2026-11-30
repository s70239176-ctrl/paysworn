// Read-only mainnet budget: live gas price, CELO price, gas estimates for our own txs, and Altana relay
// quotes for the demo wallet's grants. Spends nothing. Run: npx tsx --env-file=.env scripts/mainnet-budget.ts
import { readFileSync } from "node:fs";
import { CELO, createClient, createPrivateKeySigner, NATIVE_TOKEN, signerFromPrivateKey } from "@altananetwork/sdk";
import { createPublicClient, encodeDeployData, encodeFunctionData, formatEther, formatUnits, http, parseAbi, parseEther, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo } from "viem/chains";
import { NETWORKS } from "../src/config.js";
import { textilePreview } from "../src/fx.js";
import { TEXTILE_SWAP_SIGNATURE } from "../src/textile.js";

const net = NETWORKS.mainnet;
const pc = createPublicClient({ chain: celo, transport: http(net.rpcUrl) });
const operator = privateKeyToAccount(process.env.OPERATOR_PRIVATE_KEY as Hex).address;
const CELO_TOKEN = "0x471EcE3750Da237f93B8E339c536989b8978a438" as const;

// CELO price in USD from Textile's live ladder (CELO→USD₮ side; the USD₮→CELO side is often empty).
const lv = (await (await fetch("https://api.textilecredit.com/v2/rfq/levels?chainId=42220")).json()) as { data: { pairs: { sellToken: string; buyToken: string; levels?: { sellAmount: string; buyAmount: string }[] }[] } };
const celoSide = lv.data.pairs.find((p) => p.sellToken === CELO_TOKEN.toLowerCase() && p.buyToken === net.usdt!.toLowerCase())?.levels?.[0];
const pv = celoSide ? undefined : await textilePreview(net.usdt!, CELO_TOKEN, parseEther("10"));
const celoUsd = celoSide ? Number(celoSide.buyAmount) / 1e6 / (Number(celoSide.sellAmount) / 1e18) : pv ? Number(pv.dollarsNeeded) / 1e6 / 10 : NaN;
const regFee = await pc.readContract({ address: "0x47bA5fc2A5b0CcB24BA3fAC9D4B59400eE9fd1D6", abi: parseAbi(["function getRegistrationFeeInWei() view returns (uint256)"]), functionName: "getRegistrationFeeInWei" });
const gasPrice = await pc.getGasPrice();
const usd = (wei: bigint) => (Number(formatEther(wei)) * celoUsd).toFixed(4);
console.log(`CELO ≈ $${celoUsd.toFixed(4)} · gas price ${formatUnits(gasPrice, 9)} gwei · Keystore registration ${formatEther(regFee)} CELO ($${usd(regFee)})\n`);

const lines: [string, bigint][] = [];
const est = async (label: string, tx: Parameters<typeof pc.estimateGas>[0]) => {
  try { const g = await pc.estimateGas(tx); lines.push([label, g * gasPrice]); console.log(`${label.padEnd(44)} ${g} gas → ${formatEther(g * gasPrice)} CELO ($${usd(g * gasPrice)})`); }
  catch (e) { console.log(`${label.padEnd(44)} estimate failed: ${(e as Error).message.split("\n")[0]}`); }
};
const suffix = "63656c6f5f356464313133633166383962110080218021802180218021802180218021"; // our ERC-8021 tag (33 bytes)
await est("operator: ERC-8004 register", {
  account: operator, to: net.erc8004Identity,
  data: (encodeFunctionData({ abi: parseAbi(["function register(string)"]), functionName: "register",
    args: ["https://raw.githubusercontent.com/s70239176-ctrl/paysworn/main/agent/registration.mainnet.json"] }) + suffix) as Hex,
});
const art = JSON.parse(readFileSync(new URL("../contracts/out/PayeeLock.sol/PayeeLock.json", import.meta.url), "utf8"));
await est("operator: PayeeLock deploy", { account: operator, data: (encodeDeployData({ abi: art.abi, bytecode: art.bytecode.object, args: [] }) + suffix) as Hex });
await est("operator: CELO transfer to Altana wallet", { account: operator, to: privateKeyToAccount(process.env.ALTANA_ADMIN_PRIVATE_KEY as Hex).address, value: 1n });

// Altana relay quotes for the demo wallet (counterfactual; quotes work with a zero balance).
const client = createClient({ chains: [CELO], agentIdentity: false });
const signer = signerFromPrivateKey(process.env.ALTANA_ADMIN_PRIVATE_KEY as Hex);
const wallet = await client.createWallet({ signer });
const expiry = Math.floor(Date.now() / 1000) + 7 * 86_400;
const perms = {
  converter: { calls: [{ to: net.textileReactor!, signature: TEXTILE_SWAP_SIGNATURE }], spend: [{ token: net.usdt!, limit: 2_000_000n, period: "day" as const }] },
  payer: { calls: [{ to: "0x000000000000000000000000000000000000dEaD" as const, signature: "pay(uint256)" }], spend: [{ token: net.locals.cNGN!.address, limit: 1_500_000_000n, period: "day" as const }] },
};
let altanaTotal = 0n;
for (const role of ["converter", "payer"] as const) {
  try {
    const q = await client.quoteGrantSession({ wallet, signer, permissions: perms[role], expiry, sessionSigner: createPrivateKeySigner(), feeToken: NATIVE_TOKEN, feeSpendLimit: parseEther("0.5") });
    const need = q.lines.reduce((s, l) => s + l.needed, 0n);
    altanaTotal += need;
    console.log(`Altana: grant ${role} session (first quote counts admin registration)`.padEnd(44), `${formatEther(need)} CELO ($${usd(need)})`, q.complete ? "" : "(partial quote)");
    for (const l of q.lines) console.log(`   · ${l.kind}${l.via ? "/" + l.via : ""}: value ${formatEther(l.value)} + fee ${l.fee !== undefined ? formatEther(l.fee) : "?"} CELO`);
  } catch (e) { console.log(`Altana grant ${role}: quote failed: ${(e as Error).message.split("\n")[0]}`); }
}
try {
  const approve = parseAbi(["function approve(address,uint256) returns (bool)"]);
  const q = await client.quoteExecute({ wallet, signer, calls: [
    { to: net.usdt!, data: encodeFunctionData({ abi: approve, functionName: "approve", args: [net.textileReactor!, 3_000_000n] }) },
    { to: net.locals.cNGN!.address, data: encodeFunctionData({ abi: approve, functionName: "approve", args: [net.textileReactor!, 1n] }) },
  ] });
  console.log("Altana: owner setup intent (approvals; + createPact)".padEnd(44), `fee ${formatEther(q.fee)} ${q.feeToken === NATIVE_TOKEN ? "CELO" : q.feeToken} ($${usd(q.fee)})`);
} catch (e) { console.log(`Altana owner setup: quote failed: ${(e as Error).message.split("\n")[0]}`); }
console.log(`\nsum of our own txs: ${formatEther(lines.reduce((s, [, w]) => s + w, 0n))} CELO · Altana grants (quoted): ${formatEther(altanaTotal)} CELO`);

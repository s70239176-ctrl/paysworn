// Claims Celo Sepolia CELO via the official faucet API key (no captcha) for the TESTNET operator,
// waits for the tx, and prints the resulting balance. Never prints the key.
// Run: node --env-file=.env scripts/claim-sepolia.mjs [claims=1]
import { createPublicClient, http, formatEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celoSepolia } from "viem/chains";

const KEY = process.env.CELO_FAUCET_API_KEY?.trim();
if (!KEY) throw new Error("CELO_FAUCET_API_KEY missing in .env");
const beneficiary = privateKeyToAccount(process.env.TESTNET_OPERATOR_PRIVATE_KEY).address;
const claims = Number(process.argv[2] ?? 1);
const client = createPublicClient({ chain: celoSepolia, transport: http("https://forno.celo-sepolia.celo-testnet.org") });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log("beneficiary", beneficiary, "start balance", formatEther(await client.getBalance({ address: beneficiary })), "CELO");

for (let i = 1; i <= claims; i++) {
  const res = await fetch("https://faucet.celo.org/api/faucet", {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ beneficiary, network: "celo-sepolia" }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.log(`claim ${i}: HTTP ${res.status}`, body.error ?? body.code ?? JSON.stringify(body).slice(0, 200),
      res.headers.get("retry-after") ? `retry-after ${res.headers.get("retry-after")}s` : "");
    break;
  }
  const statusKey = body.key ?? body.requestKey ?? body.id;
  console.log(`claim ${i}: queued`);
  for (let t = 0; t < 40 && statusKey; t++) {
    await sleep(3000);
    const s = await fetch(`https://faucet.celo.org/api/status?key=${encodeURIComponent(statusKey)}&network=celo-sepolia`).then((r) => r.json()).catch(() => ({}));
    const hash = s.txHash ?? s.hash ?? s.transactionHash;
    if (hash) { console.log(`claim ${i}: tx ${hash}`); break; }
    if (/fail|error/i.test(String(s.status ?? ""))) { console.log(`claim ${i}: status`, s.status); break; }
  }
}
await sleep(4000);
console.log("end balance", formatEther(await client.getBalance({ address: beneficiary })), "CELO");

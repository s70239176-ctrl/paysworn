// Registers Paysworn's ERC-8004 identity from the operator wallet (which becomes the owner and
// agentWallet), reading agentId from the Registered event — never from simulation, which can race.
// Idempotent: if the operator already owns an identity with this URI, it reports it instead.
// Run: PAYSWORN_NETWORK=testnet npx tsx --env-file=.env scripts/register-agent.ts
import { readFileSync, writeFileSync } from "node:fs";
import { parseAbi, parseEventLogs } from "viem";
import { activeNetwork } from "../src/config.js";
import { assertTagged, publicClient, taggedWalletClient, txUrl } from "../src/chain.js";

const identityAbi = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "function balanceOf(address owner) view returns (uint256)",
  "function tokenURI(uint256 tokenId) view returns (string)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
]);

const net = activeNetwork();
const file = new URL(`../agent/registration.${net.name}.json`, import.meta.url);
const agentURI = `https://raw.githubusercontent.com/s70239176-ctrl/paysworn/main/agent/registration.${net.name}.json`;
const client = publicClient(net);
const wallet = taggedWalletClient(net.keyEnv.operator, net);
const owner = wallet.account.address;

const card = JSON.parse(readFileSync(file, "utf8"));
const existing = (card.registrations ?? []).find((r: { agentRegistry: string }) =>
  r.agentRegistry.toLowerCase() === `eip155:${net.chain.id}:${net.erc8004Identity}`.toLowerCase());
if (existing) {
  console.log(`already registered: agentId=${existing.agentId} — nothing to do`);
  process.exit(0);
}

console.log(`network=${net.name} registry=${net.erc8004Identity} owner=${owner}`);
console.log(`agentURI=${agentURI}`);
console.log(`owner already holds ${await client.readContract({ address: net.erc8004Identity, abi: identityAbi, functionName: "balanceOf", args: [owner] })} identities`);

const { request } = await client.simulateContract({
  account: wallet.account, address: net.erc8004Identity, abi: identityAbi, functionName: "register", args: [agentURI],
});
const hash = await wallet.writeContract(request);
const receipt = await client.waitForTransactionReceipt({ hash });
const [ev] = parseEventLogs({ abi: identityAbi, logs: receipt.logs, eventName: "Registered" });
if (!ev) throw new Error(`no Registered event in ${hash}`);
const agentId = ev.args.agentId;
console.log(`registered agentId=${agentId} owner=${ev.args.owner} ${txUrl(hash, net)}`);

const tag = await assertTagged(hash, net);
console.log(`tagged: ${JSON.stringify(tag.codes)}`);

card.registrations = [
  ...(card.registrations ?? []),
  { agentId: Number(agentId), agentRegistry: `eip155:${net.chain.id}:${net.erc8004Identity}` },
];
writeFileSync(file, JSON.stringify(card, null, 2) + "\n");
console.log(`wrote agentId into ${file.pathname.split("/").slice(-2).join("/")} — commit and push so the URI serves it`);

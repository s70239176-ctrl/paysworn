// Deploys Paysworn's contracts to Celo Sepolia: PayeeLock (the real contract), plus TESTNET-ONLY
// stand-ins for what Sepolia lacks — tUSD (USD₮-like, 6 dp), tNGN (local currency, 6 dp) and a
// MockReactor (Textile-like RFQ fills signed by the operator acting as maker).
// Idempotent: reuses addresses already recorded in deployments/testnet.json.
// Run: cd contracts && forge build && cd .. && PAYSWORN_NETWORK=testnet npx tsx --env-file=.env scripts/deploy-testnet.ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { encodeDeployData, parseAbi, type Abi, type Address, type Hex } from "viem";
import { activeNetwork } from "../src/config.js";
import { publicClient, taggedWalletClient, txUrl } from "../src/chain.js";

const net = activeNetwork();
if (net.name !== "testnet") throw new Error("deploy-testnet only runs with PAYSWORN_NETWORK=testnet");

const client = publicClient(net);
const wallet = taggedWalletClient(net.keyEnv.operator, net);
const outFile = new URL("../deployments/testnet.json", import.meta.url);
mkdirSync(new URL("../deployments/", import.meta.url), { recursive: true });
const dep: Record<string, Address> = existsSync(outFile) ? JSON.parse(readFileSync(outFile, "utf8")) : {};
const save = () => writeFileSync(outFile, JSON.stringify(dep, null, 2) + "\n");

function artifact(file: string, name: string): { abi: Abi; bytecode: Hex } {
  const j = JSON.parse(readFileSync(new URL(`../contracts/out/${file}/${name}.json`, import.meta.url), "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object };
}

async function deploy(key: string, file: string, name: string, args: unknown[] = []): Promise<Address> {
  if (dep[key] && (await client.getCode({ address: dep[key] }))) {
    console.log(`${key.padEnd(11)} reuse   ${dep[key]}`);
    return dep[key];
  }
  const { abi, bytecode } = artifact(file, name);
  // Not wallet.deployContract: viem's deployContract bypasses the withAttribution wrapper, so the
  // creation tx would go out untagged (verified on Sepolia). sendTransaction is wrapped.
  const hash = await wallet.sendTransaction({ data: encodeDeployData({ abi, bytecode, args }) });
  const r = await client.waitForTransactionReceipt({ hash });
  if (r.status !== "success" || !r.contractAddress) throw new Error(`${key} deploy failed: ${txUrl(hash, net)}`);
  dep[key] = r.contractAddress;
  save();
  console.log(`${key.padEnd(11)} deployed ${r.contractAddress}  ${txUrl(hash, net)}`);
  return r.contractAddress;
}

const maker = wallet.account.address; // the operator signs mock quotes on testnet
const payeeLock = await deploy("payeeLock", "PayeeLock.sol", "PayeeLock");
const tUSD = await deploy("tUSD", "MockERC20.sol", "MockERC20", ["Paysworn Test Dollar", "tUSD", 6]);
const tNGN = await deploy("tNGN", "MockERC20.sol", "MockERC20", ["Paysworn Test Naira", "tNGN", 6]);
const reactor = await deploy("mockReactor", "MockReactor.sol", "MockReactor", [maker]);

// Seed maker inventory so the reactor can fill quotes (₦10M test naira).
const erc20 = parseAbi(["function mint(address,uint256)", "function balanceOf(address) view returns (uint256)"]);
const inventory = await client.readContract({ address: tNGN, abi: erc20, functionName: "balanceOf", args: [reactor] });
if (inventory < 1_000_000n * 10n ** 6n) {
  const hash = await wallet.writeContract({ address: tNGN, abi: erc20, functionName: "mint", args: [reactor, 10_000_000n * 10n ** 6n] });
  await client.waitForTransactionReceipt({ hash });
  console.log(`seeded reactor with ₦10,000,000 tNGN  ${txUrl(hash, net)}`);
}

console.log(`\nsaved deployments/testnet.json:`, { payeeLock, tUSD, tNGN, mockReactor: reactor, maker });

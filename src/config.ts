// Single source of truth for chain-dependent values. Switch networks with PAYSWORN_NETWORK=testnet|mainnet.
// Every address here was verified against official docs or live calls (see hackathon-research/).
import { celo, celoSepolia } from "viem/chains";
import { getAddress, type Address, type Chain } from "viem";

export type NetworkName = "testnet" | "mainnet";

export interface NetworkConfig {
  name: NetworkName;
  chain: Chain;
  rpcUrl: string;
  explorer: string;
  /** ERC-8004 Identity Registry (docs.celo.org/build-on-celo/build-with-ai/8004). */
  erc8004Identity: Address;
  erc8004Reputation: Address;
  /** USD₮ — Textile's quote currency. 6 decimals. Mainnet only (no USD₮ on Sepolia). */
  usdt?: Address;
  /** Local-currency stablecoins served by Textile on mainnet. */
  locals: Partial<Record<LocalCurrency, { address: Address; decimals: number }>>;
  /** Textile FX LimitOrderReactor: the RFQ swap spender on mainnet. */
  textileReactor?: Address;
  /** Env var holding the key for this network's role. Testnet keys are never reused on mainnet. */
  keyEnv: { operator: string; altanaAdmin: string };
}

export type LocalCurrency = "cNGN" | "IDRX" | "wARS" | "wBRL";

const a = (x: string) => getAddress(x);

export const NETWORKS: Record<NetworkName, NetworkConfig> = {
  testnet: {
    name: "testnet",
    chain: celoSepolia,
    rpcUrl: "https://forno.celo-sepolia.celo-testnet.org",
    explorer: "https://celo-sepolia.blockscout.com",
    erc8004Identity: a("0x8004A818BFB912233c491871b3d84c89A494BD9e"),
    erc8004Reputation: a("0x8004B663056A597Dffe9eCcC1965A193B7388713"),
    locals: {},
    keyEnv: { operator: "TESTNET_OPERATOR_PRIVATE_KEY", altanaAdmin: "TESTNET_ALTANA_ADMIN_PRIVATE_KEY" },
  },
  mainnet: {
    name: "mainnet",
    chain: celo,
    rpcUrl: "https://forno.celo.org",
    explorer: "https://celoscan.io",
    erc8004Identity: a("0x8004A169FB4a3325136EB29fA0ceB6D2e539a432"),
    erc8004Reputation: a("0x8004BAa17C55a88189AE136b182e5fdA19dE9b63"),
    usdt: a("0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e"),
    locals: {
      cNGN: { address: a("0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f"), decimals: 6 },
      IDRX: { address: a("0x18Bc5bcC660cf2B9cE3cd51a404aFe1a0cBD3C22"), decimals: 2 },
      wARS: { address: a("0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D"), decimals: 18 },
      wBRL: { address: a("0xD76f5Faf6888e24D9F04Bf92a0c8B921FE4390e0"), decimals: 18 },
    },
    textileReactor: a("0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3"),
    keyEnv: { operator: "OPERATOR_PRIVATE_KEY", altanaAdmin: "ALTANA_ADMIN_PRIVATE_KEY" },
  },
};

/** Attribution code issued by Loops House. Must ride on every transaction we want counted. */
export const ATTRIBUTION_CODE = process.env.ATTRIBUTION_CODE?.trim() || "celo_5dd113c1f89b";

export function activeNetwork(): NetworkConfig {
  const name = (process.env.PAYSWORN_NETWORK ?? "testnet") as NetworkName;
  const net = NETWORKS[name];
  if (!net) throw new Error(`PAYSWORN_NETWORK must be "testnet" or "mainnet", got "${name}"`);
  return net;
}

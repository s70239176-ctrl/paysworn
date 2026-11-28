// Resolves what a Paysworn cycle uses on the active network, so the same scripts run on testnet
// (mock reactor + test tokens) and mainnet (Textile + USD₮ + a real local stablecoin).
import type { Address } from "viem";
import { type LocalCurrency, type NetworkConfig } from "./config.js";
import { readKey } from "./chain.js";
import { mockVenue, type FxVenue } from "./fx.js";
import { textileVenue, TEXTILE_SWAP_SIGNATURE } from "./textile.js";
import type { PayswornState } from "./state.js";

export interface Resources {
  dollar: { address: Address; symbol: string; decimals: number };
  local: { address: Address; symbol: string; decimals: number };
  /** FX settlement contract the Converter may call, and the one function it may call there. */
  reactor: Address;
  swapSignature: string;
  venue: FxVenue & { submit?: (rfqId: string, claim: string, tx: `0x${string}`) => Promise<void> };
  payeeLock: Address;
  /** USD₮-style tokens revert on non-zero → non-zero approve; reset to 0 first. */
  approveNeedsReset: boolean;
}

/** Supported local currencies on a network (testnet has one: the tNGN stand-in). */
export function supportedLocals(net: NetworkConfig): string[] {
  return net.name === "testnet" ? ["tNGN"] : Object.keys(net.locals);
}

/** Which supported local currency a token address is, if any. */
export function localSymbolFor(net: NetworkConfig, st: PayswornState, token: string): string | undefined {
  if (net.name === "testnet") return token.toLowerCase() === st.deployments.tNGN?.toLowerCase() ? "tNGN" : undefined;
  return Object.entries(net.locals).find(([, v]) => v.address.toLowerCase() === token.toLowerCase())?.[0];
}

export function resources(net: NetworkConfig, st: PayswornState, localSymbol?: string): Resources {
  const d = st.deployments;
  if (net.name === "testnet") {
    return {
      dollar: { address: d.tUSD!, symbol: "tUSD", decimals: 6 },
      local: { address: d.tNGN!, symbol: "tNGN", decimals: 6 },
      reactor: d.mockReactor!,
      swapSignature: "fill((address,address,address,uint256,uint256,uint256,uint256),bytes)",
      venue: mockVenue({ reactor: d.mockReactor!, makerKey: readKey(net.keyEnv.operator), chainId: net.chain.id, ratePerDollarE6: 1_438_568_799n, livePricing: true }),
      payeeLock: d.payeeLock!,
      approveNeedsReset: false,
    };
  }
  const localSym = (localSymbol ?? process.env.PAYSWORN_LOCAL ?? "cNGN") as LocalCurrency;
  const local = net.locals[localSym];
  if (!local) throw new Error(`PAYSWORN_LOCAL=${localSym} is not a supported corridor (${Object.keys(net.locals).join(", ")})`);
  if (!d.payeeLock) throw new Error("no mainnet PayeeLock in deployments/mainnet.json — deploy it first");
  const apiKey = process.env.TEXTILE_API_KEY?.trim();
  if (!apiKey?.startsWith("tx_live_")) throw new Error("TEXTILE_API_KEY (tx_live_) missing");
  return {
    dollar: { address: net.usdt!, symbol: "USD₮", decimals: 6 },
    local: { address: local.address, symbol: localSym, decimals: local.decimals },
    reactor: net.textileReactor!,
    swapSignature: TEXTILE_SWAP_SIGNATURE,
    venue: textileVenue({ apiKey, chainId: net.chain.id, reactor: net.textileReactor! }),
    payeeLock: d.payeeLock,
    approveNeedsReset: true,
  };
}

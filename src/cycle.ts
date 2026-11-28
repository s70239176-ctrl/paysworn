// One-shot cycle for the CLI scripts: the agent with no pay window (convert as soon as a payment is due).
// The always-on service uses src/agent.ts `tick` directly with each pact's own window policy.
import type { Address, Hex } from "viem";
import type { Session } from "@altananetwork/sdk";
import type { NetworkConfig } from "./config.js";
import { txUrl } from "./chain.js";
import type { Resources } from "./resources.js";
import { tick } from "./agent.js";

export type CycleOutcome =
  | { status: "paid"; converted?: { amountIn: bigint; amountOut: bigint; tx: Hex; ref: string }; paidTx: Hex }
  | { status: "skipped"; reason: string };

export async function runCycle(args: {
  net: NetworkConfig; res: Resources; wallet: Address; pactId: bigint;
  converter: Session; payer: Session; converterKeyHash: Hex; payerKeyHash: Hex; log?: (m: string) => void;
}): Promise<CycleOutcome> {
  const log = args.log ?? console.log;
  const r = await tick({ ...args, startAt: 0, log }, { windowSeconds: 0 }, []);
  const fmt = (x: bigint, d: number) => (Number(x) / 10 ** d).toLocaleString("en-US", { maximumFractionDigits: 6 });
  if (r.converted) log(`  converted ${fmt(r.converted.amountIn, 6)} ${args.res.dollar.symbol} → ${fmt(r.converted.amountOut, args.res.local.decimals)} ${args.res.local.symbol} (${r.converted.venue} ${r.converted.ref}) ${txUrl(r.converted.tx, args.net)}`);
  if (r.paidTx) { log(`  paid ${fmt(r.pact.amountPerPayment, args.res.local.decimals)} ${args.res.local.symbol} to ${r.pact.payee} ${txUrl(r.paidTx, args.net)}`); return { status: "paid", converted: r.converted, paidTx: r.paidTx }; }
  return { status: "skipped", reason: r.error ?? r.decision.reason };
}

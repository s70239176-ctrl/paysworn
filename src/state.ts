// Non-secret rehearsal state (addresses, pact ids, serialized sessions) per network, committed to git.
// Session PRIVATE keys live only in .env.
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import type { Address } from "viem";
import type { NetworkConfig } from "./config.js";

export interface PayswornState {
  deployments: Record<string, Address>;
  payee?: Address;
  pactId?: string;
  sessions?: Partial<Record<"converter" | "payer", string>>; // serialized (no private keys)
  findings?: Record<string, string>;
}

const dir = new URL("../deployments/", import.meta.url);

export function loadState(net: NetworkConfig): PayswornState {
  mkdirSync(dir, { recursive: true });
  const dep = new URL(`${net.name}.json`, dir);
  const st = new URL(`${net.name}-state.json`, dir);
  const deployments = existsSync(dep) ? JSON.parse(readFileSync(dep, "utf8")) : {};
  const rest = existsSync(st) ? JSON.parse(readFileSync(st, "utf8")) : {};
  return { ...rest, deployments };
}

export function saveState(net: NetworkConfig, s: PayswornState) {
  const { deployments: _d, ...rest } = s;
  writeFileSync(new URL(`${net.name}-state.json`, dir), JSON.stringify(rest, null, 2) + "\n");
}

/** Rename NAME=… in .env to NAME_RETIRED_<unix>=… (e.g. after revoking a session key). Never prints it. */
export function retireSecret(name: string) {
  const envUrl = new URL("../.env", import.meta.url);
  const env = readFileSync(envUrl, "utf8");
  writeFileSync(envUrl, env.replace(new RegExp(`^${name}=`, "m"), `${name}_RETIRED_${Math.floor(Date.now() / 1000)}=`));
  delete process.env[name];
}

/** Append NAME=value to .env if NAME isn't set yet. Never prints the value. */
export function storeSecret(name: string, value: string) {
  const envUrl = new URL("../.env", import.meta.url);
  const env = readFileSync(envUrl, "utf8");
  if (new RegExp(`^${name}=\\S+`, "m").test(env)) return false;
  appendFileSync(envUrl, `${env.endsWith("\n") ? "" : "\n"}${name}=${value}\n`);
  process.env[name] = value;
  return true;
}

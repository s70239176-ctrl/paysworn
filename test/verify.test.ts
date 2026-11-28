import { describe, expect, it } from "vitest";
import { getAddress, toFunctionSelector, type Address } from "viem";
import { checkPermissions, decodePacked } from "../src/service/verify.js";

const res = {
  reactor: getAddress("0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3") as Address,
  payeeLock: getAddress("0xcaf634eb00cca62f4e6df1c13cbbd550a306e51e") as Address,
  dollar: { address: getAddress("0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e") as Address, symbol: "USD₮", decimals: 6 },
  local: { address: getAddress("0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f") as Address, symbol: "cNGN", decimals: 6 },
  swapSignature: "executeBatch((bytes,bytes)[])",
};
const SWAP = toFunctionSelector("function executeBatch((bytes,bytes)[])");
const PAY = toFunctionSelector("function pay(uint256)");
const RELAY = { to: getAddress("0xcb5cef3c54aa90e9a7ad602a258d3d360cc862b9") as Address, selector: "0x32323232" as const };

describe("decodePacked", () => {
  it("splits the account's packed (target, selector) word", () => {
    expect(decodePacked("0x6ecca71d5d6b794da9d9b257b47430ad2401edd9000000000000000064dcccca")).toEqual({
      to: getAddress("0x6ecca71d5d6b794da9d9b257b47430ad2401edd9"), selector: "0x64dcccca",
    });
  });
});

describe("checkPermissions", () => {
  it("accepts exactly the intended call (plus the relay's own entry)", () => {
    expect(checkPermissions("converter", [{ to: res.reactor, selector: SWAP }, RELAY], res)).toEqual([]);
    expect(checkPermissions("payer", [{ to: res.payeeLock, selector: PAY }, RELAY], res)).toEqual([]);
  });
  it("requires the key's one job", () => {
    expect(checkPermissions("converter", [RELAY], res)[0]).toMatch(/may not call/);
    expect(checkPermissions("payer", [{ to: res.payeeLock, selector: "0x12345678" }], res)[0]).toMatch(/may not call/);
  });
  it("refuses keys that can touch tokens directly", () => {
    const probs = checkPermissions("payer", [{ to: res.payeeLock, selector: PAY }, { to: res.local.address, selector: "0xa9059cbb" }], res);
    expect(probs.join()).toMatch(/token contract directly/);
  });
  it("refuses wildcard targets", () => {
    const probs = checkPermissions("converter", [{ to: res.reactor, selector: SWAP }, { to: getAddress("0x3232323232323232323232323232323232323232"), selector: "0x32323232" }], res);
    expect(probs.join()).toMatch(/ANY contract/);
  });
});

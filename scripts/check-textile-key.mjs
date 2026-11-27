// Verifies the Textile live key without spending funds or printing the key.
// Asks for a firm USD₮→cNGN quote for a random, empty taker wallet:
//   400 insufficient_funds  → key accepted AND takerProof not required (what we want)
//   401                     → key rejected, or key still needs takerProof
// Run: node --env-file=.env scripts/check-textile-key.mjs
import { randomBytes } from "node:crypto";

const key = process.env.TEXTILE_API_KEY?.trim();
if (!key || !key.startsWith("tx_live_")) {
  console.error("TEXTILE_API_KEY missing or not a tx_live_ key — add it to .env");
  process.exit(1);
}

const taker = "0x" + randomBytes(20).toString("hex"); // fresh address, holds nothing
const res = await fetch("https://api.textilecredit.com/v2/rfq/request", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
  body: JSON.stringify({
    chainId: 42220,
    sellToken: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e", // USD₮
    buyToken: "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f", // cNGN
    sellAmount: "1000000", // 1 USD₮
    taker,
  }),
  signal: AbortSignal.timeout(75_000),
});

const body = await res.json().catch(() => ({}));
const err = body.error ?? {};
console.log(`HTTP ${res.status}`, err.code ?? body.data?.status ?? "", err.details?.reason ?? "");
console.log("ratelimit:", res.headers.get("x-ratelimit-limit") ?? "n/a");

if (res.status === 400 && err.details?.reason === "insufficient_funds") {
  console.log("PASS: key accepted, no takerProof needed, quotes can target any taker wallet.");
} else if (res.status === 401) {
  console.log("FAIL: unauthorized —", err.message);
} else {
  console.log("UNEXPECTED — full error message:", err.message ?? JSON.stringify(body).slice(0, 300));
  if (body.data?.rfqId) {
    // A quote was actually issued for the empty wallet; release it so it doesn't hold a slot.
    await fetch(`https://api.textilecredit.com/v2/rfq/${body.data.rfqId}/cancel`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "x-rfq-claim": body.data.claimToken ?? "" },
    });
    console.log("Released the issued quote.");
  }
}

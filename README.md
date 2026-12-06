# Paysworn

**Paysworn pays the people you owe exact pesos, rupiah or naira, on time, at the best Textile price inside the pay window.** The money stays in your own dollar wallet. Each payment runs under a mandate the payee can check onchain, with agent keys that can't pay anyone else.

**Live on Celo mainnet: https://paysworn.vercel.app** (app at [/app/](https://paysworn.vercel.app/app/), proof page at [/proof/](https://paysworn.vercel.app/proof/)) · agent service https://paysworn-agent.onrender.com · ERC-8004 agent [#10258](https://celoscan.io/tx/0xa94b9c95d014bd82b0700699249b59b1bb19186da05d2d67f2bffa4f4b18998f) · PayeeLock [`0x67cf…7ba3`](https://celoscan.io/address/0x67cfb876be035437816a01e1522d6813d7237ba3)

Paysworn is built on Celo for the **Agents Open for Business** hackathon and enters two tracks: **Stablecoin Corridors (Textile FX)** and **Altana Smart Agentic Wallets**.

> **Status (1 Dec 2026):** the product runs end to end on **Celo Sepolia**, behind a designed public site (landing page, onboarding app, payee proof page): browser onboarding with a passkey wallet, the always-on multi-tenant agent, pay-window conversion at live Textile prices, payment, receipts, and an in-app revoke that stops the agent. Every step is evidenced onchain (see [`docs/REHEARSAL.md`](docs/REHEARSAL.md)). The **Textile mainnet integration** is built and checked against the live API without spending funds. The **mainnet run** is next ([`docs/MAINNET-RUNBOOK.md`](docs/MAINNET-RUNBOOK.md)). This README is updated as mainnet evidence lands.

---

## The problem

Paying someone in another currency every week or month (a parent's upkeep, an assistant's wage, a landlord, a contractor) means stacked fees and a manual trade each time. Across Sub-Saharan Africa, sending $200 costs **8.78% on average** (World Bank, Remittance Prices Worldwide, Q1 2025). On Celo, Textile FX converts USD₮ to local stablecoins at a **2 bps** fee. What's missing is a way to hand that recurring job to an agent **without handing it your money**.

## What Paysworn does

1. **You keep your dollars in your own wallet.** It's an Altana smart wallet (EIP-7702), so your existing address becomes the account.
2. **You set a pact:** pay this person exactly this much local currency, at most this often, until this date. The pact lives onchain in **PayeeLock**.
3. **You grant two narrow agent keys:**
   - **Converter** may only fill Textile FX quotes (`executeBatch` on Textile's reactor), within an onchain per-period cap on USD₮.
   - **Payer** may only call `PayeeLock.pay(pactId)`, within an onchain per-period cap on the local token.

   The agent service generates both keys and keeps them sealed. Your browser only ever sees their public keys. Before taking over, the agent **verifies the whole setup onchain**.
4. **The agent picks its moment.** When a payment falls due, it watches live Textile exact-output prices through your **pay window**. It uses the optimal-stopping rule: observe the first 1/e (about 37%), then convert at the first rate at least as good as the best seen. A deadline fallback means a payment is never late because of the rate rule, and your own target and floor rates always win. It converts **only the shortfall**, then pays. Before spending, it checks every limit (caps, budgets, balance, fees, quote expiry). If one fails, it stops and says why instead of sending a transaction that would fail.
5. **Every payment gets a receipt.** It shows the rate achieved against an independent market reference and against what you used to pay. Paying through Textile has been **+5.7% more naira per dollar** than the official mid-market rate in our tests.
6. **The payee can verify the mandate.** The [proof page](site/proof/) reads the pact, the agent keys, what each key may call, its remaining cap, the approved budget and the payment history, all straight from the chain.
7. **You can stop it in one transaction.** "Stop payments" in the app revokes the Payer key. The agent stops, and the payee's proof page says so.

```mermaid
flowchart LR
  subgraph W["Payer's own wallet (Altana, EIP-7702)"]
    USDT[USD₮] --> LOCAL[cNGN / IDRX / wARS / wBRL]
  end
  C["Converter key<br/>only: Textile executeBatch<br/>cap: USD₮/day"] -- exact-output RFQ --> R["Textile FX reactor"]
  R -- swaps --> W
  P["Payer key<br/>only: PayeeLock.pay(pactId)<br/>cap: local/day"] --> L["PayeeLock<br/>fixed payee · amount · interval · expiry"]
  L -- pulls from W, pays --> Y["Payee"]
  Y -. reads chain .-> PP["Proof page (no backend)"]
```

## Components

| Part | What it is |
|---|---|
| `site/` | The public site (Vite, multi-page, one design system): landing page at `/`, onboarding app at `/app/`, payee proof page at `/proof/`. Light and dark themes, self-hosted fonts, works down to 320px |
| `site/app/` | Onboarding app. Passkey wallet create and recover, funding with a QR code, the pact form with live Textile quotes, a live pact certificate, the mandate review, resumable signing, a live agent timeline, receipts, and Stop payments (fee quoted before any signature) |
| `src/service/` | Always-on agent service (Hono + libSQL: a local SQLite file in development, hosted Turso in production). Session keys are AES-256-GCM sealed and row-bound; a one-time registration token plus onchain verification gates every registration; a scheduler with error back-off; an event log and signed webhooks |
| `src/engine.ts` | Pure decision engine: pay window, optimal stopping, owner target and floor, every limit. Fully unit-tested |
| `src/agent.ts` | Snapshot → decide → act, with firm quotes re-checked against the same limits before sending |
| `src/textile.ts` | Textile RFQ v2 venue (live partner key) with quote guards |
| `src/onboard.ts` | Onboarding logic shared by the app and the end-to-end test |
| `contracts/PayeeLock.sol` | Fixes payee, amount, interval and expiry onchain; holds no funds |
| `site/proof/` | Payee proof page: chain reads only, no backend. Warns when a link points at a contract other than the official PayeeLock |

## Why this needs both sponsors

- **Textile FX** gives an exact-output RFQ (`buyAmount` set to the exact amount owed), maker-signed and bound to the payer's own wallet as taker. With a live partner key, no wallet signature is needed per quote, so the taker can be a smart wallet.
- **Altana** gives standing authority that's narrow, capped, expiring, revocable and **readable onchain**. Paysworn uses both halves of "permissions you can prove": the chain enforces the limits, and the payee can read them.

## Security model, tested onchain

Every attack below was run against the live Celo Sepolia deployment. Details and transaction links are in [`docs/REHEARSAL.md`](docs/REHEARSAL.md).

| Attempt | Result |
|---|---|
| Leaked Payer key calls `transfer(attacker)` | Stopped: `call_not_permitted` |
| Leaked Payer key calls `approve(attacker, max)` | Stopped: `call_not_permitted` |
| Converter key calls `PayeeLock.pay` (wrong role) | Stopped: `call_not_permitted` |
| Converter key converts past its daily cap | Stopped: the account's own `ExceededSpendLimit` |
| Payer key keeps acting after a revoke | Stopped: the key is no longer held by the account |
| Attacker balance after all attempts | **0** |

Design choices behind this:
- **Sessions never hold `approve`.** The owner sets bounded allowances, which also act as lifetime caps, and revoking a session can't leave a stray allowance behind.
- **PayeeLock fixes the payee.** Altana allowlists restrict which contract and function a key may call, but not the arguments. PayeeLock closes that gap: the Payer key can only ever pay the right person the right amount, on schedule.
- **Two independent caps on every conversion.** We verified that the Altana account counts tokens an allowlisted contract pulls (the reactor's `transferFrom`) against the session's spend cap, and the owner's allowance bounds it too.
- **The Textile venue refuses any quote that doesn't match what the Converter key may do:** a different target, spender, selector, value, chain or taker, a short output, or too little time before expiry.

## Hackathon requirements

| Requirement | Status |
|---|---|
| ERC-8004 identity | ✅ **Mainnet agent #10258** ([tx](https://celoscan.io/tx/0xa94b9c95d014bd82b0700699249b59b1bb19186da05d2d67f2bffa4f4b18998f), tagged) · testnet agent #1207 ([tx](https://celo-sepolia.blockscout.com/tx/0xaa93b09cb4452d96a6b792f60459875896f011cef7c85c3c665a29bc0a1cf046)) |
| PayeeLock on mainnet | ✅ [`0x67cf…7ba3`](https://celoscan.io/address/0x67cfb876be035437816a01e1522d6813d7237ba3) ([deploy tx](https://celoscan.io/tx/0x639d8317c5b77baa65235eba51587012a40158fd5937ce391add5d91a509f35e), tagged; runtime bytecode verified identical to the tested build) |
| Attribution tag `celo_5dd113c1f89b` on every tx | ✅ Built in where clients are created. Verified with `verifyTx` on plain txs, contract creations and Altana relay intents (`altana,celo_5dd113c1f89b`) |
| **Corridors:** tagged Textile FX conversion in a listed corridor, in the product flow | ✅ Mainnet USD₮ → cNGN, exact output ₦1,600: [conversion 1](https://celoscan.io/tx/0x642e348348ba6322504bc6e5f5633a067342b292ef63439e9eb9d6497ffe2be2) (+6.14% vs official), [conversion 2](https://celoscan.io/tx/0x6acf840e2b7d6f9fe51e3c31620f03d071a7ea5273e2071da40fcb3a0805cc31) (+6.74%) |
| **Corridors:** local stablecoin reaches a recipient outside the team | ✅ Mainnet: [₦1,600 → `0xB41f…Ee31`](https://celoscan.io/tx/0x95531889a8ebf4011abfd7a2e327f3407b4239a0a4144b93cb80c797ce44b281), [₦1,600 → `0xE36f…0942`](https://celoscan.io/tx/0x983afc65908bab773fdb4d5756805e61a1bf8112c13fe954998ed0945a8dcafa) |
| **Altana:** agent acts from an Altana wallet on Celo mainnet | ✅ Mainnet: passkey wallet `0x8f4A…6a65`; owner intents and the agent's conversions and payments, all tagged (`docs/SUBMISSION.md`) |
| **Altana:** session key with spend cap, allowlist and expiry, shown in demo | ✅ Two sessions, each with all three |
| **Altana:** revoke tx and the agent being stopped | ✅ Mainnet [revoke](https://celoscan.io/tx/0xef1cb9cb9bf55e2815b0e2844400bb582eb695ce6707b4c7407acd089d2dfd7f): the agent logged "stopped: the owner revoked the Payer key", and the proof page reads "Agent stopped" |

## Named user

**Ernest Amachree (payer) and Psalm (payee).** Ernest keeps dollars (USD₮) in his own passkey wallet on Celo mainnet. He owed Psalm, who runs a shop, for a new remote, priced in naira. Psalm agreed to be named here. Instead of buying naira and sending it by hand, he set up a Paysworn pact: ₦1,600 to Psalm's Celo wallet `0xE36f3B98e8f4D18d81924FD977DC52dcee1F0942`.

- **How it went.** Ernest first set the pact up for a different recipient, who then couldn't take part (that pact's one payment, ₦1,600, reached them). He used **Change who you pay** to point it at Psalm in one passkey signature. The agent kept its keys, so there were no new key fees; the network fee was about $0.01, paid in CELO. Within seconds the agent bought exactly ₦1,600 through Textile FX and [paid Psalm](https://celoscan.io/tx/0x983afc65908bab773fdb4d5756805e61a1bf8112c13fe954998ed0945a8dcafa) (6 Dec 2026, 00:22 UTC).
- **What it cost.** **$1.0977**, all fees included, at **₦1,457.55 per dollar**. That's **+6.74%** more naira per dollar than the official mid-market rate (₦1,365.57, from open.er-api at the time). Buying the same ₦1,600 at the official rate would have cost $1.1717, so Ernest spent **$0.074 less (6.3%)**. ([conversion](https://celoscan.io/tx/0x6acf840e2b7d6f9fe51e3c31620f03d071a7ea5273e2071da40fcb3a0805cc31))
- **Against a typical way of sending money.** Sending $200 to Sub-Saharan Africa through traditional channels costs **8.78%** on average (World Bank, Remittance Prices Worldwide, Q1 2025). At that cost, the same ₦1,600 would have taken about **$1.27**. Paysworn's **$1.10** is about **$0.18 (13.9%) less**. The benchmark is for $200 transfers; for a payment this small, fixed fees usually make traditional channels cost more, not less, so this comparison flatters them.
- **What Psalm can check.** The [proof page for pact #1](https://paysworn.vercel.app/proof/?pact=1) shows the payment, the fixed payee and amount, and the agent's limits. Ernest then pressed **Stop payments**, so it now also shows that the agent is stopped ([revoke](https://celoscan.io/tx/0xef1cb9cb9bf55e2815b0e2844400bb582eb695ce6707b4c7407acd089d2dfd7f)).

The receipt measures against the official mid-market rate. The 8.78% comparison applies a published regional benchmark the same way Paysworn's receipts apply a payer's own baseline (cost at the official rate × 1.0878); it is not Ernest's personal cost.

## Try it

**Local rehearsal on testnet (for development only; the public site and hosted agent are Celo mainnet only)** needs Node 22+, Foundry and a `.env` copied from `.env.example`:

```bash
npm install
cd contracts && forge install foundry-rs/forge-std --no-git && forge test && forge build && cd ..
node scripts/gen-wallets.mjs --testnet          # testnet keys, written only to .env
node --env-file=.env scripts/claim-sepolia.mjs 2 # needs CELO_FAUCET_API_KEY (faucet.celo.org/keys)
export PAYSWORN_NETWORK=testnet
npx tsx --env-file=.env scripts/tag-smoke.ts
npx tsx --env-file=.env scripts/register-agent.ts
npx tsx --env-file=.env scripts/deploy-testnet.ts
npx tsx --env-file=.env scripts/rehearsal/01-setup.ts
npx tsx --env-file=.env scripts/rehearsal/02-grant-sessions.ts
npx tsx --env-file=.env scripts/rehearsal/03-cycle.ts
npx tsx --env-file=.env scripts/rehearsal/04-redteam.ts
npx tsx --env-file=.env scripts/rehearsal/05-revoke.ts
```

**Agent service and onboarding app (testnet):** set `PAYSWORN_MASTER_KEY` in `.env` to 64 hex characters (it seals session keys), then:

```bash
PAYSWORN_NETWORKS=testnet npm run service      # API + scheduler on 127.0.0.1:5181
npm run site:dev                                # site on http://127.0.0.1:5182 (app at /app/, proof page at /proof/)
npx tsx --env-file=.env scripts/e2e-onboard.ts  # or: a scripted new user, end to end
```

On testnet the app offers "Get test funds", plus a clearly labelled temporary in-memory wallet for browsers without passkeys.

**Proof page:** with `npm run site:dev` running, open `http://127.0.0.1:5182/proof/?net=testnet&pact=7` (a pact the agent paid and the owner then stopped).

**Tests:** `npm run typecheck && npm test` (53 unit tests) and `cd contracts && forge test` (17, including fuzzing).

**Site build (Vercel):** `npm run build:site` produces `dist/`: the landing page at `/`, the app at `/app/` and the proof page at `/proof/`. Contract addresses are compiled in from `deployments/*.json`. Old proof links of the form `/?net=…&pact=…` redirect to `/proof/`.

**Hosting (free):** the agent service runs on a free Render web service, deployed from this repo by `node --env-file=.env scripts/render-deploy.mjs`. Free instances have no persistent disk, so state lives in a free hosted libSQL database (Turso, `PAYSWORN_DB=libsql://…`). The service pings its own health URL every 10 minutes so it isn't idled. The site on Vercel reaches it through the build-time `VITE_API_BASE`. Faucet rate limits key on `CF-Connecting-IP`: on Render, the first `X-Forwarded-For` entry can be spoofed by the client, while Render's Cloudflare edge overwrites `CF-Connecting-IP` (tested).

**Mainnet:** follow [`docs/MAINNET-RUNBOOK.md`](docs/MAINNET-RUNBOOK.md).

## Repo layout

```
site/        landing page, onboarding app, payee proof page (Vite, shared design system)
contracts/   PayeeLock (+ testnet-only mocks), Foundry tests: 17 passing incl. fuzzing
src/         engine, agent, Textile venue, Altana wiring, receipts, reference rates, onboarding
src/service/ agent service: API, scheduler, sealed storage, onchain verifier
test/        53 unit tests (Vitest)
scripts/     identity, deploys, rehearsal steps 01–06, e2e onboarding, site build
agent/       ERC-8004 registration file and logo
docs/        rehearsal evidence, mainnet runbook, demo script, submission, Altana reviews
deployments/ addresses and key-free session records
```

## Findings for sponsors

These came out of building Paysworn and are documented and reproducible in [`docs/REHEARSAL.md`](docs/REHEARSAL.md), with drafted product reviews in [`docs/ALTANA-REVIEWS.md`](docs/ALTANA-REVIEWS.md):
1. Altana session **grant and revoke transactions don't carry the app's attribution code**, while `execute` intents do.
2. A **plain CELO transfer that carries an ERC-8021 suffix reverts** once a wallet is an Altana (EIP-7702) account (`0x3c10b94e`). Apps that tag every transaction can't fund Altana wallets with native CELO.
3. viem's **`deployContract` bypasses `withAttribution`**, so creation transactions go out untagged unless they're sent via `sendTransaction`.
4. Every Altana session also receives an **"any function" permission on `0xcb5c…62b9`**, added by the relay. Its purpose isn't documented in the SDK; to be confirmed with Altana.

---

Secrets (wallet keys, session keys, API keys) live only in a local `.env` and are never committed.

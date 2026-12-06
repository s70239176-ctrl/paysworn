# Paysworn

**Paysworn pays the people you owe exact local currency, on time, from your own dollar wallet, under limits the chain enforces. The agent never holds your money, and the person you pay can check every promise on Celo.**

**▶ [Watch the 2:19 demo](https://youtu.be/wJJI7H0adrc)** · **[Try it live at paysworn.vercel.app](https://paysworn.vercel.app)** · [Psalm's proof page](https://paysworn.vercel.app/proof/?pact=1) · [Submission post on X](https://x.com/stunnerr101/status/2129715586444013910)

Built for the **Agents Open for Business** hackathon on Celo · Tracks: **Stablecoin Corridors (Textile FX)** and **Altana Smart Agentic Wallets** · **Live on Celo mainnet** · ERC-8004 agent **#10258** · Self Agent ID **#290**

**Judges, start here:** watch the [2:19 demo](https://youtu.be/wJJI7H0adrc), then open [Psalm's proof page](https://paysworn.vercel.app/proof/?pact=1). It reads a real mainnet pact straight from the chain: who pays him, how much, the agent's onchain limits, the payment he received, that the payer has since stopped the agent, and that the agent is backed by a Self-verified human. No wallet needed.

![paysworn.vercel.app: the landing page, with a live Textile FX quote](docs/screenshots/landing.png)

---

## Four verbs, no wallet needed

| Verb | Try it | What you see |
|---|---|---|
| **Verify** | [paysworn.vercel.app/proof/?pact=1](https://paysworn.vercel.app/proof/?pact=1) | A real mainnet pact read from the chain: fixed payee and amount, each agent key's limits, the payment history, "Agent stopped" after the payer's revoke, and the Self check on the agent |
| **Quote** | [the live quote API](https://paysworn-agent.onrender.com/api/v1/rates?network=mainnet&local=wARS&amount=1500) (swap `wARS` for `cNGN`, `IDRX` or `wBRL`) | A live Textile FX exact-output quote: dollars needed for an exact local amount, every fee included, against the official rate |
| **Audit** | [the conversion](https://celoscan.io/tx/0x6acf840e2b7d6f9fe51e3c31620f03d071a7ea5273e2071da40fcb3a0805cc31) and [the payment](https://celoscan.io/tx/0x983afc65908bab773fdb4d5756805e61a1bf8112c13fe954998ed0945a8dcafa) | Psalm's ₦1,600 on Celoscan: bought at Textile, paid through PayeeLock 5 seconds later, both carrying the ERC-8021 tag `celo_5dd113c1f89b` |
| **Ask** | [Self Agent ID #290](https://agent-api.self.xyz/api/agent/info/42220/290) | Paysworn's agent is backed by one passport-verified human (over 18, OFAC-screened, nationality not disclosed), proof fresh until Dec 2027 |

### More to explore

- **The app:** [paysworn.vercel.app/app/](https://paysworn.vercel.app/app/). Create a passkey wallet, write a pact with a live quote, read the mandate, sign, and watch the agent work. Real funds on mainnet; a pact needs about $1.03 of USD₮ plus CELO for key setup.
- **The agent's config:** [paysworn-agent.onrender.com/api/v1/config](https://paysworn-agent.onrender.com/api/v1/config)
- **The agent's ERC-8004 card:** [`agent/registration.mainnet.json`](agent/registration.mainnet.json)

## The problem

Paying someone in another currency means a manual trade and stacked fees every time. Sending $200 to Sub-Saharan Africa costs **8.78% on average** (World Bank, Remittance Prices Worldwide, Q1 2025), and the recipient gets roughly what you meant. On Celo, Textile FX converts USD₮ into local stablecoins at an exact output for a **2 bps** fee. What was missing is a way to hand that job to an agent **without handing it your money**, in a form the person being paid can check.

## What Paysworn does

1. **Your dollars stay in your own wallet.** It's an Altana smart wallet on Celo, unlocked with a passkey. No seed phrase, no extension.
2. **You write a pact:** pay this person exactly this much naira, rupiah, Argentine pesos or Brazilian reais, at most this often, until this date. The pact lives onchain in **PayeeLock**, which fixes the payee and the amount. Nobody can change them, the agent included.
3. **You grant two narrow agent keys:** a **Converter** that may only fill Textile FX quotes into your own wallet, and a **Payer** that may only call `PayeeLock.pay(pactId)`. Each has an onchain spending cap and an end date. Three passkey taps set it all up.
4. **The agent picks its moment.** When a payment falls due, it watches live Textile exact-output quotes through your **pay window** (observe the first 37%, then take the first rate at least as good as the best seen, with a deadline fallback), converts only the shortfall and pays. Before spending it checks every limit; if one fails, it stops and says why.
5. **Every payment gets a receipt** against the official mid-market rate and against what you used to pay.
6. **The payee verifies, no trust needed.** The proof page reads the pact, the keys and their limits, the funding, the history, and the agent's Self Agent ID straight from Celo.
7. **You stay in charge.** Change who you pay in one signature (the agent keeps its keys), or press **Stop payments**: one transaction revokes the Payer key, the agent stops, and the payee's page says so.

## Why the Celo primitives are essential

- **Textile FX** gives an **exact-output** RFQ: `buyAmount` is the exact amount owed, the quote is maker-signed and bound to the payer's own wallet as taker. That's what makes "exactly ₦1,600" a promise rather than an estimate. Four corridors are live in the app: cNGN, IDRX, wARS, wBRL.
- **Altana** gives standing authority that is **narrow, capped, expiring, revocable and readable onchain**. Paysworn uses both halves: the chain enforces the limits, and the payee can read them.
- **PayeeLock** closes the gap Altana allowlists leave open: they restrict which function a key may call, not its arguments. PayeeLock fixes the arguments, so the Payer key can only ever pay the right person the right amount, on schedule.
- **ERC-8021 and ERC-8004** make the agent's work attributable and its identity public; **Self Agent ID** ties that identity to one real, unique human.

## Architecture

### System overview

```mermaid
flowchart LR
  subgraph W["Payer's own wallet (Altana, EIP-7702, passkey)"]
    USDT[USD₮] --> LOCAL[cNGN / IDRX / wARS / wBRL]
  end
  C["Converter key<br/>only: Textile executeBatch<br/>cap: USD₮/day · expires"] -- exact-output RFQ --> R["Textile FX reactor"]
  R -- swaps --> W
  P["Payer key<br/>only: PayeeLock.pay(pactId)<br/>cap: local/day · expires"] --> L["PayeeLock<br/>fixed payee · amount · interval · expiry"]
  L -- pulls from W, pays --> Y["Payee"]
  A["Paysworn agent service<br/>(Render, always on)"] -. holds sealed .-> C
  A -. holds sealed .-> P
  Y -. reads chain .-> PP["Proof page<br/>(no backend)"]
  PP -. reads .-> S["Self Agent ID registry<br/>agent #290"]
```

### Who holds which key

| Key | Held by | May | May not |
|---|---|---|---|
| **Owner passkey** (P-256) | The payer's device (secure enclave), never leaves it | Create and cancel pacts, grant and revoke agent keys, set token allowances | — |
| **Converter key** | Paysworn's agent service, AES-256-GCM sealed and bound to its row | Fill Textile FX quotes into the payer's own wallet, up to its USD₮ cap per period, until it expires | Transfer, approve, call PayeeLock, touch any other contract |
| **Payer key** | Paysworn's agent service, sealed the same way | Call `PayeeLock.pay(pactId)` for one pact, up to its local-currency cap per period, until it expires | Pay anyone else, change the amount, transfer, approve |
| **Agent identity keys** (ERC-8004 owner, Self Agent ID #290) | The operator, in `.env` | Prove who the agent is | Touch any payer's funds |
| **Payee** | Nothing | Read everything on the proof page | — |

The payer's browser only ever sees the agent keys' public halves. Before the agent takes over a pact, it verifies the whole setup onchain: the pact, both keys, their call permissions, caps and expiries.

### One payment, end to end

```mermaid
sequenceDiagram
  participant S as Scheduler (agent service)
  participant T as Textile FX
  participant W as Payer's Altana wallet
  participant L as PayeeLock
  participant Y as Payee
  S->>L: pact due? (interval, expiry, payments left)
  S->>T: exact-output quote: buy ₦1,600 with USD₮
  T-->>S: maker-signed quote, taker = payer's wallet
  S->>S: check caps, budget, balance, fees, quote expiry
  S->>W: Converter key: execute(Textile executeBatch) [tagged]
  W->>T: USD₮ in, exactly ₦1,600 cNGN out
  S->>W: Payer key: execute(PayeeLock.pay(1)) [tagged]
  W->>L: pay(1)
  L->>Y: ₦1,600 to the fixed payee
  S->>S: receipt: rate vs official, cost vs baseline
```

### Stop and change payee

- **Stop payments:** one owner transaction revokes the Payer key. At its next check the agent sees the key gone, logs "stopped: the owner revoked the Payer key" and stops; the proof page shows **Agent stopped**.
- **Change who you pay:** one passkey signature batches `cancelPact(old)` with a new pact for the new payee. The agent re-verifies onchain and keeps its existing keys, so no new key fees.

## Safety

Every attack below was run against a live deployment ([`docs/REHEARSAL.md`](docs/REHEARSAL.md) has the transaction links).

| Attempt | Result |
|---|---|
| Leaked Payer key calls `transfer(attacker)` | Stopped: `call_not_permitted` |
| Leaked Payer key calls `approve(attacker, max)` | Stopped: `call_not_permitted` |
| Converter key calls `PayeeLock.pay` (wrong role) | Stopped: `call_not_permitted` |
| Converter key converts past its daily cap | Stopped: the account's own `ExceededSpendLimit` |
| Payer key keeps acting after a revoke | Stopped: the key is no longer held by the account |
| Attacker balance after all attempts | **0** |

- **Agent keys never hold `approve`.** The owner sets bounded allowances, which double as lifetime caps; revoking a key can't leave a stray allowance behind.
- **Two independent caps on every conversion:** the Altana session cap (which counts tokens the reactor pulls) and the owner's allowance.
- **The Textile venue refuses any quote that doesn't match what the Converter key may do:** a different target, spender, selector, value, chain or taker, a short output, or too little time before expiry.
- **The proof page warns** when a link points at a contract other than the official PayeeLock.

## Live on mainnet

| Requirement | Evidence |
|---|---|
| ERC-8004 identity | Agent **#10258** ([registration tx](https://celoscan.io/tx/0xa94b9c95d014bd82b0700699249b59b1bb19186da05d2d67f2bffa4f4b18998f), tagged) |
| Self Agent ID (recommended) | Agent **#290**, passport-verified, proof fresh until 2027-12-06 ([Self record](https://agent-api.self.xyz/api/agent/info/42220/290)); read live by the proof page from registry `0xaC3D…5944` ([`site/proof/main.ts`](site/proof/main.ts)) |
| PayeeLock | [`0x67cf…7ba3`](https://celoscan.io/address/0x67cfb876be035437816a01e1522d6813d7237ba3) ([deploy tx](https://celoscan.io/tx/0x639d8317c5b77baa65235eba51587012a40158fd5937ce391add5d91a509f35e), tagged; runtime bytecode identical to the tested build) |
| Attribution tag `celo_5dd113c1f89b` | On every conversion, payment and owner intent; checked with `verifyTx` (Altana intents carry `altana,celo_5dd113c1f89b`) |
| **Corridors:** tagged Textile FX conversion in the product flow | USD₮ → cNGN, exact output ₦1,600: [conversion 1](https://celoscan.io/tx/0x642e348348ba6322504bc6e5f5633a067342b292ef63439e9eb9d6497ffe2be2) (+6.14% vs official), [conversion 2](https://celoscan.io/tx/0x6acf840e2b7d6f9fe51e3c31620f03d071a7ea5273e2071da40fcb3a0805cc31) (+6.74%) |
| **Corridors:** local stablecoin reaches a recipient outside the team | [₦1,600 → `0xB41f…Ee31`](https://celoscan.io/tx/0x95531889a8ebf4011abfd7a2e327f3407b4239a0a4144b93cb80c797ce44b281), [₦1,600 → Psalm `0xE36f…0942`](https://celoscan.io/tx/0x983afc65908bab773fdb4d5756805e61a1bf8112c13fe954998ed0945a8dcafa) |
| **Altana:** agent acts from an Altana wallet | Passkey wallet `0x8f4A…6a65`: owner intents, conversions and payments, all tagged |
| **Altana:** session key with spend cap, allowlist and expiry | Two keys, each with all three, shown in the demo and on the proof page |
| **Altana:** revoke, and the agent stops | [Revoke tx](https://celoscan.io/tx/0xef1cb9cb9bf55e2815b0e2844400bb582eb695ce6707b4c7407acd089d2dfd7f): the agent logged "stopped: the owner revoked the Payer key"; the proof page reads "Agent stopped" |

### Check it yourself

```bash
# Self Agent ID: verified, passport strength, proof fresh
curl https://agent-api.self.xyz/api/agent/info/42220/290
# A live exact-output quote: dollars needed for exactly 1,500 Argentine pesos
curl "https://paysworn-agent.onrender.com/api/v1/rates?network=mainnet&local=wARS&amount=1500"
# The ERC-8021 tag on any Paysworn transaction
npx tsx scripts/verify-tags.ts 0x6acf840e2b7d6f9fe51e3c31620f03d071a7ea5273e2071da40fcb3a0805cc31
```

## Named user

**Ernest Amachree (payer) and Psalm (payee).** Psalm runs a shop; Ernest owed him for a new remote, priced in naira, and keeps his money in dollars in his own passkey wallet. Psalm agreed to be named.

- **How it went.** Ernest first set the pact up for a different recipient, who then couldn't take part (that pact's one payment, ₦1,600, reached them). He used **Change who you pay** to point it at Psalm in one passkey signature. Within seconds the agent bought exactly ₦1,600 through Textile FX and [paid Psalm](https://celoscan.io/tx/0x983afc65908bab773fdb4d5756805e61a1bf8112c13fe954998ed0945a8dcafa) (6 Dec 2026, 00:22 UTC).
- **What it cost.** **$1.0977**, all fees included, at **₦1,457.55 per dollar**: **+6.74%** more naira per dollar than the official mid-market rate (₦1,365.57). At the official rate the same ₦1,600 would have cost $1.1717, so Ernest spent **$0.074 less (6.3%)**.
- **Against a typical way of sending money.** At the 8.78% regional average (World Bank RPW, Q1 2025), ₦1,600 would have taken about **$1.27**. Paysworn's **$1.10** is about **$0.18 (13.9%) less**. The benchmark is for $200 transfers; at this size fixed fees usually make traditional channels cost more, so the comparison flatters them.
- **What Psalm can check.** [His proof page](https://paysworn.vercel.app/proof/?pact=1) shows the payment, the fixed payee and amount, the agent's limits, and, since Ernest then pressed **Stop payments**, that the agent is stopped ([revoke](https://celoscan.io/tx/0xef1cb9cb9bf55e2815b0e2844400bb582eb695ce6707b4c7407acd089d2dfd7f)).

## What's real and what's simulated

- **Real, on Celo mainnet:** every transaction, address and figure in this README; the Textile FX quotes and conversions; Psalm's payment; the payee change; the revoke; the ERC-8004 and Self Agent ID registrations; the hosted agent (Render) and site (Vercel).
- **Rehearsed on Celo Sepolia, not repeated on mainnet:** the red-team attacks in [Safety](#safety) and a full pay-window wait. Mainnet pacts so far used "pay when due"; the pay-window strategy runs on the same code path and is covered by unit tests.
- **Mocks:** only in contract tests (`contracts/test/MockReactor.t.sol`). The public site and hosted agent are mainnet only.
- **Known limits:** Textile's minimum is $1 per conversion, so the app requires $1.03; the agent service runs on a free Render instance kept awake by a self-ping; all payments so far are small, from one payer.

## Tech stack

| Layer | Built with |
|---|---|
| Wallet | Altana SDK 1.2 (EIP-7702 passkey smart wallets, session keys, relay) |
| FX | Textile FX RFQ v2 (exact output), USD₮ → cNGN / IDRX / wARS / wBRL |
| Contract | Solidity 0.8, Foundry (PayeeLock, 17 tests including fuzzing) |
| Agent service | TypeScript, Hono, libSQL (Turso), viem, `@celo/attribution-tags`, Render |
| Site | Vite multi-page (landing, app, proof page), lucide icons, self-hosted Fraunces / Instrument Sans / Geist Mono, Vercel |
| Identity | ERC-8004 registry, Self Agent ID (`@selfxyz/agent-sdk`) |

## Run it locally

Needs Node 22+, Foundry and a `.env` copied from `.env.example`.

```bash
npm install
npm run typecheck && npm test                 # 62 unit tests (Vitest)
cd contracts && forge install foundry-rs/forge-std --no-git && forge test && cd ..
npm run service                               # agent service: API + scheduler on 127.0.0.1:5181 (needs PAYSWORN_MASTER_KEY)
npm run site:dev                              # site on http://127.0.0.1:5182 (app at /app/, proof page at /proof/)
```

A full testnet rehearsal (wallets, faucet, identity, deploy, setup, grants, a cycle, the red team, the revoke) is scripted in `scripts/rehearsal/01–05`; see [`docs/REHEARSAL.md`](docs/REHEARSAL.md).

## Deploying

- **Site (Vercel):** `npm run build:site` builds `dist/` (landing at `/`, app at `/app/`, proof page at `/proof/`). Contract addresses compile in from `deployments/*.json`.
- **Agent service (Render, free):** `node --env-file=.env scripts/render-deploy.mjs`. State lives in hosted libSQL (Turso); the service pings its own health URL every 10 minutes so it isn't idled. Rate limits key on `CF-Connecting-IP`, which Render's Cloudflare edge overwrites.
- **Mainnet:** [`docs/MAINNET-RUNBOOK.md`](docs/MAINNET-RUNBOOK.md). **Self Agent ID:** `node scripts/self-register.mjs` (shows a QR for the Self app; writes the agent key only to `.env`).

## Repository map

```
site/          landing page, onboarding app (site/app), payee proof page (site/proof), shared design system
src/           decision engine, agent, Textile venue, Altana wiring, receipts, reference rates, onboarding
src/service/   agent service: API, scheduler, sealed key storage, onchain verifier
contracts/     PayeeLock + Foundry tests (17, including fuzzing)
test/          62 unit tests (Vitest)
scripts/       identity (ERC-8004, Self), deploys, rehearsal 01–05, end-to-end tests, read-only mainnet checks
deployments/   mainnet addresses, Self agent record, key-free session records
agent/         ERC-8004 registration card, logo, share image (also the site's public folder)
docs/          rehearsal evidence, mainnet runbook, submission, Altana reviews, screenshots
```

## Findings for sponsors

Reproducible in [`docs/REHEARSAL.md`](docs/REHEARSAL.md), with drafted reviews in [`docs/ALTANA-REVIEWS.md`](docs/ALTANA-REVIEWS.md):

1. Altana session **grant and revoke transactions don't carry the app's attribution code**, while `execute` intents do.
2. A **plain CELO transfer carrying an ERC-8021 suffix reverts** once a wallet is an Altana (EIP-7702) account (`0x3c10b94e`).
3. viem's **`deployContract` bypasses `withAttribution`**; creation transactions need `sendTransaction`.
4. Every Altana session also gets an **"any function" permission on `0xcb5c…62b9`**, added by the relay and not documented in the SDK.
5. A **passkey wallet made on testnet can't be used on mainnet**: its EIP-7702 setup points at testnet-only contracts, so funds sent to it on mainnet are stranded until the relay knows the wallet. The app now refuses to show a funding address the mainnet relay doesn't recognise.

## Pre-existing work and credits

All of Paysworn was written during the hackathon, from 20 Nov 2026. It builds on: the Altana SDK, Textile FX's RFQ API, Celo's `@celo/attribution-tags`, the ERC-8004 registry, Self's `@selfxyz/agent-sdk`, viem, Hono, libSQL/Turso, Vite, lucide, Fontsource, `@noble/curves` (passkey key recovery), and, for the demo film, GSAP, edge-tts and ffmpeg. Exchange-rate references come from open.er-api; the remittance benchmark from the World Bank's Remittance Prices Worldwide.

Secrets (wallet keys, agent keys, API keys) live only in a local `.env` and are never committed.

## License

[MIT](LICENSE)

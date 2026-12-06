# Loops House submission: Paysworn

> `<…>` marks a fact that only exists after the mainnet run or user recruitment. **Never submit a placeholder or an estimate as fact.**

**Project:** Paysworn
**Tracks:** Stablecoin Corridors (Textile FX) · Altana Smart Agentic Wallets
**Repo:** https://github.com/s70239176-ctrl/paysworn
**Attribution tag:** `celo_5dd113c1f89b` (on every transaction Paysworn sends, including Altana relay intents)
**ERC-8004 agent:** mainnet **#10258** on `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` ([registration tx](https://celoscan.io/tx/0xa94b9c95d014bd82b0700699249b59b1bb19186da05d2d67f2bffa4f4b18998f)) (testnet rehearsal: #1207 on Celo Sepolia)
**Agent / operator wallet:** `0x2E87201e83796863Ee3e68700e2c3207C18cd69D` · **PayeeLock (mainnet):** [`0x67cfb876be035437816a01e1522d6813d7237ba3`](https://celoscan.io/address/0x67cfb876be035437816a01e1522d6813d7237ba3)
**Altana wallet(s):** payer passkey wallet [`0x8f4A37d585f03771f6A0538E5a33391936216a65`](https://celoscan.io/address/0x8f4A37d585f03771f6A0538E5a33391936216a65) (Celo mainnet), plus each user's own wallet (listed under Traction)
**Site:** https://paysworn.vercel.app · app https://paysworn.vercel.app/app/ · proof page https://paysworn.vercel.app/proof/ · agent service https://paysworn-agent.onrender.com (Celo mainnet only)
**Demo video:** `<link>`

## One-sentence value proposition
Paysworn pays the people you owe exact pesos, rupiah or naira, on time, from your own dollar wallet, converting at Textile's live price inside a pay window, with agent keys that can't pay anyone else and a mandate the payee can verify onchain.

## Named user and the job done
`<Name / business>` pays `<payee relationship>` `<amount, currency, frequency>`. Before Paysworn: `<their method>`, costing `<measured %>` and `<time per payment>`. With Paysworn: `<n>` payments so far. The receipts show `<+x% vs official rate>` and `<$ saved>` in total. *(The source of every figure: Paysworn's receipts and the user's own stated baseline.)*

## How it works (both tracks)
1. The payer keeps USD₮ in **their own Altana smart wallet**, which is passkey-protected and non-custodial.
2. One owner intent sets **bounded allowances** (lifetime caps) and creates a **PayeeLock** pact: fixed payee, amount, minimum interval and expiry, enforced onchain.
3. The owner grants **two session keys** to Paysworn's agent:
   - **Converter** may call only Textile's reactor `executeBatch`, with a USD₮ cap per period.
   - **Payer** may call only `PayeeLock.pay(pactId)`, with a local-token cap per period.
   - Both expire with the pact.
   - The agent generates the keys; only public keys ever reach the browser.
4. Before accepting, the agent **verifies all of it onchain**: keys present, the single allowed call, no token or wildcard permissions, caps present, the pact owned by the wallet.
5. Each payment: the agent watches **live Textile exact-output prices** through a pay window (optimal stopping: observe 1/e, then commit to the best so far, with a deadline fallback and the owner's own target and floor). It converts only the shortfall, then pays. Every transaction is a tagged relayed intent from the payer's wallet.
6. The payee's **proof page** reads everything from the chain. **"Stop payments"** revokes the Payer key in one transaction, and the agent stops.

## Hard requirements: evidence
| Requirement | Evidence |
|---|---|
| Tagged Textile FX conversion in a listed corridor, in the product flow | USD₮ → **cNGN**, exact output ₦1,600 each: [pact #0 conversion](https://celoscan.io/tx/0x642e348348ba6322504bc6e5f5633a067342b292ef63439e9eb9d6497ffe2be2) (1.10112 USD₮, +6.14% vs official) · [pact #1 conversion](https://celoscan.io/tx/0x6acf840e2b7d6f9fe51e3c31620f03d071a7ea5273e2071da40fcb3a0805cc31) (1.097729 USD₮, +6.74%). Tags verified with `verifyTx`: `["altana","celo_5dd113c1f89b"]` (`scripts/verify-tags.ts`) |
| Local stablecoin reaches a recipient outside the team | [₦1,600 → `0xB41f…Ee31`](https://celoscan.io/tx/0x95531889a8ebf4011abfd7a2e327f3407b4239a0a4144b93cb80c797ce44b281) (pact #0) · [₦1,600 → `0xE36f…0942`](https://celoscan.io/tx/0x983afc65908bab773fdb4d5756805e61a1bf8112c13fe954998ed0945a8dcafa) (pact #1, after a payee change). Both tagged |
| Agent acts from an Altana wallet on Celo mainnet | Wallet `0x8f4A…6a65`. Owner intents: [pact #0 setup](https://celoscan.io/tx/0x40e91ac94969c1707b74f532539085068f488b2d6578371b2f3d97633dee58f7) and [change payee: cancel #0 + create #1](https://celoscan.io/tx/0x79ab73bfe78d074613507ab76311698cb0f4e8322af1c90552cb520800934c7d). Agent intents: the two conversions and two payments above, all tagged |
| Session key with spend cap, allowlist and expiry, shown in demo | demo 1:05–1:35; onchain via `canExecutePackedInfos` / `spendInfos` |
| Revoke tx and the agent stopped | [Payer key revoked](https://celoscan.io/tx/0xef1cb9cb9bf55e2815b0e2844400bb582eb695ce6707b4c7407acd089d2dfd7f) from the app's Stop payments (00:37 UTC, 6 Dec). The agent logged "stopped: the owner revoked the Payer key" at its next check (00:42 UTC), and the payee's [proof page](https://paysworn.vercel.app/proof/?pact=1) reads "The payer has stopped the agent". The wallet now holds only its admin key and the Converter key. Altana's revoke transaction carries no app attribution tag (see `ALTANA-REVIEWS.md` #1) |
| ERC-8004 identity | **#10258** on `0x8004A169…a432` ([tx](https://celoscan.io/tx/0xa94b9c95d014bd82b0700699249b59b1bb19186da05d2d67f2bffa4f4b18998f)) |

## Traction (independent users)
`<n>` payer wallets, each funded by its owner (none funded by the team), `<n>` payments. List: `<wallet → payments → total>`. Recruitment: `<how>`. Gas: relay fees are paid from each payer's own wallet; nothing is sponsored by the team.
Real use beyond users: market reference rates are bought per call over x402 (USDC on Celo) from Agent402, which is listed in buy's catalogue: `<payment tx(s)>`.

## Engineering
- 53 unit tests (decision engine, receipts, reference rates, sealed key storage, permission checks, onboarding plans) plus 17 Foundry tests, including fuzzing. CI on every push.
- An end-to-end onboarding test runs a fresh passkey wallet through the whole flow against the live service on Celo Sepolia.
- Full Celo Sepolia rehearsal with red-team attacks: `docs/REHEARSAL.md`.
- Findings shared with Altana (product reviews): `docs/ALTANA-REVIEWS.md`.

# Loops House submission: Paysworn

> `<…>` marks a fact that only exists after the mainnet run or user recruitment. **Never submit a placeholder or an estimate as fact.**

**Project:** Paysworn
**Tracks:** Stablecoin Corridors (Textile FX) · Altana Smart Agentic Wallets
**Repo:** https://github.com/s70239176-ctrl/paysworn
**Attribution tag:** `celo_5dd113c1f89b` (on every transaction Paysworn sends, including Altana relay intents)
**ERC-8004 agent:** mainnet **#10258** on `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` ([registration tx](https://celoscan.io/tx/0xa94b9c95d014bd82b0700699249b59b1bb19186da05d2d67f2bffa4f4b18998f)) (testnet rehearsal: #1207 on Celo Sepolia)
**Agent / operator wallet:** `0x2E87201e83796863Ee3e68700e2c3207C18cd69D` · **PayeeLock (mainnet):** [`0x67cfb876be035437816a01e1522d6813d7237ba3`](https://celoscan.io/address/0x67cfb876be035437816a01e1522d6813d7237ba3)
**Altana wallet(s):** `<team demo wallet>` plus each user's own wallet (listed under Traction)
**Site:** https://paysworn.vercel.app · app https://paysworn.vercel.app/app/ · proof page https://paysworn.vercel.app/proof/ · agent service https://paysworn-agent.onrender.com (sample: [a pact the hosted agent paid, then its owner stopped](https://paysworn.vercel.app/proof/?net=testnet&pact=8))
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
| Tagged Textile FX conversion in a listed corridor, in the product flow | `<mainnet convert tx>` (USD₮ → `<cNGN/IDRX/wARS/wBRL>`), tag verified with `verifyTx` |
| Local stablecoin reaches a recipient outside the team | `<mainnet pay tx>` → `<payee address>` |
| Agent acts from an Altana wallet on Celo mainnet | `<wallet>`, intents `<txs>` |
| Session key with spend cap, allowlist and expiry, shown in demo | demo 1:05–1:35; onchain via `canExecutePackedInfos` / `spendInfos` |
| Revoke tx and the agent stopped | `<mainnet revoke tx>`; agent event "stopped: the owner revoked the Payer key" (demo 3:05) |
| ERC-8004 identity | **#10258** on `0x8004A169…a432` ([tx](https://celoscan.io/tx/0xa94b9c95d014bd82b0700699249b59b1bb19186da05d2d67f2bffa4f4b18998f)) |

## Traction (independent users)
`<n>` payer wallets, each funded by its owner (none funded by the team), `<n>` payments. List: `<wallet → payments → total>`. Recruitment: `<how>`. Gas: relay fees are paid from each payer's own wallet; nothing is sponsored by the team.
Real use beyond users: market reference rates are bought per call over x402 (USDC on Celo) from Agent402, which is listed in buy's catalogue: `<payment tx(s)>`.

## Engineering
- 53 unit tests (decision engine, receipts, reference rates, sealed key storage, permission checks, onboarding plans) plus 17 Foundry tests, including fuzzing. CI on every push.
- An end-to-end onboarding test runs a fresh passkey wallet through the whole flow against the live service on Celo Sepolia.
- Full Celo Sepolia rehearsal with red-team attacks: `docs/REHEARSAL.md`.
- Findings shared with Altana (product reviews): `docs/ALTANA-REVIEWS.md`.

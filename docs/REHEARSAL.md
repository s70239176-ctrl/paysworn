# Celo Sepolia rehearsal log

The full Paysworn loop runs on Celo Sepolia (chain 11142220) before mainnet. Textile has no Celo testnet, so a `MockReactor` plays its part. It keeps the properties our safety design relies on: maker-signed quotes, quotes bound to one taker, deadlines, single-use nonces, and pulls made through an allowance the owner set. On mainnet the same code calls Textile's real reactor.

| Step | Result | Evidence |
|---|---|---|
| Attribution tag on a plain tx | ✅ `["celo_5dd113c1f89b"]` decoded by `verifyTx` | [tx](https://celo-sepolia.blockscout.com/tx/0xfa0503d3718a4ce54fce61d589adcb6efcdb755bcd5d7f954a462bd002d13715) |
| ERC-8004 identity | ✅ agentId **1207**, owner = operator, tagged | [tx](https://celo-sepolia.blockscout.com/tx/0xaa93b09cb4452d96a6b792f60459875896f011cef7c85c3c665a29bc0a1cf046) |
| Contracts | ✅ PayeeLock, tUSD, tNGN, MockReactor deployed; 17/17 Foundry tests (incl. 512 fuzz runs) | `deployments/testnet.json` |
| Owner setup (one relayed intent: 2 bounded allowances + createPact) | ✅ CONFIRMED, tagged `["altana","celo_5dd113c1f89b"]` | [tx](https://celo-sepolia.blockscout.com/tx/0x6adf7046cafea69328a55caf448852f73b34cd73a3433bd8b06a3fd4d18ddae4) |
| Split session grants (Converter, Payer) | ✅ granted, keys only in `.env` | [converter](https://celo-sepolia.blockscout.com/tx/0xcb3925341d79353134ba238505fc3ffff219495399b0ab6515376d3bc773d946) · [payer](https://celo-sepolia.blockscout.com/tx/0x29e15f933bddd2574a7ce613f5c8352248c8c11a5fef501cd9e14b91bd6cb301) |
| Converter: exact-output quote, 3.476 tUSD → exactly ₦5,000 | ✅ CONFIRMED, tagged | [tx](https://celo-sepolia.blockscout.com/tx/0xc5c6294900751c9da6ad4d865c3ec332cf03faf0578e5940004b235eabe16aef) |
| Payer: `PayeeLock.pay` sends ₦5,000 to the fixed payee | ✅ CONFIRMED, tagged | [tx](https://celo-sepolia.blockscout.com/tx/0x7026e600bb19437a3f33850e6e004f2becee0e163993fc601b1614c47a792c6a) |
| Revoke Payer only (one tx) | ✅ revoked; Payer key refused; Converter still works | [revoke](https://celo-sepolia.blockscout.com/tx/0xc5f9d5442379550c9ef4aae6bcac8fc49c994cc2c0919a841f8453f36f6e2d16) · [converter after](https://celo-sepolia.blockscout.com/tx/0xbbf5d98954c5c0c09bd0e2cb83b3c4cbc1d2f51e76fd86b0163c46cf190953d2) |

## Red team: attacks with leaked or misused keys

| Attack | Outcome |
|---|---|
| Leaked Payer key calls `tNGN.transfer(attacker)` | **Stopped:** `call_not_permitted` |
| Leaked Payer key calls `tUSD.approve(attacker, max)` | **Stopped:** `call_not_permitted` |
| Converter key calls `PayeeLock.pay` (wrong role) | **Stopped:** `call_not_permitted` |
| Converter key converts past its 5 tUSD/day cap | **Stopped:** `spend_limit_exceeded`, i.e. the account's own `ExceededSpendLimit` revert |
| Payer key pays again too soon | Stopped. Onchain it hit an empty balance first; the interval rule itself is proven in Foundry tests. A clean onchain rerun is due after the 00:00 UTC cap reset. |
| Attacker balance after all attempts | **0** |

## Findings (verified onchain)

1. **G1 answered: Altana's session spend cap counts tokens that an allowlisted contract pulls.** The reactor's `transferFrom` counts against the Converter's tUSD cap. The account enforces this itself (`ExceededSpendLimit` / `0x9054c912`, surfaced by the relay's simulation), not an SDK-side pre-check. So Paysworn has two independent caps: the session spend limit and the owner's bounded allowance.
2. **Relayed `execute` intents carry our tag** (`altana,celo_5dd113c1f89b`), and `verifyTx` decodes it.
3. **Session grant and revoke transactions are *not* tagged with our `appCode`**, unlike `execute`. *(Altana review candidate.)*
4. **Plain CELO transfers carrying the ERC-8021 suffix revert once a wallet is an Altana (EIP-7702) account.** Error `0x3c10b94e`: the account treats the suffix as calldata. Apps that tag every tx (as Celo's guide recommends) can't fund an Altana wallet with native CELO. Workaround: send funding transfers untagged. *(Altana review candidate.)*
5. **viem's `deployContract` bypasses `withAttribution`**, so creation txs went out untagged. Fix: send the creation code through `sendTransaction`. Verified that constructor arguments still decode correctly with the suffix appended.
6. An Altana wallet's address equals its admin EOA (EIP-7702), so users keep their existing address.
7. Keystore registration cost about 0.19 S-CELO per key on Sepolia. Mainnet is $0.50 per registration via an oracle.

## Multi-tenant service and browser app (28 Nov)

**E2E script** (`scripts/e2e-onboard.ts`): a brand-new headless passkey wallet goes through the whole flow against the live service on Celo Sepolia.
- Pact #3 was paid in its pay window: the agent watched rates for 37% of the window, then converted at the best rate seen.
- Receipt: ₦2,000 for $1.3893, **+5.75% vs the official mid-market rate**, $0.13 saved against a 3.5% baseline.

**Browser app** (then `app/`, now `site/app/`; temporary testnet wallet): every step was clicked through in the app, including Get test funds, the live quote, Review, three signing steps, registration, the agent feed, the receipt and **Stop payments**.
- Pact #4: paid ₦2,000 (+5.75%, $0.13 saved), then the Payer key was revoked from the app.
- The proof page immediately showed **"Agent stopped"**, and the agent logged `stopped: the owner revoked the Payer key` at its next check.

**Fixed along the way:**
- The testnet faucet endpoint had a nonce race between two operator clients. Operator transactions now go through a serial queue with explicit pending nonces.
- The agent could run out of CELO for relay fees mid-cycle. The engine now stops early with "add CELO". The design already guaranteed no double conversion: the next tick pays from the naira already bought.
- Revocations were noticed only at the next due time. Sleeps are now capped at 10 minutes.
- Per-period caps could exceed the pact's lifetime budget. They are now clamped to it.
- Onboarding now quotes grant costs before any signature. A passkey wallet's first grant costs about 1.48 S-CELO, against 0.37 for an EOA admin wallet.

## Redesigned site, full loop again (1 Dec)

The site was rebuilt as one designed product (`site/`): landing page, onboarding app and proof page on a shared design system, in light and dark themes, from 320px phones up. The whole flow was run again in the browser on Celo Sepolia with temporary wallets:
- **Pacts #5, #6 and #7:** created, keys granted and handed to the agent. Each paid ₦2,000 in its first pay window for about 1.381 tUSD (1,448.2 to 1,448.4 per $1), **+5.64% to +5.65% vs the official rate**, $0.13 saved against a 3.5% baseline.
- **Pact #7, stopped:** after its payment, **Stop payments**. The app quoted the revoke fee (about 0.392 S-CELO), the owner confirmed, the Payer key was revoked, and the proof page reads "The payer has stopped the agent".

**Found and fixed:**
1. **Stopping could fail for lack of CELO.** The agent spent relay fees down to a 0.1 S-CELO floor, but a revoke from a passkey wallet costs about 0.39 S-CELO, so the owner hit "Quote has asset deficits".
   - The app now quotes the revoke before any signature, says exactly how much CELO is missing, and offers test funds on testnet.
   - On testnet the agent keeps a 0.5 CELO reserve so stopping stays affordable.
   - The test faucet sends 3 CELO.
2. **Revokes now name their fee token** (`NATIVE_TOKEN`), like the grants. Without it, the SDK says the relay charges "whichever accepted token the wallet holds". A revoke with no fee token failed with asset deficits on a wallet holding about 1.39 S-CELO, more than the 0.39 fee, which suggests the relay picked another token. *(Altana review candidate; the cause is our reading, not confirmed.)*
3. **Public RPC block headers:** forno serves headers only for the last ~10,000 blocks, so the proof page dates older payments from Celo's fixed one-second block time (marked ≈). The latest payment's time comes from the contract.
4. **A failed faucet call no longer uses up the user's quota.** If our side fails, the rate-limit hits are given back.
5. **The proof page warns on unofficial contracts.** A `?lock=` that isn't Paysworn's PayeeLock gets a prominent warning, so a link can't pass off a look-alike contract as a verified mandate.

## Hosted, end to end on the live site (3 Dec)

The agent service runs on Render's free tier (https://paysworn-agent.onrender.com) with its state in a free hosted libSQL database (Turso). The site on Vercel (https://paysworn.vercel.app) talks to it. The whole flow was run on the live site with a temporary testnet wallet:
- The test faucet sent 20 tUSD and 3 CELO; the live quote was ₦2,000 for $1.3879 (+5.82% vs the official rate).
- **Pact #8** was created and its keys granted; the hosted agent verified the setup onchain and took it over. It converted 1.387939 tUSD into exactly ₦2,000 at 1,440.99 and paid the fixed payee: $0.13 saved against a 3.5% baseline.
- **Stop payments:** the fee was quoted first (about 0.392 S-CELO), the Payer key was revoked, and the live proof page reads "The payer has stopped the agent".

**Hosting findings:**
1. Free Render instances have no persistent disk, so the store moved from Node's SQLite to libSQL: a local file in development, Turso in production. Registration tokens are now claimed atomically.
2. Free instances sleep after 15 idle minutes. The service pings its own public health URL every 10 minutes.
3. **Client IP for rate limits:** the first `X-Forwarded-For` entry is client-controlled on Render (a request sending `1.2.3.4` arrived with it first). `CF-Connecting-IP` and `True-Client-IP` are overwritten by the Cloudflare edge, and Cloudflare rejects requests that send `CF-Connecting-IP` themselves. The service keys on `CF-Connecting-IP`.

## Reopening a passkey wallet that never sent a transaction (5 Dec)

**What happened:** on mainnet, a payer created a passkey wallet and funded it (35.1 CELO + 2.2637 USD₮). The page then lost the wallet before its first transaction, and "Sign in" failed. A new passkey opened a new, empty wallet. The funds were never at risk; the wallet just couldn't be opened.

**Cause:** the SDK's `recoverFromPasskey()` reads the passkey's public key from the onchain KeyStore, which only a wallet's first transaction writes. Its own error says that a wallet "created but never executed a transaction" can't be recovered this way. *(Altana review candidate: this is easy to hit when users fund before their first action.)*

**Fix:**
- **Exact key recovery:** sign-in rebuilds the passkey's P-256 public key from two signatures by the same passkey (ECDSA recovery, then a second signature picks the unique key that verifies both; `src/passkeyRecover.ts`, 4 tests).
- **No repeat:** the app remembers wallets it creates on the device (address, credential ID, public key, all public). Passkeys get dated names so several are easy to tell apart.

**Proof:** `scripts/e2e-passkey-recovery.mjs` runs the live site in Edge with a WebAuthn virtual authenticator:
1. Create a wallet, forget it, reload.
2. Sign in: it reopens the same address.
3. Fund it and sign. The first transaction confirms with the rebuilt key (pact #9 on Celo Sepolia, setup, both grants and the agent's handover).

This also confirms the relay applies a never-used wallet's stored setup at its first transaction.

## Mainnet: a testnet-made wallet received mainnet funds (5 Dec)

The first real pact failed at "Create the pact" with "Invalid authorization item". The payer's wallet `0x0605…Ba93` had been created while the app was on testnet (its default), then funded on mainnet. Its setup exists only on Altana's testnet relay and points at testnet-only contracts, so the 35.1 CELO + 2.2637 USD₮ on mainnet can't be moved by anyone today. Details, evidence and a rescue path for Altana are in [`ALTANA-REVIEWS.md` #5](ALTANA-REVIEWS.md).

**Shipped so it can't recur:**
- On mainnet, the app asks Altana's relay whether it knows the wallet before showing any funding address, and refuses with an explanation if not.
- Wallet and Fund screens say which network you're on; testnet wallets are labelled "test money only".

Verified on the live site with a virtual passkey: a testnet-made wallet is refused on mainnet; a mainnet-made wallet passes, including after reload and sign-in.

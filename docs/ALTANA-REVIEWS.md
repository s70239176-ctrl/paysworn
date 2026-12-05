# Altana product review drafts

These are for Altana's Telegram group, in the *SDK - Bug Report* channel. Up to 10 reviews are selected across all teams, one per team, at 5,000 XP each. The rules: specific, reproducible, new, and carrying **a transaction hash from our Altana wallet on Celo mainnet**.

> **Status:** each draft is reproduced on Celo Sepolia (evidence below). **Before posting:** re-run each on mainnet from the team's Altana wallet and replace `<MAINNET_TX>`. Post one per team. #1 is the strongest.

SDK: `@altananetwork/sdk@1.2.0`, `viem@2.58.8`, Node 24, Celo (42220) and Celo Sepolia (11142220).

---

## 1. `grantSession` / `revokeSession` transactions don't carry the client's `appCode` attribution tag (but `execute` does)

**What we tried.** We created a client with `createClient({ chains: [CELO], appCode: ["celo_5dd113c1f89b"] })`, called `execute`, `grantSession` and `revokeSession`, and decoded each mined transaction with `@celo/attribution-tags` `verifyTx` (which understands `Orchestrator.execute` intents).

**What happened.**
- `execute` intents carry `["altana","celo_5dd113c1f89b"]`, as expected. Celo Sepolia evidence: [0x6adf7046…](https://celo-sepolia.blockscout.com/tx/0x6adf7046cafea69328a55caf448852f73b34cd73a3433bd8b06a3fd4d18ddae4) and [0xc5c62949…](https://celo-sepolia.blockscout.com/tx/0xc5c6294900751c9da6ad4d865c3ec332cf03faf0578e5940004b235eabe16aef).
- `grantSession` transactions carry **no tag**: [0xcb392534…](https://celo-sepolia.blockscout.com/tx/0xcb3925341d79353134ba238505fc3ffff219495399b0ab6515376d3bc773d946) and [0x29e15f93…](https://celo-sepolia.blockscout.com/tx/0x29e15f933bddd2574a7ce613f5c8352248c8c11a5fef501cd9e14b91bd6cb301).
- `revokeSession` carries **no tag**: [0xc5f9d544…](https://celo-sepolia.blockscout.com/tx/0xc5f9d5442379550c9ef4aae6bcac8fc49c994cc2c0919a841f8453f36f6e2d16).

**Why it matters.** On Celo, ecosystem programmes credit activity by ERC-8021 tag. Grants and revokes are an Altana app's most product-defining transactions, but they are invisible to attribution while every other call is tagged.

**Expected.** Session-management intents carry the same `altana,<appCode>` suffix as `execute`.

**Repro.** Run `scripts/rehearsal/02-grant-sessions.ts` then `05-revoke.ts` in [s70239176-ctrl/paysworn](https://github.com/s70239176-ctrl/paysworn), and `verifyTx` each hash. Mainnet: `<MAINNET_TX grant>`, `<MAINNET_TX revoke>`.

---

## 2. A plain CELO transfer carrying an ERC-8021 suffix reverts once a wallet is an Altana account

**What we tried.** We funded an Altana wallet with native CELO from an EOA whose viem client is extended with `withAttribution(code)`. This is the setup Celo's attribution guide recommends: tag every transaction at the client.

**What happened.**
- **Before the wallet's first action** (it was still a plain EOA), the tagged transfer worked: [0x5bd71d82…](https://celo-sepolia.blockscout.com/tx/0x5bd71d8272050796bf9f5c6ffed93b6eafd6f75b2ff8b83d9338c39158e8c32c).
- **After delegation**, the same transfer reverts at `eth_estimateGas` with `0x3c10b94e`. The transfer's calldata is just the 33-byte suffix, which the account treats as an unknown function call.
- An **untagged** transfer to the same address succeeds.

**Why it matters.** Any app that follows Celo's advice to tag every transaction can no longer fund its users' Altana wallets with CELO. That's needed for Keystore registration fees, so the failure appears in the wallet's onboarding path.

**Suggestion.** Accept value transfers whose calldata is a valid ERC-8021 suffix in `fallback`/`receive` (the suffix is detectable from its trailing 16-byte marker), or document the incompatibility prominently.

**Repro.**
1. Create a wallet with `createWallet`.
2. Run one `execute` (this delegates the account).
3. `walletClient.extend(withAttribution("celo_x")).sendTransaction({ to: wallet.address, value: 1n })`. This reverts with `0x3c10b94e`.

Mainnet: `<MAINNET_TX/eth_call evidence>`.

---

## 3. Every session key gets an undocumented "any function" permission on `0xcb5c…62b9`

**What we saw.** We read the account with `canExecutePackedInfos(keyHash)` for each session granted with exactly one `{ to, signature }` call. Each one also returns `0xcb5cef3c54aa90e9a7ad602a258d3d360cc862b9` with selector `0x32323232` (`ANY_FN_SEL`). We didn't request this, the SDK source doesn't mention it, and the contract (9,035 bytes) isn't a token.

**Why it matters.** Permissions are meant to be provable: third parties are told to read a key's authority onchain. A reader verifying "this key can only call `PayeeLock.pay`" finds an extra wildcard permission it can't explain. Our payee-facing proof page currently has to label it "added by the Altana relay at grant, purpose unconfirmed".

**Ask.** Please document what this contract is (presumably relay fee settlement?), what any-function access to it allows a session key to do, and whether it's bounded by the session's spend caps.

**Repro.** Grant any session, then call `canExecutePackedInfos(keyHashForSessionOrKey(session))` on the wallet. Sepolia wallet: `0x940f49d11eff92DF5A39BAfB1f2077be47a27b02`. Mainnet: `<MAINNET wallet + grant TX>`.

---

## 4. (Docs) Passkey wallets' first grant costs about 4× an EOA wallet's on Celo Sepolia

**Observation.** The relay quoted these first-grant costs:
- an EOA-admin wallet, granting one session: about **0.37 S-CELO**;
- a passkey wallet, granting two sessions: about **1.48 S-CELO**.

That's plausible, given passkey (P256) admin registration plus two session registrations. But nothing in the docs tells developers to budget for it, and our first passkey user hit `insufficient_funds` mid-grant. We now call `quoteGrantSession` for both sessions before any signature and show the total, which is worth recommending in the passkey-onboarding guide.

---

## 5. A passkey wallet created on testnet has the same address on mainnet, but funds sent to it there are stranded

**Severity:** high (loss of user funds). **Seen:** Celo mainnet, 5 Dec 2026, with real funds.

**What happens:**
1. `createPasskeyWallet()` on a testnet client provisions the wallet on the **testnet** relay. The authorization is signed for chain ID **0** with nonce 0, delegating to the testnet `EIP7702Proxy` (`0x4f4d…c3d6`). The pre-call authorizing the passkey uses a multichain nonce (`0xc1d0…`). The temporary key is then discarded.
2. The wallet's address is identical on every chain, so nothing warns a user who sends **mainnet** funds to it. Here: 35.1 CELO and 2.2637 USD₮ to `0x06055b149B09Fa100308A2D7C4E1b873F03FBa93` on Celo.
3. On mainnet, the first `execute` fails with `wallet_unknown_to_relay` ("Invalid authorization item. Create a new wallet to continue."). The mainnet relay has no record (`wallet_getKeys` → `eoa not delegated`). The stored chain-0 authorization points at testnet contracts that don't exist on Celo mainnet (the mainnet relay uses `accountProxy 0xc0f1…`, `accountImplementation 0x4b5d…`). Nobody holds a key that can sign a new authorization.

**Why it matters:** the SDK's error tells the user to create a new wallet, so their funds look lost. Testnet-first onboarding (a common flow) leads straight into this.

**Suggestions:**
- Warn in the SDK and docs that a passkey wallet belongs to the network set it was created for, despite its chain-agnostic address. Consider exposing `isProvisionedOn(network)` (we used the relay's `wallet_getKeys`, which returns stored keys for provisioned-but-unused wallets and `eoa not delegated` otherwise).
- Recovery: the testnet `EIP7702Proxy` and `IthacaAccount` were deployed through the Safe singleton CREATE2 factory (`0x914d…43d7`), which exists on Celo mainnet. Deploying the same contracts at the same addresses there, and letting the mainnet relay accept the stored testnet record (it is chain-agnostic), would unlock wallets in this state.
- Related: `recoverFromPasskey()` cannot reopen a provisioned wallet before its first transaction (its admin key isn't in KeyStore yet), so users who fund first and reload lose access in the UI. We recover the P-256 public key from two passkey assertions instead (`src/passkeyRecover.ts`).

**Our mitigation (shipped):** on mainnet, the Paysworn app checks the relay knows the wallet before ever showing a funding address, and labels testnet wallets "test money only". Verified on the live site in both directions: a testnet-made wallet is refused on mainnet, and a mainnet-made wallet passes, including after reload and sign-in.

## Not filing (already documented by Altana)

- x402 spend caps are SDK-side only (`x402SpendCap.ts` says so).
- Spend periods are UTC-fixed, not rolling (documented in `sessions.d.ts`).

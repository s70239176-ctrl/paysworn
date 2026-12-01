# Mainnet runbook

These are the same scripts the Celo Sepolia rehearsal ran (see `REHEARSAL.md`), run with `PAYSWORN_NETWORK=mainnet`. Every transaction carries `celo_5dd113c1f89b`.

## 0. Prerequisites

1. `.env` must hold `TEXTILE_API_KEY` (a live key, already verified), `OPERATOR_PRIVATE_KEY` and `ALTANA_ADMIN_PRIVATE_KEY`.
2. Fund the **operator** (`0x2E87201e83796863Ee3e68700e2c3207C18cd69D`) with about 0.5 CELO, or about 1 USD₮ to pay gas through Celo fee abstraction. That covers the ERC-8004 registration (~0.04 CELO) and the PayeeLock deployment (~0.2 CELO). Re-check with `npx tsx --env-file=.env scripts/mainnet-budget.ts`.
3. Fund the **team demo Altana wallet** (`0xEE7B38a0e573012064fBd5d6Ab311aE63cAF4ACB`) from your own wallet:
   - about 30 CELO (≈ $1.75 at $0.058/CELO, 1 Dec 2026): 3 Keystore registrations at $0.50 each (8.59 CELO each, and the relay wants 110% of one on hand), relay fees, and a reserve so the owner can always afford the revoke;
   - about $3 of USD₮.
   - Send plain transfers. A tagged native transfer reverts once the wallet is delegated.
4. Build the contracts: `cd contracts && forge build && cd ..`

## 1. Identity and contract

```powershell
$env:PAYSWORN_NETWORK="mainnet"; npx tsx --env-file=.env scripts/register-agent.ts
```
```powershell
$env:PAYSWORN_NETWORK="mainnet"; npx tsx --env-file=.env scripts/deploy-payeelock.ts
```

`deploy-payeelock.ts` writes the address and deployment block to `deployments/mainnet.json`; the proof page compiles them in, so run `npm run build:site` (or let Vercel rebuild) and it reads mainnet.

## 2. Owner setup, sessions, first cycle ($1-scale live test)

```powershell
$env:PAYSWORN_NETWORK="mainnet"; $env:PAYSWORN_LOCAL="cNGN"; $env:PAYSWORN_PAYEE="0x<real recipient>"; $env:PAYSWORN_AMOUNT="1500"; $env:PAYSWORN_INTERVAL="86400"; $env:PAYSWORN_PAYMENTS="3"; $env:PAYSWORN_CONVERT_BUDGET="5"; npx tsx --env-file=.env scripts/rehearsal/01-setup.ts
```
```powershell
$env:PAYSWORN_NETWORK="mainnet"; $env:PAYSWORN_CONVERT_CAP="2"; $env:PAYSWORN_PAY_CAP="1500"; npx tsx --env-file=.env scripts/rehearsal/02-grant-sessions.ts
```
```powershell
$env:PAYSWORN_NETWORK="mainnet"; npx tsx --env-file=.env scripts/rehearsal/03-cycle.ts
```

₦1,500 is about $1.04, which clears Textile's $1 minimum.

## Gate G2: what the first mainnet cycle proves

The Textile live key is already verified for any taker. The remaining question is whether Textile fills a swap that the Altana relay submits (tx.from = relayer, msg.sender at the reactor = the payer's wallet). If the first conversion confirms, Tier 1 is live. If it fails, fall back to Tier 2 or Tier 3 as described in `hackathon-research/ideation/round2/FINAL-RECOMMENDATION.md`.

## Safety notes

- The Converter session may call only `executeBatch((bytes,bytes)[])` on the Textile reactor `0xa9AA…35b3`. That's the only method seen in the reactor's last 50 mainnet transactions. The Textile venue refuses any quote whose target, selector, spender, value, chain, taker or output differs.
- Sessions never hold `approve`. The owner sets bounded allowances, and USD₮'s allowance is reset to 0 first.
- Each session has an onchain spend cap on its token. The Altana account enforces it, and it counts tokens that allowlisted contracts pull (verified on Sepolia).

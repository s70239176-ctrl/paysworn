# Paysworn

Paysworn pays the people you owe exact pesos, rupiah or naira, on time, at the best Textile price inside the pay window. The money stays in your own dollar wallet. Each payment runs under a mandate the payee can check onchain, with agent keys that can't pay anyone else.

Built on Celo mainnet for the **Agents Open for Business** hackathon, entered in two tracks: Stablecoin Corridors (Textile FX) and Altana Smart Agentic Wallets.

> Work in progress. A full README with reproducible steps, transaction hashes and the demo will follow.

## Setup

```bash
cp .env.example .env   # then add your Textile live key; .env is gitignored
node --env-file=.env scripts/check-textile-key.mjs
```

Every transaction carries the attribution tag `celo_5dd113c1f89b` (ERC-8021).

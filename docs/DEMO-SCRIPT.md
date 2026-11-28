# Demo video: shot list (target 3:30)

Each shot maps to a judging criterion:
- **C**: Corridors (execution, value proposition, traction, named user)
- **A**: Altana (execution, value proposition, traction, named user, plus its hard requirements: session key with cap/allowlist/expiry, revoke and the agent stopped)

Record on **mainnet** with the named user's consent; use testnet only for anything risky. Keep the browser zoom at 125% for legibility.

| # | Time | Shot | What to say (short) | Criterion |
|---|---|---|---|---|
| 1 | 0:00–0:20 | Named user on screen or in a quote, the person they pay, and today's cost | "<Name> pays <payee> ₦X every week. Today that's a manual P2P trade costing about Y%." | C/A named user |
| 2 | 0:20–0:35 | One-sentence value prop over the app's first screen | "Paysworn pays the people you owe exact local currency, on time, from your own dollar wallet, under limits the chain enforces." | C/A value prop |
| 3 | 0:35–1:05 | Onboarding app: passkey wallet, Fund, Pact form with the **live Textile quote** (+% vs official rate) | "Live Textile price, fees included, compared with the official rate." | C execution |
| 4 | 1:05–1:35 | **Review screen**: two agent keys, each with one allowed call, a per-period cap and an expiry; lifetime budgets | "Two narrow keys. The Converter can only fill Textile quotes; the Payer can only pay this pact." | **A: cap, allowlist, expiry** |
| 5 | 1:35–1:50 | Sign: three passkey prompts; tasks tick through to "You're set ✓" | "The agent verifies all of this onchain before it accepts." | A execution |
| 6 | 1:50–2:25 | Agent feed: "watching rates…", then "converted … beats the best seen…", then "paid". Open both txs on Celoscan, show the `celo_5dd113c1f89b` tag in the input | "It waits for a good rate inside the pay window, converts exactly the amount owed on Textile, and pays." | **C: tagged Textile conversion in the product flow**; A traction |
| 7 | 2:25–2:45 | Receipt row: rate vs official, saved vs baseline | "This payment: +X% more naira than the official rate; $Y saved against what <Name> paid before." | C value prop / named user |
| 8 | 2:45–3:05 | **Payee's proof page** on a phone: verdict, fixed payee, key permissions, remaining cap, history | "The payee can verify the mandate themselves, straight from the chain." | A ("permissions you can prove") |
| 9 | 3:05–3:25 | **Stop payments**: revoke tx, then the proof page flips to "Agent stopped", then the agent feed shows "stopped" | "One transaction revokes the agent. It's stopped, and the payee sees it." | **A: revoke tx + agent stopped** |
| 10 | 3:25–3:30 | Repo, ERC-8004 agent id, "Built on Celo · Textile FX · Altana" | — | both |

Before recording, check that the hard-requirement evidence is in shot: the tagged Textile tx (6), the local stablecoin reaching a non-team recipient (6 and 8), the session key limits (4), the revoke and the stop (9), and the ERC-8004 id (10).

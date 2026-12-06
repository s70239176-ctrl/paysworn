// Landing page: chrome, inline icons, seals and the pay-window illustration.
import { $, AGENT_API, icon, mountChrome, pct, seal, usd, type IconName } from "./shared/ui.js";
import "./home.css";

mountChrome("home");
for (const el of document.querySelectorAll("svg-icon")) el.outerHTML = icon(el.getAttribute("name") as IconName);
$("#hero-seal").innerHTML = seal("ok");
$("#payee-seal").innerHTML = seal("ok", "Mandate active · Read from Celo · ");
$("#cta-seal").innerHTML = seal("ok");
$("#story-seal").innerHTML = seal("ok", "Paid on Celo mainnet · Sworn · ");
// Live numbers from the agent's mainnet Textile quote (₦1,600, a typical first payment). If the agent is
// unreachable, the page keeps its static wording and hides the quote card rather than showing stale figures.
async function liveQuote() {
  if (!AGENT_API) return;
  try {
    const r = await fetch(`${AGENT_API}/api/v1/rates?network=mainnet&local=cNGN&amount=1600`, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) return;
    const q = (await r.json()) as { dollarsNeeded: number; reference: { vsReferencePct: number } | null };
    $("#lq-cost").textContent = usd(q.dollarsNeeded, 2);
    if (q.reference) {
      $("#lq-vs").textContent = pct(q.reference.vsReferencePct, 2);
      $("#fact-rate").textContent = pct(q.reference.vsReferencePct, 1);
      $("#fact-src").textContent = `live Textile quote for naira on Celo mainnet, ${new Date().toLocaleTimeString(undefined, { timeStyle: "short" })}`;
    }
    $("#live-quote").hidden = false;
  } catch { /* keep the static text */ }
}
void liveQuote();

// Pay-window illustration: a deterministic rate path, the 1/e watch phase, the best rate seen while watching,
// and the first later rate at least as good (where the agent converts). Not live data; labelled as such.
function windowChart() {
  const N = 48, W = 640, H = 300, L = 48, R = 16, T = 20, B = 44;
  const rates = Array.from({ length: N }, (_, i) => 1446 + 5 * Math.sin(i / 2.6 + 0.4) + 2.2 * Math.sin(i / 1.1) + (i > 20 ? 3.2 : 0) * Math.sin((i - 20) / 2.2));
  const cut = Math.floor(N / Math.E);
  const best = Math.max(...rates.slice(0, cut));
  let go = rates.findIndex((r, i) => i >= cut && r >= best);
  if (go < 0) go = N - 1;
  const lo = Math.min(...rates) - 3, hi = Math.max(...rates) + 3;
  const x = (i: number) => L + (i / (N - 1)) * (W - L - R);
  const y = (r: number) => T + (1 - (r - lo) / (hi - lo)) * (H - T - B);
  const path = rates.map((r, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(r).toFixed(1)}`).join("");
  const watched = rates.slice(0, go + 1).map((r, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(r).toFixed(1)}`).join("");
  const ticks = [lo + 3, (lo + hi) / 2, hi - 3];
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Illustration: the agent watches the rate for the first 37% of the pay window, then converts at the first rate at least as good as the best it saw." class="wchart">
    <rect x="${L}" y="${T}" width="${(x(cut) - L).toFixed(1)}" height="${H - T - B}" class="w-zone"/>
    <text x="${(L + x(cut)) / 2}" y="${T + 18}" text-anchor="middle" class="w-label">Watch</text>
    <text x="${(x(cut) + W - R) / 2}" y="${T + 18}" text-anchor="middle" class="w-label">Ready to commit</text>
    ${ticks.map((t) => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" class="w-grid"/><text x="${L - 8}" y="${y(t) + 4}" text-anchor="end" class="w-axis">${Math.round(t).toLocaleString()}</text>`).join("")}
    <line x1="${L}" x2="${W - R}" y1="${y(best)}" y2="${y(best)}" class="w-best"/>
    <path d="${path}" class="w-line-faint"/>
    <path d="${watched}" class="w-line"/>
    <line x1="${x(go)}" x2="${x(go)}" y1="${y(rates[go]!)}" y2="${H - B}" class="w-drop"/>
    <circle cx="${x(go)}" cy="${y(rates[go]!)}" r="11" class="w-halo"/><circle cx="${x(go)}" cy="${y(rates[go]!)}" r="5.5" class="w-dot"/>
    <text x="${x(go)}" y="${y(rates[go]!) - 18}" text-anchor="middle" class="w-callout">Converts</text>
    <line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}" class="w-base"/>
    <text x="${L}" y="${H - B + 22}" class="w-axis">Payment due</text>
    <text x="${x(cut)}" y="${H - B + 22}" text-anchor="middle" class="w-axis">1/e</text>
    <text x="${W - R}" y="${H - B + 22}" text-anchor="end" class="w-axis">Deadline</text>
    <text x="${L - 8}" y="${T - 6}" text-anchor="end" class="w-axis">₦/$</text>
  </svg>`;
}
$("#window-chart").innerHTML = windowChart();

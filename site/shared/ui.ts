// Shared UI kit for the Paysworn site: fonts, theme, icons, the seal, header/footer, formatting and small
// interaction helpers (copy, toast, confirm dialog, QR). Framework-free; every template helper escapes input.
import "@fontsource-variable/fraunces/opsz.css";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-ext-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-ext-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-sans/latin-ext-600.css";
import "@fontsource/ibm-plex-sans/latin-700.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "./styles.css";
import {
  Activity, ArrowLeft, ArrowLeftRight, ArrowRight, BadgeCheck, Ban, CalendarClock, Check, ChevronDown, CircleAlert, CircleCheck,
  CircleDashed, Clock, Coins, Copy, ExternalLink, Eye, FileCheck, Fingerprint, FolderGit2, Gauge, HandCoins, Hourglass, Info, KeyRound,
  Landmark, LoaderCircle, Lock, Menu, Monitor, Moon, OctagonX, PenLine, QrCode, Receipt, RefreshCw, Repeat, ScrollText, Search, Send,
  ShieldAlert, ShieldCheck, Sun, Timer, TrendingUp, TriangleAlert, UserRound, Wallet, X, Zap, type IconNode,
} from "lucide";
import { renderSVG } from "uqr";

// ---------------------------------------------------------------- escaping & DOM
export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T;
export const $$ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => [...root.querySelectorAll(sel)] as T[];
export const short = (a: string, n = 4) => (a.length > 2 + n * 2 + 1 ? `${a.slice(0, 2 + n)}…${a.slice(-n)}` : a);

// ---------------------------------------------------------------- icons (lucide, rendered to strings)
const ICONS = {
  activity: Activity, back: ArrowLeft, swap: ArrowLeftRight, arrow: ArrowRight, badge: BadgeCheck, ban: Ban, calendar: CalendarClock,
  check: Check, chevron: ChevronDown, alert: CircleAlert, checkCircle: CircleCheck, pending: CircleDashed, clock: Clock, coins: Coins,
  copy: Copy, external: ExternalLink, eye: Eye, fileCheck: FileCheck, fingerprint: Fingerprint, code: FolderGit2, gauge: Gauge,
  handCoins: HandCoins, hourglass: Hourglass, info: Info, key: KeyRound, bank: Landmark, loader: LoaderCircle, lock: Lock, menu: Menu, monitor: Monitor,
  moon: Moon, stop: OctagonX, pen: PenLine, qr: QrCode, receipt: Receipt, refresh: RefreshCw, repeat: Repeat, scroll: ScrollText,
  search: Search, send: Send, shieldAlert: ShieldAlert, shield: ShieldCheck, sun: Sun, timer: Timer, trend: TrendingUp,
  warn: TriangleAlert, user: UserRound, wallet: Wallet, x: X, zap: Zap,
} satisfies Record<string, IconNode>;
export type IconName = keyof typeof ICONS;
export function icon(name: IconName, cls = "", label?: string) {
  const body = ICONS[name].map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${esc(v)}"`).join(" ")}/>`).join("");
  const a11y = label ? `role="img" aria-label="${esc(label)}"` : `aria-hidden="true"`;
  return `<svg class="icon ${cls}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ${a11y}>${body}</svg>`;
}

// ---------------------------------------------------------------- the seal (brand motif)
let sealN = 0;
export type SealKind = "ok" | "bad" | "warn" | "pending";
export function seal(kind: SealKind = "ok", ring = "Sworn onchain · Enforced by Celo · ") {
  const id = `seal-path-${++sealN}`;
  const glyph = {
    ok: `<path d="M46 61l9.5 9.5L75 51" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`,
    bad: `<path d="M50 50l20 20M70 50L50 70" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round"/>`,
    warn: `<path d="M60 47v15" stroke="currentColor" stroke-width="6" stroke-linecap="round"/><circle cx="60" cy="72" r="3.6" fill="currentColor"/>`,
    pending: `<circle cx="60" cy="60" r="11" fill="none" stroke="currentColor" stroke-width="5" stroke-dasharray="5 6"/>`,
  }[kind];
  const ticks = Array.from({ length: 60 }, (_, i) => {
    const a = (i / 60) * Math.PI * 2, r1 = 57, r2 = i % 5 ? 54.5 : 53;
    return `M${(60 + r1 * Math.cos(a)).toFixed(2)} ${(60 + r1 * Math.sin(a)).toFixed(2)}L${(60 + r2 * Math.cos(a)).toFixed(2)} ${(60 + r2 * Math.sin(a)).toFixed(2)}`;
  }).join("");
  return `<svg class="seal" viewBox="0 0 120 120" aria-hidden="true">
    <path d="${ticks}" stroke="currentColor" stroke-width="1" opacity=".55"/>
    <circle cx="60" cy="60" r="49" fill="none" stroke="currentColor" stroke-width="1.4"/>
    <circle cx="60" cy="60" r="30" fill="none" stroke="currentColor" stroke-width="1.4"/>
    <defs><path id="${id}" d="M60 60m-39.5 0a39.5 39.5 0 1 1 79 0a39.5 39.5 0 1 1-79 0"/></defs>
    <text><textPath href="#${id}" textLength="246" lengthAdjust="spacing">${esc(ring.toUpperCase())}</textPath></text>
    ${glyph}
  </svg>`;
}

// ---------------------------------------------------------------- theme
type Theme = "system" | "light" | "dark";
const THEME_KEY = "paysworn:theme";
const readTheme = (): Theme => { try { const t = localStorage.getItem(THEME_KEY); return t === "light" || t === "dark" ? t : "system"; } catch { return "system"; } };
function applyTheme(t: Theme) {
  if (t === "system") document.documentElement.removeAttribute("data-theme"); else document.documentElement.dataset.theme = t;
  const b = document.getElementById("theme-btn");
  if (b) { b.innerHTML = icon(t === "light" ? "sun" : t === "dark" ? "moon" : "monitor"); b.setAttribute("aria-label", `Theme: ${t}. Change theme`); b.title = `Theme: ${t}`; }
}
applyTheme(readTheme());

// ---------------------------------------------------------------- header & footer
export const REPO = "https://github.com/s70239176-ctrl/paysworn";
/** The agent service. Local in dev; in a production build only when VITE_API_BASE names a hosted service. */
export const AGENT_API: string | null = (import.meta.env.VITE_API_BASE as string | undefined) || (import.meta.env.DEV ? "http://127.0.0.1:5181" : null);
/** A testnet pact that shows the whole story: paid by the agent, then stopped by its owner. */
export const SAMPLE_PROOF = "/proof/?net=testnet&pact=7";
type Page = "home" | "app" | "proof";
export function mountChrome(page: Page, extra = "") {
  const nav: [string, string, Page | null][] = page === "home"
    ? [["#how", "How it works", null], ["#security", "Security", null], ["#payees", "For payees", null], ["#status", "Status", null]]
    : [["/", "Overview", "home"], ["/app/", "Set up a pact", "app"], ["/proof/", "Verify a pact", "proof"]];
  const header = document.createElement("header");
  header.className = "site-header";
  header.innerHTML = `<div class="wrap">
    <a class="brand" href="/" aria-label="Paysworn home"><img src="/paysworn.svg" alt="" width="30" height="30"><span class="brand-word">Paysworn</span></a>
    <nav class="nav" aria-label="Main">${nav.map(([h, l, p]) => `<a href="${h}"${p === page ? ` aria-current="page"` : ""}>${l}</a>`).join("")}</nav>
    <div class="header-actions">${extra}
      <button class="btn btn-ghost btn-icon" id="theme-btn" type="button"></button>
      ${page === "home" ? `<a class="btn btn-primary btn-sm" href="/app/">Open app ${icon("arrow")}</a>` : ""}
      <button class="btn btn-ghost btn-icon menu-btn" id="menu-btn" type="button" aria-label="Menu" aria-expanded="false" aria-controls="mobile-nav">${icon("menu")}</button>
    </div></div>
    <nav class="mobile-nav" id="mobile-nav" aria-label="Main" hidden><div class="wrap">${nav.map(([h, l, p]) => `<a href="${h}"${p === page ? ` aria-current="page"` : ""}>${l}</a>`).join("")}</div></nav>`;
  document.body.prepend(header);
  const menuBtn = $("#menu-btn"), mobileNav = $("#mobile-nav");
  const setMenu = (open: boolean) => { mobileNav.hidden = !open; menuBtn.setAttribute("aria-expanded", String(open)); menuBtn.innerHTML = icon(open ? "x" : "menu"); };
  menuBtn.addEventListener("click", () => setMenu(mobileNav.hidden));
  mobileNav.addEventListener("click", (e) => { if ((e.target as HTMLElement).closest("a")) setMenu(false); });
  addEventListener("keydown", (e) => { if (e.key === "Escape" && !mobileNav.hidden) { setMenu(false); menuBtn.focus(); } });
  const footer = document.createElement("footer");
  footer.className = "site-footer";
  footer.innerHTML = `<div class="wrap">
    <div class="stack" style="--stack:8px">
      <a class="brand" href="/" style="font-size:18px"><img src="/paysworn.svg" alt="" width="24" height="24">Paysworn</a>
      <p>Exact local-currency payments from your own dollar wallet, under limits the chain enforces.</p>
      <p class="tiny">Built on Celo with Textile FX and Altana smart wallets for the Agents Open for Business hackathon. Not financial advice; Paysworn never holds your funds.</p>
    </div>
    <div class="cols">
      <a href="/app/">Set up a pact</a><a href="/proof/">Verify a pact</a>
      <a href="${REPO}" target="_blank" rel="noopener">Source code</a>
      <a href="${REPO}/blob/main/docs/REHEARSAL.md" target="_blank" rel="noopener">Testnet evidence</a>
    </div></div>`;
  document.body.append(footer);
  applyTheme(readTheme());
  $("#theme-btn").addEventListener("click", () => {
    const order: Theme[] = ["system", "light", "dark"];
    const next = order[(order.indexOf(readTheme()) + 1) % 3]!;
    try { localStorage.setItem(THEME_KEY, next); } catch { /* storage blocked: apply for this page only */ }
    applyTheme(next);
  });
  const onScroll = () => header.classList.toggle("scrolled", scrollY > 4);
  addEventListener("scroll", onScroll, { passive: true }); onScroll();
}

// ---------------------------------------------------------------- feedback: toast, copy, confirm
let toastBox: HTMLElement | undefined;
export function toast(message: string, kind: "ok" | "bad" = "ok") {
  toastBox ??= Object.assign(document.body.appendChild(document.createElement("div")), { className: "toasts" });
  toastBox.setAttribute("role", "status");
  const t = document.createElement("div");
  t.className = `toast ${kind === "bad" ? "bad" : ""}`;
  t.innerHTML = `${icon(kind === "bad" ? "alert" : "checkCircle")}<span>${esc(message)}</span>`;
  toastBox.append(t);
  setTimeout(() => t.remove(), 3200);
}
export function copyButton(text: string, label = "Copy") {
  return `<button type="button" class="copy-btn" data-copy="${esc(text)}" aria-label="${esc(label)}" title="${esc(label)}">${icon("copy")}</button>`;
}
// One delegated handler for every [data-copy] button on the page.
document.addEventListener("click", async (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-copy]");
  if (!b) return;
  try {
    await navigator.clipboard.writeText(b.dataset.copy!);
    b.classList.add("copied"); const prev = b.innerHTML; if (b.classList.contains("copy-btn")) b.innerHTML = icon("check");
    toast("Copied to clipboard");
    setTimeout(() => { b.classList.remove("copied"); if (b.classList.contains("copy-btn")) b.innerHTML = prev; }, 1600);
  } catch { toast("Couldn't copy. Select the text and copy it instead.", "bad"); }
});

export function confirmDialog(o: { title: string; body: string; confirm: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    const d = document.createElement("dialog");
    d.className = "modal";
    d.setAttribute("aria-labelledby", "modal-title");
    d.innerHTML = `<div class="mb">${o.danger ? `<div class="mi">${icon("stop")}</div>` : ""}<h3 id="modal-title">${esc(o.title)}</h3><div class="ink-2 small stack" style="--stack:8px">${o.body}</div></div>
      <div class="mf"><button class="btn" value="cancel" type="button" data-act="no">Cancel</button><button class="btn ${o.danger ? "btn-danger" : "btn-primary"}" type="button" data-act="yes">${esc(o.confirm)}</button></div>`;
    document.body.append(d);
    const done = (v: boolean) => { d.close(); d.remove(); resolve(v); };
    d.addEventListener("cancel", (e) => { e.preventDefault(); done(false); });
    d.addEventListener("click", (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
      if (act) done(act === "yes"); else if (e.target === d) done(false);
    });
    d.showModal();
    ($('[data-act="no"]', d) as HTMLButtonElement).focus();
  });
}

export const qrSvg = (text: string) => renderSVG(text, { border: 0, ecc: "M", whiteColor: "#ffffff", blackColor: "#0f2a1d" });

// ---------------------------------------------------------------- formatting
export const CURRENCIES: Record<string, { sym: string; name: string; country: string; prefix: boolean }> = {
  cNGN: { sym: "₦", name: "Nigerian naira", country: "Nigeria", prefix: true },
  tNGN: { sym: "₦", name: "Test naira", country: "Testnet", prefix: true },
  IDRX: { sym: "Rp", name: "Indonesian rupiah", country: "Indonesia", prefix: true },
  wARS: { sym: "ARS$", name: "Argentine peso", country: "Argentina", prefix: true },
  wBRL: { sym: "R$", name: "Brazilian real", country: "Brazil", prefix: true },
};
export const currency = (symbol: string) => CURRENCIES[symbol] ?? { sym: symbol, name: symbol, country: "", prefix: false };
const nf = (max: number, min = 0) => new Intl.NumberFormat(undefined, { maximumFractionDigits: max, minimumFractionDigits: min });
/** "₦2,000" / "Rp 15,000" / "12.5 XYZ" — local currency for display. */
export function money(amount: number, symbol: string, max = 2) {
  const c = currency(symbol);
  const n = nf(max).format(amount);
  if (!c.prefix) return `${n} ${symbol}`;
  return c.sym.length > 1 && /[a-z]$/i.test(c.sym) ? `${c.sym} ${n}` : `${c.sym}${n}`;
}
export const usd = (x: number, digits = 2) => `$${nf(digits, Math.min(2, digits)).format(x)}`;
export const pct = (x: number, digits = 2) => `${x >= 0 ? "+" : "−"}${nf(digits, digits).format(Math.abs(x))}%`;
export const rateFmt = (x: number) => nf(x >= 100 ? 2 : 4).format(x);
export function every(s: number) {
  if (s % 86_400 === 0) { const d = s / 86_400; return d === 1 ? "day" : d === 7 ? "week" : d === 30 ? "30 days" : `${d} days`; }
  if (s % 3600 === 0) return s === 3600 ? "hour" : `${s / 3600} hours`;
  if (s % 60 === 0) return s === 60 ? "minute" : `${s / 60} minutes`;
  return `${s} seconds`;
}
export const when = (unix: number | bigint) => new Date(Number(unix) * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
export const day = (unix: number | bigint) => new Date(Number(unix) * 1000).toLocaleDateString(undefined, { dateStyle: "medium" });
export function relative(unix: number | bigint, now = Date.now() / 1000) {
  const d = Number(unix) - now, a = Math.abs(d);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  if (a < 45) return d >= 0 ? "in a few seconds" : "just now";
  if (a < 3600) return rtf.format(Math.round(d / 60), "minute");
  if (a < 86_400) return rtf.format(Math.round(d / 3600), "hour");
  return rtf.format(Math.round(d / 86_400), "day");
}
/** Error → one readable line (Altana errors carry statement/action). */
export function explain(e: unknown) {
  const x = e as { statement?: string; action?: string; message?: string };
  return x.statement ? `${x.statement}${x.action ? ` ${x.action}` : ""}` : (x.message ?? String(e)).split("\n")[0]!;
}
export const txLink = (explorer: string, tx: string, label = "View transaction") =>
  `<a href="${esc(explorer)}/tx/${esc(tx)}" target="_blank" rel="noopener">${esc(label)} ${icon("external", "", "opens in a new tab")}</a>`;
export const addrLink = (explorer: string, a: string, label?: string) =>
  `<span class="addr"><a href="${esc(explorer)}/address/${esc(a)}" target="_blank" rel="noopener" title="${esc(a)}">${esc(label ?? short(a))}</a>${copyButton(a, "Copy address")}</span>`;

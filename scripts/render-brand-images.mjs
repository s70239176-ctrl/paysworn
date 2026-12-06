// Renders the social-share card (og.png, 1200x630) and the home-screen icon (apple-touch-icon.png, 180x180)
// into agent/ (the site's public folder), from HTML in Paysworn's own type and colours.
// Run: node scripts/render-brand-images.mjs
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import puppeteer from "puppeteer-core";

const font = (pkg, file) => pathToFileURL(`node_modules/@fontsource-variable/${pkg}/files/${file}`).href;
const logo = readFileSync("agent/paysworn.svg", "utf8");
const css = `
@font-face { font-family: F; src: url(${font("fraunces", "fraunces-latin-opsz-normal.woff2")}) format("woff2-variations"); font-weight: 100 900; }
@font-face { font-family: S; src: url(${font("instrument-sans", "instrument-sans-latin-wght-normal.woff2")}) format("woff2-variations"); font-weight: 400 700; }
@font-face { font-family: N; src: url(${font("inter-tight", "inter-tight-latin-ext-wght-normal.woff2")}) format("woff2-variations"); font-weight: 100 900; }
* { margin: 0; box-sizing: border-box; }
body { width: 1200px; height: 630px; background: #0f2a1d; color: #eef3ec; font-family: S, N, sans-serif; overflow: hidden; position: relative;
  background-image: radial-gradient(90% 80% at 100% 0%, rgba(252,255,82,.14), transparent 55%), radial-gradient(70% 70% at 0% 100%, rgba(53,208,127,.16), transparent 60%),
  repeating-linear-gradient(135deg, rgba(255,255,255,.025) 0 2px, transparent 2px 10px); }
.frame { position: absolute; inset: 22px; border: 1px solid rgba(238,243,236,.16); border-radius: 26px; }
.brand { position: absolute; left: 72px; top: 64px; display: flex; gap: 16px; align-items: center; font: 600 38px/1 F, N, serif; letter-spacing: -.01em; }
.brand svg { width: 56px; height: 56px; border-radius: 14px; }
h1 { position: absolute; left: 72px; top: 170px; width: 700px; font: 480 76px/1.02 F, N, serif; letter-spacing: -.035em; }
h1 em { color: #35d07f; font-style: italic; }
p { position: absolute; left: 72px; bottom: 70px; font-size: 26px; color: #a9bcb0; letter-spacing: -.005em; }
p b { color: #fcff52; font-weight: 600; }
.chip { position: absolute; right: 72px; top: 200px; width: 330px; padding: 28px; border-radius: 22px; background: rgba(255,255,255,.06); border: 1px solid rgba(238,243,236,.16); }
.chip .k { font-size: 17px; letter-spacing: .14em; text-transform: uppercase; color: #a9bcb0; }
.chip .v { font: 500 64px/1 F, N, serif; margin: 14px 0 6px; letter-spacing: -.02em; }
.chip .s { font-size: 21px; color: #a9bcb0; }
.chip .g { margin-top: 18px; font-size: 24px; font-weight: 600; color: #35d07f; }
`;
const og = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div class="frame"></div>
<div class="brand">${logo}Paysworn</div>
<h1>Pay the people you owe, <em>exactly</em>.</h1>
<div class="chip"><div class="k">Real payment · Celo mainnet</div><div class="v">₦1,600</div><div class="s">for $1.0977, all fees included</div><div class="g">+6.74% vs the official rate</div></div>
<p>From your own dollar wallet, under limits the chain enforces. <b>Live on Celo mainnet.</b></p></body></html>`;
const icon = `<!doctype html><html><head><style>*{margin:0} body{width:180px;height:180px;background:#0f2a1d} svg{width:180px;height:180px}</style></head><body>${logo.replace('rx="28"', 'rx="0"')}</body></html>`;

const browser = await puppeteer.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true, args: ["--allow-file-access-from-files"] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 630, deviceScaleFactor: 1 });
  await page.setContent(og, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "agent/og.png", type: "png" });
  console.log("saved agent/og.png");
  await page.setViewport({ width: 180, height: 180, deviceScaleFactor: 1 });
  await page.setContent(icon, { waitUntil: "load" });
  await page.screenshot({ path: "agent/apple-touch-icon.png", type: "png" });
  console.log("saved agent/apple-touch-icon.png");
} catch (e) { console.error("render failed:", e); process.exitCode = 1; }
finally { await browser.close().catch(() => {}); process.exit(process.exitCode ?? 0); }

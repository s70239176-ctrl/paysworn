// Captures real screens of the live site for the landing page's device mockups (WebP, 2x). Uses a virtual
// passkey on Celo mainnet (nothing is signed or spent) and the real mainnet pact #1 as read-only data; crops
// to the app's main panel so no unrelated wallet address appears.
// Run: node scripts/capture-screens.mjs [outDir=site/shots]
import { mkdirSync } from "node:fs";
import puppeteer from "puppeteer-core";

const SITE = "https://paysworn.vercel.app";
const OUT = process.argv[2] ?? "site/shots";
const PHONE_ONLY = process.argv.includes("--phone-only");
mkdirSync(OUT, { recursive: true });
const PACT = {
  params: { payee: "0xE36f3B98e8f4D18d81924FD977DC52dcee1F0942", local: { symbol: "cNGN", address: "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f", decimals: 6 }, amountPerPayment: "1600000000", intervalSeconds: 86400, durationDays: 6, payments: 1, dollarsPerPaymentEstimate: "1097729" },
  policy: { windowSeconds: 0 }, baselineCostPct: 3.5,
};
const browser = await puppeteer.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true, protocolTimeout: 300_000 });
const shot = async (page, sel, name) => {
  // Clean frame: no sticky site header over the panel, no transient toasts.
  await page.evaluate(() => { document.querySelector(".site-header")?.style.setProperty("position", "static"); document.querySelector(".toasts")?.remove(); window.scrollTo(0, 0); });
  await new Promise((r) => setTimeout(r, 400));
  const el = await page.$(sel);
  await el.screenshot({ path: `${OUT}/${name}.webp`, type: "webp", quality: 86 });
  console.log(`saved ${OUT}/${name}.webp`);
};
try {
  // ---- app screens (desktop, light theme for contrast inside the dark hero)
  if (!PHONE_ONLY) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1180, height: 900, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  const cdp = await page.createCDPSession();
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto(`${SITE}/app/`, { waitUntil: "networkidle0", timeout: 180_000 });
  await page.waitForSelector("#create", { timeout: 120_000 });
  await shot(page, "#view", "app-wallet");
  await page.$eval("#create", (b) => b.click());
  await page.waitForFunction(() => document.querySelector(".addr-box .mono"), { timeout: 120_000 });
  const addr = await page.$eval(".addr-box .mono", (e) => e.textContent.trim());
  const key = `paysworn:mainnet:${addr}`;
  const go = async (progress, until) => {
    await page.evaluate((k, v) => localStorage.setItem(k, v), key, JSON.stringify(progress));
    await page.reload({ waitUntil: "networkidle0" });
    await page.waitForSelector("#signin", { timeout: 60_000 }); await page.$eval("#signin", (b) => b.click());
    await page.waitForFunction(until, { timeout: 120_000 });
  };
  // Review (Sign step)
  await go(PACT, () => !!document.querySelector(".mandate"));
  await shot(page, "#view", "app-review");
  // Pact form with the live Textile quote (Edit from the review)
  await page.$eval("#back", (b) => b.click());
  await page.waitForFunction(() => /vs official rate/.test(document.getElementById("quote")?.innerText ?? ""), { timeout: 60_000 });
  await page.$eval("#payee", (e) => { e.value = "0xE36f3B98e8f4D18d81924FD977DC52dcee1F0942"; e.dispatchEvent(new Event("input", { bubbles: true })); });
  await shot(page, "#view", "app-pact");
  // Done view: the real pact #1's agent timeline and receipt
  await go({ ...PACT, pactId: "1", proofUrl: `${SITE}/proof/?pact=1`, prep: { token: "x", converter: { publicKey: "0x00", address: "0x0000000000000000000000000000000000000001" }, payer: { publicKey: "0x00", address: "0x0000000000000000000000000000000000000002" } } },
    () => !!document.querySelector(".receipt"));
  await page.waitForFunction(() => /Payments stopped|ended/.test(document.getElementById("done-hero")?.innerText ?? ""), { timeout: 60_000 }).catch(() => {});
  await page.evaluate(() => { document.getElementById("change")?.remove(); document.querySelector(".danger")?.remove(); });
  await shot(page, "#view", "app-done");
  await page.close();
  }

  // ---- proof page on a phone (dark), pact #1
  const ph = await browser.newPage();
  await ph.setViewport({ width: 390, height: 844, deviceScaleFactor: 3, isMobile: true });
  await ph.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
  await ph.goto(`${SITE}/proof/?pact=1`, { waitUntil: "networkidle0", timeout: 180_000 });
  await ph.waitForFunction(() => /AMOUNT/i.test(document.getElementById("hist")?.innerText ?? ""), { timeout: 90_000 });
  await ph.screenshot({ path: `${OUT}/proof-phone.webp`, type: "webp", quality: 86 });
  console.log(`saved ${OUT}/proof-phone.webp`);
  // Instant scroll (the site uses smooth scrolling, which a screenshot would catch mid-way), then let it settle.
  await ph.evaluate(() => {
    document.documentElement.style.scrollBehavior = "auto";
    const hdr = document.querySelector(".site-header")?.getBoundingClientRect().height ?? 0;
    const y = document.getElementById("pact-card").getBoundingClientRect().top + window.scrollY - hdr - 14;
    window.scrollTo({ top: y, behavior: "instant" });
  });
  await new Promise((r) => setTimeout(r, 600));
  await ph.screenshot({ path: `${OUT}/proof-phone-pact.webp`, type: "webp", quality: 86 });
  console.log(`saved ${OUT}/proof-phone-pact.webp`);
} catch (e) { console.error("capture failed:", e); process.exitCode = 1; } finally { await browser.close().catch(() => {}); process.exit(process.exitCode ?? 0); }

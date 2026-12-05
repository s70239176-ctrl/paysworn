// End-to-end: a passkey wallet that was created but never used, then forgotten by the page, can be reopened
// and can send its first transaction. Runs the real app in Edge/Chromium with a CDP virtual authenticator
// (a real WebAuthn passkey, no human needed) against the agent service on Celo Sepolia.
//   1. Create a wallet with a passkey; note its address.
//   2. Forget everything the page knew about it (as a reload or a new device would) and reload.
//   3. Sign in: the app must reopen the SAME wallet from the passkey alone.
//   4. Get test funds, create a pact and sign it: the first transaction must confirm with the rebuilt key.
// Needs: npm run site:dev (port 5182) and the agent service on 5181 with testnet.
// Run: node scripts/e2e-passkey-recovery.mjs
import puppeteer from "puppeteer-core";

const EDGE = process.env.BROWSER ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const APP = process.env.APP_URL ?? "http://localhost:5182/app/?net=testnet"; // WebAuthn rejects IP-address origins
const log = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);

const browser = await puppeteer.launch({ executablePath: EDGE, headless: true, protocolTimeout: 600_000, args: ["--no-first-run", "--no-default-browser-check"] });
try {
  const page = await browser.newPage();
  page.on("pageerror", (e) => log(`page error: ${e.message}`));
  const cdp = await page.createCDPSession();
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const step = (name) => page.waitForFunction((n) => document.querySelector(".stepper .on")?.textContent?.includes(n), { timeout: 120_000 }, name);
  const msg = () => page.evaluate(() => document.getElementById("msg")?.innerText ?? "");

  // 1. create
  await page.goto(APP, { waitUntil: "networkidle0" });
  await page.waitForSelector("#create");
  await page.click("#create");
  await step("Fund");
  const created = await page.$eval(".addr-box .mono", (e) => e.textContent.trim());
  const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
  log(`1. created passkey wallet ${created} (passkeys on device: ${credentials.length}, name: ${credentials[0]?.userName ?? "?"})`);

  // 2. forget and reload: the page no longer knows the wallet or its public key
  await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("paysworn:")) localStorage.removeItem(k); });
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector("#signin");
  log("2. page reloaded with no memory of the wallet");

  // 3. sign in from the passkey alone
  await page.click("#signin");
  await page.waitForFunction(() => document.querySelector(".stepper .on")?.textContent?.includes("Fund") || document.querySelector("#msg .banner.bad"), { timeout: 60_000 });
  if (await page.$("#msg .banner.bad")) throw new Error(`sign-in failed: ${await msg()}`);
  const reopened = await page.$eval(".addr-box .mono", (e) => e.textContent.trim());
  if (reopened.toLowerCase() !== created.toLowerCase()) throw new Error(`reopened a different wallet: ${reopened}`);
  log(`3. signed in again: same wallet ${reopened}`);

  // 4. first transaction with the rebuilt key
  await page.click("#faucet");
  await page.waitForFunction(() => !document.getElementById("next")?.disabled, { timeout: 90_000 })
    .catch(async () => { throw new Error(`test funds didn't arrive: ${await msg()}`); });
  await page.$eval("#next", (b) => b.click());
  await page.waitForSelector("#payee");
  const payee = `0x${[...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  await page.type("#payee", payee);
  await page.waitForFunction(() => !document.getElementById("next")?.disabled, { timeout: 60_000 });
  await page.$eval("#next", (b) => b.click());
  await page.waitForSelector("#go");
  await page.$eval("#go", (b) => b.click()); // direct click: the sticky header can cover a coordinate click
  log("4. signing: create pact, then grant both keys, all with the rebuilt passkey key…");
  const t0 = Date.now();
  for (let last = ""; ; ) { // poll, reporting each task as it changes
    const st = await page.evaluate(() => ({ done: !!document.querySelector(".stepper .on")?.textContent?.includes("Done"), fail: !!document.querySelector(".task.fail"),
      tasks: [...document.querySelectorAll(".task")].map((t) => `${t.className.replace("task", "").trim() || "todo"}:${t.querySelector(".t")?.textContent}`).join(" | ") }));
    if (st.tasks && st.tasks !== last) { log(`   ${st.tasks}`); last = st.tasks; }
    if (st.done || st.fail) break;
    if (Date.now() - t0 > 420_000) throw new Error(`signing didn't finish in 7 minutes: ${st.tasks} ${await msg()}`);
    await new Promise((r) => setTimeout(r, 5000));
  }
  if (await page.$(".task.fail")) throw new Error(`signing failed: ${await page.$eval(".task.fail", (e) => e.innerText)}`);
  const pact = await page.evaluate(() => document.querySelector(".done-hero")?.innerText.match(/pact #\d+/)?.[0]);
  log(`PASS: never-used wallet reopened from its passkey and confirmed its first transactions (${pact})`);
} finally {
  await browser.close();
}

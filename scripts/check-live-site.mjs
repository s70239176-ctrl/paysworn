// Crawls the live site in Edge (desktop + mobile) and checks it is Celo mainnet only: no testnet wording, live
// mainnet quote, proof page reads the mainnet PayeeLock, a new passkey wallet (virtual authenticator) passes the
// mainnet relay check and the Fund step shows the live setup cost. Spends nothing.
// Run: node scripts/check-live-site.mjs <screenshot-dir>
import puppeteer from "puppeteer-core";
const SITE = "https://paysworn.vercel.app";
const SHOTS = process.argv[2];
const TESTNET = /testnet|sepolia|test money|test funds|temporary wallet|tUSD|tNGN|faucet/i;
const browser = await puppeteer.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true, protocolTimeout: 300_000 });
const results = [];
const check = (name, ok, detail = "") => { results.push(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`); };
async function open(url, viewport) {
  const page = await browser.newPage();
  await page.setViewport(viewport);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(url, { waitUntil: "networkidle0", timeout: 90_000 });
  return { page, errors };
}
const visibleText = (page) => page.evaluate(() => document.body.innerText);
try {
  for (const [label, vp] of [["desktop", { width: 1440, height: 900 }], ["mobile", { width: 390, height: 844, isMobile: true, deviceScaleFactor: 2 }]]) {
    // Landing
    const { page: home, errors: he } = await open(`${SITE}/`, vp);
    await home.waitForFunction(() => !document.getElementById("live-quote")?.hidden, { timeout: 30_000 }).catch(() => {});
    const ht = await visibleText(home);
    check(`[${label}] landing: no testnet wording`, !TESTNET.test(ht), (ht.match(TESTNET) ?? [""])[0]);
    check(`[${label}] landing: says live on Celo mainnet`, /Live on Celo mainnet/.test(ht));
    const lq = await home.evaluate(() => ({ shown: !document.getElementById("live-quote")?.hidden, cost: document.getElementById("lq-cost")?.textContent, vs: document.getElementById("lq-vs")?.textContent, fact: document.getElementById("fact-rate")?.textContent }));
    check(`[${label}] landing: live mainnet quote shown`, lq.shown && /\$/.test(lq.cost ?? "") && /%/.test(lq.vs ?? ""), `₦1,600 = ${lq.cost}, ${lq.vs}; headline ${lq.fact}`);
    check(`[${label}] landing: no page errors`, he.length === 0, he.join(" | ").slice(0, 160));
    check(`[${label}] landing: no horizontal overflow`, await home.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await home.screenshot({ path: `${SHOTS}/live-home-${label}.png`, fullPage: true });
    await home.close();

    // Proof page: empty, missing pact, old testnet link
    const { page: proof, errors: pe } = await open(`${SITE}/proof/`, vp);
    const pt = await visibleText(proof);
    check(`[${label}] proof: no testnet wording`, !TESTNET.test(pt), (pt.match(TESTNET) ?? [""])[0]);
    check(`[${label}] proof: no network picker`, !(await proof.$("#lk-net")));
    check(`[${label}] proof: no page errors`, pe.length === 0, pe.join(" | ").slice(0, 160));
    await proof.screenshot({ path: `${SHOTS}/live-proof-${label}.png`, fullPage: true });
    await proof.goto(`${SITE}/proof/?pact=0`, { waitUntil: "networkidle0" });
    await proof.waitForFunction(() => !/Checking/.test(document.getElementById("verdict-badge")?.textContent ?? ""), { timeout: 60_000 });
    const p0 = await proof.evaluate(() => `${document.getElementById("verdict-badge").innerText} | ${document.getElementById("verdict-title").innerText} | ${document.getElementById("verdict-where").innerText}`);
    check(`[${label}] proof ?pact=0 reads Celo mainnet`, /Celo mainnet/.test(p0) && /0x67cf/i.test(p0), p0);
    await proof.goto(`${SITE}/proof/?net=testnet&pact=7`, { waitUntil: "networkidle0" });
    const pOld = await proof.evaluate(() => document.getElementById("verdict-title").innerText);
    check(`[${label}] proof: old testnet link gets the mainnet-only notice`, /another network/.test(pOld), pOld);
    await proof.close();

    // App: header badge, wallet step, create a real mainnet wallet with a virtual passkey, Fund step
    const { page: app, errors: ae } = await open(`${SITE}/app/`, vp);
    const cdp = await app.createCDPSession();
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
    await app.waitForSelector("#create", { timeout: 90_000 });
    const at = await visibleText(app);
    check(`[${label}] app: no testnet wording`, !TESTNET.test(at), (at.match(TESTNET) ?? [""])[0]);
    check(`[${label}] app: mainnet badge, no network picker, no temporary wallet`, (await app.$(".net-badge")) !== null && !(await app.$("#network")) && !(await app.$("#temp")));
    await app.screenshot({ path: `${SHOTS}/live-app-wallet-${label}.png`, fullPage: true });
    await app.$eval("#create", (b) => b.click());
    await app.waitForFunction(() => /Your wallet address on Celo|Don't fund this wallet/.test(document.getElementById("view")?.innerText ?? ""), { timeout: 120_000 });
    await app.waitForFunction(() => !document.querySelector("#t-celo .skeleton"), { timeout: 60_000 }).catch(() => {});
    const ft = await app.evaluate(() => document.getElementById("view").innerText);
    const need = ft.match(/About (\d+) CELO/)?.[1];
    check(`[${label}] app: new mainnet wallet passes the relay check`, /Your wallet address on Celo/.test(ft) && !/Don't fund/.test(ft));
    check(`[${label}] app: Fund step shows the live CELO needed`, !!need && Number(need) > 20 && Number(need) < 60, `about ${need} CELO`);
    check(`[${label}] app: Continue locked until funded`, await app.$eval("#next", (b) => b.disabled));
    check(`[${label}] app: no faucet, no testnet wording on Fund`, !(await app.$("#faucet")) && !TESTNET.test(ft));
    check(`[${label}] app: no page errors`, ae.length === 0, ae.join(" | ").slice(0, 160));
    await app.screenshot({ path: `${SHOTS}/live-app-fund-${label}.png`, fullPage: true });
    await app.close();
  }
} finally {
  await browser.close();
  console.log(results.join("\n"));
}

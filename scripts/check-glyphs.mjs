// Checks that the site's fonts draw the currency symbols Paysworn shows, rather than falling back to another
// font. Run against a running site: node scripts/check-glyphs.mjs [url]
import puppeteer from "puppeteer-core";
const URL = process.argv[2] ?? "http://127.0.0.1:5182/";
const browser = await puppeteer.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
try {
  const page = await browser.newPage();
  await page.goto(URL, { waitUntil: "networkidle0", timeout: 90_000 });
  const out = await page.evaluate(async () => {
    const fams = ["Instrument Sans Variable", "Geist Mono Variable", "Fraunces Variable", "Inter Tight Variable"];
    await Promise.all(fams.flatMap((f) => ["400", "600"].map((w) => document.fonts.load(`${w} 20px "${f}"`, "₦₮R$Rp€0x"))));
    const c = document.createElement("canvas").getContext("2d");
    const own = (fam, ch) => {
      const w = (font) => { c.font = font; return c.measureText(ch).width; };
      const a = w(`40px "${fam}", monospace`), b = w(`40px "${fam}", serif`);
      return a === b && !(a === w("40px monospace") && b === w("40px serif"));
    };
    return Object.fromEntries(fams.map((f) => [f, Object.fromEntries(["₦", "₮", "R$", "Rp", "€", "$"].map((ch) => [ch, own(f, ch) ? "ok" : "FALLBACK"]))]));
  });
  console.log(JSON.stringify(out, null, 1));
} finally { await browser.close(); process.exit(0); }

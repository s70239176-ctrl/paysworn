// Health audit for the hosted agent (Render free tier). Reads Render's logs and events for the last window, so
// it proves the service kept itself awake without relying on outside traffic, then makes one public health call.
// Prints one line, "OK: …" or "PROBLEM: …", and exits 0 or 1. Never prints secrets.
// Run: node --env-file=.env scripts/agent-health.mjs [windowHours=2.25]
const KEY = process.env.RENDER_API_KEY?.trim();
const OWNER = "tea-dc8crpflk1mc73bsj5ag", SRV = "srv-dc8d7petlv9c73fbs09g", API = "https://api.render.com/v1";
const HEALTH = "https://paysworn-agent.onrender.com/api/v1/health";
const windowH = Number(process.argv[2] ?? 2.25), MAX_GAP_MIN = 12; // pings every 10 min; Render idles at 15
if (!KEY) { console.log("PROBLEM: RENDER_API_KEY is missing from .env"); process.exit(1); }

async function get(path) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${KEY}`, accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
      if (r.ok) return await r.json();
      if ((r.status < 500 && r.status !== 429) || i >= 3) throw new Error(`Render API ${r.status}`);
    } catch (e) { if (i >= 3) throw e; }
    await new Promise((res) => setTimeout(res, 4000 * (i + 1)));
  }
}
const hhmm = (t) => new Date(t).toISOString().slice(11, 16) + "Z";

const now = Date.now(), from = now - windowH * 3600_000;
const pings = [], boots = [], fails = [], errors = [];
const seen = new Set();
try {
  // Read in 2-hour chunks, each paged to the end: one long paged query was seen to skip stretches of logs.
  for (let c0 = from; c0 < now; c0 += 2 * 3600_000) {
   const c1 = Math.min(now, c0 + 2 * 3600_000);
   let start = new Date(c0).toISOString();
   for (let page = 0; page < 30; page++) {
    const j = await get(`/logs?ownerId=${OWNER}&resource=${SRV}&type=app&direction=forward&limit=100&startTime=${encodeURIComponent(start)}&endTime=${encodeURIComponent(new Date(c1).toISOString())}`);
    for (const l of j?.logs ?? []) {
      const key = `${l.timestamp}|${l.message.slice(0, 60)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let m; try { m = JSON.parse(l.message); } catch { continue; }
      const t = Date.parse(l.timestamp);
      if (m.msg === "keep-alive ping") pings.push(t);
      else if (m.msg === "keep-alive ping failed") fails.push(t);
      else if (m.msg === "paysworn agent service up") boots.push(t);
      else if (m.level === "error") errors.push(`${hhmm(t)} ${m.msg}${m.pact ? ` (pact #${m.pact})` : ""}`);
    }
    if (!j?.hasMore || !j.nextStartTime) break;
    start = j.nextStartTime;
   }
  }
} catch (e) { console.log(`PROBLEM: couldn't read Render logs (${String(e.message ?? e).slice(0, 100)})`); process.exit(1); }

const events = (await get(`/services/${SRV}/events?limit=50`).catch(() => [])).map((x) => x.event);
const deploys = events.filter((e) => e.type === "deploy_started").map((e) => Date.parse(e.timestamp));
const unexplained = boots.filter((b) => !deploys.some((d) => d <= b && b - d < 5 * 60_000));

// Longest stretch without a sign of life: pings and boots both count (after a deploy the new process boots,
// then pings 10 minutes later), from the window start to now.
const marks = [from, ...[...pings, ...boots].sort((a, b) => a - b), now];
let gap = 0, gapAt = from;
for (let i = 1; i < marks.length; i++) if (marks[i] - marks[i - 1] > gap) { gap = marks[i] - marks[i - 1]; gapAt = marks[i - 1]; }
const gapMin = Math.round(gap / 60_000);

// One public health call, retried: a computer just waking up often fails DNS for a few seconds. If this machine
// can't resolve names at all, that's a local network issue, not the agent's: the logs above still decide.
let health = "unreachable", healthy = false, localNetwork = false;
for (let i = 0; i < 4 && !healthy; i++) {
  if (i) await new Promise((res) => setTimeout(res, 10_000));
  try {
    const t0 = Date.now();
    const r = await fetch(HEALTH, { signal: AbortSignal.timeout(60_000) });
    const j = await r.json();
    healthy = r.ok && j.ok === true; localNetwork = false;
    health = `${healthy ? "ok" : `HTTP ${r.status}`} in ${((Date.now() - t0) / 1000).toFixed(1)}s, ${j.activePacts ?? "?"} active pacts`;
  } catch (e) {
    const code = e?.cause?.code ?? "";
    localNetwork = code === "ENOTFOUND" || code === "EAI_AGAIN";
    health = localNetwork ? "not checked (this computer couldn't resolve the address: local network)" : `unreachable (${String(e?.message ?? e).slice(0, 60)})`;
  }
}

const problems = [
  gapMin > MAX_GAP_MIN && `${gapMin} min without a keep-alive ping after ${hhmm(gapAt)} (the service may have slept)`,
  unexplained.length && `restarted without a deploy at ${unexplained.map(hhmm).join(", ")}`,
  fails.length && `${fails.length} failed keep-alive ping${fails.length > 1 ? "s" : ""}`,
  !healthy && !localNetwork && `health check ${health}`,
].filter(Boolean);
const summary = `${pings.length} pings in ${windowH} h, longest gap ${gapMin} min, ${boots.length ? `${boots.length} restart(s), ${unexplained.length} unexplained` : "no restarts"}, ${errors.length} agent error(s), health ${health}`;
console.log(problems.length ? `PROBLEM: ${problems.join("; ")}. (${summary})` : `OK: ${summary}`);
if (errors.length) console.log(`agent errors: ${errors.slice(0, 5).join(" ; ")}`);
process.exit(problems.length ? 1 : 0);

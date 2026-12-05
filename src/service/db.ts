// Agent-service storage on libSQL (SQLite): a local file in development (`file:./data/paysworn.db`), a hosted
// Turso database in production (libsql://…, with an auth token), so state survives hosts with ephemeral disks.
// Private keys are stored only sealed (see crypto.ts); everything else here is non-secret operational state.
import { createClient, type Client, type InValue } from "@libsql/client";
import type { Policy } from "../engine.js";

export interface PrepRow {
  token_hash: string; network: string; wallet: string;
  converter_pub: string; converter_addr: string; converter_sealed: string;
  payer_pub: string; payer_addr: string; payer_sealed: string;
  created_at: number; used: number;
}
export interface PactRow {
  network: string; pact_id: string; wallet: string; local_symbol: string;
  converter_session: string; payer_session: string; converter_sealed: string; payer_sealed: string;
  policy: string; baseline_pct: number | null; webhook_url: string | null; webhook_secret_sealed: string | null;
  status: "active" | "stopped" | "ended"; status_reason: string | null;
  start_at: number; created_at: number; next_check_at: number; fail_count: number; last_decision: string | null;
}
export interface EventRow { id: number; network: string; pact_id: string; t: number; type: string; message: string; data: string | null; tx: string | null }
export interface ReceiptRow { network: string; pact_id: string; t: number; convert_tx: string | null; pay_tx: string; receipt: string }

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS session_prep (
    token_hash TEXT PRIMARY KEY, network TEXT NOT NULL, wallet TEXT NOT NULL,
    converter_pub TEXT NOT NULL, converter_addr TEXT NOT NULL, converter_sealed TEXT NOT NULL,
    payer_pub TEXT NOT NULL, payer_addr TEXT NOT NULL, payer_sealed TEXT NOT NULL,
    created_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS pacts (
    network TEXT NOT NULL, pact_id TEXT NOT NULL, wallet TEXT NOT NULL, local_symbol TEXT NOT NULL,
    converter_session TEXT NOT NULL, payer_session TEXT NOT NULL, converter_sealed TEXT NOT NULL, payer_sealed TEXT NOT NULL,
    policy TEXT NOT NULL, baseline_pct REAL, webhook_url TEXT, webhook_secret_sealed TEXT,
    status TEXT NOT NULL DEFAULT 'active', status_reason TEXT,
    start_at INTEGER NOT NULL, created_at INTEGER NOT NULL, next_check_at INTEGER NOT NULL,
    fail_count INTEGER NOT NULL DEFAULT 0, last_decision TEXT,
    PRIMARY KEY (network, pact_id))`,
  `CREATE TABLE IF NOT EXISTS observations (network TEXT NOT NULL, pact_id TEXT NOT NULL, t INTEGER NOT NULL, rate REAL NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS obs_idx ON observations(network, pact_id, t)`,
  `CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, network TEXT NOT NULL, pact_id TEXT NOT NULL,
    t INTEGER NOT NULL, type TEXT NOT NULL, message TEXT NOT NULL, data TEXT, tx TEXT)`,
  `CREATE INDEX IF NOT EXISTS events_idx ON events(network, pact_id, id)`,
  `CREATE TABLE IF NOT EXISTS receipts (network TEXT NOT NULL, pact_id TEXT NOT NULL, t INTEGER NOT NULL,
    convert_tx TEXT, pay_tx TEXT NOT NULL UNIQUE, receipt TEXT NOT NULL)`,
];

/** The reason the scheduler records when the payer cancels a pact onchain (see engine.decide). */
export const CANCELLED_REASON = "the payer cancelled this pact";

/** A path or URL → a libSQL URL: "./data/x.db" → "file:./data/x.db"; libsql://, https://, file: pass through. */
export const dbUrl = (pathOrUrl: string) => (/^(file:|libsql:|https?:|wss?:)/.test(pathOrUrl) ? pathOrUrl : `file:${pathOrUrl}`);

export class Store {
  private constructor(readonly db: Client) {}

  /** Opens the database and creates the schema. `authToken` is required for a hosted (Turso) database. */
  static async open(pathOrUrl: string, authToken?: string): Promise<Store> {
    const db = createClient({ url: dbUrl(pathOrUrl), authToken: authToken || undefined });
    await db.batch(SCHEMA, "write");
    return new Store(db);
  }

  private async rows<T>(sql: string, args: InValue[] = []): Promise<T[]> {
    const r = await this.db.execute({ sql, args });
    // libSQL rows are array-like with named keys; hand back plain objects.
    return r.rows.map((row) => Object.fromEntries(r.columns.map((c) => [c, row[c]]))) as T[];
  }
  private async one<T>(sql: string, args: InValue[] = []): Promise<T | undefined> { return (await this.rows<T>(sql, args))[0]; }
  private run(sql: string, args: InValue[] = []) { return this.db.execute({ sql, args }); }

  async insertPrep(r: Omit<PrepRow, "used">) {
    await this.run(`INSERT INTO session_prep (token_hash, network, wallet, converter_pub, converter_addr, converter_sealed, payer_pub, payer_addr, payer_sealed, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, [r.token_hash, r.network, r.wallet, r.converter_pub, r.converter_addr, r.converter_sealed, r.payer_pub, r.payer_addr, r.payer_sealed, r.created_at]);
  }
  getPrep(tokenHash: string) { return this.one<PrepRow>("SELECT * FROM session_prep WHERE token_hash = ?", [tokenHash]); }
  /** Atomically consumes a one-time preparation; false when it was already used (two racing registrations). */
  async claimPrep(tokenHash: string): Promise<boolean> {
    return (await this.run("UPDATE session_prep SET used = 1 WHERE token_hash = ? AND used = 0", [tokenHash])).rowsAffected === 1;
  }
  /** Gives a claimed preparation back (registration failed after the claim), so the owner can retry. */
  async releasePrep(tokenHash: string) { await this.run("UPDATE session_prep SET used = 0 WHERE token_hash = ?", [tokenHash]); }
  /** Drop unused preparations older than `maxAgeS` (their keys were never granted). */
  async prunePrep(now: number, maxAgeS = 86_400) { await this.run("DELETE FROM session_prep WHERE used = 0 AND created_at < ?", [now - maxAgeS]); }

  async insertPact(r: Omit<PactRow, "status" | "status_reason" | "fail_count" | "last_decision">) {
    await this.run(`INSERT INTO pacts (network, pact_id, wallet, local_symbol, converter_session, payer_session, converter_sealed, payer_sealed,
      policy, baseline_pct, webhook_url, webhook_secret_sealed, start_at, created_at, next_check_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
      r.network, r.pact_id, r.wallet, r.local_symbol, r.converter_session, r.payer_session, r.converter_sealed, r.payer_sealed,
      r.policy, r.baseline_pct, r.webhook_url, r.webhook_secret_sealed, r.start_at, r.created_at, r.next_check_at]);
  }
  getPact(network: string, pactId: string) { return this.one<PactRow>("SELECT * FROM pacts WHERE network = ? AND pact_id = ?", [network, pactId]); }
  /** Active pacts due by `now`; only on `networks` when given (a host that serves mainnet only skips the rest). */
  duePacts(now: number, networks?: readonly string[]) {
    const only = networks?.length ? ` AND network IN (${networks.map(() => "?").join(",")})` : "";
    return this.rows<PactRow>(`SELECT * FROM pacts WHERE status = 'active' AND next_check_at <= ?${only} ORDER BY next_check_at LIMIT 50`, [now, ...(networks ?? [])]);
  }
  async activeCount(networks?: readonly string[]): Promise<number> {
    const only = networks?.length ? ` AND network IN (${networks.map(() => "?").join(",")})` : "";
    return Number((await this.one<{ n: number }>(`SELECT COUNT(*) AS n FROM pacts WHERE status = 'active'${only}`, [...(networks ?? [])]))?.n ?? 0);
  }
  async schedule(network: string, pactId: string, nextCheckAt: number, lastDecision: string | null, failCount: number) {
    await this.run("UPDATE pacts SET next_check_at = ?, last_decision = ?, fail_count = ? WHERE network = ? AND pact_id = ?", [nextCheckAt, lastDecision, failCount, network, pactId]);
  }
  /**
   * Claims a managed pact for handover to a new pact, atomically: only one handover can win. Accepts a pact the
   * agent still runs, or one it already ended because the payer cancelled it onchain.
   */
  async claimForHandover(network: string, pactId: string, reason: string): Promise<boolean> {
    const r = await this.run(
      `UPDATE pacts SET status = 'ended', status_reason = ? WHERE network = ? AND pact_id = ?
         AND (status = 'active' OR (status = 'ended' AND status_reason = ?))`,
      [reason, network, pactId, CANCELLED_REASON]);
    return r.rowsAffected === 1;
  }

  async setStatus(network: string, pactId: string, status: PactRow["status"], reason: string) {
    await this.run("UPDATE pacts SET status = ?, status_reason = ? WHERE network = ? AND pact_id = ?", [status, reason, network, pactId]);
  }

  async addObservation(network: string, pactId: string, t: number, rate: number) {
    await this.run("INSERT INTO observations (network, pact_id, t, rate) VALUES (?,?,?,?)", [network, pactId, t, rate]);
  }
  observations(network: string, pactId: string, since: number) {
    return this.rows<{ t: number; rate: number }>("SELECT t, rate FROM observations WHERE network = ? AND pact_id = ? AND t >= ? ORDER BY t", [network, pactId, since]);
  }

  async addEvent(e: Omit<EventRow, "id">): Promise<number> {
    const r = await this.run("INSERT INTO events (network, pact_id, t, type, message, data, tx) VALUES (?,?,?,?,?,?,?)", [e.network, e.pact_id, e.t, e.type, e.message, e.data, e.tx]);
    return Number(r.lastInsertRowid ?? 0);
  }
  events(network: string, pactId: string, limit = 100) {
    return this.rows<EventRow>("SELECT * FROM events WHERE network = ? AND pact_id = ? ORDER BY id DESC LIMIT ?", [network, pactId, limit]);
  }

  async addReceipt(r: ReceiptRow) {
    await this.run("INSERT OR IGNORE INTO receipts (network, pact_id, t, convert_tx, pay_tx, receipt) VALUES (?,?,?,?,?,?)", [r.network, r.pact_id, r.t, r.convert_tx, r.pay_tx, r.receipt]);
  }
  receipts(network: string, pactId: string) {
    return this.rows<ReceiptRow>("SELECT * FROM receipts WHERE network = ? AND pact_id = ? ORDER BY t DESC", [network, pactId]);
  }
}

export const parsePolicy = (s: string): Policy => JSON.parse(s) as Policy;

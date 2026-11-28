// Agent-service storage on Node's built-in SQLite (no native dependency). Private keys are stored only
// sealed (see crypto.ts); everything else here is non-secret operational state.
import { DatabaseSync } from "node:sqlite";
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

export class Store {
  readonly db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS session_prep (
        token_hash TEXT PRIMARY KEY, network TEXT NOT NULL, wallet TEXT NOT NULL,
        converter_pub TEXT NOT NULL, converter_addr TEXT NOT NULL, converter_sealed TEXT NOT NULL,
        payer_pub TEXT NOT NULL, payer_addr TEXT NOT NULL, payer_sealed TEXT NOT NULL,
        created_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS pacts (
        network TEXT NOT NULL, pact_id TEXT NOT NULL, wallet TEXT NOT NULL, local_symbol TEXT NOT NULL,
        converter_session TEXT NOT NULL, payer_session TEXT NOT NULL, converter_sealed TEXT NOT NULL, payer_sealed TEXT NOT NULL,
        policy TEXT NOT NULL, baseline_pct REAL, webhook_url TEXT, webhook_secret_sealed TEXT,
        status TEXT NOT NULL DEFAULT 'active', status_reason TEXT,
        start_at INTEGER NOT NULL, created_at INTEGER NOT NULL, next_check_at INTEGER NOT NULL,
        fail_count INTEGER NOT NULL DEFAULT 0, last_decision TEXT,
        PRIMARY KEY (network, pact_id));
      CREATE TABLE IF NOT EXISTS observations (network TEXT NOT NULL, pact_id TEXT NOT NULL, t INTEGER NOT NULL, rate REAL NOT NULL);
      CREATE INDEX IF NOT EXISTS obs_idx ON observations(network, pact_id, t);
      CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, network TEXT NOT NULL, pact_id TEXT NOT NULL,
        t INTEGER NOT NULL, type TEXT NOT NULL, message TEXT NOT NULL, data TEXT, tx TEXT);
      CREATE INDEX IF NOT EXISTS events_idx ON events(network, pact_id, id);
      CREATE TABLE IF NOT EXISTS receipts (network TEXT NOT NULL, pact_id TEXT NOT NULL, t INTEGER NOT NULL,
        convert_tx TEXT, pay_tx TEXT NOT NULL UNIQUE, receipt TEXT NOT NULL);
    `);
  }

  insertPrep(r: Omit<PrepRow, "used">) {
    this.db.prepare(`INSERT INTO session_prep (token_hash, network, wallet, converter_pub, converter_addr, converter_sealed, payer_pub, payer_addr, payer_sealed, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(r.token_hash, r.network, r.wallet, r.converter_pub, r.converter_addr, r.converter_sealed, r.payer_pub, r.payer_addr, r.payer_sealed, r.created_at);
  }
  getPrep(tokenHash: string): PrepRow | undefined {
    return this.db.prepare("SELECT * FROM session_prep WHERE token_hash = ?").get(tokenHash) as PrepRow | undefined;
  }
  markPrepUsed(tokenHash: string) {
    this.db.prepare("UPDATE session_prep SET used = 1 WHERE token_hash = ?").run(tokenHash);
  }
  /** Drop unused preparations older than `maxAgeS` (their keys were never granted). */
  prunePrep(now: number, maxAgeS = 86_400) {
    this.db.prepare("DELETE FROM session_prep WHERE used = 0 AND created_at < ?").run(now - maxAgeS);
  }

  insertPact(r: Omit<PactRow, "status" | "status_reason" | "fail_count" | "last_decision">) {
    this.db.prepare(`INSERT INTO pacts (network, pact_id, wallet, local_symbol, converter_session, payer_session, converter_sealed, payer_sealed,
      policy, baseline_pct, webhook_url, webhook_secret_sealed, start_at, created_at, next_check_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      r.network, r.pact_id, r.wallet, r.local_symbol, r.converter_session, r.payer_session, r.converter_sealed, r.payer_sealed,
      r.policy, r.baseline_pct, r.webhook_url, r.webhook_secret_sealed, r.start_at, r.created_at, r.next_check_at);
  }
  getPact(network: string, pactId: string): PactRow | undefined {
    return this.db.prepare("SELECT * FROM pacts WHERE network = ? AND pact_id = ?").get(network, pactId) as PactRow | undefined;
  }
  duePacts(now: number): PactRow[] {
    return this.db.prepare("SELECT * FROM pacts WHERE status = 'active' AND next_check_at <= ? ORDER BY next_check_at LIMIT 50").all(now) as unknown as PactRow[];
  }
  activeCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM pacts WHERE status = 'active'").get() as { n: number }).n;
  }
  schedule(network: string, pactId: string, nextCheckAt: number, lastDecision: string | null, failCount: number) {
    this.db.prepare("UPDATE pacts SET next_check_at = ?, last_decision = ?, fail_count = ? WHERE network = ? AND pact_id = ?")
      .run(nextCheckAt, lastDecision, failCount, network, pactId);
  }
  setStatus(network: string, pactId: string, status: PactRow["status"], reason: string) {
    this.db.prepare("UPDATE pacts SET status = ?, status_reason = ? WHERE network = ? AND pact_id = ?").run(status, reason, network, pactId);
  }

  addObservation(network: string, pactId: string, t: number, rate: number) {
    this.db.prepare("INSERT INTO observations (network, pact_id, t, rate) VALUES (?,?,?,?)").run(network, pactId, t, rate);
  }
  observations(network: string, pactId: string, since: number): { t: number; rate: number }[] {
    return this.db.prepare("SELECT t, rate FROM observations WHERE network = ? AND pact_id = ? AND t >= ? ORDER BY t").all(network, pactId, since) as { t: number; rate: number }[];
  }

  addEvent(e: Omit<EventRow, "id">): number {
    return Number(this.db.prepare("INSERT INTO events (network, pact_id, t, type, message, data, tx) VALUES (?,?,?,?,?,?,?)")
      .run(e.network, e.pact_id, e.t, e.type, e.message, e.data, e.tx).lastInsertRowid);
  }
  events(network: string, pactId: string, limit = 100): EventRow[] {
    return this.db.prepare("SELECT * FROM events WHERE network = ? AND pact_id = ? ORDER BY id DESC LIMIT ?").all(network, pactId, limit) as unknown as EventRow[];
  }

  addReceipt(r: ReceiptRow) {
    this.db.prepare("INSERT OR IGNORE INTO receipts (network, pact_id, t, convert_tx, pay_tx, receipt) VALUES (?,?,?,?,?,?)")
      .run(r.network, r.pact_id, r.t, r.convert_tx, r.pay_tx, r.receipt);
  }
  receipts(network: string, pactId: string): ReceiptRow[] {
    return this.db.prepare("SELECT * FROM receipts WHERE network = ? AND pact_id = ? ORDER BY t DESC").all(network, pactId) as unknown as ReceiptRow[];
  }
}

export const parsePolicy = (s: string): Policy => JSON.parse(s) as Policy;

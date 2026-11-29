import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

/**
 * The slice of the D1 API the Functions use (prepare/bind/first/all/run, batch), backed by Node's built-in
 * node:sqlite in memory. Runs web/migrations/*.sql in order, with foreign keys on like D1.
 */
const MIGRATIONS = new URL("../../migrations/", import.meta.url);

function norm(v: unknown): unknown {
  if (v === undefined) throw new Error("D1_TYPE_ERROR: undefined is not a supported bind value");
  if (typeof v === "boolean") return v ? 1 : 0;
  return v;
}

class Stmt {
  readonly db: DatabaseSync;
  readonly sql: string;
  readonly params: unknown[];
  constructor(db: DatabaseSync, sql: string, params: unknown[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }
  bind(...params: unknown[]) {
    return new Stmt(this.db, this.sql, params.map(norm));
  }
  async first<T>(col?: string): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.params);
    if (!row) return null;
    return (col ? (row[col] ?? null) : { ...row }) as T;
  }
  async all<T>() {
    return this.allSync<T>();
  }
  allSync<T>() {
    const results = this.db.prepare(this.sql).all(...this.params).map((r) => ({ ...r })) as T[];
    return { results, success: true, meta: { changes: 0 } };
  }
  async run() {
    return this.runSync();
  }
  runSync() {
    const r = this.db.prepare(this.sql).run(...this.params);
    return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
}

export function createD1(): { DB: D1Database; sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(new URL(f, MIGRATIONS), "utf8"));
  }
  const db = {
    prepare: (sql: string) => new Stmt(sqlite, sql),
    async batch(stmts: Stmt[]) {
      sqlite.exec("BEGIN");
      try {
        const out = stmts.map((s) => (/^\s*(SELECT|WITH)/i.test(s.sql) || /RETURNING/i.test(s.sql) ? s.allSync() : s.runSync()));
        sqlite.exec("COMMIT");
        return out;
      } catch (e) {
        sqlite.exec("ROLLBACK");
        throw e;
      }
    },
    async exec(sql: string) {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
  };
  return { DB: db as unknown as D1Database, sqlite };
}

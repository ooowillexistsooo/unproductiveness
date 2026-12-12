import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { D1Like, D1Statement } from '../src/d1';

type SqliteModule = typeof import('node:sqlite');
type Database = InstanceType<SqliteModule['DatabaseSync']>;

// loaded through require so vite does not try to resolve node:sqlite itself
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as SqliteModule;

/** Minimal stand-in for D1's prepared statement API, backed by node:sqlite. */
class SqliteStatement implements D1Statement {
  constructor(
    private readonly db: Database,
    private readonly sql: string,
    private readonly args: unknown[] = [],
  ) {}

  bind(...values: unknown[]): D1Statement {
    return new SqliteStatement(this.db, this.sql, values);
  }

  async all<T = unknown>(): Promise<{ results?: T[] }> {
    const rows = this.db.prepare(this.sql).all(...(this.args as never[]));
    return { results: rows as T[] };
  }

  async first<T = unknown>(): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...(this.args as never[]));
    return (row as T) ?? null;
  }

  async run(): Promise<unknown> {
    return this.db.prepare(this.sql).run(...(this.args as never[]));
  }
}

/** A fresh in-memory database with schema.sql applied. */
export function createD1(): D1Like {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(join(process.cwd(), 'schema.sql'), 'utf8'));
  return { prepare: (sql) => new SqliteStatement(db, sql) };
}

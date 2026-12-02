import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema/index.js';

export type SqliteConnection = Database.Database;

export interface DatabaseHandle {
  readonly sqlite: SqliteConnection;
  readonly orm: BetterSQLite3Database<typeof schema>;
  close(): void;
}

/**
 * Open (or create) the SQLite database.
 *
 * Pragmas are not optional:
 *   - WAL      → readers do not block the single writer
 *   - foreign_keys → ON, because SQLite defaults it OFF
 *   - busy_timeout → wait rather than throw SQLITE_BUSY under concurrency
 */
export function createDatabase(path: string): DatabaseHandle {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }

  const sqlite = new Database(path);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');

  const orm = drizzle(sqlite, { schema });

  return {
    sqlite,
    orm,
    close: () => sqlite.close(),
  };
}

/** Health probe that never throws. */
export function pingDatabase(handle: DatabaseHandle): boolean {
  try {
    handle.sqlite.prepare('select 1 as ok').get();
    return true;
  } catch {
    return false;
  }
}

export { schema };

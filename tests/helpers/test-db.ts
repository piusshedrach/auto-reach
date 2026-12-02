import { createDatabase, type DatabaseHandle } from '../../src/database/client.js';
import { runMigrations } from '../../src/database/migrate.js';

/** In-memory SQLite with the real migration applied. */
export function createTestDatabase(): DatabaseHandle {
  const db = createDatabase(':memory:');
  runMigrations(db);
  return db;
}

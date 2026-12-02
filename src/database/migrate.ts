import { pathToFileURL } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { env } from '../config/env.js';
import { createDatabase, type DatabaseHandle } from './client.js';

export const DEFAULT_MIGRATIONS_FOLDER = './src/database/migrations';

/**
 * Apply every pending migration. Idempotent — Drizzle tracks applied
 * migrations in `__drizzle_migrations`.
 */
export function runMigrations(
  handle: DatabaseHandle,
  migrationsFolder = DEFAULT_MIGRATIONS_FOLDER,
): void {
  migrate(handle.orm, { migrationsFolder });
}

/* CLI entry: `npm run db:migrate` */
const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const handle = createDatabase(env.DATABASE_URL);
  try {
    runMigrations(handle);
    console.log(`Migrations applied to ${env.DATABASE_URL}`);
  } finally {
    handle.close();
  }
}

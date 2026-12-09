import { migrate } from 'drizzle-orm/mysql2/migrator';
import path from 'node:path';
import fs from 'node:fs';
import type { Db } from './client.js';

/** Finds the drizzle folder both in dev (src/db/..) and in the bundled build (dist/..). */
export function migrationsFolder(): string {
  const candidates = [
    path.resolve(process.cwd(), 'apps/server/drizzle'),
    path.resolve(process.cwd(), 'drizzle'),
    path.resolve(__dirnameSafe(), '../drizzle'),
    path.resolve(__dirnameSafe(), '../../drizzle'),
  ];
  const found = candidates.find((p) => fs.existsSync(path.join(p, 'meta/_journal.json')));
  if (!found) throw new Error(`Could not find migrations folder, tried: ${candidates.join(', ')}`);
  return found;
}

function __dirnameSafe(): string {
  // Bundled as CJS -> __dirname exists. In dev (ESM via tsx) fall back to import.meta.
  if (typeof __dirname !== 'undefined') return __dirname;
  return path.dirname(new URL(import.meta.url).pathname);
}

export async function runMigrations(db: Db) {
  await migrate(db, { migrationsFolder: migrationsFolder() });
}

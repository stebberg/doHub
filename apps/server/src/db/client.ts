import { drizzle } from 'drizzle-orm/mysql2';
import mysql from 'mysql2/promise';
import * as schema from './schema.js';

export function createDb(url: string) {
  const pool = mysql.createPool({ uri: url, connectionLimit: 5, timezone: 'Z', dateStrings: false });
  // Keep the DB session in UTC too, so CURRENT_TIMESTAMP matches the JS dates (stored as UTC).
  pool.pool.on('connection', (conn) => { conn.query("SET time_zone = '+00:00'"); });
  const db = drizzle(pool, { schema, mode: 'default' });
  return { db, pool };
}
export type Db = ReturnType<typeof createDb>['db'];
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** Functions that work both inside and outside a transaction. */
export type DbOrTx = Db | Tx;

import './env.js';
import path from 'node:path';
import fs from 'node:fs';
import { config } from './config.js';
import { createDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { buildApp } from './app.js';

function findWebDist(): string | undefined {
  const candidates = [
    path.resolve(process.cwd(), 'apps/web/dist'),
    path.resolve(process.cwd(), '../web/dist'),
    typeof __dirname !== 'undefined' ? path.resolve(__dirname, '../../web/dist') : '',
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(path.join(p, 'index.html')));
}

async function main() {
  const { db } = createDb(config.databaseUrl);
  await runMigrations(db);
  const app = await buildApp({ db }, { webDist: findWebDist(), logger: true });
  // Under Passenger (cPanel) the port is handled by Passenger itself.
  await app.listen({ port: config.port, host: process.env.HOST ?? '127.0.0.1' });
  app.log.info(`doHub ${config.version} listening`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

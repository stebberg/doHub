import os from 'node:os';
import path from 'node:path';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'mysql://dohub:dohub@localhost:3306/dohub_test',
      APP_URL: 'http://localhost:5173',
      DATA_DIR: path.join(os.tmpdir(), `dohub-test-${process.pid}`),
      // The foapps account database (users + sessions), as foapps.com has it.
      CRON_SECRET: 'test-cron-secret',
      FOAPPS_DATABASE_URL: process.env.TEST_FOAPPS_DATABASE_URL ?? 'mysql://dohub:dohub@localhost:3306/dohub_foapps_test',
    },
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 30000,
  },
});

// Bundles the whole server (incl. node_modules) into single CJS files, so the host needs no `npm install`.
import { build } from 'esbuild';
import { execSync } from 'node:child_process';

let sha = process.env.GIT_SHA;
if (!sha) {
  try { sha = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { sha = 'local'; }
}

const common = {
  bundle: true, platform: 'node', target: 'node24', format: 'cjs', sourcemap: true, logLevel: 'info',
  define: { 'globalThis.__GIT_SHA__': JSON.stringify(sha), 'import.meta.url': '__importMetaUrl' },
  banner: { js: 'const __importMetaUrl = require("url").pathToFileURL(__filename).href;' },
};
await build({ ...common, entryPoints: ['src/index.ts'], outfile: 'dist/index.cjs' });

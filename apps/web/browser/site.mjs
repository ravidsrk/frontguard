/** Serves the built site the way Cloudflare does, for the checks in this folder. */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = join(web, 'dist/server/wrangler.json');

/** Every address in the sitemap, as a path. */
export const paths = [...readFileSync(join(web, 'public/sitemap.xml'), 'utf8').matchAll(/<loc>([^<]+)/g)]
  .map(([, url]) => new URL(url).pathname);

/** Runs `check` with the address of the site. BASE_URL checks a site that is already running. */
export async function withSite(port, check) {
  if (process.env.BASE_URL) return check(process.env.BASE_URL.replace(/\/$/, ''));
  if (!existsSync(config)) throw new Error('Build the site first: npm run build:web');
  const wrangler = join(web, '../../node_modules/wrangler/bin/wrangler.js');
  const server = spawn(process.execPath, [wrangler, 'dev', '-c', config, '--port', port, '--inspector-port', port + 1000], {
    cwd: web,
    detached: true,
    env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  for (const stream of [server.stdout, server.stderr]) stream.on('data', (data) => { log += data; });
  const base = `http://localhost:${port}`;
  try {
    for (let tries = 0; ; tries++) {
      if (await fetch(base, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false)) break;
      if (tries === 60 || server.exitCode !== null) throw new Error(`The site did not start.\n${log}`);
      await new Promise((done) => setTimeout(done, 500));
    }
    return await check(base);
  } finally {
    // The group, because wrangler starts the runtime as a process of its own.
    if (server.exitCode === null) process.kill(-server.pid);
  }
}

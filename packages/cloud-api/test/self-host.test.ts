/** Database updates and scheduled work outside Cloudflare (C-26). */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCliD1 } from '../src/db/d1-cli.js';
import { migrate, rollbackLatest } from '../src/db/migrate.js';
import { MIGRATIONS } from '../src/db/migrations/index.js';
import { createNodeSqliteD1, nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const root = join(import.meta.dirname, '..');
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fg-self-host-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('migrate-cli', () => {
  it('updates the database of wrangler dev through the ledger, down and up again', () => {
    const run = (...args: string[]) =>
      execFileSync('npx', ['tsx', 'src/db/migrate-cli.ts', '--local', '--persist-to', dir, ...args], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: dir },
      });
    expect(run()).toContain('Applied pending migrations');
    expect(run()).toContain('up to date');
    expect(run('--rollback')).toContain(`Undid migration ${MIGRATIONS.at(-1)!.version}`);
    expect(run()).toContain('Applied pending migrations');
  }, 120_000);

  it.skipIf(!nodeSqliteAvailable)('runs the same migrations through wrangler commands', async () => {
    const { db } = createNodeSqliteD1();
    const commands: string[] = [];
    // Stands in for `wrangler d1 execute --json`, with a notice in front.
    const execute = async (sql: string, kind: string) => {
      commands.push(sql);
      if (kind === 'statement') {
        return `Notice\n${JSON.stringify([{ results: (await db.prepare(sql).all()).results, success: true }])}`;
      }
      await db.batch(sql.split(/;\n|;$/).filter((s) => s.trim()).map((s) => db.prepare(s)));
      return JSON.stringify([{ results: [], success: true }]);
    };
    const remote = createCliD1(execute);
    await migrate(remote);
    const versions = async () => (await db.prepare('SELECT version FROM schema_migrations').all()).results.length;
    expect(await versions()).toBe(MIGRATIONS.length);
    expect(await migrate(remote)).toBe(0);
    await rollbackLatest(remote);
    expect(await versions()).toBe(MIGRATIONS.length - 1);
    // The change and its ledger entry are sent together, so they cannot come apart.
    expect(commands.at(-1)).toMatch(/DROP[\s\S]*DELETE FROM schema_migrations WHERE version = '\d+';$/);
  });
});

describe('docker-entrypoint.sh', () => {
  /** Starts the container script with stand-ins for `node` and the server. */
  function boot(migrationStatus = 0, extraEnv: Record<string, string> = {}) {
    const log = join(dir, 'log');
    writeFileSync(join(dir, 'node'), `#!/bin/sh\necho "$@" >> '${log}'\ncase "$1" in *migrate*) exit ${migrationStatus};; esac\n`);
    chmodSync(join(dir, 'node'), 0o755);
    const result = spawnSync('sh', [join(root, 'docker-entrypoint.sh'), 'sh', '-c', `echo server >> '${log}'; sleep 2.5`], {
      encoding: 'utf8',
      env: {
        PATH: `${dir}:${process.env.PATH}`, DATA_DIR: dir, DEV_VARS_FILE: join(dir, 'vars'),
        DASHBOARD_SESSION_SECRET: 'x'.repeat(32), SCHEDULE_SECONDS: '1', ...extraEnv,
      },
      timeout: 20_000,
      // The schedule loop ends with the container. Here it has to be stopped with its group.
      detached: true,
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    try {
      process.kill(-result.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
    return { status: result.status, calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [] };
  }

  it('updates existing volumes on every start, and triggers the scheduled work', () => {
    writeFileSync(join(dir, '.migrated'), ''); // left by older images
    const { status, calls } = boot();
    expect(status).toBe(0);
    expect(calls[0]).toBe(`dist/db/migrate-cli.js --local --persist-to ${dir}/wrangler`);
    expect(calls[1]).toBe('server');
    const scheduled = calls.filter((c) => c.includes('/cdn-cgi/handler/scheduled'));
    expect(scheduled.length).toBeGreaterThanOrEqual(1);
    // R-1251: fetch gives up after five minutes, and the log said that the work had failed.
    expect(scheduled[0]).not.toContain('fetch(');
  });

  it('passes values with special characters on unchanged, and refuses those it cannot', () => {
    const values = { ALERT_FROM_EMAIL: 'Alerts #1 <a@b.example>', RESEND_API_KEY: 'a"b$HOME`c\\n ', OPENAI_API_KEY: '"quoted"' };
    expect(boot(0, values).status).toBe(0);
    expect(parseEnv(readFileSync(join(dir, 'vars'), 'utf8'))).toMatchObject(values);
    for (const value of ["it's", 'ends with \\']) {
      const { status } = boot(0, { RESEND_API_KEY: value });
      expect(status, value).toBe(1);
    }
  });

  it('gets every setting it passes on from docker-compose.yml', () => {
    const script = readFileSync(join(root, 'docker-entrypoint.sh'), 'utf8');
    const settings = [
      ...script.slice(script.indexOf('for key in'), script.indexOf('; do\n  write_var')).matchAll(/^ {2}([A-Z_]+)/gm),
    ].map((m) => m[1]);
    const given = [...readFileSync(join(root, 'docker-compose.yml'), 'utf8').matchAll(/^ {6}([A-Z_]+): \$\{\1:/gm)].map((m) => m[1]);
    expect(settings.length).toBeGreaterThan(20);
    expect([...settings, 'SCHEDULE_SECONDS'].filter((name) => !given.includes(name))).toEqual([]);
  });

  it('does not start with a database that could not be updated', () => {
    const { status, calls } = boot(1);
    expect(status).toBe(1);
    expect(calls).not.toContain('server');
  });

  it.each([
    ['SCHEDULE_SECONDS', 'abc'], ['SCHEDULE_SECONDS', '15 min'], ['SCHEDULE_SECONDS', '-5'], ['SCHEDULE_SECONDS', '0'],
    ['ENVIRONMENT', 'Production'], ['ENVIRONMENT', 'prod'],
  ])('does not start with %s=%s, which would leave work or checks out', (name, value) => {
    const { status, calls } = boot(0, { [name]: value });
    expect(status).toBe(1);
    expect(calls).toEqual([]);
  });
});

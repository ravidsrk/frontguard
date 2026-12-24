// The built CLI in a real folder, as in a new sandbox: no git repository, no git settings, no baselines.
// Only the Daytona machine itself is replaced.
import { exec } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe as describeBase, expect, it, vi } from 'vitest';
import { executeRun } from '../src/run-pipeline.js';
import { makeRun, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const cli = fileURLToPath(new URL('../../cli/dist/cli/index.js', import.meta.url));
const missing = !existsSync(cli) ? 'run `npm run build:cli` first' : !nodeSqliteAvailable ? 'needs node:sqlite' : '';
const describe = missing ? describeBase.skip : describeBase;

const h = vi.hoisted(() => ({ create: async (): Promise<unknown> => undefined }));
vi.mock('@daytona/sdk', () => ({ Daytona: class { v0 = { create: () => h.create(), delete: async () => {} }; } }));

let html = '';
const site = createServer((_request, response) => response.setHeader('Content-Type', 'text/html').end(html));
let root = '';

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'frontguard-sandbox-'));
  const bin = join(root, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'frontguard'), `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`, { mode: 0o755 });
  const env = {
    ...process.env,
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_CEILING_DIRECTORIES: root,
  };
  h.create = async () => {
    const home = await mkdtemp(join(root, 'home-'));
    return {
      getUserHomeDir: async () => home,
      fs: {
        uploadFile: async (bytes: Buffer, path: string) => {
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, bytes);
        },
        downloadFile: (path: string) => readFile(path),
        listFiles: async (path: string) => (await readdir(path)).map((name) => ({ name })),
      },
      process: {
        executeCommand: (command: string, cwd = home) =>
          new Promise((done) => {
            exec(command, { cwd, env, maxBuffer: 1e8 }, (error, stdout, stderr) =>
              done({ exitCode: error ? (error.code ?? 1) : 0, result: stdout || stderr }),
            );
          }),
      },
    };
  };
  await new Promise<void>((ready) => site.listen(0, '127.0.0.1', ready));
});
afterAll(async () => {
  site.close();
  await rm(root, { recursive: true, force: true });
});

describe(`a run with the real CLI${missing && ` (skipped: ${missing})`}`, () => {
  it('goes from a first run to baselines, a pass and a regression', async () => {
    const { store, env, visit } = await setupApp();
    const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    const run = async (id: string, at = url) => {
      const createdAt = new Date().toISOString();
      await store.createRun(makeRun(id, { url: at, routes: [{ path: '/' }], viewports: [800], createdAt }), 'ann');
      await executeRun(env, id, store);
      return {
        results: (await store.getRun(id))?.results?.map((r) => r.status),
        images: (await store.listScreenshots(id)).map((s) => s.type).sort(),
      };
    };

    await run('unreachable', 'http://127.0.0.1:1');
    expect(await store.getRun('unreachable')).toMatchObject({
      status: 'failed', error: expect.stringContaining('127.0.0.1:1'), results: [{ status: 'error', error: expect.stringContaining('127.0.0.1:1') }],
    });

    html = '<body style="background:#fff"><h1>Shop</h1></body>';
    expect(await run('first')).toEqual({ results: ['new'], images: ['current'] });
    expect((await visit('ann', '/dashboard/runs/first/approve', { whole_run: '1' })).status).toBe(302);
    expect(await store.getRun('first')).toMatchObject({ baselinesApproved: true });

    expect(await run('same')).toEqual({ results: ['pass'], images: [] });
    html = '<body style="background:#0a0"><h1>Shop</h1></body>';
    expect(await run('changed')).toEqual({ results: ['regression'], images: ['baseline', 'current', 'diff'] });
  }, 90_000);
});

/** Ctrl+C and a cancelled job, on a real process. The browsers get the signal as well, as in a terminal. */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTempDir, writeFiles } from '../fixtures/helpers.js';

const cli = resolve(import.meta.dirname, '../../src/cli/index.ts');
const tsx = import.meta.resolve('tsx');
let server: Server;
let dir: string;
let cleanup: () => void;
let asked: () => void;
let alerts: number;

beforeEach(async () => {
  ({ dir, cleanup } = createTempDir());
  alerts = 0;
  server = createServer((req, res) => {
    if (req.url === '/hook') return void (alerts++, res.end());
    // The capture waits for this page until the signal comes.
    asked();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  execFileSync('git', ['init', '-q', dir]);
  writeFiles(dir, {
    'frontguard.config.json': JSON.stringify({ baseUrl, routes: ['/a', '/b', '/c'], viewports: [400], browsers: ['chromium'], workers: 1 }),
    'frontguard-report/report.html': 'the last report',
  });
});
afterEach(() => {
  server.closeAllConnections();
  server.close();
  cleanup();
});

it.each([
  [['run'], 'SIGINT', 130],
  [['run', '--output', 'json'], 'SIGTERM', 143],
  [['update-baselines', '--confirm-baselines'], 'SIGTERM', 143],
  [['monitor', '--watch', '--webhook', 'HOOK'], 'SIGINT', 130],
] as const)('%s ends on %s with exit code %i, and makes nothing of the pages it has', async (args, signal, code) => {
  const hook = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
  const open = new Promise<void>((done) => { asked = done; });
  const child = spawn(process.execPath, ['--import', tsx, cli, ...args.map((arg) => (arg === 'HOOK' ? hook : arg))], {
    cwd: dir,
    detached: true,
    env: { ...process.env, CI: '', GITHUB_ACTIONS: '', FRONTGUARD_TELEMETRY: '0', TMPDIR: dir },
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const ended = new Promise<number | null>((done) => child.on('close', done));
  await open;
  // The whole group, which is what a terminal does.
  process.kill(-child.pid!, signal);
  expect(await ended).toBe(code);
  expect(output.match(/Stopped before the end\./g)).toHaveLength(1);
  expect(output).not.toMatch(/Render error|Target page|ERRORS|report\.html/);
  expect(readFileSync(join(dir, 'frontguard-report/report.html'), 'utf8')).toBe('the last report');
  expect(readdirSync(dir).filter((name) => name.startsWith('frontguard-compare-'))).toEqual([]);
  expect(existsSync(join(dir, 'frontguard-report/review.json'))).toBe(false);
  expect(alerts).toBe(0);
}, 60_000);

// R-1005
it('ends the command `help` with 0', () => {
  const { status, stdout } = spawnSync(process.execPath, ['--import', tsx, cli, 'help', 'run'], { cwd: dir, encoding: 'utf8' });
  expect(stdout).toContain('--output');
  expect(status).toBe(0);
}, 60_000);

// R-975: Node ends with 0 when nothing is left that can go on.
it.each([['run'], ['run', '--output', 'json'], ['update-baselines', '--confirm-baselines']])('%s %s fails when a hook of a plugin never finishes, and names it', async (...args) => {
  writeFiles(dir, { 'frontguard.config.mjs': "export default { baseUrl: 'http://127.0.0.1:9', routes: ['/'], plugins: [{ name: 'my-plugin', setup: () => new Promise(() => {}) }] };" });
  const child = spawn(process.execPath, ['--import', tsx, cli, ...args, '--config', 'frontguard.config.mjs'], { cwd: dir, env: { ...process.env, CI: '', GITHUB_ACTIONS: '', FRONTGUARD_TELEMETRY: '0', TMPDIR: dir } });
  let told = '';
  child.stderr.on('data', (chunk) => { told += chunk; });
  expect(await new Promise((done) => child.on('close', done))).toBe(2);
  expect(told).toContain('Stopped before it was done, because setup of the plugin "my-plugin" never finished.\n');
}, 60_000);

// R-1021, R-1026
it.each(['teardown', 'onError'])('shows the error that ended the run when a plugin never finishes its %s', (hook) => {
  writeFiles(dir, { 'frontguard.config.mjs': "export default { baseUrl: 'http://127.0.0.1:9', routes: ['/'], plugins: [{ name: 'stuck', HOOK: () => new Promise(() => {}) }, { name: 'bad', beforeDiscover() { throw new Error('the first error'); } }] };".replace('HOOK', hook) });
  const { status, stderr } = spawnSync(process.execPath, ['--import', tsx, cli, 'run', '--config', 'frontguard.config.mjs'], { cwd: dir, encoding: 'utf8', env: { ...process.env, CI: '', GITHUB_ACTIONS: '', FRONTGUARD_TELEMETRY: '0', TMPDIR: dir } });
  expect(status).toBe(2);
  expect(stderr).toMatch(/The plugin "bad" failed in beforeDiscover: the first error/);
  expect(stderr).toContain(`because ${hook} of the plugin "stuck" never finished`);
}, 60_000);

// R-1017
it('shows the line of the plugin that failed with FRONTGUARD_DEBUG=1', () => {
  writeFiles(dir, { 'frontguard.config.mjs': "export default { baseUrl: 'http://127.0.0.1:9', routes: ['/'], plugins: [{ name: 'bad', beforeDiscover() { throw new Error('the first error'); } }] };" });
  const { stdout, stderr } = spawnSync(process.execPath, ['--import', tsx, cli, 'run', '--config', 'frontguard.config.mjs'], { cwd: dir, encoding: 'utf8', env: { ...process.env, CI: '', GITHUB_ACTIONS: '', FRONTGUARD_TELEMETRY: '0', TMPDIR: dir, FRONTGUARD_DEBUG: '1' } });
  expect(stdout + stderr).toMatch(/Caused by Error: the first error\n.*frontguard\.config\.mjs:1:/);
}, 60_000);

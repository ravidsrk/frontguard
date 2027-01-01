import chalk from 'chalk';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../../src/cli/index.js';

describe('the command line', () => {
  let dir: string;
  let server: Server | undefined;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fg-usage-'));
    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    server?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const run = (...args: string[]): Promise<number> => main(['node', 'frontguard', ...args]);

  it.each([
    ['a misspelled option', ['run', '--thresold', '0.1']],
    ['an unknown command', ['rnu']],
    ['a missing value', ['run', '--threshold']],
  ])('exits 2 for %s, because 1 means a regression', async (_what, args) => {
    expect(await run(...args)).toBe(2);
  });

  it('names a command that does not exist', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const meant = { revie: 'review', reveiw: 'review', reject: 'reject-fix', rnu: 'run', 'udpate-baselines': 'update-baselines', update: 'update-baselines', prune: 'prune-baselines', RUN: 'run' };
    for (const [word, name] of Object.entries(meant)) {
      expect(await run(word)).toBe(2);
      expect(said.mock.lastCall!.join()).toContain(`There is no command ${word}. Did you mean ${name}?`);
    }
    expect(await run('xyz')).toBe(2);
    expect(said.mock.lastCall!.join()).toMatch(/There is no command xyz\. See all with/);
    expect(await run('--verbose', 'runn')).toBe(2);
    expect(said.mock.lastCall!.join()).toContain('Did you mean run?');
  });

  // R-932: `frontguard run | head`
  it('goes on when nobody reads the output any more', () => {
    for (const stream of [process.stdout, process.stderr]) {
      expect(() => stream.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))).not.toThrow();
      expect(() => stream.emit('error', Object.assign(new Error('disk full'), { code: 'ENOSPC' }))).toThrow('disk full');
    }
  });

  it('exits 0 for help and version', async () => {
    expect(await run('--help')).toBe(0);
    expect(await run('run', '--help')).toBe(0);
    expect(await run('--version')).toBe(0);
    expect(await run('help')).toBe(0);
    expect(await run('help', 'run')).toBe(0);
  });

  it('writes no config for a format it does not know', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await run('init', '--yes', '--format', 'yaml')).toBe(2);
    expect(readdirSync(dir)).toEqual([]);
  });

  // R-1119
  it.each([[['doctor'], { NO_COLOR: '1' }], [['doctor', '--no-color'], {}], [['--no-color', 'doctor'], {}]])('prints without colors: %j %j', async (args, env) => {
    vi.stubEnv('NO_COLOR', '');
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const level = chalk.level;
    chalk.level = 3;
    const said = [vi.mocked(process.stdout.write), vi.mocked(process.stderr.write), ...(['log', 'info', 'warn', 'error'] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => {}))];
    try {
      await run(...args);
      const text = said.flatMap((spy) => spy.mock.calls.map(String)).join('\n');
      expect(text).toContain('Node');
      expect(text).not.toContain('\u001b[');
    } finally {
      chalk.level = level;
      vi.unstubAllEnvs();
    }
  }, 30_000);

  it('prints only JSON with --output json, also when a plugin prints', async () => {
    server = createServer((_req, res) => res.setHeader('content-type', 'text/html').end('<h1>Hi</h1>'));
    await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    writeFileSync(
      join(dir, 'frontguard.config.mjs'),
      `console.log('injecting env'); // R-1109
        export default { version: 1, baseUrl: 'http://127.0.0.1:${port}', routes: ['/'], viewports: [400],
        plugins: [{ name: 'loud', afterRun() { console.log('hello'); console.info('there'); } }] };`,
    );
    execFileSync('git', ['init', '-q'], { cwd: dir });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await run('run', '--config', join(dir, 'frontguard.config.mjs'), '--output', 'json')).toBe(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(log.mock.calls[0]![0] as string).summary.newPages).toBe(1);
    expect(error).toHaveBeenCalledWith('injecting env');
    expect(error).toHaveBeenCalledWith('hello');
    expect(console.log).toBe(log);
  }, 30_000);
});

import { describe, it, expect, vi } from 'vitest';
import { Writable } from 'node:stream';
import { exitWhenWritten } from '../../src/cli/index.js';
import { execFile, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * CLI tests use `tsx` to run the CLI entry point directly.
 * This avoids needing a build step and tests the actual CLI behavior.
 *
 * `tsx` is resolved through node's module resolution rather than a hardcoded
 * path: npm workspaces hoist it to the repo-root `node_modules`, so the
 * workspace-local path does not exist. Pointing `node` at a missing file makes
 * it exit 1 with MODULE_NOT_FOUND, which silently masqueraded as the CLI
 * returning the wrong exit code.
 */
const CLI_PATH = resolve(import.meta.dirname, '../../src/cli/index.ts');
const TSX_PATH = createRequire(import.meta.url).resolve('tsx/cli');

function runCli(args: string[]): { stdout: string; stderr: string; exitCode: number } {
  try {
    const stdout = execFileSync('npx', ['tsx', CLI_PATH, ...args], {
      encoding: 'utf-8',
      timeout: 15_000,
      env: {
        ...process.env,
        // Prevent actual pipeline runs
        NODE_ENV: 'test',
      },
    });
    return { stdout, stderr: '', exitCode: 0 };
  } catch (err: unknown) {
    const error = err as { stdout?: string; stderr?: string; status?: number };
    return {
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? '',
      exitCode: error.status ?? 1,
    };
  }
}

function runCliAsync(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolveRun) => {
    execFile(
      process.execPath,
      [TSX_PATH, CLI_PATH, ...args],
      { cwd, env, encoding: 'utf8', timeout: 15_000 },
      (error, stdout, stderr) => {
        resolveRun({
          stdout,
          stderr,
          exitCode: typeof error?.code === 'number' ? error.code : 0,
        });
      },
    );
  });
}

describe('CLI', () => {
  it('--version outputs the version number', () => {
    const { stdout, exitCode } = runCli(['--version']);
    expect(exitCode).toBe(0);
    expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('--help outputs help text with command descriptions', () => {
    const { stdout, exitCode } = runCli(['--help']);
    expect(exitCode).toBe(0);
    expect(stdout).toContain('frontguard');
    expect(stdout).toMatch(/optional\s+model-assisted analysis/);
    expect(stdout).toContain('run');
    expect(stdout).toContain('init');
  });

  it('run --help outputs run command options', () => {
    const { stdout, exitCode } = runCli(['run', '--help']);
    expect(exitCode).toBe(0);
    expect(stdout).toContain('--url');
    expect(stdout).toContain('--routes');
    expect(stdout).toContain('--viewports');
    expect(stdout).toContain('--threshold');
  });

  it('invalid option exits with error', () => {
    const { exitCode } = runCli(['--invalid-option']);
    expect(exitCode).not.toBe(0);
  });

  it('monitor --help lists monitoring options (Task 7.3)', () => {
    const { stdout, exitCode } = runCli(['monitor', '--help']);
    expect(exitCode).toBe(0);
    expect(stdout).toContain('--url');
    expect(stdout).toContain('--webhook');
    expect(stdout).toContain('--interval');
    expect(stdout).toContain('--threshold');
    expect(stdout).toContain('--watch');
    expect(stdout).toContain('--history');
    expect(stdout.replace(/\s+/g, ' ')).toContain('(default: 0.05, or the threshold of the --config file)');
  });

  it.each([
    [['run', '--mode', 'bogus'], 'Invalid --mode value "bogus": expected "compare" or "judge"'],
    [['run', '--output', 'xml'], 'Invalid --output value "xml": expected "console" or "json"'],
    [['monitor', '--interval', 'abc'], 'Invalid --interval value "abc": expected a whole number'],
    [['monitor', '--url', 'http://127.0.0.1:9', '--webhook', 'foo'], 'Invalid --webhook value: expected a full address'],
    [['monitor', '--history', '--limit', 'many'], 'Invalid --limit value "many": expected a whole number'],
    [['monitor', '--url', 'http://127.0.0.1:9', '--once', '--limit', 'many'], 'Invalid --limit value "many": expected a whole number'],
  ])('%j says what is wrong and exits 2', (args, message) => {
    const { exitCode, stdout, stderr } = runCli([...args, '--url', 'http://127.0.0.1:1']);
    expect(exitCode).toBe(2);
    expect(stdout + stderr).toContain(message);
  });

  // R-1287, R-1288
  it.each([
    ['run', '--url'], ['run', '--preview-url'], ['run', '--config'], ['run', '--routes'], ['run', '--threshold'], ['run', '--viewports'],
    ['update-baselines', '--url'], ['monitor', '--url'], ['monitor', '--webhook'], ['run', '--block-urls'],
  ])('%s %s with nothing in it is not left out without a word', (command, option) => {
    const { exitCode, stdout, stderr } = runCli([command, option, '']);
    expect([exitCode, stdout]).toEqual([2, '']);
    expect(stderr).toContain(`${option} is empty`);
  });

  // R-1299
  it('a run with an empty option says so on the pull request', async () => {
    const comments: string[] = [];
    const older = { id: 1, body: '<!-- frontguard-report -->\n\n### ✅ Frontguard: everything matches', user: { login: 'github-actions[bot]', type: 'Bot' } };
    const github = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk)).on('end', () => {
        if (req.method !== 'GET') comments.push(JSON.parse(body).body);
        res.setHeader('content-type', 'application/json').end(JSON.stringify(req.method === 'GET' ? [older] : older));
      });
    });
    await new Promise<void>((done) => github.listen(0, '127.0.0.1', done));
    try {
      const { exitCode } = await runCliAsync(['run', '--url', ''], tmpdir(), {
        ...process.env, GITHUB_ACTIONS: 'true', GITHUB_TOKEN: 'x', GITHUB_REPOSITORY: 'a/b', GITHUB_REF: 'refs/pull/1/merge',
        GITHUB_API_URL: `http://127.0.0.1:${(github.address() as AddressInfo).port}`,
      });
      expect(exitCode).toBe(2);
      expect(comments).toEqual([expect.stringContaining('the run stopped with an error')]);
      expect(comments[0]).toContain('--url is empty');
    } finally {
      github.close();
    }
  });

  // R-1271: in a folder of its own, because it changes baselines when it is not refused.
  it('does not take back a whole save when only one page is asked for', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'frontguard-undo-'));
    const { exitCode, stdout, stderr } = await runCliAsync(['update-baselines', '--confirm-baselines', '--undo', '--routes', '/pricing'], dir, process.env);
    expect(exitCode).toBe(2);
    expect(stdout + stderr).toContain('--undo takes back the whole last save. It does not work with --routes');
    // R-1285: without its confirmation too, so that nobody confirms it in vain.
    expect((await runCliAsync(['update-baselines', '--undo', '--routes', '/pricing'], dir, process.env)).stderr).toContain('It does not work with --routes');
  });

  it('--debug promises no traces, for there are none', () => {
    expect(runCli(['run', '--help']).stdout).not.toMatch(/traces/i);
  });

  it('ends only after a slow reader has all of the output', async () => {
    const chunks: string[] = [];
    const pipe = new Writable({
      decodeStrings: false,
      write(chunk: string, _encoding, done) {
        setTimeout(() => { chunks.push(chunk); done(); }, 20);
      },
    });
    pipe.write('a large report');
    const exit = vi.fn(() => expect(chunks.join('')).toBe('a large report'));
    await exitWhenWritten(1, [pipe], exit);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('monitor with an invalid URL fails gracefully (exit 2, no crash)', () => {
    const { exitCode, stdout, stderr } = runCli(['monitor', '--url', 'not-a-valid-url']);
    // Bad input → a message about it, exit 2 (not an unhandled crash).
    expect(exitCode).toBe(2);
    expect(stdout + stderr).toContain('Invalid --url value "not-a-valid-url": expected a full address');
  });

  // R-1264
  it.each([['1', /^.*--threshold 1 lets 100% of a page change\. For 1%, write 0\.01\.$/gm], ['5', /is deprecated; use the ratio 0\.05/g]])('monitor warns once about --threshold %s, in its own words', { timeout: 60_000 }, (value, warning) => {
    const { stdout, stderr } = runCli(['monitor', '--url', 'http://127.0.0.1:9', '--history-dir', mkdtempSync(join(tmpdir(), 'frontguard-monitor-')), '--threshold', value]);
    expect((stdout + stderr).match(warning)).toHaveLength(1);
  });

  it('monitor --history prints history summary and exits 0 without running checks', () => {
    const { exitCode, stdout, stderr } = runCli([
      'monitor',
      '--history',
      '--history-dir',
      '.frontguard/does-not-exist-history',
    ]);
    expect(exitCode).toBe(0);
    // No history dir → friendly empty message, no pipeline run.
    expect(stdout + stderr).toMatch(/No monitoring history found|Recent monitoring history/i);
  });

  it('does not discard an invalid explicit config when --url is also present', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'frontguard-invalid-config-'));
    const configPath = join(dir, 'frontguard.config.mjs');
    writeFileSync(
      configPath,
      `export default {
  version: 1,
  baseUrl: 'http://127.0.0.1:1',
  threshold: 'invalid',
};\n`,
    );

    try {
      const result = await runCliAsync(
        ['run', '--config', configPath, '--url', 'http://127.0.0.1:1'],
        dir,
        { ...process.env, FRONTGUARD_TELEMETRY: '0' },
      );
      expect(result.exitCode).toBe(2);
      expect(result.stdout + result.stderr).toContain('Invalid Frontguard config');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exits 2 when two routes share one baseline file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'frontguard-duplicate-baseline-'));
    const configPath = join(dir, 'frontguard.config.mjs');
    writeFileSync(
      configPath,
      `export default {
  version: 1,
  baseUrl: 'http://127.0.0.1:1',
  viewports: [1440],
  browsers: ['chromium'],
  routes: [
    { path: '/', colorScheme: 'light' },
    { path: '/', colorScheme: 'dark' },
  ],
};\n`,
    );
    try {
      const result = await runCliAsync(
        ['run', '--config', configPath],
        dir,
        { ...process.env, FRONTGUARD_TELEMETRY: '0' },
      );
      expect(result.exitCode).toBe(2);
      const output = result.stdout + result.stderr;
      expect(output).toContain('colorScheme=light');
      expect(output).toContain('colorScheme=dark');
      expect(output).toContain('baselines/_root/1440/chromium.png');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exits 2 when a viewport override makes two routes share one baseline file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'frontguard-override-baseline-'));
    const configPath = join(dir, 'frontguard.config.mjs');
    writeFileSync(
      configPath,
      `export default {
  version: 1,
  baseUrl: 'http://127.0.0.1:1',
  viewports: [375],
  browsers: ['chromium'],
  routes: [
    '/',
    { path: '/', viewport: [1440], colorScheme: 'dark' },
  ],
};\n`,
    );
    try {
      const result = await runCliAsync(
        ['run', '--config', configPath, '--viewports', '1440'],
        dir,
        { ...process.env, FRONTGUARD_TELEMETRY: '0' },
      );
      expect(result.exitCode).toBe(2);
      const output = result.stdout + result.stderr;
      expect(output).toContain('Invalid Frontguard config');
      expect(output).toContain('baselines/_root/1440/chromium.png');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('honors telemetry:false when a run fails after loading config', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'frontguard-telemetry-cli-'));
    const configPath = join(dir, 'frontguard.config.mjs');
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(request.url ?? '/');
      response.statusCode = 204;
      response.end();
    });

    await new Promise<void>((resolveListen, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolveListen);
    });

    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Telemetry server did not bind');
    const env = {
      ...process.env,
      CI: 'false',
      DO_NOT_TRACK: '0',
      FRONTGUARD_TELEMETRY: '1',
      FRONTGUARD_TELEMETRY_ENDPOINT: `http://127.0.0.1:${address.port}/events`,
    };
    const writeConfig = (telemetry: boolean): void => {
      writeFileSync(
        configPath,
        `export default {
  version: 1,
  baseUrl: 'http://127.0.0.1:1',
  routes: ['/'],
  viewports: [1440],
  browsers: ['chromium'],
  threshold: 0.1,
  telemetry: ${telemetry},
  plugins: [{ name: 'forced-failure', setup() { throw new Error('forced failure'); } }],
};\n`,
      );
    };

    try {
      // Positive control: the failure path can reach the local collector.
      writeConfig(true);
      expect((await runCliAsync(['run', '--config', configPath], dir, env)).exitCode).toBe(2);
      expect(requests).toHaveLength(1);

      requests.length = 0;
      writeConfig(false);
      expect((await runCliAsync(['run', '--config', configPath], dir, env)).exitCode).toBe(2);
      expect(requests).toHaveLength(0);

      // Invalid config must fail private because its telemetry opt-out cannot be
      // trusted until validation succeeds.
      writeFileSync(
        configPath,
        `export default {
  version: 1,
  baseUrl: 'http://127.0.0.1:1',
  threshold: 'invalid',
  telemetry: false,
};\n`,
      );
      expect((await runCliAsync(['run', '--config', configPath], dir, env)).exitCode).toBe(2);
      expect(requests).toHaveLength(0);
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('gives a script the full result and the log one reason when CI has no baselines', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'frontguard-no-baselines-'));
    const git = (...args: string[]): Buffer => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
    try {
      git('init', '--quiet');
      git('init', '--quiet', '--bare', 'origin.git');
      git('remote', 'add', 'origin', join(dir, 'origin.git'));
      const { stdout, stderr, exitCode } = await runCliAsync(
        ['run', '--url', 'http://127.0.0.1:1', '--routes', '/,/pricing', '--viewports', '375,1440', '--output', 'json'],
        dir,
        { ...process.env, CI: 'true', GITHUB_ACTIONS: '', FRONTGUARD_TELEMETRY: '0' },
      );
      expect(exitCode, stderr).toBe(2);
      const reason = 'This repository has no baselines yet, so there is nothing to compare with.';
      const { diffs } = JSON.parse(stdout) as { diffs: Array<{ status: string; error: string }> };
      expect(diffs.map((diff) => [diff.status, diff.error.split('\n')[0]])).toEqual(Array(4).fill(['error', reason]));
      expect(stderr.split(reason)).toHaveLength(2);
      expect(stderr).toContain('\n    git push origin frontguard-baselines');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('honors telemetry:false on monitor --history', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'frontguard-telemetry-monitor-'));
    const configPath = join(dir, 'frontguard.config.mjs');
    const historyDir = join(dir, 'history');
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(request.url ?? '/');
      response.statusCode = 204;
      response.end();
    });

    await new Promise<void>((resolveListen, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolveListen);
    });

    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Telemetry server did not bind');
    const env = {
      ...process.env,
      CI: 'false',
      DO_NOT_TRACK: '0',
      FRONTGUARD_TELEMETRY: '1',
      FRONTGUARD_TELEMETRY_ENDPOINT: `http://127.0.0.1:${address.port}/events`,
    };
    const writeConfig = (telemetry: boolean): void => {
      writeFileSync(
        configPath,
        `export default {
  version: 1,
  baseUrl: 'http://127.0.0.1:1',
  routes: ['/'],
  viewports: [1440],
  browsers: ['chromium'],
  threshold: 0.1,
  telemetry: ${telemetry},
};\n`,
      );
    };

    try {
      writeConfig(true);
      expect(
        (
          await runCliAsync(
            ['monitor', '--history', '--config', configPath, '--history-dir', historyDir],
            dir,
            env,
          )
        ).exitCode,
      ).toBe(0);
      expect(requests).toHaveLength(1);

      requests.length = 0;
      writeConfig(false);
      expect(
        (
          await runCliAsync(
            ['monitor', '--history', '--config', configPath, '--history-dir', historyDir],
            dir,
            env,
          )
        ).exitCode,
      ).toBe(0);
      expect(requests).toHaveLength(0);
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

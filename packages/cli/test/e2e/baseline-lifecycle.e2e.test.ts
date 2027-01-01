/**
 * E2E: prove the built CLI's complete baseline lifecycle in a clean git repo.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { spawn, execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { writeFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { RunResult } from '../../src/core/types.js';

const cliDir = resolve(new URL('.', import.meta.url).pathname, '..', '..');
const cliBin = join(cliDir, 'dist/cli/index.js');

interface CliRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function runCli(args: string[], cwd: string, env: Record<string, string> = {}): Promise<CliRun> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [cliBin, ...args], {
      cwd,
      env: { ...process.env, CI: 'false', NODE_ENV: 'test', FRONTGUARD_TELEMETRY: '0', ...env },
    });
    let stdout = '';
    let stderr = '';

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolveRun({ exitCode: code ?? -1, stdout, stderr });
    });
  });
}

function parseResult(run: CliRun): RunResult {
  try {
    return JSON.parse(run.stdout) as RunResult;
  } catch (error) {
    throw new Error(
      `CLI did not return JSON (exit ${run.exitCode}): ${run.stdout}\n${run.stderr}`,
      { cause: error },
    );
  }
}

function fixturePage(color: string, label: string, badge = false): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <style>
      * { box-sizing: border-box; }
      body { margin: 0; background: #fff; font-family: Arial, sans-serif; }
      main { width: 100%; height: 640px; padding: 40px; background: ${color}; color: #fff; }
      h1 { margin: 0; font-size: 48px; }
    </style>
  </head>
  <body><main><h1>${label}</h1>${badge ? '<p style="width:60px;height:60px;background:#fff"></p>' : ''}</main></body>
</html>`;
}

describe('built CLI baseline lifecycle', () => {
  let server: Server;
  let serverUrl = '';
  let repoDir = '';
  let changed = false;
  let badge = false;

  beforeAll(async () => {
    execFileSync('npm', ['run', 'build'], { cwd: cliDir, stdio: 'inherit' });
    server = createServer((_request, response) => {
      const html = changed
        ? fixturePage('#b42318', 'Changed page')
        : fixturePage('#175cd3', 'Baseline page', badge);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(html);
    });
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const { port } = server.address() as AddressInfo;
    serverUrl = `http://127.0.0.1:${port}`;
  }, 120_000);

  beforeEach(() => {
    changed = false;
    badge = false;
    repoDir = mkdtempSync(join(tmpdir(), 'frontguard-lifecycle-e2e-'));
    writeFileSync(join(repoDir, 'README.md'), '# Frontguard lifecycle fixture\n');
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Frontguard Test'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@frontguard.dev'], { cwd: repoDir });
    execFileSync('git', ['add', 'README.md'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'Initial fixture'], { cwd: repoDir, stdio: 'ignore' });
  });

  afterEach(() => {
    if (repoDir) rmSync(repoDir, { recursive: true, force: true });
  });

  afterAll(async () => {
    await new Promise<void>((resolveClose, reject) => {
      server.close((error) => (error ? reject(error) : resolveClose()));
    });
  });

  it('watches a live site, saves its look, and says the same as its exit code', async () => {
    const check = (): Promise<CliRun> => runCli(['monitor', '--url', serverUrl, '--once'], repoDir);
    const save = async (): Promise<void> => {
      const saved = await runCli(['review', '--all', '--confirm-baselines'], repoDir);
      expect(saved.exitCode, saved.stderr).toBe(0);
      expect(saved.stderr).toContain('Accepted 3 shots.');
    };

    const first = await check();
    expect(first.exitCode, first.stderr).toBe(1);
    expect(first.stdout).toContain('NEW PAGES (3)');
    await save();
    const unchanged = await check();
    expect(unchanged.exitCode, unchanged.stderr).toBe(0);
    expect(unchanged.stdout).toContain('All pages match baselines');

    // Packed into one spot, this would fail a normal run. Here only the alert threshold counts.
    badge = true;
    const small = await check();
    expect(small.exitCode, small.stderr).toBe(0);
    expect(small.stdout).toContain('(limit 5%)');
    expect(small.stdout).toContain('3 warnings');
    expect(small.stdout).not.toContain('REGRESSIONS');
    expect(small.stderr).toContain('No alert: every change is within the limit.');
    await save();
    expect((await check()).stdout).toContain('All pages match baselines');

    const refused = await runCli(['update-baselines', '--undo'], repoDir);
    expect(refused.exitCode, refused.stderr).toBe(2);
    const undone = await runCli(['update-baselines', '--undo', '--confirm-baselines'], repoDir);
    expect(undone.exitCode, undone.stderr).toBe(0);
    expect(undone.stderr).toContain('3 screenshots changed back');
    expect((await check()).stdout).toContain('3 warnings');
    const back = await runCli(['update-baselines', '--undo', '--confirm-baselines'], repoDir);
    expect(back.stderr).toContain('3 screenshots removed, because that save had added them:');
    expect((await check()).stdout).toContain('NEW PAGES (3)');
    await save();

    changed = true;
    const big = await check();
    expect(big.exitCode, big.stderr).toBe(1);
    expect(big.stdout).toContain('REGRESSIONS (3)');

    // A config that is passed by name brings its own limit.
    writeFileSync(join(repoDir, 'live.config.mjs'), `export default { version: 1, baseUrl: '${serverUrl}', threshold: 1 };\n`);
    const own = await runCli(['monitor', '--url', serverUrl, '--config', 'live.config.mjs', '--once'], repoDir);
    expect(own.exitCode, own.stderr).toBe(0);
    expect(own.stdout).toContain('(limit 100%)');

    // A page that got too slow is an alert as well.
    writeFileSync(join(repoDir, 'slow.config.mjs'), [
      `import { createPerfBudgetPlugin } from ${JSON.stringify(join(cliDir, 'dist/plugins/index.js'))};`,
      'const plugins = [createPerfBudgetPlugin({ budgets: { ttfb: 0 }, failOnBudgetExceeded: true })];',
      `export default { version: 1, baseUrl: '${serverUrl}', threshold: 1, plugins };\n`,
    ].join('\n'));
    const slow = await runCli(['monitor', '--url', serverUrl, '--config', 'slow.config.mjs', '--once'], repoDir);
    expect(slow.exitCode, slow.stderr).toBe(1);
  });

  it('posts its comment on a pull request, which it loads from a file of its own', async () => {
    const posted: string[] = [];
    const github = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      request.on('end', () => {
        if (request.method === 'POST') posted.push(`${request.url} ${body}`);
        response.writeHead(request.method === 'POST' ? 201 : 200, { 'content-type': 'application/json' }).end(request.method === 'POST' ? '{"id":1}' : '[]');
      });
    });
    await new Promise<void>((done) => github.listen(0, '127.0.0.1', done));
    const ran = await runCli(['run', '--url', serverUrl, '--routes', '/', '--viewports', '375', '--browsers', 'chromium'], repoDir, {
      GITHUB_ACTIONS: 'true', GITHUB_TOKEN: 'token', GITHUB_REPOSITORY: 'acme/web', GITHUB_REF: 'refs/pull/42/merge',
      GITHUB_API_URL: `http://127.0.0.1:${(github.address() as AddressInfo).port}`,
    });
    github.close();
    expect(ran.exitCode, ran.stderr).toBe(1);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toContain('/repos/acme/web/issues/42/comments');
    expect(posted[0]).toContain('frontguard');
  });

  it('seeds, passes unchanged, and reports a changed page with image evidence', async () => {
    const commonArgs = [
      'run',
      '--url', serverUrl,
      '--routes', '/',
      '--viewports', '375',
      '--browsers', 'chromium',
      '--threshold', '0.001',
      '--output', 'json',
    ];

    const firstComparison = await runCli(commonArgs, repoDir);
    expect(firstComparison.exitCode, firstComparison.stderr).toBe(1);
    expect(parseResult(firstComparison).summary).toMatchObject({
      total: 1,
      newPages: 1,
      regressions: 0,
      errors: 0,
    });
    expect(() =>
      execFileSync(
        'git',
        ['cat-file', '-e', 'frontguard-baselines:baselines/_root/375/chromium.png'],
        { cwd: repoDir, stdio: 'ignore' },
      ),
    ).toThrow();

    const seed = await runCli([...commonArgs, '--update-baselines', '--confirm-baselines'], repoDir);
    expect(seed.exitCode, seed.stderr).toBe(0);
    expect(parseResult(seed).summary).toMatchObject({
      total: 1,
      newPages: 1,
      regressions: 0,
      errors: 0,
    });

    const manifest = JSON.parse(
      execFileSync('git', ['show', 'frontguard-baselines:manifest.json'], {
        cwd: repoDir,
        encoding: 'utf8',
      }),
    ) as { routes: Record<string, { viewports: number[]; browsers: string[] }> };
    expect(manifest.routes['/']).toMatchObject({ viewports: [375], browsers: ['chromium'] });
    const baselineSize = Number(
      execFileSync(
        'git',
        ['cat-file', '-s', 'frontguard-baselines:baselines/_root/375/chromium.png'],
        { cwd: repoDir, encoding: 'utf8' },
      ).trim(),
    );
    expect(baselineSize).toBeGreaterThan(0);

    const unchanged = await runCli(commonArgs, repoDir);
    expect(unchanged.exitCode, unchanged.stderr).toBe(0);
    expect(parseResult(unchanged).summary).toMatchObject({
      total: 1,
      passed: 1,
      regressions: 0,
      errors: 0,
    });

    changed = true;
    const regression = await runCli(commonArgs, repoDir);
    expect(regression.exitCode, regression.stderr).toBe(1);
    expect(parseResult(regression).summary).toMatchObject({
      total: 1,
      passed: 0,
      regressions: 1,
      errors: 0,
    });

    const reportDir = join(repoDir, 'frontguard-report');
    const imageDir = join(reportDir, 'images');
    const images = readdirSync(imageDir).sort();
    // Report images are named by the HTML reporter's resolver
    // (src/report/html.ts:274), whose prefix is
    // `${routeIndex}_${routeFragment}_${viewport}_${browser}_${diffIndex}`.
    // The leading route index disambiguates routes within one report and has
    // been part of that naming since 5b9ff3e. This assertion previously used
    // the pipeline's *temp file* naming (`${key}_baseline`, pipeline.ts:619),
    // which is a different scheme and never matched what lands in the report.
    expect(images).toEqual([
      '0__root_375_chromium_0_baseline.png',
      '0__root_375_chromium_0_current.png',
      '0__root_375_chromium_0_diff.png',
    ]);
    for (const image of images) {
      expect(statSync(join(imageDir, image)).size).toBeGreaterThan(0);
    }
    const report = readFileSync(join(reportDir, 'report.html'), 'utf8');
    for (const image of images) {
      expect(report).toContain(`images/${image}`);
    }
  }, 120_000);
});

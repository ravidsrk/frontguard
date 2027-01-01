/**
 * Shell-level checks for the Action baseline write guard.
 * Uses a fake `frontguard` and a `git` wrapper so nothing is pushed.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const runner = join(repoRoot, 'packages/cli/action-run.sh');
const realGit = execFileSync('/usr/bin/which', ['git'], { encoding: 'utf8' }).trim();

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
  args: string;
  pushed: boolean;
  /** What each call of `frontguard` was told by the environment. */
  calls: string;
  diffBase: string;
  summary: string;
  outputs: string;
  fullResult: string;
}

function runAction(
  env: Record<string, string>,
  stub: { exitCode?: number; regressions?: number; extra?: string; outputDir?: string } = {},
): RunResult {
  const dir = mkdtempSync(join(tmpdir(), 'frontguard-action-guard-'));
  const binDir = join(dir, 'bin');
  const argsPath = join(dir, 'args');
  const pushPath = join(dir, 'pushed');
  const outputPath = join(dir, 'output');
  const basePath = join(dir, 'diff-base');
  const summaryPath = join(dir, 'summary.md');
  mkdirSync(binDir);
  const regressions = stub.regressions ?? 0;
  const exitCode = stub.exitCode ?? 0;
  writeFileSync(
    join(binDir, 'frontguard'),
    `#!/usr/bin/env bash
printf '%s\\n' "$@" > "$CAPTURE_ARGS"
printf 'pushes=%s refused=%s\\n' "\${FRONTGUARD_PUSHES_BASELINES:-}" "\${FRONTGUARD_REFUSED:-}" >> "$CAPTURE_ARGS.env"
printf '%s\\n' "\${FRONTGUARD_DIFF_BASE:-}" > "$CAPTURE_BASE"
mkdir -p custom-report
printf '<html></html>' > custom-report/report.html
printf '%s\\n' '{${stub.extra ?? ''}"summary":{"total":1,"regressions":${regressions},"newPages":0,"errors":0},"config":{"outputDir":"${stub.outputDir ?? './custom-report'}"}}'
exit ${exitCode}
`,
  );
  writeFileSync(
    join(binDir, 'git'),
    `#!/usr/bin/env bash
if [ "$1" = "push" ]; then
  printf 'pushed\\n' > "$PUSH_LOG"
  exit "\${PUSH_EXIT:-0}"
fi
exec "$REAL_GIT" "$@"
`,
  );
  chmodSync(join(binDir, 'frontguard'), 0o755);
  chmodSync(join(binDir, 'git'), 0o755);

  const baseEnv = {
    PATH: `${binDir}:${process.env.PATH ?? ''}`,
    CAPTURE_ARGS: argsPath,
    CAPTURE_BASE: basePath,
    PUSH_LOG: pushPath,
    REAL_GIT: realGit,
    GITHUB_OUTPUT: outputPath,
    GITHUB_STEP_SUMMARY: summaryPath,
    GITHUB_WORKSPACE: dir,
    IN_URL: '',
    IN_ROUTES: '',
    IN_VIEWPORTS: '',
    IN_BROWSERS: '',
    IN_THRESHOLD: '',
    IN_CONFIG: '',
    IN_UPDATE_BASELINES: 'false',
    IN_EVENT_NAME: '',
    IN_ALLOW_BASELINE_WRITES: 'false',
    ...env,
  };

  let status = 0;
  let stdout = '';
  let stderr = '';
  try {
    stdout = execFileSync('bash', [runner], {
      cwd: dir,
      env: baseEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err: unknown) {
    const error = err as { status?: number; stdout?: string; stderr?: string };
    status = error.status ?? 1;
    stdout = error.stdout ?? '';
    stderr = error.stderr ?? '';
  }

  const args = exists(argsPath) ? readFileSync(argsPath, 'utf8') : '';
  const pushed = exists(pushPath);
  const calls = exists(`${argsPath}.env`) ? readFileSync(`${argsPath}.env`, 'utf8') : '';
  const diffBase = exists(basePath) ? readFileSync(basePath, 'utf8').trim() : '';
  const summary = exists(summaryPath) ? readFileSync(summaryPath, 'utf8') : '';
  const outputs = exists(outputPath) ? readFileSync(outputPath, 'utf8') : '';
  const fullPath = join(dir, 'custom-report/report.json');
  const fullResult = exists(fullPath) ? readFileSync(fullPath, 'utf8') : '';
  rmSync(dir, { recursive: true, force: true });
  return { outputs, fullResult, status, stdout, stderr, args, calls, pushed, diffBase, summary };
}

function exists(path: string): boolean {
  try {
    readFileSync(path);
    return true;
  } catch {
    return false;
  }
}

describe('result output of the Action', () => {
  // R-1265
  it('takes lists with a space after the comma, as the command line does', () => {
    const { args, status } = runAction({ IN_VIEWPORTS: '375, 1440', IN_BROWSERS: 'chromium, firefox' });
    expect(status).toBe(0);
    expect(args).toContain('--viewports\n375,1440\n');
    expect(args).toContain('--browsers\nchromium,firefox\n');
  });

  // R-1278
  it('refuses a list without a comma, which would be one very wide screen', () => {
    expect(runAction({ IN_VIEWPORTS: '375 1440' }).status).toBe(1);
    expect(runAction({ IN_VIEWPORTS: ' 375 ,  1440 ' }).args).toContain('--viewports\n375,1440\n');
  });

  it('holds the whole result', () => {
    const { outputs, fullResult } = runAction({}, { extra: '"diffs":["a"],' });
    expect(outputs).toContain('"diffs":["a"]');
    expect(fullResult).toBe('');
  });

  it('holds the summary when GitHub would not take the rest, which then goes into the report', () => {
    const { status, outputs, fullResult } = runAction({}, { extra: `"diffs":["${'a'.repeat(450_000)}"],` });
    expect(status).toBe(0);
    expect(outputs.length).toBeLessThan(2000);
    expect(outputs).toContain('"truncated": true');
    expect(outputs).toContain('"regressions": 0');
    expect((JSON.parse(fullResult) as { diffs: string[] }).diffs[0]).toHaveLength(450_000);
  });
});

describe('threshold input of the Action', () => {
  it.each(['0', '0.05', '.05', '5', '5.'])('passes %s on, as the CLI does', (value) => {
    const { status, args } = runAction({ IN_THRESHOLD: value });
    expect(status).toBe(0);
    expect(args.split('\n')).toEqual(expect.arrayContaining(['--threshold', value]));
  });

  it.each(['.', '-1', '1,5', '0.1; rm x', '$(id)'])('refuses %s before anything runs', (value) => {
    const { status, stderr, args, outputs } = runAction({ IN_THRESHOLD: value });
    expect(outputs).toMatch(/^status<<(\S+)\nerror\n\1$/m);
    expect(status).toBe(1);
    expect(stderr).toContain('Invalid threshold input');
    expect(args).toBe('');
  });
});

// R-1087
it('has the CLI say on the pull request that an input was refused', () => {
  const bin = mkdtempSync(join(tmpdir(), 'frontguard-refused-'));
  writeFileSync(join(bin, 'frontguard'), '#!/usr/bin/env bash\nprintf "%s|%s" "$FRONTGUARD_REFUSED" "$*" > "$0.said"\nexit 2\n', { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, GITHUB_ACTIONS: 'true', GITHUB_OUTPUT: '', IN_THRESHOLD: '1%' };
  expect(() => execFileSync('bash', [runner], { env, stdio: 'pipe' })).toThrow('Invalid threshold input: 1%');
  expect(readFileSync(join(bin, 'frontguard.said'), 'utf8')).toBe('Invalid threshold input: 1%|run');
  rmSync(bin, { recursive: true });
});

describe('action baseline write guard', () => {
  it('refuses update-baselines on pull_request without the human override', () => {
    const result = runAction({
      IN_UPDATE_BASELINES: 'true',
      IN_EVENT_NAME: 'pull_request',
      IN_ALLOW_BASELINE_WRITES: 'false',
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/Refusing update-baselines on pull_request/);
    expect(result.stderr).toMatch(/human opt-in/);
    expect(result.outputs).toMatch(/^status<<(\S+)\nerror\n\1$/m);
    expect(result.args).toBe('');
    expect(result.pushed).toBe(false);
  });

  it('refuses update-baselines on pull_request_target unless allow-baseline-writes is true', () => {
    const refused = runAction({
      IN_UPDATE_BASELINES: 'true',
      IN_EVENT_NAME: 'pull_request_target',
      IN_ALLOW_BASELINE_WRITES: 'yes',
    });
    expect(refused.status).toBe(2);
    expect(refused.pushed).toBe(false);
    expect(refused.args).toBe('');
  });

  it('refuses update-baselines on merge_group even when allow-baseline-writes is true', () => {
    const refused = runAction({
      IN_UPDATE_BASELINES: 'true',
      IN_EVENT_NAME: 'merge_group',
      IN_ALLOW_BASELINE_WRITES: 'true',
      IN_MERGE_GROUP_BASE_SHA: 'abc123',
    });
    expect(refused.status).toBe(2);
    expect(refused.stderr).toMatch(/Queue runs never write/);
    expect(refused.pushed).toBe(false);
    expect(refused.args).toBe('');
    expect(refused.summary).toBe('');
  });

  it('passes --confirm-baselines and pushes when a pull_request opts in', () => {
    const result = runAction({
      IN_UPDATE_BASELINES: 'true',
      IN_EVENT_NAME: 'pull_request',
      IN_ALLOW_BASELINE_WRITES: 'true',
    });
    expect(result.status).toBe(0);
    expect(result.args).toContain('--update-baselines');
    expect(result.args).toContain('--confirm-baselines');
    expect(result.pushed).toBe(true);
  });

  it.each(['push', 'workflow_dispatch'])(
    'writes on %s when update-baselines is true and passes the confirm flag',
    (eventName) => {
      const result = runAction({
        IN_UPDATE_BASELINES: 'true',
        IN_EVENT_NAME: eventName,
        IN_ALLOW_BASELINE_WRITES: 'false',
      });
      expect(result.status).toBe(0);
      expect(result.args).toContain('--confirm-baselines');
      expect(result.pushed).toBe(true);
    },
  );

  it('does not pass --confirm-baselines when baselines are not updated', () => {
    const result = runAction({
      IN_UPDATE_BASELINES: 'false',
      IN_EVENT_NAME: 'pull_request',
    });
    expect(result.status).toBe(0);
    expect(result.args).not.toContain('--confirm-baselines');
    expect(result.args).not.toContain('--update-baselines');
    expect(result.pushed).toBe(false);
  });

  it('passes on whether a person or the hosting service gave the address', () => {
    const app = 'https://shop-git-new.vercel.app';
    const found = runAction({ IN_PREVIEW_URL: app });
    expect(found.args).toContain(`--preview-url\n${app}\n`);
    expect(found.args).not.toContain('--url\n');
    const given = runAction({ IN_URL: 'https://stories.example.com', IN_PREVIEW_URL: 'https://stories.example.com' });
    expect(given.args).toContain('--url\nhttps://stories.example.com\n');
    expect(given.args).not.toContain('--preview-url');
  });

  it('renders every route on merge_group and does not push', () => {
    const result = runAction({
      IN_UPDATE_BASELINES: 'false',
      IN_EVENT_NAME: 'merge_group',
      IN_ALLOW_BASELINE_WRITES: 'true',
      IN_MERGE_GROUP_BASE_SHA: 'deadbeef',
    });
    expect(result.status).toBe(0);
    expect(result.args).toContain('--all-routes');
    expect(result.args).not.toContain('--update-baselines');
    expect(result.args).not.toContain('--confirm-baselines');
    expect(result.diffBase).toBe('deadbeef');
    expect(result.pushed).toBe(false);
    expect(result.summary).toBe('');
  });

  it('writes a queued regression to the job summary and exits 1', () => {
    const result = runAction(
      {
        IN_UPDATE_BASELINES: 'false',
        IN_EVENT_NAME: 'merge_group',
        IN_MERGE_GROUP_BASE_SHA: 'deadbeef',
      },
      { regressions: 2, exitCode: 1 },
    );
    expect(result.status).toBe(1);
    expect(result.pushed).toBe(false);
    expect(result.summary).toMatch(/no pull request number/);
    expect(result.summary).toContain('regressions: 2');
  });

  it('exits 2 on a tool error without pushing', () => {
    const result = runAction(
      {
        IN_UPDATE_BASELINES: 'false',
        IN_EVENT_NAME: 'merge_group',
      },
      { exitCode: 2 },
    );
    expect(result.status).toBe(2);
    expect(result.pushed).toBe(false);
    expect(result.summary).toBe('');
  });

  it('reports an exceeded performance budget as a failed check, not as a crash', () => {
    const result = runAction({ IN_EVENT_NAME: 'pull_request' }, { exitCode: 1, extra: '"perfBudgetFailed":true,' });
    expect(result.status).toBe(1);
    expect(result.outputs).toMatch(/status<<(\S+)\nfail\n\1/);
    expect(result.stderr).toContain('over its performance budget');
    expect(result.stderr).not.toContain('unexpectedly');
  });

  it('still calls exit code 1 without a reason an error', () => {
    const result = runAction({ IN_EVENT_NAME: 'pull_request' }, { exitCode: 1 });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('exited unexpectedly');
  });

  // R-1145: the comment is written before the push.
  it('tells the run that the baselines are pushed, and the pull request when that fails', () => {
    const env = { IN_UPDATE_BASELINES: 'true', IN_EVENT_NAME: 'push', GITHUB_ACTIONS: 'true' };
    expect(runAction({}).calls).toBe('pushes= refused=\n');
    expect(runAction(env).calls).toBe('pushes=1 refused=\n');
    const failed = runAction({ ...env, PUSH_EXIT: '1' });
    expect(failed.status).toBe(2);
    expect(failed.outputs).toMatch(/status<<.*\nerror/);
    expect(failed.calls).toMatch(/refused=Frontguard updated baselines locally but could not publish/);
    // R-1158: also when it ends before the push.
    const outside = runAction(env, { outputDir: '../elsewhere' });
    expect([outside.status, outside.pushed]).toEqual([2, false]);
    expect(outside.calls).toMatch(/refused=Frontguard updated baselines locally but did not publish them/);
  });
});

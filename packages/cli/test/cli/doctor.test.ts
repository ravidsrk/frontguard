import { describe, it, expect, vi } from 'vitest';
import {
  checkNodeVersion,
  checkAiKeys,
  checkGitRepo,
  checkBaselineBranch,
  checkBrowsersAvailable,
  checkConfig,
  checkSandbox,
  formatReport,
  getRequiredBrowsers,
  runDoctor,
  type CheckResult,
} from '../../src/cli/doctor.js';
import { PROVIDER_ENV, resolveApiKey } from '../../src/diff/ai-provider.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'fg-doctor-'));
}

describe('doctor: checkNodeVersion', () => {
  it('passes for a supported version', () => {
    const r = checkNodeVersion('v22.10.0');
    expect(r.status).toBe('pass');
    expect(r.critical).toBe(true);
  });

  it('passes for exactly the minimum version', () => {
    expect(checkNodeVersion('v22.0.0').status).toBe('pass');
  });

  it('fails for EOL Node 20', () => {
    const r = checkNodeVersion('v20.10.0');
    expect(r.status).toBe('fail');
    expect(r.fix).toBeTruthy();
  });

  it('fails for a version below the minimum', () => {
    const r = checkNodeVersion('v18.20.0');
    expect(r.status).toBe('fail');
    expect(r.fix).toBeTruthy();
  });

  it('handles versions without a leading v', () => {
    expect(checkNodeVersion('22.1.0').status).toBe('pass');
  });
});

describe('doctor: checkBrowsersAvailable', () => {
  it('fails when any browser required by config is unavailable', async () => {
    const r = await checkBrowsersAvailable(
      ['chromium', 'firefox'],
      (browser) => browser === 'chromium',
    );

    expect(r.status).toBe('fail');
    expect(r.message).toContain('firefox');
    // Plain `npx playwright` can fetch browsers for another Playwright version.
    expect(r.fix).toContain('npx -p @frontguard/cli playwright install firefox');
  });

  it('passes only when every required browser is available', async () => {
    const r = await checkBrowsersAvailable(
      ['chromium', 'firefox', 'webkit'],
      () => true,
    );

    expect(r.status).toBe('pass');
    expect(r.message).toContain('chromium, firefox, webkit');
  });

  it('checks PLAYWRIGHT_BROWSERS_PATH first when set', async () => {
    const dir = makeTempDir();
    try {
      const { chromium } = await import('playwright');
      mkdirSync(join(dir, /chromium-\d+/.exec(chromium.executablePath())![0]));
      vi.stubEnv('PLAYWRIGHT_BROWSERS_PATH', dir);

      const passRes = await checkBrowsersAvailable(['chromium']);
      expect(passRes.status).toBe('pass');

      const failRes = await checkBrowsersAvailable(['firefox']);
      expect(failRes.status).toBe('fail');
      expect(failRes.message).toContain('firefox');
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('doctor: browsers of another Playwright version', () => {
  it('fails and names the revision that is there and the one that is needed', async () => {
    const dir = makeTempDir();
    try {
      mkdirSync(join(dir, 'chromium-1'));
      vi.stubEnv('PLAYWRIGHT_BROWSERS_PATH', dir);
      const result = await checkBrowsersAvailable(['chromium']);
      expect(result.status).toBe('fail');
      expect(result.message).toMatch(/\(chromium-1 is there, Playwright needs chromium-\d{2,}\)/);
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('doctor: getRequiredBrowsers', () => {
  it('loads the browser list from config', async () => {
    const dir = makeTempDir();
    try {
      writeFileSync(
        join(dir, 'frontguard.config.json'),
        JSON.stringify({
          baseUrl: 'http://localhost:3000',
          browsers: ['firefox', 'webkit'],
        }),
      );

      await expect(getRequiredBrowsers(dir)).resolves.toEqual(['firefox', 'webkit']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses the default config browser when no config is present', async () => {
    const dir = makeTempDir();
    try {
      await expect(getRequiredBrowsers(dir)).resolves.toEqual(['chromium']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('doctor: checkAiKeys', () => {
  it('asks for no key when the model runs on this computer', () => {
    const none = {} as NodeJS.ProcessEnv;
    expect(checkAiKeys(none, { provider: 'openai', baseUrl: 'http://localhost:11434/v1' })).toMatchObject({ status: 'pass', message: expect.stringContaining('not needed') });
    expect(checkAiKeys({ FRONTGUARD_OPENAI_BASE_URL: 'http://127.0.0.1:8000' } as NodeJS.ProcessEnv, { provider: 'openai' })).toMatchObject({ status: 'pass' });
    expect(checkAiKeys(none, { provider: 'openai' })).toMatchObject({ status: 'warn' });
  });

  it('passes when FRONTGUARD_OPENAI_KEY is present', () => {
    const r = checkAiKeys({ FRONTGUARD_OPENAI_KEY: 'sk-test' } as NodeJS.ProcessEnv);
    expect(r.status).toBe('pass');
    expect(r.message).toContain('OpenAI');
  });

  it('passes when FRONTGUARD_ANTHROPIC_KEY is present', () => {
    const r = checkAiKeys({ FRONTGUARD_ANTHROPIC_KEY: 'x' } as NodeJS.ProcessEnv);
    expect(r.status).toBe('pass');
    expect(r.message).toContain('Anthropic');
  });

  it('reports both providers when both keys are set', () => {
    const r = checkAiKeys({
      FRONTGUARD_OPENAI_KEY: 'sk-test',
      FRONTGUARD_ANTHROPIC_KEY: 'x',
    } as NodeJS.ProcessEnv);
    expect(r.status).toBe('pass');
    expect(r.message).toContain('OpenAI');
    expect(r.message).toContain('Anthropic');
  });

  it('warns (not fails) when no keys present and is advisory', () => {
    const r = checkAiKeys({} as NodeJS.ProcessEnv);
    expect(r.status).toBe('warn');
    expect(r.critical).toBe(false);
  });

  it.each(['openai', 'anthropic', 'gemini'] as const)('agrees with a run about every %s variable', (provider) => {
    // A run accepts the usual OPENAI_API_KEY and its like as well, so doctor must not call AI disabled.
    for (const name of [PROVIDER_ENV[provider].key, PROVIDER_ENV[provider].fallbackKey]) {
      const env = { [name]: 'test-key' } as NodeJS.ProcessEnv;
      expect(resolveApiKey(provider, env), name).toBe('test-key');
      expect(checkAiKeys(env), name).toMatchObject({ status: 'pass' });
    }
  });

  it('names the variables to set when there is none', () => {
    const r = checkAiKeys({} as NodeJS.ProcessEnv);
    expect(r.fix).toContain('FRONTGUARD_OPENAI_KEY');
    expect(r.fix).toContain('FRONTGUARD_ANTHROPIC_KEY');
  });
});

describe('doctor: checkGitRepo', () => {
  it('fails outside a git repo', () => {
    const dir = makeTempDir();
    try {
      const r = checkGitRepo(dir);
      expect(r.status).toBe('fail');
      expect(r.critical).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes inside a git repo', () => {
    const dir = makeTempDir();
    try {
      execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
      const r = checkGitRepo(dir);
      expect(r.status).toBe('pass');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('doctor: checkBaselineBranch', () => {
  it('warns when not a git repo (skipped, advisory)', () => {
    const dir = makeTempDir();
    try {
      const r = checkBaselineBranch(dir);
      expect(r.status).toBe('warn');
      expect(r.critical).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('warns when the baseline branch does not exist', () => {
    const dir = makeTempDir();
    try {
      execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
      const r = checkBaselineBranch(dir);
      expect(r.status).toBe('warn');
      expect(r.fix).toContain('frontguard update-baselines');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes when the baseline branch exists locally', () => {
    const dir = makeTempDir();
    try {
      execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 't@t.com'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['branch', 'frontguard-baselines'], { cwd: dir, stdio: 'ignore' });
      const r = checkBaselineBranch(dir);
      expect(r.status).toBe('pass');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('doctor: checkConfig', () => {
  it('warns when no config file is found', async () => {
    const dir = makeTempDir();
    try {
      const r = await checkConfig(dir);
      expect(r.status).toBe('warn');
      expect(r.critical).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes when a valid .ts config is present', async () => {
    const dir = makeTempDir();
    try {
      writeFileSync(
        join(dir, 'frontguard.config.ts'),
        `export default {
  baseUrl: 'http://localhost:3000',
};`,
      );
      const r = await checkConfig(dir);
      expect(r.status).toBe('pass');
      expect(r.message).toContain('loaded config');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names the address that a run opens, which is not baseUrl when it compares stories', async () => {
    const dir = makeTempDir();
    const messageFor = async (settings: object) => {
      writeFileSync(join(dir, 'frontguard.config.json'), JSON.stringify({ baseUrl: 'http://localhost:3000', ...settings }));
      return (await checkConfig(dir)).message;
    };
    try {
      expect(await messageFor({})).toBe('loaded config (baseUrl: http://localhost:3000)');
      expect(await messageFor({ ladle: { url: 'http://localhost:61000' } })).toBe('loaded config (stories: http://localhost:61000)');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails critically when a config file exists but cannot be loaded', async () => {
    const dir = makeTempDir();
    try {
      writeFileSync(join(dir, 'frontguard.config.ts'), 'export default { baseUrl: invalid };');
      const r = await checkConfig(dir);
      expect(r.status).toBe('fail');
      expect(r.critical).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('doctor: formatReport', () => {
  it('keeps each line of an advice on its own line, in its order', () => {
    const fix = 'Run the line below, and then save again:\ngit fetch origin';
    const out = formatReport([{ name: 'Baseline branch', status: 'warn', message: 'old', fix, critical: false }]);
    expect(out).toContain('   → Run the line below, and then save again:\n     git fetch origin\n');
  });

  const passing: CheckResult[] = [
    { name: 'A', status: 'pass', message: 'ok', critical: true },
    { name: 'B', status: 'pass', message: 'ok', critical: false },
  ];

  it('reports success when all critical checks pass', () => {
    const out = formatReport(passing);
    expect(out).toContain('✓');
    expect(out).toContain('All checks passed');
  });

  it('mentions advisory warnings count', () => {
    const out = formatReport([
      ...passing,
      { name: 'C', status: 'warn', message: 'meh', fix: 'do x', critical: false },
    ]);
    expect(out).toContain('advisory warning');
  });

  it('reports failure when a critical check fails', () => {
    const out = formatReport([
      { name: 'X', status: 'fail', message: 'broken', fix: 'fix it', critical: true },
    ]);
    expect(out).toContain('✘');
    expect(out).toContain('critical check(s) failed');
    expect(out).toContain('fix it');
  });

  it('shows fix hints for non-passing checks only', () => {
    const out = formatReport([
      { name: 'P', status: 'pass', message: 'good', fix: 'should-not-show', critical: true },
      { name: 'W', status: 'warn', message: 'warned', fix: 'should-show', critical: false },
    ]);
    expect(out).not.toContain('should-not-show');
    expect(out).toContain('should-show');
  });
});

describe('doctor: runDoctor failure path (CF-02)', () => {
  it('exits 1 and names git when the directory is not a repository', async () => {
    const dir = makeTempDir();
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const code = await runDoctor(dir);
      const report = write.mock.calls.map((call) => String(call[0])).join('');
      expect(code).toBe(1);
      expect(report).toContain('not a git repository');
      expect(report).toContain('critical check(s) failed');
    } finally {
      write.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('doctor: checkSandbox', () => {
  it('says that the sandbox is off, and why', async () => {
    vi.stubEnv('FRONTGUARD_CHROMIUM_NO_SANDBOX', '1');
    expect(await checkSandbox()).toMatchObject({ status: 'warn', critical: false, message: 'off, because FRONTGUARD_CHROMIUM_NO_SANDBOX=1 is set' });
    vi.unstubAllEnvs();
  });
});

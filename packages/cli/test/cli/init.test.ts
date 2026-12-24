import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runInit } from '../../src/cli/init.js';
import { logger } from '../../src/utils/logger.js';

/** Runs `init` and returns its result with everything it printed. */
function initWithOutput(options: Parameters<typeof runInit>[0]) {
  const printed: string[] = [];
  const spy = vi.spyOn(console, 'error').mockImplementation((line = '') => {
    printed.push(String(line).replace(/\u001b\[[0-9;]*m/g, ''));
  });
  try {
    return { ...runInit(options), output: printed.join('\n') };
  } finally {
    spy.mockRestore();
  }
}

/**
 * Regression coverage for install-2: `frontguard init` must seed `node_modules/`
 * (and the secret-bearing paths) into the .gitignore it appends. Without it, a
 * natural `git init && npm install && frontguard init && git commit -am init`
 * commits node_modules, and the first `frontguard run` explodes with ENOBUFS
 * while the orphan-baseline worktree checks those files out.
 *
 * Drives the init flow in-process via {@link runInit} (the same entry point the
 * CLI calls) — keeps the .gitignore assertions fast and deterministic, with no
 * `npx tsx` subprocess cold-start to flake on slow runners.
 */
describe('init .gitignore entries (install-2)', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fg-init-gitignore-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes node_modules/ to the .gitignore it appends', () => {
    const { exitCode } = runInit({ cwd: dir, format: 'json', yes: true });
    expect(exitCode).toBe(0);

    const gitignorePath = join(dir, '.gitignore');
    expect(existsSync(gitignorePath)).toBe(true);

    const content = readFileSync(gitignorePath, 'utf-8');
    expect(content).toContain('node_modules/');
  });

  it('also seeds secret-bearing paths (auth.json, .env, .env.*)', () => {
    const { exitCode } = runInit({ cwd: dir, format: 'json', yes: true });
    expect(exitCode).toBe(0);

    const content = readFileSync(join(dir, '.gitignore'), 'utf-8');
    expect(content).toContain('auth.json');
    expect(content).toContain('.env');
    expect(content).toContain('.env.*');
  });

  it('leaves .env.example in git', () => {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    for (const name of ['.env', '.env.local', '.env.example']) writeFileSync(join(dir, name), '');
    runInit({ cwd: dir, format: 'json', yes: true });
    const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { cwd: dir, encoding: 'utf8' });
    expect(untracked.split('\n').filter((name) => name.startsWith('.env'))).toEqual(['.env.example']);
  });

  it('preserves an existing .gitignore while adding node_modules/', () => {
    const gitignorePath = join(dir, '.gitignore');
    // Pre-existing content that already ignores dist/ but NOT node_modules.
    writeFileSync(gitignorePath, 'dist/\n');

    const { exitCode } = runInit({ cwd: dir, format: 'json', yes: true });
    expect(exitCode).toBe(0);

    const content = readFileSync(gitignorePath, 'utf-8');
    expect(content).toContain('dist/'); // existing entry preserved
    expect(content).toContain('node_modules/'); // new entry added
  });

  it('directs users to accept and push baselines explicitly', () => {
    const { exitCode, output } = initWithOutput({ cwd: dir, format: 'json', yes: true });
    expect(exitCode).toBe(0);

    expect(output).toContain('frontguard update-baselines');
    expect(output).toContain('git push origin frontguard-baselines');
    // Without the browser, the baseline command cannot work.
    expect(output).toContain('npx -p @frontguard/cli playwright install chromium');
    expect(output.indexOf('playwright install')).toBeLessThan(output.indexOf('update-baselines'));
    expect(output).toContain(
      'git add frontguard.config.json .gitignore && git commit -m "Add Frontguard"',
    );
    expect(output).not.toContain('git add -A');
    expect(output).not.toContain('On first run, Frontguard captures baselines');
  });

  it('prints each command on a line of its own, so it can be copied', () => {
    const { output } = initWithOutput({ cwd: dir, yes: true });
    const lines = output.split('\n').map((line) => line.trim());
    expect(lines.filter((line) => /^(npx|git) /.test(line))).toEqual([
      'npx -p @frontguard/cli playwright install chromium',
      'npx -p @frontguard/cli frontguard update-baselines --confirm-baselines',
      'npx -p @frontguard/cli frontguard run',
      'git add frontguard.config.ts .gitignore && git commit -m "Add Frontguard"',
      'git push origin frontguard-baselines',
      'npx -p @frontguard/cli frontguard init --ci',
    ]);
  });

  it('says on a Mac that CI may draw text differently', () => {
    const system = process.platform;
    const hint = 'CI usually runs Linux, where text looks a little different.';
    vi.stubEnv('CI', '');
    try {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      expect(initWithOutput({ cwd: mkdtempSync(join(dir, 'linux-')), yes: true }).output).not.toContain(hint);
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      const { output } = initWithOutput({ cwd: mkdtempSync(join(dir, 'mac-')), yes: true });
      expect(output).toContain(hint);
      expect(output).toContain('https://frontguard.dev/docs/guides/github-actions#approve-from-github');
    } finally {
      Object.defineProperty(process, 'platform', { value: system });
      vi.unstubAllEnvs();
    }
  });

  it('storybook next-steps stage the generated config, not the whole tree', () => {
    const storybookDir = join(dir, '.storybook');
    mkdirSync(storybookDir, { recursive: true });
    writeFileSync(join(storybookDir, 'main.ts'), 'export default {};\n');
    const { exitCode, output } = initWithOutput({ cwd: dir, format: 'ts', yes: true, storybook: true });
    expect(exitCode).toBe(0);
    expect(output).toContain(
      'git add frontguard.config.ts .gitignore && git commit -m "Add Frontguard"',
    );
    expect(output).toContain('npm run storybook');
    expect(output).not.toContain('git add -A');
  });
});

describe('init --ci activation', () => {
  let dir: string;

  const frameworkCases = [
    { dependency: 'next', framework: 'Next.js', script: 'dev', port: 3000 },
    { dependency: '@remix-run/node', framework: 'Remix', script: 'dev', port: 3000 },
    { dependency: 'nuxt', framework: 'Nuxt', script: 'dev', port: 3000 },
    { dependency: '@sveltejs/kit', framework: 'SvelteKit', script: 'dev', port: 5173 },
    { dependency: 'gatsby', framework: 'Gatsby', script: 'develop', port: 8000 },
    { dependency: 'astro', framework: 'Astro', script: 'dev', port: 4321 },
    { dependency: '@angular/core', framework: 'Angular', script: 'start', port: 4200 },
    {
      dependency: 'react-scripts',
      framework: 'Create React App',
      script: 'start',
      port: 3000,
    },
    { dependency: 'vite', framework: 'Vite', script: 'dev', port: 5173 },
  ];

  const packageManagerCases = [
    {
      packageManager: 'npm',
      lockfile: 'package-lock.json',
      installCommand: 'npm ci',
      runCommand: 'npm run dev',
      setupCommand: "cache: 'npm'",
    },
    {
      packageManager: 'pnpm',
      lockfile: 'pnpm-lock.yaml',
      installCommand: 'pnpm install --frozen-lockfile',
      runCommand: 'pnpm run dev',
      setupCommand: 'corepack enable pnpm',
    },
    {
      packageManager: 'yarn',
      lockfile: 'yarn.lock',
      installCommand: 'yarn install --frozen-lockfile',
      runCommand: 'yarn run dev',
      setupCommand: 'corepack enable yarn',
    },
    {
      packageManager: 'bun',
      lockfile: 'bun.lock',
      installCommand: 'bun install --frozen-lockfile',
      runCommand: 'bun run dev',
      setupCommand: 'oven-sh/setup-bun@v2',
    },
  ];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fg-init-ci-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(frameworkCases)(
    'generates a runnable $framework workflow on port $port',
    ({ dependency, framework, script, port }) => {
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({
          dependencies: { [dependency]: '^1.0.0' },
          scripts: { [script]: `${dependency} serve` },
        }),
      );
      writeFileSync(join(dir, 'package-lock.json'), '{}');

      const result = runInit({ cwd: dir, format: 'json', ci: true, yes: true });

      expect(result.exitCode).toBe(0);
      expect(result.framework).toBe(framework);
      const workflow = readFileSync(
        join(dir, '.github', 'workflows', 'frontguard.yml'),
        'utf-8',
      );
      expect(workflow).toContain(`npm run ${script}`);
      expect(workflow).toContain(`http://localhost:${port}`);
    },
  );

  it.each(packageManagerCases)(
    'uses $packageManager commands when $lockfile exists',
    ({ lockfile, installCommand, runCommand, setupCommand }) => {
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ devDependencies: { vite: '^1.0.0' }, scripts: { dev: 'vite' } }),
      );
      writeFileSync(join(dir, lockfile), '');

      const result = runInit({ cwd: dir, ci: true, yes: true });

      expect(result.exitCode).toBe(0);
      const workflow = readFileSync(
        join(dir, '.github', 'workflows', 'frontguard.yml'),
        'utf-8',
      );
      expect(workflow).toContain(installCommand);
      expect(workflow).toContain(runCommand);
      expect(workflow).toContain(setupCommand);
      expect(workflow).toContain(`hashFiles('**/${lockfile}')`);
    },
  );

  it('fails without writing files when the required framework script is absent', () => {
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ dependencies: { next: '^1.0.0' }, scripts: { start: 'next start' } }),
    );
    writeFileSync(join(dir, 'package-lock.json'), '{}');
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});

    try {
      const result = runInit({ cwd: dir, ci: true, yes: true });

      expect(result.exitCode).toBe(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('"dev" script'));
      expect(existsSync(join(dir, 'frontguard.config.ts'))).toBe(false);
      expect(existsSync(join(dir, '.github', 'workflows', 'frontguard.yml'))).toBe(false);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('fails clearly when no supported lockfile exists', () => {
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ devDependencies: { vite: '^1.0.0' }, scripts: { dev: 'vite' } }),
    );
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});

    try {
      const result = runInit({ cwd: dir, ci: true, yes: true });

      expect(result.exitCode).toBe(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('no supported lockfile'));
      expect(existsSync(join(dir, '.github', 'workflows', 'frontguard.yml'))).toBe(false);
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe('init --ci in a project that is already set up', () => {
  let dir: string;
  const workflow = () => join(dir, '.github', 'workflows', 'frontguard.yml');

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fg-init-existing-'));
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ scripts: { dev: 'vite', storybook: 'storybook dev -p 6106' } }),
    );
    writeFileSync(join(dir, 'package-lock.json'), '{}');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('adds the workflow, waits for the port in the config, and leaves the config alone', () => {
    const config = "export default {\n  // baseUrl: 'http://localhost:9999',\n  baseUrl: 'http://localhost:4321',\n}\n";
    writeFileSync(join(dir, 'frontguard.config.ts'), config);

    expect(runInit({ cwd: dir, ci: true }).exitCode).toBe(0);
    expect(readFileSync(workflow(), 'utf-8')).toContain("'http://localhost:4321'");
    expect(readFileSync(workflow(), 'utf-8')).toContain('npm run dev &');
    expect(readFileSync(join(dir, 'frontguard.config.ts'), 'utf-8')).toBe(config);
  });

  it('names the script and package manager of the project in the next steps', () => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { start: 'node s.js' } }));
    expect(initWithOutput({ cwd: dir }).output).toContain('Start your app in another terminal: npm run start');
  });

  it('names no script that the project does not have', () => {
    writeFileSync(join(dir, 'package.json'), '{}');
    expect(initWithOutput({ cwd: dir }).output).toMatch(/Start your app in another terminal$/m);
  });

  it('commits what is there, and leaves out a .gitignore that is not', () => {
    writeFileSync(join(dir, 'frontguard.config.mjs'), "export default { baseUrl: 'http://localhost:3000' }\n");

    const { exitCode, output } = initWithOutput({ cwd: dir, ci: true });
    expect(exitCode).toBe(0);
    expect(output).toContain('git add frontguard.config.mjs .github/workflows/frontguard.yml && git commit');
    expect(output).toContain('git push origin frontguard-baselines');
  });

  it('starts Storybook when that is what the config compares', () => {
    writeFileSync(
      join(dir, 'frontguard.config.ts'),
      "export default { baseUrl: 'http://localhost:3000', storybook: { url: 'http://localhost:6106' } }\n",
    );

    expect(runInit({ cwd: dir, ci: true }).exitCode).toBe(0);
    expect(readFileSync(workflow(), 'utf-8')).toContain('npm run storybook &');
    expect(readFileSync(workflow(), 'utf-8')).toContain("'http://localhost:6106'");
  });

  it.each([
    ["'http://localhost:5400/shop'", 'frontguard run --output', "'http://localhost:5400'"],
    ["'https://staging.example.com/shop/'", 'frontguard run --url http://localhost:3000/shop --output', "'http://localhost:3000'"],
    ['process.env.APP_URL', 'frontguard run --url http://localhost:3000 --output', "'http://localhost:3000'"],
  ])('compares the pages below the path of baseUrl: %s', (address, command, server) => {
    writeFileSync(join(dir, 'frontguard.config.ts'), `export default { baseUrl: ${address} }\n`);
    expect(runInit({ cwd: dir, ci: true }).exitCode).toBe(0);
    expect(readFileSync(workflow(), 'utf-8')).toContain(command);
    expect(readFileSync(workflow(), 'utf-8')).toContain(server);
  });

  it('does not write a second config next to one in another format', () => {
    writeFileSync(join(dir, 'frontguard.config.mjs'), "export default { baseUrl: 'http://localhost:3000' }\n");

    const { exitCode, output } = initWithOutput({ cwd: dir });
    expect(exitCode).toBe(1);
    expect(output).toContain('frontguard.config.mjs already exists, so nothing was written');
    expect(output).toContain('frontguard init --ci');

    expect(runInit({ cwd: dir, ci: true }).exitCode).toBe(0);
    expect(existsSync(join(dir, 'frontguard.config.ts'))).toBe(false);
    expect(existsSync(workflow())).toBe(true);
  });

  it('stops when both files are there', () => {
    writeFileSync(join(dir, 'frontguard.config.ts'), "export default { baseUrl: 'http://localhost:3000' }\n");
    expect(runInit({ cwd: dir, ci: true }).exitCode).toBe(0);

    const { exitCode, output } = initWithOutput({ cwd: dir, ci: true });
    expect(exitCode).toBe(1);
    expect(output).toContain('frontguard.config.ts and .github/workflows/frontguard.yml already exist');
    // The command it would suggest is the one that just ran.
    expect(output).not.toContain('init --ci');
  });
});

describe('init --ci for an app in a folder of the repository', () => {
  let top: string;
  const read = (path: string) => readFileSync(join(top, path), 'utf-8');
  const write = (path: string, content: string | object) => {
    mkdirSync(join(top, path, '..'), { recursive: true });
    writeFileSync(join(top, path), typeof content === 'string' ? content : JSON.stringify(content));
  };
  const app = { scripts: { dev: 'vite' } };

  /** What GitHub reads from a workflow. */
  function workflow(name: string) {
    const parsed = parse(read(`.github/workflows/${name}`));
    const job = parsed.jobs['visual-regression'];
    const step = (title: string) => job.steps.find((it: { name: string }) => it.name === title);
    return { ...parsed, job, step };
  }

  beforeEach(() => {
    top = mkdtempSync(join(tmpdir(), 'fg-init-folder-'));
    execFileSync('git', ['init', '-q'], { cwd: top });
  });

  afterEach(() => {
    rmSync(top, { recursive: true, force: true });
  });

  it('writes the workflow where GitHub reads it, and runs it in the folder of the app', () => {
    write('apps/shop/package.json', app);
    write('apps/shop/package-lock.json', '{}');

    const { exitCode, output } = initWithOutput({ cwd: join(top, 'apps/shop'), ci: true });
    expect(exitCode).toBe(0);
    expect(existsSync(join(top, 'apps/shop/.github'))).toBe(false);
    const add = output.match(/git add (.*) && git commit/)![1].split(' ');
    expect(add).toEqual(['frontguard.config.ts', '.gitignore', '../../.github/workflows/frontguard-apps-shop.yml']);
    execFileSync('git', ['add', ...add], { cwd: join(top, 'apps/shop') });

    const { job, step } = workflow('frontguard-apps-shop.yml');
    expect(job.defaults.run['working-directory']).toBe('apps/shop');
    expect(step('Setup Node.js').with['cache-dependency-path']).toBe('apps/shop/package-lock.json');
    expect(step('Install dependencies')['working-directory']).toBeUndefined();
    expect(step('Cache Playwright browsers').with.key).toContain("hashFiles('apps/shop/package-lock.json')");
  });

  it('installs where the lockfile of the workspace is', () => {
    write('package.json', { packageManager: 'pnpm@11.0.0' });
    write('pnpm-lock.yaml', '');
    write('package-lock.json', '{}');
    write('apps/my shop/package.json', app);

    expect(initWithOutput({ cwd: join(top, 'apps/my shop'), ci: true }).exitCode).toBe(0);
    const { job, step } = workflow('frontguard-apps-my-shop.yml');
    expect(job.defaults.run['working-directory']).toBe('apps/my shop');
    expect(step('Install dependencies')).toMatchObject({ run: 'pnpm install --frozen-lockfile', 'working-directory': '.' });
    expect(step('Cache Playwright browsers').with.key).toContain("hashFiles('pnpm-lock.yaml')");
  });

  it('keeps two apps apart and leaves the workflow of the other alone', () => {
    write('.github/workflows/frontguard.yml', 'mine');
    for (const name of ['shop', 'blog']) {
      write(`${name}/package.json`, app);
      write(`${name}/package-lock.json`, '{}');
      expect(initWithOutput({ cwd: join(top, name), ci: true }).exitCode).toBe(0);
    }
    expect(read('.github/workflows/frontguard.yml')).toBe('mine');

    const [shop, blog] = ['shop', 'blog'].map((name) => workflow(`frontguard-${name}.yml`));
    // Jobs that share a group cancel each other, and required checks go by the name of the job.
    expect(shop.concurrency.group).not.toBe(blog.concurrency.group);
    expect(shop.job.name).not.toBe(blog.job.name);
    expect(shop.step('Run Frontguard').env.FRONTGUARD_COMMENT_KEY).toBe('shop');
    expect(shop.step('Upload Frontguard report').with.name).toBe('frontguard-report-shop');
    expect(blog.step('Upload Frontguard report').with.name).toBe('frontguard-report-blog');

    const again = initWithOutput({ cwd: join(top, 'shop'), ci: true });
    expect(again.exitCode).toBe(1);
    expect(again.output).toContain('../.github/workflows/frontguard-shop.yml already exist');
  });

  it('uploads the report from the folder of the app', () => {
    write('shop/package.json', app);
    write('shop/package-lock.json', '{}');
    expect(initWithOutput({ cwd: join(top, 'shop'), ci: true }).exitCode).toBe(0);

    // The real step, with a Frontguard that only writes its report.
    write('bin/npm', `#!/usr/bin/env bash\nmkdir -p frontguard-report\necho '{"config":{"outputDir":"./frontguard-report"}}'\n`);
    chmodSync(join(top, 'bin/npm'), 0o755);
    const { job, step } = workflow('frontguard-shop.yml');
    execFileSync('bash', ['-c', step('Run Frontguard').run], {
      cwd: join(top, job.defaults.run['working-directory']),
      env: {
        ...process.env,
        PATH: `${join(top, 'bin')}:${process.env.PATH}`,
        GITHUB_WORKSPACE: top,
        GITHUB_OUTPUT: join(top, 'outputs'),
      },
      stdio: 'ignore',
    });
    // The upload step looks from the top of the repository.
    const reportPath = read('outputs').split('\n')[1];
    expect(existsSync(resolve(top, reportPath))).toBe(true);
  });
});

describe('init --format js', () => {
  it.each([
    ['module', 'export default {'],
    ['commonjs', 'module.exports = {'],
    [undefined, 'module.exports = {'],
  ])('writes a config that Node can load when the package type is %s', async (type, start) => {
    const dir = mkdtempSync(join(tmpdir(), 'fg-init-js-'));
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'app', ...(type ? { type } : {}) }));
      mkdirSync(join(dir, 'web'));
      expect(runInit({ cwd: join(dir, 'web'), format: 'js', yes: true }).exitCode).toBe(0);
      const file = join(dir, 'web', 'frontguard.config.js');
      expect(readFileSync(file, 'utf-8')).toContain(start);
      const load = `import(${JSON.stringify(pathToFileURL(file).href)}).then((m) => console.log(m.default.baseUrl))`;
      expect(execFileSync(process.execPath, ['-e', load], { encoding: 'utf8' }).trim()).toBe('http://localhost:3000');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { chmodSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runInit } from '../../src/cli/init.js';
import { logger } from '../../src/utils/logger.js';

/** Runs `init` and returns its result with everything it printed. */
async function initWithOutput(options: Parameters<typeof runInit>[0]) {
  const printed: string[] = [];
  const spy = vi.spyOn(console, 'error').mockImplementation(async (line = '') => {
    printed.push(String(line).replace(/\u001b\[[0-9;]*m/g, ''));
  });
  try {
    return { ...(await runInit(options)), output: printed.join('\n') };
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

  it('writes node_modules/ to the .gitignore it appends', async () => {
    const { exitCode } = await runInit({ cwd: dir, format: 'json', yes: true });
    expect(exitCode).toBe(0);

    const gitignorePath = join(dir, '.gitignore');
    expect(existsSync(gitignorePath)).toBe(true);

    const content = readFileSync(gitignorePath, 'utf-8');
    expect(content).toContain('node_modules/');
  });

  it('also seeds secret-bearing paths (auth.json, .env, .env.*)', async () => {
    const { exitCode } = await runInit({ cwd: dir, format: 'json', yes: true });
    expect(exitCode).toBe(0);

    const content = readFileSync(join(dir, '.gitignore'), 'utf-8');
    expect(content).toContain('auth.json');
    expect(content).toContain('.env');
    expect(content).toContain('.env.*');
  });

  it('leaves .env.example in git', async () => {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    for (const name of ['.env', '.env.local', '.env.example']) writeFileSync(join(dir, name), '');
    await runInit({ cwd: dir, format: 'json', yes: true });
    const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { cwd: dir, encoding: 'utf8' });
    expect(untracked.split('\n').filter((name) => name.startsWith('.env'))).toEqual(['.env.example']);
  });

  it('preserves an existing .gitignore while adding node_modules/', async () => {
    const gitignorePath = join(dir, '.gitignore');
    // Pre-existing content that already ignores dist/ but NOT node_modules.
    writeFileSync(gitignorePath, 'dist/\n');

    const { exitCode } = await runInit({ cwd: dir, format: 'json', yes: true });
    expect(exitCode).toBe(0);

    const content = readFileSync(gitignorePath, 'utf-8');
    expect(content).toContain('dist/'); // existing entry preserved
    expect(content).toContain('node_modules/'); // new entry added
  });

  it('directs users to accept and push baselines explicitly', async () => {
    const { exitCode, output } = await initWithOutput({ cwd: dir, format: 'json', yes: true });
    expect(exitCode).toBe(0);

    expect(output).toContain('frontguard update-baselines');
    expect(output).toMatch(/\n {2}\S*This repository has no remote yet, so first add one with the name origin\.\n {2}To compare in CI[^]*git push origin frontguard-baselines/);
    // Without the browser, the baseline command cannot work.
    expect(output).toContain('npx -p @frontguard/cli playwright install chromium');
    expect(output.indexOf('playwright install')).toBeLessThan(output.indexOf('update-baselines'));
    expect(output).toContain(
      'git add frontguard.config.json .gitignore && git commit -m "Add Frontguard"',
    );
    expect(output).not.toContain('git add -A');
    expect(output).not.toContain('On first run, Frontguard captures baselines');
  });

  it('prints each command on a line of its own, so it can be copied', async () => {
    writeFileSync(join(dir, 'package.json'), '{}');
    const { output } = await initWithOutput({ cwd: dir, yes: true });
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

  it('says on a Mac that CI may draw text differently', async () => {
    const system = process.platform;
    const hint = 'CI usually runs Linux, where text looks a little different.';
    vi.stubEnv('CI', '');
    try {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      expect((await initWithOutput({ cwd: mkdtempSync(join(dir, 'linux-')), yes: true })).output).not.toContain(hint);
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      const { output } = await initWithOutput({ cwd: mkdtempSync(join(dir, 'mac-')), yes: true });
      expect(output).toContain(hint);
      expect(output).toContain('https://frontguard.dev/docs/guides/github-actions#approve-from-github');
    } finally {
      Object.defineProperty(process, 'platform', { value: system });
      vi.unstubAllEnvs();
    }
  });

  it('storybook next-steps stage the generated config, not the whole tree', async () => {
    const storybookDir = join(dir, '.storybook');
    mkdirSync(storybookDir, { recursive: true });
    writeFileSync(join(storybookDir, 'main.ts'), 'export default {};\n');
    const { exitCode, output } = await initWithOutput({ cwd: dir, format: 'ts', yes: true, storybook: true });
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

  it.each([
    ['remix vite:dev', 5173],
    ['remix dev', 3000],
    ['node ./server.js', 3000],
    ['remix vite:dev --port 4000', 4000],
  ])('expects Remix with the script "%s" on port %i', async (script, port) => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { '@remix-run/node': '^2.0.0', vite: '^5.0.0' }, scripts: { dev: script } }));
    writeFileSync(join(dir, 'package-lock.json'), '{}');
    await runInit({ cwd: dir, format: 'json', ci: true, yes: true });
    expect(readFileSync(join(dir, 'frontguard.config.json'), 'utf8')).toContain(`http://localhost:${port}`);
  });

  it.each(frameworkCases)(
    'generates a runnable $framework workflow on port $port',
    async ({ dependency, framework, script, port }) => {
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({
          dependencies: { [dependency]: '^1.0.0' },
          scripts: { [script]: `${dependency} serve` },
        }),
      );
      writeFileSync(join(dir, 'package-lock.json'), '{}');

      const result = await runInit({ cwd: dir, format: 'json', ci: true, yes: true });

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
    async ({ lockfile, installCommand, runCommand, setupCommand }) => {
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ devDependencies: { vite: '^1.0.0' }, scripts: { dev: 'vite' } }),
      );
      writeFileSync(join(dir, lockfile), '');

      const result = await runInit({ cwd: dir, ci: true, yes: true });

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

  it('fails without writing files when the required framework script is absent', async () => {
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ dependencies: { next: '^1.0.0' }, scripts: { start: 'next start' } }),
    );
    writeFileSync(join(dir, 'package-lock.json'), '{}');
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});

    try {
      const result = await runInit({ cwd: dir, ci: true, yes: true });

      expect(result.exitCode).toBe(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('"dev" script'));
      expect(existsSync(join(dir, 'frontguard.config.ts'))).toBe(false);
      expect(existsSync(join(dir, '.github', 'workflows', 'frontguard.yml'))).toBe(false);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('fails clearly when no supported lockfile exists', async () => {
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ devDependencies: { vite: '^1.0.0' }, scripts: { dev: 'vite' } }),
    );
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});

    try {
      const result = await runInit({ cwd: dir, ci: true, yes: true });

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

  it('adds the workflow, waits for the port in the config, and leaves the config alone', async () => {
    const config = "export default {\n  // baseUrl: 'http://localhost:9999',\n  baseUrl: 'http://localhost:4321',\n}\n";
    writeFileSync(join(dir, 'frontguard.config.ts'), config);

    expect((await runInit({ cwd: dir, ci: true })).exitCode).toBe(0);
    expect(readFileSync(workflow(), 'utf-8')).toContain("'http://localhost:4321'");
    expect(readFileSync(workflow(), 'utf-8')).toContain('npm run dev &');
    expect(readFileSync(join(dir, 'frontguard.config.ts'), 'utf-8')).toBe(config);
  });

  it('names the script and package manager of the project in the next steps', async () => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { start: 'node s.js' } }));
    expect((await initWithOutput({ cwd: dir })).output).toContain('Start your app in another terminal: npm run start');
  });

  it('names no script that the project does not have', async () => {
    writeFileSync(join(dir, 'package.json'), '{}');
    expect((await initWithOutput({ cwd: dir })).output).toMatch(/Start your app in another terminal$/m);
  });

  it('commits what is there, and leaves out a .gitignore that is not', async () => {
    writeFileSync(join(dir, 'frontguard.config.mjs'), "export default { baseUrl: 'http://localhost:3000' }\n");

    const { exitCode, output } = await initWithOutput({ cwd: dir, ci: true });
    expect(exitCode).toBe(0);
    expect(output).toContain('git add frontguard.config.mjs .github/workflows/frontguard.yml && git commit');
    expect(output).toContain('git push origin frontguard-baselines');
  });

  it('starts Storybook when that is what the config compares', async () => {
    writeFileSync(
      join(dir, 'frontguard.config.ts'),
      "export default { baseUrl: 'http://localhost:3000', storybook: { url: 'http://localhost:6106' } }\n",
    );

    expect((await runInit({ cwd: dir, ci: true })).exitCode).toBe(0);
    expect(readFileSync(workflow(), 'utf-8')).toContain('npm run storybook &');
    expect(readFileSync(workflow(), 'utf-8')).toContain("'http://localhost:6106'");
  });

  it.each([
    ["'http://localhost:5400/shop'", 'frontguard run --output', "'http://localhost:5400'"],
    ["'https://staging.example.com/shop/'", 'frontguard run --url http://localhost:3000/shop --output', "'http://localhost:3000'"],
    ['process.env.APP_URL', 'frontguard run --url http://localhost:3000 --output', "'http://localhost:3000'"],
  ])('compares the pages below the path of baseUrl: %s', async (address, command, server) => {
    writeFileSync(join(dir, 'frontguard.config.ts'), `export default { baseUrl: ${address} }\n`);
    expect((await runInit({ cwd: dir, ci: true })).exitCode).toBe(0);
    expect(readFileSync(workflow(), 'utf-8')).toContain(command);
    expect(readFileSync(workflow(), 'utf-8')).toContain(server);
  });

  /** Everything that decides which server the workflow starts and which address it compares. */
  async function serverOf(config: string, scripts: Record<string, string> = {}, name = 'frontguard.config.mjs') {
    if (Object.keys(scripts).length > 0) writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts }));
    writeFileSync(join(dir, name), config);
    const { exitCode, output } = await initWithOutput({ cwd: dir, ci: true });
    const text = existsSync(workflow()) ? readFileSync(workflow(), 'utf-8') : '';
    return {
      exitCode,
      output,
      script: /run (\S+) &$/m.exec(text)?.[1],
      waits: /const u='([^']+)'/.exec(text)?.[1],
      url: /frontguard run --url (\S+)/.exec(text)?.[1],
    };
  }

  it.each([
    ["{ storybook: { url: 'https://stories.example.com/lib/' } }", { storybook: 'storybook dev -p 6106' }, 'storybook', 'http://localhost:6106'],
    ["{ storybook: { url: 'https://stories.example.com' } }", { 'docs:dev': 'storybook dev --no-open' }, 'docs:dev', 'http://localhost:6006'],
    ["{ ladle: { url: 'https://stories.example.com' } }", { ladle: 'ladle serve' }, 'ladle', 'http://localhost:61000'],
    ["{ histoire: { url: 'https://stories.example.com' } }", { 'story:build': 'histoire build', 'story:dev': 'histoire dev --port 6200' }, 'story:dev', 'http://localhost:6200'],
  ])('compares the stories of the pull request, not the published ones: %s', async (config, scripts, script, address) => {
    expect(await serverOf(`export default { baseUrl: 'https://app.example.com', ...${config} }`, { dev: 'vite', ...scripts })).toMatchObject({
      exitCode: 0,
      script,
      waits: address,
      url: address,
    });
  });

  it.each([
    ["process.env.PREVIEW_URL || 'http://127.0.0.1:4321/shop'", 'http://localhost:4321', undefined],
    ["process.env.PREVIEW_URL ?? 'http://localhost:4321'", 'http://localhost:4321', undefined],
    ['`http://localhost:${4000 + 321}`', 'http://localhost:4321', undefined],
    ['address', 'http://localhost:4321', undefined],
    ["/* baseUrl: 'http://localhost:9999' */ 'http://localhost:4321'", 'http://localhost:4321', undefined],
    ["process.env.CI ? 'https://staging.example.com/shop' : 'http://localhost:4321'", 'http://localhost:3000', 'http://localhost:3000/shop'],
    ["'https://localhost:3000'", 'https://localhost:3000', undefined],
    ["'https://localhost'", 'https://localhost:3000', 'https://localhost:3000'],
  ])('reads the address the way a run in CI does: %s', async (address, waits, url) => {
    vi.stubEnv('PREVIEW_URL', 'https://preview.example.com');
    vi.stubEnv('CI', '');
    try {
      const found = await serverOf(`const address = 'http://localhost:4321';\nexport default {\n  baseUrl: ${address},\n};\n`);
      expect(found).toMatchObject({ exitCode: 0, script: 'dev', waits, url });
      expect(found.output).not.toContain('Could not load');
      expect(process.env.PREVIEW_URL).toBe('https://preview.example.com');
      expect(process.env.CI).toBe('');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('accepts the certificate of a dev server while it waits', async () => {
    await serverOf("export default { baseUrl: 'https://localhost:3000' }");
    expect(readFileSync(workflow(), 'utf-8')).toMatch(/NODE_TLS_REJECT_UNAUTHORIZED=0 node .*https:\/\/localhost:3000/);
  });

  it('starts the app when the config lists its pages, also next to a Storybook', async () => {
    expect(
      await serverOf("export default { baseUrl: 'http://localhost:4000', routes: ['/'], storybook: { url: 'http://localhost:6106' } }"),
    ).toMatchObject({ script: 'dev', waits: 'http://localhost:4000', url: undefined });
  });

  it.each([
    ['ladle', 'Ladle', '"ladle": "ladle serve"'],
    ['histoire', 'Histoire', '"histoire": "histoire dev"'],
  ])('says what to add when nothing starts %s', async (runner, label, script) => {
    const { exitCode, output } = await serverOf(`export default { baseUrl: 'http://localhost:3000', ${runner}: { url: 'http://localhost:61000' } }`);
    expect(exitCode).toBe(1);
    expect(output).toContain(`the stories of ${label}`);
    expect(output).toContain(script);
    expect(existsSync(workflow())).toBe(false);
  });

  it.each([
    ['ladle', { dev: 'vite', 'stories:build': 'ladle build' }, 'http://localhost:61000', undefined, 'stories:build'],
    ['histoire', { 'story:dev': 'histoire dev', 'story:build': 'histoire build' }, 'http://localhost:6006', undefined, 'story:build'],
    ['histoire', { 'story:build': 'histoire build' }, 'https://stories.example.com/lib', 'http://localhost:6006', 'story:build'],
  ])('builds the stories of %s and serves their folder, when the config reads them from one', async (runner, scripts, baseUrl, url, build) => {
    const found = await serverOf(`export default { baseUrl: '${baseUrl}', ${runner}: { dir: 'out/my stories' } }`, scripts);
    expect(found).toMatchObject({ exitCode: 0, script: undefined, waits: url ?? baseUrl, url });
    const text = readFileSync(workflow(), 'utf-8');
    const { port } = new URL(url ?? baseUrl);
    expect(text).toContain(`python3 -m http.server ${port} --directory 'out/my stories' &`);
    const steps = (parse(text) as { jobs: { 'visual-regression': { steps: Array<{ name: string; run?: string }> } } }).jobs['visual-regression'].steps;
    const names = steps.map(({ name }) => name);
    expect(steps.find(({ name }) => name === 'Build')?.run).toBe(`npm run ${build}`);
    expect(names.indexOf('Build')).toBe(names.indexOf('Serve the stories') - 1);
    expect(names).not.toContain('Start dev server');
  });

  it('says what to add when nothing builds the folder of stories, unless git has it', async () => {
    const config = "export default { baseUrl: 'http://localhost:61000', ladle: { dir: 'build' } }";
    const { exitCode, output } = await serverOf(config, { ladle: 'ladle serve' });
    expect(exitCode).toBe(1);
    expect(output).toContain('the built stories of Ladle from build');
    expect(output).toContain('"ladle:build": "ladle build"');

    mkdirSync(join(dir, 'build'));
    writeFileSync(join(dir, 'build/meta.json'), '{}');
    execFileSync('git', ['init', '--quiet'], { cwd: dir });
    execFileSync('git', ['add', 'build'], { cwd: dir });
    expect((await serverOf(config)).exitCode).toBe(0);
    expect(readFileSync(workflow(), 'utf-8')).not.toContain('- name: Build');
  });

  it('reads the text of a config that does not load, and says so', async () => {
    const found = await serverOf(
      "/*\n  baseUrl: 'http://localhost:9999'\n*/\nimport x from 'not-installed';\nexport default { baseUrl: 'http://localhost:4321', x }",
    );
    expect(found).toMatchObject({ exitCode: 0, script: 'dev', waits: 'http://localhost:4321' });
    expect(found.output).toMatch(/Could not load frontguard\.config\.mjs:.*not-installed.*waits for http:\/\/localhost:4321.*install your dependencies/s);
  });

  it('says what is wrong with a config that has a mistake, and not to install anything', async () => {
    const { output } = await serverOf("export default { baseUrl: 'http://localhost:4321', viewports: 'wide', threshold: 7 }");
    expect(output).toContain('viewports');
    expect(output).toContain('threshold');
    expect(output).toContain('correct the config');
    expect(output).not.toContain('install your dependencies');
  });

  it.each([
    ['vite', { dev: 'vite', build: 'vite build', preview: 'vite preview' }, 4173, 'preview', 'build'],
    ['next', { dev: 'next dev', build: 'next build', start: 'next start -p 4100' }, 4100, 'start', 'build'],
    ['next', { dev: 'next dev', test: 'next build && next start -p 4100' }, 4100, 'test', undefined],
  ])('starts the script that uses the port of baseUrl (%s)', async (name, scripts, port, script, build) => {
    const config = `export default { baseUrl: 'http://localhost:${port}' }`;
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts, devDependencies: { [name]: '1' } }));
    const found = await serverOf(config);
    expect(found).toMatchObject({ exitCode: 0, script, waits: `http://localhost:${port}`, url: undefined });
    expect(/- name: Build\n\s+run: npm run (\S+)/.exec(readFileSync(workflow(), 'utf-8'))?.[1]).toBe(build);
    expect(found.output).not.toContain('seems to answer');
  });

  // R-963
  it.each([
    ['http://localhost:4000', { build: 'hexo generate', clean: 'hexo clean', deploy: 'hexo deploy', server: 'hexo server' }, 'server'],
    ['http://localhost:8080', { build: 'eleventy', serve: 'http-server _site' }, 'serve'],
  ])('starts the server and not the build of the same tool, for %s', async (baseUrl, scripts, name) => {
    expect((await serverOf(`export default { baseUrl: '${baseUrl}' }`, scripts)).script).toBe(name);
  });

  // R-972: `serve` alone is a server on port 3000.
  it.each(['eleventy --serve', 'vuepress serve docs', 'vitepress'])('warns when the config has port 3000 and the script is %s', async (start) => {
    expect((await serverOf(`export default { baseUrl: 'http://localhost:3000' }`, { start })).output).toMatch(/seems to answer on port (8080|5173)/);
  });

  it('warns when nothing uses the port of baseUrl', async () => {
    const { output, script } = await serverOf("export default { baseUrl: 'http://localhost:8123' }", { dev: 'vite --port 5200' });
    expect(script).toBe('dev');
    expect(output).toMatch(/"dev" seems to answer on port 5200, but the config compares http:\/\/localhost:8123/);
  });

  it.each([
    ['next', { dev: 'next dev -p 4000' }, {}, 4000],
    ['next', { dev: 'next dev -p4000' }, {}, 4000],
    // R-945
    ['@11ty/eleventy', { start: 'eleventy --serve' }, {}, 8080],
    ['@11ty/eleventy', { start: 'npx @11ty/eleventy --serve' }, {}, 8080],
    ['@11ty/eleventy', { start: 'npx eleventy --serve --port=4000' }, {}, 4000],
    ['next', { dev: 'cross-env PORT=4001 next dev' }, {}, 4001],
    // R-963, R-964: a build is no server, whatever port its tool uses.
    ['a build beside another server', { start: 'eleventy && serve _site' }, {}, 3000],
    ['hexo', { build: 'hexo generate', clean: 'hexo clean', server: 'hexo server' }, {}, 4000],
    ['vuepress', { 'docs:build': 'vuepress build docs', 'docs:dev': 'vuepress dev docs' }, {}, 8080],
    ['a server that run-p starts', { start: 'run-p dev:*', 'dev:css': 'sass --watch a.scss', 'dev:11ty': 'eleventy --serve' }, {}, 8080],
    // R-1004: only what the command starts counts, and the app before the rest.
    ['next', { dev: 'concurrently "next dev" "npm:worker"', worker: 'node w.js', 'docs:dev': 'vitepress dev docs' }, {}, 3000],
    ['next', { dev: 'concurrently "next dev" "npm:docs:*"', 'docs:dev': 'vitepress dev docs' }, {}, 3000],
    ['vite', { dev: 'run-p dev:*', 'dev:web': 'vite', docs: 'vuepress dev docs' }, {}, 5173],
    ['vite', { dev: 'run-p dev:*', 'dev:web': 'vite --port 4100' }, {}, 4100],
    ['a server on its own port that run-p starts', { start: 'run-p dev:*', 'dev:css': 'vite build --watch', 'dev:11ty': 'eleventy --serve --port 3001' }, {}, 3001],
    ['a server that concurrently starts', { start: 'concurrently -k "npm run css" "eleventy --serve"', css: 'sass' }, {}, 8080],
    ['vite behind concurrently and npm run', { dev: 'concurrently "npm run dev:web -- --port 4001" "npm run dev:api"', 'dev:web': 'vite', 'dev:api': 'node api.js' }, {}, 4001],
    ['vite', { dev: 'concurrently "npm:dev:*"', 'dev:docs': 'astro dev --port 4001', 'dev:web': 'vite --port 4002' }, {}, 4002],
    // R-1046
    ['next', { dev: 'run-p dev:*', 'dev:web': 'run-p web:*', 'web:a': 'next dev -p 4402' }, {}, 4402],
    ['next', { dev: 'concurrently "cross-env PORT=4601 npm run web" "node api.js"', web: 'next dev' }, {}, 4601],
    // R-1057
    ['next', { dev: 'npm run serve', serve: 'next dev -p 4000' }, {}, 4000],
    ['next', { dev: 'PORT=4003 yarn serve', serve: 'next dev' }, {}, 4003],
    ['vite', { dev: 'npm run start:all', 'start:all': 'concurrently "npm run web -- --port 4200" "node api.js"', web: 'vite' }, {}, 4200],
    ['next', { dev: 'npm run --silent serve', serve: 'next dev -p 4000' }, {}, 4000],
    ['next', { dev: 'npm run gen && npm run serve', gen: 'node gen.js', serve: 'next dev -p 4000' }, {}, 4000],
    ['next', { dev: 'npm run dev' }, {}, 3000],
    ['a script that starts itself', { start: 'run-p start eleven', eleven: 'eleventy --serve' }, {}, 8080],
    ['vite that yarn finds', { start: 'concurrently "yarn vite --port 4000" "node api.js"' }, {}, 4000],
    ['vitepress without a command', { start: 'vitepress --host' }, {}, 5173],
    ['the preview of vitepress', { start: 'vitepress build && vitepress preview' }, {}, 3000],
    ['vitepress', { 'docs:build': 'vitepress build docs', 'docs:dev': 'vitepress dev docs' }, {}, 5173],
    ['vite', { dev: 'vite --port 8080' }, {}, 8080],
    ['vite', { dev: 'vite' }, { 'vite.config.ts': "export default {\n  // server: { port: 1 },\n  server: { proxy: { '/api': { target: 'x', port: 2 } }, port: 8081 },\n  preview: { port: 3 },\n};\n" }, 8081],
    ['nuxt', { dev: 'nuxt dev' }, { 'nuxt.config.ts': 'export default defineNuxtConfig({ devServer: { port: 8082 } });\n' }, 8082],
    ['next', { dev: 'next dev' }, {}, 3000],
    // R-1094
    ['vite', { dev: 'docker run -d -p 5432:5432 postgres && vite' }, {}, 5173],
    ['next', { dev: 'docker run --rm -d -p 6379:6379 redis; next dev' }, {}, 3000],
    ['next', { dev: 'wait-on -p 5432 && PORT=4300 npm run serve', serve: 'next dev' }, {}, 4300],
    ['vite', { dev: 'export PORT=4301 && vite' }, {}, 4301],
    // R-1110: Windows.
    ['next', { dev: 'set PORT=4302&& next dev' }, {}, 4302],
    // R-1140
    ['next', { dev: 'SET "PORT=4303" && next dev' }, {}, 4303],
    ['next', { dev: 'set "PORT=4304"&&set "BROWSER=none"&&next dev' }, {}, 4304],
  ])('writes the port of the script into the config and the workflow (%s, %j)', async (name, scripts, files, port) => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts, devDependencies: { [name]: '1' } }));
    for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
    const { exitCode, output } = await initWithOutput({ cwd: dir, ci: true });
    expect(exitCode).toBe(0);
    expect(readFileSync(join(dir, 'frontguard.config.ts'), 'utf-8')).toContain(`baseUrl: 'http://localhost:${port}'`);
    expect(readFileSync(workflow(), 'utf-8')).toContain(`const u='http://localhost:${port}'`);
    expect(output).toMatch(/If you change the address later, delete the workflow and run .* init --ci again\./);
  });

  // R-1051
  it.each([[{ baseUrl: 'http://localhost:5600', routes: ['/', '/pricing'] }, undefined], [{ baseUrl: 'http://localhost:5600', viewports: 'no' }, /Could not load package\.json/]])('keeps settings that are in package.json: %j', async (frontguard, problem) => {
    const text = JSON.stringify({ scripts: { dev: 'vite --port 5600', storybook: 'storybook dev' }, devDependencies: { vite: '1' }, frontguard });
    writeFileSync(join(dir, 'package.json'), text);
    const plain = await initWithOutput({ cwd: dir });
    expect(plain.exitCode).toBe(1);
    expect(plain.output).toContain('package.json has settings under "frontguard" already, so nothing was written. Take them out first to start over.');
    const { exitCode, output } = await initWithOutput({ cwd: dir, ci: true });
    expect(exitCode).toBe(0);
    if (problem) expect(output).toMatch(problem);
    expect(output).toContain('Kept package.json as it is');
    expect(output).toContain('git add package.json');
    expect(readFileSync(workflow(), 'utf-8')).toContain("const u='http://localhost:5600'");
    expect(existsSync(join(dir, 'frontguard.config.ts'))).toBe(false);
    expect(readFileSync(join(dir, 'package.json'), 'utf-8')).toBe(text);
    expect((await initWithOutput({ cwd: dir, ci: true })).output).toContain('Delete the workflow to write it again.');
  });

  // R-1159
  it('gives the port of a Windows script to the runner, which has Linux', async () => {
    const start = async (dev: string) => {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { dev }, dependencies: { next: '16.0.0' } }));
      await initWithOutput({ cwd: dir, ci: true });
      const text = readFileSync(workflow(), 'utf-8');
      rmSync(workflow());
      rmSync(join(dir, 'frontguard.config.ts'));
      return [/^ +(.*npm run dev) &$/m.exec(text)![1], /const u='([^']+)'/.exec(text)![1]];
    };
    expect(await start('set "NODE_ENV=dev"&& set "PORT=4321"&& next dev')).toEqual(['PORT=4321 npm run dev', 'http://localhost:4321']);
    expect(await start('set PORT=4322&& next dev')).toEqual(['PORT=4322 npm run dev', 'http://localhost:4322']);
    expect(await start('next dev -p 4323')).toEqual(['npm run dev', 'http://localhost:4323']);
  });

  // R-1174: it said `init --ci`, which needs a package.json.
  it('names a way that works for a folder without package.json', async () => {
    rmSync(join(dir, 'package.json'), { force: true });
    expect((await initWithOutput({ cwd: dir })).output).toContain('github-actions#write-it-yourself');
    rmSync(join(dir, 'frontguard.config.ts'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' }, devDependencies: { vite: '1' } }));
    const { output } = await initWithOutput({ cwd: dir });
    expect(output).toContain('init --ci');
    expect(output).not.toContain('write-it-yourself');
  });

  // R-1166
  it.each([
    [{ dev: 'run-p dev:*', 'dev:web': 'set PORT=4000&& next dev', 'dev:css': 'tailwindcss -w' }, true],
    [{ dev: 'concurrently "npm:web" "npm:api"', web: 'set PORT=4000&& next dev', api: 'node server.js' }, true],
    // R-1178: without the space, which Windows would put into the value.
    [{ dev: 'npm-run-all build:css start:app', 'build:css': 'tailwindcss', 'start:app': 'set PORT=4000&&next dev' }, true],
    [{ dev: 'concurrently "npm:web" "npm:api"', web: 'cross-env PORT=4000 next dev', api: 'node server.js' }, false],
  ])('says that one of several programs gets its port as Windows sets it: %j', async (scripts, says) => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts, dependencies: { next: '16.0.0' } }));
    const { output } = await initWithOutput({ cwd: dir, ci: true });
    const text = readFileSync(workflow(), 'utf-8');
    // Every program would get it.
    expect(text).toMatch(/^ +npm run dev &$/m);
    expect(text).toContain("const u='http://localhost:4000'");
    expect(output.includes('works only on Windows')).toBe(says);
  });

  it('does the same for Storybook, unless --storybook-url says otherwise', async () => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { storybook: 'storybook dev -p 7007' } }));
    await initWithOutput({ cwd: dir, ci: true, storybook: true });
    expect(readFileSync(join(dir, 'frontguard.config.ts'), 'utf-8')).toContain("url: 'http://localhost:7007'");
    expect(readFileSync(workflow(), 'utf-8')).toContain("const u='http://localhost:7007'");
    rmSync(workflow());
    rmSync(join(dir, 'frontguard.config.ts'));
    await initWithOutput({ cwd: dir, ci: true, storybook: true, storybookUrl: 'http://localhost:7100' });
    expect(readFileSync(join(dir, 'frontguard.config.ts'), 'utf-8')).toContain("url: 'http://localhost:7100'");
    expect(readFileSync(workflow(), 'utf-8')).toContain("const u='http://localhost:7100'");

    // R-961: a published Storybook is not what the workflow compares.
    rmSync(workflow());
    rmSync(join(dir, 'frontguard.config.ts'));
    const { output } = await initWithOutput({ cwd: dir, ci: true, storybookUrl: 'https://sb.example.com' });
    expect(readFileSync(workflow(), 'utf-8')).toContain("const u='http://localhost:7007'");
    expect(output).toContain('does not use https://sb.example.com. It starts the Storybook of the pull request and compares http://localhost:7007.');
    expect(output).not.toContain('It should answer at');
    expect(output).not.toContain('waits for the same address');
  });

  it.each([
    ['./shots-report', '/shots-report/'], ['reports/visual/', '/reports/visual/'], ['./frontguard-report', undefined], ['.', undefined], ['..', undefined], ['../out', undefined],
    ['./src', undefined], ['./new', undefined], ['ignored', undefined],
  ])('puts the folder of the reports in .gitignore when a config names another one: %s', async (outputDir, entry) => {
    execFileSync('git', ['init', '-q', dir]);
    for (const name of ['src', 'new', 'shots-report/images']) mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, 'src/page.tsx'), '');
    execFileSync('git', ['add', 'src'], { cwd: dir });
    writeFileSync(join(dir, 'new/page.tsx'), '');
    writeFileSync(join(dir, 'shots-report/review.json'), '{"shots":[]}');
    writeFileSync(join(dir, 'shots-report/report.html'), '');
    writeFileSync(join(dir, 'shots-report/images/0__root_400_current.png'), '');
    writeFileSync(join(dir, '.gitignore'), 'ignored/');
    writeFileSync(join(dir, 'frontguard.config.json'), JSON.stringify({ baseUrl: 'http://localhost:3000', outputDir }));

    for (let time = 0; time < 2; time++) {
      const { output } = await initWithOutput({ cwd: dir });
      expect(output).toContain(`already exists, so ${entry && time === 0 ? 'nothing else' : 'nothing'} was written`);
      expect(readFileSync(join(dir, '.gitignore'), 'utf-8')).toBe(entry ? `ignored/\n\n# Frontguard\n${entry}\n` : 'ignored/');
    }
  });

  it('does not write a second config next to one in another format', async () => {
    writeFileSync(join(dir, 'frontguard.config.mjs'), "export default { baseUrl: 'http://localhost:3000' }\n");

    const { exitCode, output } = await initWithOutput({ cwd: dir });
    expect(exitCode).toBe(1);
    expect(output).toContain('frontguard.config.mjs already exists, so nothing was written');
    expect(output).toContain('frontguard init --ci');

    expect((await runInit({ cwd: dir, ci: true })).exitCode).toBe(0);
    expect(existsSync(join(dir, 'frontguard.config.ts'))).toBe(false);
    expect(existsSync(workflow())).toBe(true);
  });

  it('stops when both files are there', async () => {
    writeFileSync(join(dir, 'frontguard.config.ts'), "export default { baseUrl: 'http://localhost:3000' }\n");
    expect((await runInit({ cwd: dir, ci: true })).exitCode).toBe(0);

    const { exitCode, output } = await initWithOutput({ cwd: dir, ci: true });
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

  it('writes the workflow where GitHub reads it, and runs it in the folder of the app', async () => {
    write('apps/shop/package.json', app);
    write('apps/shop/package-lock.json', '{}');

    const { exitCode, output } = await initWithOutput({ cwd: join(top, 'apps/shop'), ci: true });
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

  it('installs where the lockfile of the workspace is', async () => {
    write('package.json', { packageManager: 'pnpm@11.0.0' });
    write('pnpm-lock.yaml', '');
    write('package-lock.json', '{}');
    write('apps/my shop/package.json', app);

    expect((await initWithOutput({ cwd: join(top, 'apps/my shop'), ci: true })).exitCode).toBe(0);
    const { job, step } = workflow('frontguard-apps-my-shop-73e8df.yml');
    expect(job.defaults.run['working-directory']).toBe('apps/my shop');
    expect(step('Install dependencies')).toMatchObject({ run: 'pnpm install --frozen-lockfile', 'working-directory': '.' });
    expect(step('Cache Playwright browsers').with.key).toContain("hashFiles('pnpm-lock.yaml')");
  });

  it('keeps two apps apart and leaves the workflow of the other alone', async () => {
    write('.github/workflows/frontguard.yml', 'mine');
    for (const name of ['shop', 'blog']) {
      write(`${name}/package.json`, app);
      write(`${name}/package-lock.json`, '{}');
      expect((await initWithOutput({ cwd: join(top, name), ci: true })).exitCode).toBe(0);
    }
    expect(read('.github/workflows/frontguard.yml')).toBe('mine');

    const [shop, blog] = ['shop', 'blog'].map((name) => workflow(`frontguard-${name}.yml`));
    // Jobs that share a group cancel each other, and required checks go by the name of the job.
    expect(shop.concurrency.group).not.toBe(blog.concurrency.group);
    expect(shop.job.name).not.toBe(blog.job.name);
    expect(shop.step('Run Frontguard').env.FRONTGUARD_COMMENT_KEY).toBe('shop');
    expect(shop.step('Upload Frontguard report').with.name).toBe('frontguard-report-shop');
    expect(blog.step('Upload Frontguard report').with.name).toBe('frontguard-report-blog');

    const again = await initWithOutput({ cwd: join(top, 'shop'), ci: true });
    expect(again.exitCode).toBe(1);
    expect(again.output).toContain('../.github/workflows/frontguard-shop.yml already exist');
  });

  // R-1167
  it('gives a file of its own to each app whose name has letters that a file name should not have', async () => {
    const names = ['商店', '博客', 'my app', 'my-app'];
    for (const name of names) {
      write(`apps/${name}/package.json`, app);
      write(`apps/${name}/package-lock.json`, '{}');
      expect((await initWithOutput({ cwd: join(top, 'apps', name), ci: true })).exitCode).toBe(0);
    }
    const files = readdirSync(join(top, '.github/workflows'));
    expect(files.map((file) => workflow(file).job.defaults.run['working-directory']).sort()).toEqual(names.map((name) => `apps/${name}`).sort());
    expect(new Set(files.map((file) => workflow(file).step('Run Frontguard').env.FRONTGUARD_COMMENT_KEY)).size).toBe(4);
  });

  it('uploads the report from the folder of the app', async () => {
    write('shop/package.json', app);
    write('shop/package-lock.json', '{}');
    expect((await initWithOutput({ cwd: join(top, 'shop'), ci: true })).exitCode).toBe(0);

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
      expect((await runInit({ cwd: join(dir, 'web'), format: 'js', yes: true })).exitCode).toBe(0);
      const file = join(dir, 'web', 'frontguard.config.js');
      expect(readFileSync(file, 'utf-8')).toContain(start);
      const load = `import(${JSON.stringify(pathToFileURL(file).href)}).then((m) => console.log(m.default.baseUrl))`;
      expect(execFileSync(process.execPath, ['-e', load], { encoding: 'utf8' }).trim()).toBe('http://localhost:3000');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

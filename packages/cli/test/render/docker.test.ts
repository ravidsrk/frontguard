/**
 * Tests for src/render/docker.ts
 *
 * The adapter shells out to `docker run`; here we mock the runner and assert
 * the argv shape (mounts, env passthrough, image, stripped flags) and the
 * error path (docker not installed → DockerNotInstalledError).
 */
import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBaseUrl } from '../../src/diff/ai-provider.js';
import { createCliTrace } from '../../src/utils/trace-export.js';
import { sendTelemetry } from '../../src/utils/telemetry.js';
import {
  buildDockerArgs,
  stripDockerFlag,
  rewriteDockerHostUrl,
  runDocker,
  imageIsAvailableLocallyOrInRegistry,
  DockerNotInstalledError,
  DockerImageUnavailableError,
  DEFAULT_IMAGE,
  FORWARDED_ENV_VARS,
  type DockerRunner,
} from '../../src/render/docker.js';

describe('stripDockerFlag', () => {
  it('removes the --docker flag', () => {
    expect(stripDockerFlag(['run', '--docker', '--url', 'http://x'])).toEqual([
      'run',
      '--url',
      'http://x',
    ]);
  });

  it('leaves other flags untouched', () => {
    expect(stripDockerFlag(['run', '--debug', '--verbose'])).toEqual([
      'run',
      '--debug',
      '--verbose',
    ]);
  });

  it('does not strip flags that just start with --docker', () => {
    // Future-proofing: a hypothetical `--docker-image` flag must pass through.
    expect(stripDockerFlag(['run', '--docker-image', 'foo'])).toEqual([
      'run',
      '--docker-image',
      'foo',
    ]);
  });
});

describe('buildDockerArgs', () => {
  const baseOpts = {
    argv: ['run', '--url', 'http://host.docker.internal:3000'] as const,
    workspaceDir: '/repo',
    image: 'frontguard/render:test',
    env: {} as NodeJS.ProcessEnv,
    tty: false,
  };

  it('produces a docker run command with the workspace bind-mounted at /workspace', () => {
    const args = buildDockerArgs(baseOpts);
    expect(args[0]).toBe('run');
    expect(args).toContain('--rm');
    expect(args).toContain('-v');
    // The path is resolved so a relative input becomes absolute.
    expect(args).toContain(`${resolve('/repo')}:/workspace`);
    expect(args).toContain('-w');
    expect(args).toContain('/workspace');
  });

  it('adds host.docker.internal alias so Linux can reach the dev server', () => {
    const args = buildDockerArgs(baseOpts);
    const i = args.indexOf('--add-host');
    expect(i).toBeGreaterThan(-1);
    expect(args[i + 1]).toBe('host.docker.internal:host-gateway');
  });

  it('forwards allow-listed env vars that are set', () => {
    const args = buildDockerArgs({
      ...baseOpts,
      env: {
        FRONTGUARD_OPENAI_KEY: 'sk-test',
        FRONTGUARD_ANTHROPIC_KEY: '',
        UNRELATED_VAR: 'leak-me',
      },
    });
    // Set var is forwarded.
    const setIdx = args.indexOf('FRONTGUARD_OPENAI_KEY');
    expect(setIdx).toBeGreaterThan(-1);
    expect(args[setIdx - 1]).toBe('-e');
    // Empty var is NOT forwarded (empty values are treated as unset).
    expect(args).not.toContain('FRONTGUARD_ANTHROPIC_KEY');
    // Non-allow-listed var is NOT forwarded under any flag.
    expect(args).not.toContain('UNRELATED_VAR');
  });

  it('tells the CLI where it runs, and passes the preview URL and the pull request on', () => {
    const env = {
      FRONTGUARD_URL: 'http://localhost:3000',
      GITHUB_ACTIONS: 'true',
      GITHUB_REF: 'refs/pull/7/merge',
      GITHUB_REPOSITORY: 'acme/shop',
      GITHUB_TOKEN: 'token-value',
      GITHUB_OUTPUT: '/home/runner/output',
    };
    const args = buildDockerArgs({ ...baseOpts, env });
    expect(args).toContain('FRONTGUARD_IN_DOCKER=1');
    for (const name of Object.keys(env)) {
      // Files of the host do not exist in the container.
      expect(args.includes(name), name).toBe(name !== 'GITHUB_OUTPUT');
    }
    expect(args.join(' ')).not.toContain('token-value');
  });

  it('passes -e KEY without the value, so secrets never enter argv', () => {
    const args = buildDockerArgs({
      ...baseOpts,
      env: { FRONTGUARD_OPENAI_KEY: 'sk-supersecret-value' },
    });
    // The literal value must not appear anywhere in the args list.
    expect(args.some((a) => a.includes('sk-supersecret-value'))).toBe(false);
  });

  it('appends -it when tty is true and omits it otherwise', () => {
    expect(buildDockerArgs({ ...baseOpts, tty: false })).not.toContain('-it');
    expect(buildDockerArgs({ ...baseOpts, tty: true })).toContain('-it');
  });

  it('places the image after all -e/-v flags and before the user args', () => {
    const args = buildDockerArgs({
      ...baseOpts,
      env: { FRONTGUARD_OPENAI_KEY: 'sk' },
    });
    const imageIdx = args.indexOf('frontguard/render:test');
    // Image must come after the env forwarding block.
    expect(args.indexOf('FRONTGUARD_OPENAI_KEY')).toBeLessThan(imageIdx);
    // ...and immediately before the user's CLI args.
    expect(args[imageIdx + 1]).toBe('run');
  });

  it('strips --docker from the forwarded CLI argv to avoid recursion', () => {
    const args = buildDockerArgs({
      ...baseOpts,
      argv: ['run', '--docker', '--url', 'http://x'],
    });
    const sliceAfterImage = args.slice(args.indexOf(baseOpts.image) + 1);
    expect(sliceAfterImage).not.toContain('--docker');
    expect(sliceAfterImage).toEqual(['run', '--url', 'http://x']);
  });

  it('exposes a stable FORWARDED_ENV_VARS list including the major AI providers', () => {
    expect(FORWARDED_ENV_VARS).toEqual(
      expect.arrayContaining([
        'FRONTGUARD_S3_ACCESS_KEY', 'FRONTGUARD_S3_SECRET_KEY', 'FIGMA_ACCESS_TOKEN', 'DAYTONA_API_KEY', 'FRONTGUARD_SHARD',
      ]),
    );
    expect(FORWARDED_ENV_VARS).toContain('FRONTGUARD_OPENAI_KEY');
    expect(FORWARDED_ENV_VARS).toContain('FRONTGUARD_ANTHROPIC_KEY');
    expect(FORWARDED_ENV_VARS).toContain('FRONTGUARD_GEMINI_KEY');
  });

  it('pins --platform linux/amd64 by default', () => {
    const args = buildDockerArgs(baseOpts);
    const i = args.indexOf('--platform');
    expect(i).toBeGreaterThan(-1);
    // The flag value must immediately follow the flag.
    expect(args[i + 1]).toBe('linux/amd64');
    // ...and the whole --platform pair must precede the image positional, or
    // docker silently ignores the platform request.
    expect(i).toBeLessThan(args.indexOf(baseOpts.image));
  });

  it('honors FRONTGUARD_DOCKER_PLATFORM env override', () => {
    const args = buildDockerArgs({
      ...baseOpts,
      env: { FRONTGUARD_DOCKER_PLATFORM: 'linux/arm64' },
    });
    const i = args.indexOf('--platform');
    expect(i).toBeGreaterThan(-1);
    expect(args[i + 1]).toBe('linux/arm64');
  });

  it('places --platform before the image positional', () => {
    // Guard against a future refactor moving the image push above --platform.
    const args = buildDockerArgs(baseOpts);
    expect(args.indexOf('--platform')).toBeLessThan(
      args.indexOf(baseOpts.image),
    );
  });
});

describe('the variables of the container', () => {
  const src = fileURLToPath(new URL('../../src/', import.meta.url));
  /** Read outside of the container only, or set in the image. */
  const NOT_FORWARDED: Record<string, string> = {
    FRONTGUARD_IN_DOCKER: 'set by --docker itself',
    HTTP_PROXY: 'Docker gives a container the proxy of its own settings',
    HTTPS_PROXY: 'Docker gives a container the proxy of its own settings',
    NODE_USE_ENV_PROXY: 'for Node on the host',
    FRONTGUARD_REFUSED: 'set by the action, and stops the run before a container starts',
    FRONTGUARD_DOCKER_IMAGE: 'chooses the container',
    FRONTGUARD_DOCKER_PLATFORM: 'chooses the container',
    FRONTGUARD_CHROMIUM_NO_SANDBOX: 'set in the image',
    FRONTGUARD_IMAGE_DIGEST: 'set in the image',
    PLAYWRIGHT_BROWSERS_PATH: 'set in the image',
    GITHUB_EVENT_PATH: 'a file of the host: the container gets its own path to it',
    GITHUB_WORKSPACE: 'a folder of the host: the container gets its own path to it',
    GIT_REPLACE_REF_BASE: 'hidden from our git commands, never read',
    USER: 'names who accepted a baseline in `review`, which has no --docker',
    USERNAME: 'names who accepted a baseline in `review`, which has no --docker',
  };

  it('has every variable that the source reads', () => {
    const read = new Set<string>();
    for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
      // The guide and the templates are text for people.
      if (!file.endsWith('.ts') || /^(templates|cli[/\\]guide)/.test(file) || file.endsWith('docker.ts')) continue;
      const source = readFileSync(join(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
      for (const [, dot, quoted, name] of source.matchAll(
        /\benv\??\.([A-Z][A-Z0-9_]+)|\benv\[['"]([A-Z0-9_]+)['"]\]|['"]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:KEY|TOKEN|URL|SHARD|BASE|TELEMETRY|DEBUG))['"]/g,
      )) read.add((dot ?? quoted ?? name)!);
    }
    // The pattern still finds each way of reading one.
    expect([...read]).toEqual(expect.arrayContaining(['OPENAI_API_KEY', 'CF_PAGES_URL', 'FIGMA_ACCESS_TOKEN', 'DEBUG']));
    const missing = [...read].filter((name) => !FORWARDED_ENV_VARS.includes(name) && !(name in NOT_FORWARDED));
    expect(missing).toEqual([]);
  });

  it('reaches a model, a collector or a store of the host from inside', async () => {
    const env = { FRONTGUARD_IN_DOCKER: '1', FRONTGUARD_OPENAI_BASE_URL: 'http://127.0.0.1:8080/v1/' };
    expect(resolveBaseUrl('openai', 'http://localhost:11434/v1', env)).toBe('http://host.docker.internal:11434/v1');
    expect(resolveBaseUrl('openai', undefined, env)).toBe('http://host.docker.internal:8080/v1');
    expect(resolveBaseUrl('openai', 'http://localhost:11434/v1', {})).toBe('http://localhost:11434/v1');
    expect(() => resolveBaseUrl('openai', 'http://models.example.com/v1', env)).toThrow(/insecure/);

    const sent: string[] = [];
    const fetchImpl = (async (url: string) => {
      sent.push(String(url));
      return new Response('{}');
    }) as typeof fetch;
    await sendTelemetry({ command: 'run', version: '1' }, {
      enabled: true, fetchImpl, env: { ...env, FRONTGUARD_TELEMETRY_ENDPOINT: 'http://localhost:9/t' },
    });
    const trace = createCliTrace({ ...env, OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4318' }, fetchImpl);
    trace.start('frontguard.run').end('ok');
    await trace.flush();
    expect(sent).toEqual(['http://host.docker.internal:9/t', 'http://host.docker.internal:4318/v1/traces']);
  });
});

describe('runDocker', () => {
  /**
   * Build a mock runner that captures every invocation. With the default
   * (all-zero) exits, the runner reports docker installed, the image present
   * locally, and a successful run — so the call sequence is:
   *   [ docker --version, docker image inspect <image>, docker run … ]
   * `manifest inspect` only fires when `imageInspectExit` is non-zero. Tests
   * locate the real run call via {@link runCallOf} rather than a fixed index,
   * so the preflight calls don't make the assertions brittle.
   */
  function makeRunner(
    opts: {
      versionExit?: number;
      imageInspectExit?: number;
      manifestInspectExit?: number;
      infoExit?: number;
      runExit?: number;
    } = {},
  ) {
    const calls: Array<{ command: string; args: string[] }> = [];
    const runner: DockerRunner = async (command, args) => {
      calls.push({ command, args });
      if (args[0] === '--version') return opts.versionExit ?? 0;
      if (args[0] === 'image' && args[1] === 'inspect')
        return opts.imageInspectExit ?? 0;
      if (args[0] === 'manifest' && args[1] === 'inspect')
        return opts.manifestInspectExit ?? 0;
      if (args[0] === 'info') return opts.infoExit ?? 0;
      return opts.runExit ?? 0;
    };
    return { runner, calls };
  }

  /** The `docker run …` invocation, regardless of how many preflights ran. */
  const runCallOf = (calls: Array<{ command: string; args: string[] }>) =>
    calls.find((c) => c.args[0] === 'run');

  it('runs `docker --version` as a preflight check', async () => {
    const { runner, calls } = makeRunner();
    await runDocker({
      argv: ['run'],
      workspaceDir: process.cwd(),
      image: 'frontguard/render:test',
      env: {},
      runner,
    });
    expect(calls[0]).toEqual({ command: 'docker', args: ['--version'] });
  });

  it('passes the built argv to docker', async () => {
    const { runner, calls } = makeRunner();
    await runDocker({
      argv: ['run', '--url', 'http://host.docker.internal:3000'],
      workspaceDir: process.cwd(),
      image: 'frontguard/render:test',
      env: {},
      runner,
    });
    // calls[0] is the --version preflight, then the image preflight; the real
    // run is located by command rather than a fixed index.
    const runCall = runCallOf(calls);
    expect(runCall).toBeDefined();
    expect(runCall!.command).toBe('docker');
    expect(runCall!.args[0]).toBe('run');
    expect(runCall!.args).toContain('--rm');
    expect(runCall!.args).toContain('frontguard/render:test');
    // User's url should make it to the container argv.
    expect(runCall!.args).toContain('http://host.docker.internal:3000');
  });

  describe('in a repository', () => {
    let root: string;
    const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    beforeEach(() => {
      root = realpathSync(mkdtempSync(join(tmpdir(), 'fg-docker-')));
      const repo = join(root, 'repo');
      mkdirSync(join(repo, 'apps', 'web'), { recursive: true });
      git(repo, 'init', '-q');
      git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'first');
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    const argsFor = async (workspaceDir: string, env: NodeJS.ProcessEnv = {}): Promise<string[]> => {
      const { runner, calls } = makeRunner();
      await runDocker({ argv: ['run'], workspaceDir, image: 'i', env, runner });
      return runCallOf(calls)!.args;
    };
    const valuesOf = (args: string[], flag: string): string[] => args.filter((_, i) => args[i - 1] === flag);

    it('brings the whole repository of an app in a subfolder, because the baselines are in .git', async () => {
      const args = await argsFor(join(root, 'repo', 'apps', 'web'));
      expect(valuesOf(args, '-v')).toEqual([`${join(root, 'repo')}:/workspace`]);
      expect(valuesOf(args, '-w')).toEqual(['/workspace/apps/web']);
    });

    it('brings the repository that a linked worktree belongs to', async () => {
      const tree = join(root, 'tree');
      git(join(root, 'repo'), 'worktree', 'add', '-q', tree);
      const args = await argsFor(tree);
      const gitDir = join(root, 'repo', '.git');
      expect(valuesOf(args, '-v')).toEqual([`${tree}:/workspace`, `${gitDir}:${gitDir}`]);
      expect(valuesOf(args, '-w')).toEqual(['/workspace']);
    });

    it('leaves a submodule where it is, because its .git points at the main repository', async () => {
      const [main, site] = [join(root, 'main'), join(root, 'main', 'site')];
      mkdirSync(main);
      git(main, 'init', '-q');
      git(main, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', join(root, 'repo'), 'site');
      const args = await argsFor(site);
      const gitDir = join(main, '.git', 'modules', 'site');
      expect(valuesOf(args, '-v')).toEqual([`${site}:${site}`, `${gitDir}:${gitDir}`]);
      expect(valuesOf(args, '-w')).toEqual([site]);
      expect(valuesOf(args, '-e')).toEqual(expect.arrayContaining(['GIT_CONFIG_KEY_0=safe.directory', `GIT_CONFIG_VALUE_0=${site}`]));
    });

    it('brings the event of a push, which says where the branch was before', async () => {
      const event = join(root, 'event.json');
      writeFileSync(event, JSON.stringify({ before: 'a'.repeat(40) }));
      const push = { GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: event, GITHUB_WORKSPACE: join(root, 'repo') };
      const args = await argsFor(join(root, 'repo', 'apps', 'web'), push);
      expect(valuesOf(args, '-v')).toContain(`${event}:/tmp/github-event.json:ro`);
      expect(valuesOf(args, '-e')).toEqual(expect.arrayContaining([
        'GITHUB_EVENT_NAME', 'GITHUB_EVENT_PATH=/tmp/github-event.json', 'GITHUB_WORKSPACE=/workspace',
      ]));
      // The event is about another repository.
      const elsewhere = await argsFor(join(root, 'repo'), { ...push, GITHUB_WORKSPACE: join(root, 'other') });
      expect(valuesOf(elsewhere, '-e').join()).not.toContain('GITHUB_EVENT_PATH');
    });
  });

  it('returns the exit code from the docker run', async () => {
    const { runner } = makeRunner({ runExit: 7 });
    const code = await runDocker({
      argv: ['run'],
      workspaceDir: process.cwd(),
      image: 'frontguard/render:test',
      env: {},
      runner,
    });
    expect(code).toBe(7);
  });

  it('uses FRONTGUARD_DOCKER_IMAGE env var if no image is passed', async () => {
    const { runner, calls } = makeRunner();
    await runDocker({
      argv: ['run'],
      workspaceDir: process.cwd(),
      env: { FRONTGUARD_DOCKER_IMAGE: 'my.registry/frontguard:v9.9.9' },
      runner,
    });
    expect(runCallOf(calls)!.args).toContain('my.registry/frontguard:v9.9.9');
  });

  it('falls back to DEFAULT_IMAGE when nothing is configured', async () => {
    const { runner, calls } = makeRunner();
    await runDocker({
      argv: ['run'],
      workspaceDir: process.cwd(),
      env: {},
      runner,
    });
    expect(runCallOf(calls)!.args).toContain(DEFAULT_IMAGE);
    const version = readFileSync(new URL('../../../../VERSION', import.meta.url), 'utf8').trim();
    expect(DEFAULT_IMAGE).toBe(`frontguard/render:${version}`);
  });

  it('throws DockerNotInstalledError when preflight fails (non-zero exit)', async () => {
    const { runner } = makeRunner({ versionExit: 1 });
    await expect(
      runDocker({
        argv: ['run'],
        workspaceDir: process.cwd(),
        env: {},
        runner,
      }),
    ).rejects.toBeInstanceOf(DockerNotInstalledError);
  });

  it('throws DockerNotInstalledError when preflight throws (e.g. ENOENT)', async () => {
    const runner: DockerRunner = async () => {
      throw Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' });
    };
    await expect(
      runDocker({
        argv: ['run'],
        workspaceDir: process.cwd(),
        env: {},
        runner,
      }),
    ).rejects.toBeInstanceOf(DockerNotInstalledError);
  });

  it('skips preflight when skipPreflight is true', async () => {
    const { runner, calls } = makeRunner();
    await runDocker({
      argv: ['run'],
      workspaceDir: process.cwd(),
      env: {},
      runner,
      skipPreflight: true,
    });
    // Only the real docker run; no preflight call.
    expect(calls).toHaveLength(1);
    expect(calls[0].args[0]).toBe('run');
  });

  it('rejects when the workspace directory does not exist', async () => {
    const { runner } = makeRunner();
    await expect(
      runDocker({
        argv: ['run'],
        workspaceDir: '/this/path/does/not/exist-for-sure-12345',
        env: {},
        runner,
      }),
    ).rejects.toThrow(/workspace directory does not exist/);
  });

  describe('runDocker preflight', () => {
    // R-901
    it('says that Docker is not running, instead of how to build an image', async () => {
      const { runner, calls } = makeRunner({ imageInspectExit: 1, manifestInspectExit: 1, infoExit: 1 });
      const run = runDocker({ argv: ['run'], workspaceDir: process.cwd(), env: {}, runner });
      await expect(run).rejects.toBeInstanceOf(DockerNotInstalledError);
      await expect(run).rejects.toThrow(/^Docker is installed but not running\. Start it/);
      expect(calls.some(({ args }) => args[0] === 'run')).toBe(false);
    });

    it('throws DockerImageUnavailableError when both image inspect and manifest inspect fail', async () => {
      // Simulates the v0.2.0 reality: the image is neither cached locally nor
      // pullable from any registry (Docker Hub still 404s frontguard/render).
      const { runner, calls } = makeRunner({
        imageInspectExit: 1,
        manifestInspectExit: 1,
      });
      let thrown: unknown;
      try {
        await runDocker({
          argv: ['run'],
          workspaceDir: process.cwd(),
          image: 'frontguard/render:unpublished',
          env: {},
          runner,
        });
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(DockerImageUnavailableError);
      const message = (thrown as Error).message;
      // The actionable error must name the image AND the build command — not a
      // cryptic `pull access denied`.
      expect(message).toContain('frontguard/render:unpublished');
      expect(message).toContain('docker build');
      expect(message).toContain('npm pack ./packages/cli');
      expect(message).toContain('frontguard-cli.tgz');
      expect(message).toContain('packages/cli/docker');
      // Both inspect strategies were tried before giving up; `docker run` never
      // ran (no point pulling an image that does not exist).
      expect(
        calls.some((c) => c.args[0] === 'image' && c.args[1] === 'inspect'),
      ).toBe(true);
      expect(
        calls.some((c) => c.args[0] === 'manifest' && c.args[1] === 'inspect'),
      ).toBe(true);
      expect(calls.some((c) => c.args[0] === 'run')).toBe(false);
    });

    it('proceeds when image is available locally', async () => {
      const { runner, calls } = makeRunner({ imageInspectExit: 0 });
      const code = await runDocker({
        argv: ['run', '--url', 'http://host.docker.internal:3000'],
        workspaceDir: process.cwd(),
        image: 'frontguard/render:test',
        env: {},
        runner,
      });
      expect(code).toBe(0);
      // A local hit short-circuits before the registry round-trip.
      expect(calls.some((c) => c.args[0] === 'manifest')).toBe(false);
      const runCall = runCallOf(calls);
      expect(runCall).toBeDefined();
      expect(runCall!.args[0]).toBe('run');
      expect(runCall!.args).toContain('frontguard/render:test');
    });

    it('proceeds when image is available via manifest inspect', async () => {
      // Not cached locally, but the registry has the tag (the post-publish
      // world): image inspect fails, manifest inspect succeeds.
      const { runner, calls } = makeRunner({
        imageInspectExit: 1,
        manifestInspectExit: 0,
      });
      const code = await runDocker({
        argv: ['run'],
        workspaceDir: process.cwd(),
        image: 'frontguard/render:test',
        env: {},
        runner,
      });
      expect(code).toBe(0);
      expect(
        calls.some((c) => c.args[0] === 'image' && c.args[1] === 'inspect'),
      ).toBe(true);
      expect(
        calls.some((c) => c.args[0] === 'manifest' && c.args[1] === 'inspect'),
      ).toBe(true);
      expect(calls.some((c) => c.args[0] === 'run')).toBe(true);
    });

    it('classifies image source via imageIsAvailableLocallyOrInRegistry', async () => {
      const local = makeRunner({ imageInspectExit: 0 });
      await expect(
        imageIsAvailableLocallyOrInRegistry(local.runner, 'img'),
      ).resolves.toEqual({ available: true, source: 'local' });

      const registry = makeRunner({ imageInspectExit: 1, manifestInspectExit: 0 });
      await expect(
        imageIsAvailableLocallyOrInRegistry(registry.runner, 'img'),
      ).resolves.toEqual({ available: true, source: 'registry' });

      const missing = makeRunner({
        imageInspectExit: 1,
        manifestInspectExit: 1,
      });
      await expect(
        imageIsAvailableLocallyOrInRegistry(missing.runner, 'img'),
      ).resolves.toEqual({ available: false, source: 'missing' });
    });
  });
});

describe('DockerNotInstalledError', () => {
  it('has a name attribute distinct from generic Error', () => {
    const err = new DockerNotInstalledError();
    expect(err.name).toBe('DockerNotInstalledError');
    expect(err).toBeInstanceOf(Error);
  });

  it('default message mentions install instructions, not a stack trace', () => {
    const err = new DockerNotInstalledError();
    expect(err.message).toMatch(/docker/i);
    expect(err.message).toMatch(/install/i);
  });
});

describe('rewriteDockerHostUrl', () => {
  it('rewrites localhost and 127.0.0.1 to host.docker.internal', () => {
    expect(rewriteDockerHostUrl('http://localhost:3000')).toBe(
      'http://host.docker.internal:3000',
    );
    expect(rewriteDockerHostUrl('http://127.0.0.1:8080/app?q=1')).toBe(
      'http://host.docker.internal:8080/app?q=1',
    );
    expect(rewriteDockerHostUrl('https://staging.example.com')).toBe(
      'https://staging.example.com',
    );
  });

  it.each(['-uhttp://localhost:3000', '-u=http://localhost:3000'])('rewrites %s in buildDockerArgs', (flag) => {
    const args = buildDockerArgs({ argv: ['run', flag], workspaceDir: '/tmp/proj', image: DEFAULT_IMAGE, env: {}, tty: false });
    expect(args.at(-1)).toBe(flag.replace('localhost', 'host.docker.internal'));
  });

  it('rewrites --url localhost in buildDockerArgs', () => {
    const args = buildDockerArgs({
      argv: ['run', '--docker', '--url', 'http://localhost:3000'],
      workspaceDir: '/tmp/proj',
      image: DEFAULT_IMAGE,
      env: {},
      tty: false,
    });
    const idx = args.indexOf('--url');
    expect(idx).toBeGreaterThan(-1);
    expect(args[idx + 1]).toBe('http://host.docker.internal:3000');
  });
});


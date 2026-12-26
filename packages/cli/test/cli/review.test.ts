import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HTMLReporter } from '../../src/report/html.js';
import { buildConfig } from '../../src/cli/index.js';
import { reviewCli, runReview, writeReviewManifest, type ReviewShot } from '../../src/cli/review-command.js';
import { DivergedBaselinesError } from '../../src/core/pipeline-errors.js';
import type { FrontguardConfig, RendererFingerprint, RunResult } from '../../src/core/types.js';
import { GitOrphanStorage } from '../../src/storage/git-orphan.js';

const CLI_PATH = resolve(import.meta.dirname, '../../src/cli/index.ts');
const TSX_PATH = createRequire(import.meta.url).resolve('tsx/cli');

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function pngBytes(tag: string): Buffer {
  return Buffer.concat([PNG_SIG, Buffer.from(tag)]);
}

/** Compare-mode reads fail closed when CI is set and the fixture has no origin. */
async function compareStorage(cwd: string): Promise<GitOrphanStorage> {
  const previous = process.env.CI;
  process.env.CI = 'false';
  try {
    const storage = new GitOrphanStorage(cwd, { mode: 'compare', offline: true });
    await storage.init();
    return storage;
  } finally {
    if (previous === undefined) delete process.env.CI;
    else process.env.CI = previous;
  }
}

function baseConfig(outputDir: string, plugins?: FrontguardConfig['plugins']): FrontguardConfig {
  return {
    version: 1,
    baseUrl: 'http://127.0.0.1:9',
    viewports: [800],
    browsers: ['chromium'],
    threshold: 0.1,
    ignore: [],
    smartRender: true,
    workers: 1,
    pageTimeout: 30_000,
    maxHeight: 5_000,
    outputDir,
    plugins,
  };
}

function shot(route: string, current: string, fingerprint?: RendererFingerprint): ReviewShot {
  return {
    route,
    viewport: 800,
    browser: 'chromium',
    status: 'regression',
    current,
    fingerprint,
  };
}

/** A page that could not be captured. */
const failedShot = (route: string): ReviewShot => ({ route, viewport: 800, browser: 'chromium', status: 'error' });

describe('frontguard review', () => {
  let repoDir: string;
  let reportDir: string;
  let logs: string[];

  function git(...args: string[]): void {
    execFileSync('git', args, { cwd: repoDir, stdio: 'pipe' });
  }

  function place(name: string, bytes: Buffer): string {
    mkdirSync(join(reportDir, 'images'), { recursive: true });
    const rel = `images/${name}.png`;
    writeFileSync(join(reportDir, rel), bytes);
    return rel;
  }

  function writeManifest(shots: readonly ReviewShot[]): void {
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(join(reportDir, 'review.json'), `${JSON.stringify({ shots })}\n`);
  }

  async function stored(route: string, cwd = repoDir): Promise<Buffer | null> {
    const storage = await compareStorage(cwd);
    return storage.readBaseline(route, 800, 'chromium');
  }

  async function manifestSha(route: string): Promise<string | undefined> {
    const storage = await compareStorage(repoDir);
    const manifest = await storage.readManifest();
    return manifest?.routes?.[route]?.snapshots?.['800/chromium']?.sha256;
  }

  async function storedScheme(route: string): Promise<string | undefined> {
    const storage = await compareStorage(repoDir);
    const manifest = await storage.readManifest();
    return manifest?.routes?.[route]?.snapshots?.['800/chromium']?.colorScheme;
  }

  beforeEach(() => {
    logs = [];
    vi.spyOn(console, 'log').mockImplementation((line?: unknown) => {
      logs.push(String(line));
    });
    repoDir = mkdtempSync(join(tmpdir(), 'fg-review-'));
    reportDir = join(repoDir, 'report');
    git('init', '--quiet');
    git('config', 'user.email', 'review@example.com');
    git('config', 'user.name', 'Reviewer');
    git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(repoDir, 'README.md'), '# fixture\n');
    git('add', '-A');
    git('commit', '--quiet', '-m', 'initial');
  });

  afterEach(() => {
    vi.mocked(console.log).mockRestore();
    rmSync(repoDir, { recursive: true, force: true });
  });

  it('writes one accepted shot and leaves the other two untouched', async () => {
    const first = pngBytes('png-a');
    const second = pngBytes('png-b');
    const third = pngBytes('png-c');
    writeManifest([
      shot('/a', place('a', first)),
      shot('/b', place('b', second)),
      shot('/c', place('c', third)),
    ]);
    const answers = ['accept', 'quit', 'accept'] as const;
    let asked = 0;

    const out = await runReview({
      cwd: repoDir,
      reportDir,
      confirmBaselines: true,
      config: baseConfig(reportDir),
      ask: async () => answers[asked++] ?? 'quit',
    });

    expect(out.exitCode).toBe(0);
    expect(out.written).toEqual(['/a']);
    expect(asked).toBe(2);
    expect(await stored('/a')).toEqual(first);
    expect(await stored('/b')).toBeNull();
    expect(await stored('/c')).toBeNull();
    expect(await manifestSha('/a')).toBe(sha256(first));
    expect(await manifestSha('/b')).toBeUndefined();
    expect(logs).toEqual([
      `audit route=/a viewport=800 browser=chromium old=absent new=${sha256(first)} user=Reviewer time=${out.audits[0]?.split(' time=')[1]}`,
    ]);
    expect(out.audits[0]).toMatch(/ time=\d{4}-\d{2}-\d{2}T/);
  });

  it('refuses bulk acceptance without a filter or --all', async () => {
    writeManifest([shot('/a', place('a', Buffer.from('png-a')))]);
    const out = await runReview({
      cwd: repoDir,
      reportDir,
      confirmBaselines: true,
      interactive: false,
      config: baseConfig(reportDir),
    });
    expect(out.exitCode).toBe(2);
    expect(out.message).toContain('Bulk acceptance needs a filter or --all');
    expect(out.written).toEqual([]);
    expect(await stored('/a')).toBeNull();
  });

  it('a filter writes only the named shot', async () => {
    const chosen = pngBytes('png-b');
    writeManifest([
      shot('/a', place('a', pngBytes('png-a'))),
      shot('/b', place('b', chosen)),
    ]);
    const out = await runReview({
      cwd: repoDir,
      reportDir,
      confirmBaselines: true,
      filter: '/b',
      config: baseConfig(reportDir),
    });
    expect(out.exitCode).toBe(0);
    expect(out.written).toEqual(['/b']);
    expect(await stored('/b')).toEqual(chosen);
    expect(await stored('/a')).toBeNull();
  });

  it('a filter knows a page by its path in the config, which can hold a token, too', async () => {
    writeManifest([shot('/b', place('b', pngBytes('png-b')))]);
    const out = await runReview({
      cwd: repoDir,
      reportDir,
      confirmBaselines: true,
      filter: '/b?token=abc',
      config: { ...baseConfig(reportDir), routes: ['/', '/b?token=abc'] },
    });
    expect(out.written).toEqual(['/b']);
  });

  it('copies a CI png byte for byte and refuses a fingerprint mismatch', async () => {
    const png = pngBytes('ci-png-bytes');
    await writeCiReport(reportDir, '/pricing', png);
    const copied = await runReview({
      cwd: repoDir,
      reportDir,
      from: true,
      all: true,
      confirmBaselines: true,
      config: baseConfig(reportDir),
    });
    expect(copied.exitCode).toBe(0);
    expect(await stored('/pricing')).toEqual(png);
    expect(await manifestSha('/pricing')).toBe(sha256(png));

    const otherRepo = mkdtempSync(join(tmpdir(), 'fg-review-mismatch-'));
    try {
      execFileSync('git', ['init', '--quiet'], { cwd: otherRepo, stdio: 'pipe' });
      execFileSync('git', ['config', 'user.email', 'review@example.com'], { cwd: otherRepo, stdio: 'pipe' });
      execFileSync('git', ['config', 'user.name', 'Reviewer'], { cwd: otherRepo, stdio: 'pipe' });
      execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: otherRepo, stdio: 'pipe' });
      writeFileSync(join(otherRepo, 'README.md'), '# fixture\n');
      execFileSync('git', ['add', '-A'], { cwd: otherRepo, stdio: 'pipe' });
      execFileSync('git', ['commit', '--quiet', '-m', 'initial'], { cwd: otherRepo, stdio: 'pipe' });
      const mismatched = join(otherRepo, 'report');
      await writeCiReport(mismatched, '/pricing', png);
      const sidecarPath = join(mismatched, 'review.json');
      const sidecar = JSON.parse(readFileSync(sidecarPath, 'utf8')) as {
        shots: Array<{ fingerprint: RendererFingerprint }>;
      };
      sidecar.shots[0]!.fingerprint.os = process.platform === 'linux' ? 'darwin' : 'linux';
      writeFileSync(sidecarPath, `${JSON.stringify(sidecar)}\n`);

      const refused = await runReview({
        cwd: otherRepo,
        reportDir: mismatched,
        from: true,
        all: true,
        confirmBaselines: true,
        config: baseConfig(mismatched),
      });
      expect(refused.exitCode).toBe(2);
      expect(refused.message).toContain('os');
      expect(refused.message).toContain('Nothing was written.');
      expect(await stored('/pricing', otherRepo)).toBeNull();
    } finally {
      rmSync(otherRepo, { recursive: true, force: true });
    }
  });

  it('records the previous manifest sha on a later acceptance', async () => {
    const previous = pngBytes('old-png');
    const next = pngBytes('new-png');
    const previousSha = sha256(previous);
    const storage = new GitOrphanStorage(repoDir, { mode: 'update', offline: true });
    await storage.init();
    const now = '2026-01-01T00:00:00.000Z';
    await storage.writeBaselines(
      [{ route: '/pricing', viewport: 800, browser: 'chromium', buffer: previous }],
      {
        schemaVersion: 2,
        createdBy: 'test',
        updatedAt: now,
        routes: {
          '/pricing': {
            viewports: [800],
            browsers: ['chromium'],
            lastUpdated: now,
            sha256: previousSha,
            snapshots: { '800/chromium': { sha256: previousSha, updatedAt: now } },
          },
        },
      },
    );
    writeManifest([{ ...shot('/pricing', place('pricing', next)), baseline: place('pricing_baseline', previous) }]);

    const out = await runReview({
      cwd: repoDir,
      reportDir,
      all: true,
      confirmBaselines: true,
      config: baseConfig(reportDir),
    });

    expect(out.exitCode).toBe(0);
    expect(out.audits[0]).toContain(`old=${previousSha}`);
    expect(out.audits[0]).toContain(`new=${sha256(next)}`);
    expect(out.audits[0]).toContain('user=Reviewer');
    expect(await stored('/pricing')).toEqual(next);
    expect(await manifestSha('/pricing')).toBe(sha256(next));
  });

  it('writes nothing when the accessibility plugin throws', async () => {
    const png = Buffer.from('axe-png');
    writeManifest([shot('/pricing', place('pricing', png))]);
    const out = await runReview({
      cwd: repoDir,
      reportDir,
      all: true,
      confirmBaselines: true,
      config: baseConfig(reportDir, [
        {
          name: 'accessibility',
          afterRender() {
            throw new Error(
              'Accessibility check failed: 1 violation(s) at or above the configured impact threshold.',
            );
          },
        },
      ]),
    });
    expect(out.exitCode).toBe(2);
    expect(out.message).toBe(
      'Accessibility check failed: 1 violation(s) at or above the configured impact threshold. Baselines were not written.',
    );
    expect(out.written).toEqual([]);
    expect(await stored('/pricing')).toBeNull();
    expect(await manifestSha('/pricing')).toBeUndefined();
  });

  it('writes with a bogus origin and does not fetch', async () => {
    git('remote', 'add', 'origin', join(repoDir, 'no-such-remote'));
    const png = pngBytes('offline-png');
    writeManifest([shot('/pricing', place('pricing', png))]);
    const out = await runReview({
      cwd: repoDir,
      reportDir,
      all: true,
      confirmBaselines: true,
      config: baseConfig(reportDir),
    });
    expect(out.exitCode).toBe(0);
    expect(await stored('/pricing')).toEqual(png);
  });

  it('saves on top of the shared baselines in a clone that has none of its own', async () => {
    const team = mkdtempSync(join(tmpdir(), 'fg-review-team-'));
    const inside = (cwd: string, ...args: string[]): string =>
      execFileSync('git', ['-c', 'user.name=Reviewer', '-c', 'user.email=review@example.com', ...args], { cwd, stdio: 'pipe', encoding: 'utf8' });
    const review = (cwd: string, ask?: Parameters<typeof runReview>[0]['ask']) =>
      runReview({ cwd, reportDir, all: !ask, confirmBaselines: true, config: baseConfig(reportDir), ask });
    vi.stubEnv('GIT_AUTHOR_NAME', 'Reviewer');
    vi.stubEnv('GIT_AUTHOR_EMAIL', 'review@example.com');
    vi.stubEnv('GIT_COMMITTER_NAME', 'Reviewer');
    vi.stubEnv('GIT_COMMITTER_EMAIL', 'review@example.com');
    try {
      const remote = join(team, 'origin.git');
      const colleague = join(team, 'colleague');
      inside(team, 'init', '--quiet', '--bare', remote);
      git('remote', 'add', 'origin', remote);
      writeManifest([shot('/a', place('a', pngBytes('a-1'))), shot('/b', place('b', pngBytes('b-1')))]);
      expect((await review(repoDir)).written).toEqual(['/a', '/b']);
      git('push', '--quiet', 'origin', 'HEAD', 'frontguard-baselines');
      inside(team, 'clone', '--quiet', remote, colleague);

      // A job that finds nothing to save still pushes afterwards, and that must not fail.
      writeManifest([]);
      expect((await review(colleague)).written).toEqual([]);
      inside(colleague, 'push', '--quiet', 'origin', 'frontguard-baselines');

      writeManifest([{ ...shot('/b', place('b', pngBytes('b-2'))), baseline: place('b-1', pngBytes('b-1')) }]);
      const out = await review(colleague);
      expect(out.audits[0]).toContain(`old=${sha256(pngBytes('b-1'))}`);
      inside(colleague, 'push', '--quiet', 'origin', 'frontguard-baselines');
      expect(await stored('/a', colleague)).toEqual(pngBytes('a-1'));
      expect(await stored('/b', colleague)).toEqual(pngBytes('b-2'));

      // Now both have saved something. The other one hears about it before any question.
      writeManifest([{ ...shot('/a', place('a', pngBytes('a-2'))), baseline: place('a-1', pngBytes('a-1')) }]);
      expect((await review(repoDir)).exitCode).toBe(0);
      git('fetch', '--quiet', 'origin');
      const ask = vi.fn();
      await expect(review(repoDir, ask)).rejects.toThrow(DivergedBaselinesError);
      expect(ask).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      rmSync(team, { recursive: true, force: true });
    }
  });

  it('saves a change within the limit on a monitored page only, where nothing else can', async () => {
    writeManifest([
      { ...shot('/checkout', place('run', pngBytes('run'))), status: 'changed', discoveredVia: 'config' },
      { ...shot('https://example.com/', place('live', pngBytes('live'))), status: 'changed', discoveredVia: 'monitor' },
    ]);
    const out = await runReview({ cwd: repoDir, reportDir, all: true, confirmBaselines: true, config: baseConfig(reportDir) });
    expect(out.written).toEqual(['https://example.com/']);
  });

  it('needs no config when there is a report, as after monitor', async () => {
    const previous = process.cwd();
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    process.chdir(repoDir);
    try {
      await expect(reviewCli({ all: true, confirmBaselines: true }, buildConfig)).rejects.toThrow('No Frontguard config found');

      const png = pngBytes('live');
      mkdirSync(join(repoDir, 'frontguard-report', 'images'), { recursive: true });
      writeFileSync(join(repoDir, 'frontguard-report', 'images', 'live.png'), png);
      writeFileSync(join(repoDir, 'frontguard-report', 'review.json'), JSON.stringify({ shots: [shot('/live', 'images/live.png')] }));
      expect(await reviewCli({ all: true, confirmBaselines: true }, buildConfig)).toBe(0);
      expect(await stored('/live')).toEqual(png);
      expect(stderr.mock.calls.flat().join('\n')).toContain('Accepted 1 shot. This repository has no remote yet, so first add one with the name origin.\n  Share it with CI:\n    git push origin frontguard-baselines');
    } finally {
      process.chdir(previous);
      stderr.mockRestore();
    }
  });

  it('has nothing to ask about pages that the run did not check', async () => {
    for (const route of ['/a', '/b']) {
      writeManifest([shot(route, place(route.slice(1), pngBytes(route)))]);
      await runReview({ cwd: repoDir, reportDir, all: true, confirmBaselines: true, config: baseConfig(reportDir) });
    }
    // `run --routes /a` after both were saved.
    writeManifest([{ ...shot('/a', 'images/a.png'), status: 'pass' }]);
    const ask = vi.fn();
    const out = await runReview({ cwd: repoDir, reportDir, confirmBaselines: true, config: baseConfig(reportDir), ask });
    expect(out).toMatchObject({ exitCode: 0, message: 'Nothing to review.' });
    expect(ask).not.toHaveBeenCalled();
  });

  it('does not let a shot without an image cancel an accepted one', async () => {
    const keep = pngBytes('keep-png');
    const gone = pngBytes('gone-png');
    const goneSha = sha256(gone);
    const writer = new GitOrphanStorage(repoDir, { mode: 'update', offline: true });
    await writer.init();
    const now = '2026-01-01T00:00:00.000Z';
    await writer.writeBaselines(
      [{ route: '/gone', viewport: 800, browser: 'chromium', buffer: gone }],
      {
        schemaVersion: 2,
        createdBy: 'test',
        updatedAt: now,
        routes: {
          '/gone': {
            viewports: [800],
            browsers: ['chromium'],
            lastUpdated: now,
            sha256: goneSha,
            snapshots: { '800/chromium': { sha256: goneSha, updatedAt: now } },
          },
        },
      },
    );
    writeManifest([shot('/keep', place('keep', keep)), failedShot('/gone')]);
    const asked: string[] = [];
    const out = await runReview({
      cwd: repoDir,
      reportDir,
      confirmBaselines: true,
      config: baseConfig(reportDir),
      ask: async (item) => {
        asked.push(`${item.route}:${item.status}`);
        return 'accept';
      },
    });
    expect(out.exitCode).toBe(0);
    expect(out.written).toEqual(['/keep']);
    // There is nothing to say yes to without a picture.
    expect(asked).toEqual(['/keep:regression']);
    expect(await stored('/keep')).toEqual(keep);
    expect(await stored('/gone')).toEqual(gone);
  });

  describe('with a report that is older than the baselines', () => {
    const [a, b, c] = ['a', 'b', 'c'].map(pngBytes) as [Buffer, Buffer, Buffer];
    const save = async (route: string, bytes: Buffer): Promise<void> => {
      writeManifest([{ ...shot(route, place('saved', bytes)), status: 'new' }]);
      const storage = await compareStorage(repoDir);
      const before = await storage.readBaseline(route, 800, 'chromium');
      if (before) writeManifest([{ ...shot(route, place('saved', bytes)), baseline: place('before', before) }]);
      expect((await runReview({ cwd: repoDir, reportDir, all: true, confirmBaselines: true, config: baseConfig(reportDir) })).written).toEqual([route]);
    };
    const row = (route: string, before?: Buffer): ReviewShot => ({
      ...shot(route, place(`${route.slice(1)}-b`, b)),
      ...(before ? { baseline: place(`${route.slice(1)}-a`, before) } : { status: 'new' as const }),
    });
    const review = (over: Partial<Parameters<typeof runReview>[0]> = {}) =>
      runReview({ cwd: repoDir, reportDir, all: true, confirmBaselines: true, config: baseConfig(reportDir), ...over });

    // R-919
    it('says when the pictures of the report are missing', async () => {
      const said = vi.spyOn(console, 'error').mockImplementation(() => {});
      await save('/moved', a);
      writeManifest([{ ...row('/moved', a), baseline: 'images/none.png' }]);
      const out = await review();
      const text = said.mock.calls.flat().join('\n');
      said.mockRestore();
      expect(out).toMatchObject({ exitCode: 2, written: [] });
      expect(await stored('/moved')).toEqual(a);
      expect(text).toMatch(/the pictures are missing from the report folder.*\n.*\/moved @ 800px/);
      expect(text).not.toContain('does not show the baselines');
    });

    it('keeps a newer baseline, names the shot, and saves the others', async () => {
      const said = vi.spyOn(console, 'error').mockImplementation(() => {});
      await save('/newer', c);
      await save('/first', c);
      await save('/same', a);
      await save('/done', b);
      writeManifest([row('/newer', a), row('/first'), row('/same', a), row('/done', a), row('/gone', a)]);
      const out = await review();
      const text = said.mock.calls.flat().join('\n');
      said.mockRestore();
      expect(out).toMatchObject({ exitCode: 0, written: ['/same', '/done', '/gone'] });
      expect(await stored('/newer')).toEqual(c);
      expect(await stored('/first')).toEqual(c);
      expect(await stored('/same')).toEqual(b);
      expect(text).toContain('/newer @ 800px [chromium]');
      expect(text).toContain('/first @ 800px [chromium]');
      expect(text).not.toContain('/same');
      expect(text).toMatch(/this report does not show the baselines that are saved now.*\n[^]*Run the check again/);
    });

    it.each([['--all', {}], ['--filter', { filter: '/newer' }], ['--from', { from: true }], ['questions', { all: false, ask: async () => 'accept' as const }]])(
      'writes nothing when no shot is left, with %s', async (_name, over) => {
        await save('/newer', c);
        await writeCiReport(join(repoDir, 'ci'), '/newer', b);
        const { fingerprint } = JSON.parse(readFileSync(join(repoDir, 'ci', 'review.json'), 'utf8')).shots[0];
        writeManifest([{ ...row('/newer', a), fingerprint }]);
        const out = await review(over);
        expect(out.exitCode).toBe(2);
        expect(out.message).toContain('Nothing was written');
        expect(await stored('/newer')).toEqual(c);
      });

    it('sees a baseline that is saved while a person answers', async () => {
      await save('/page', a);
      writeManifest([row('/page', a)]);
      const out = await review({
        all: false,
        ask: async () => {
          const mine = readFileSync(join(reportDir, 'review.json'));
          await save('/page', c);
          writeFileSync(join(reportDir, 'review.json'), mine);
          return 'accept';
        },
      });
      expect(out.exitCode).toBe(2);
      expect(await stored('/page')).toEqual(c);
    });
  });

  // R-879
  it('does not ask again about what an earlier review of the same report saved', async () => {
    const [keep, other] = ['keep', 'other'].map((name) => pngBytes(name));
    writeManifest([shot('/keep', place('keep', keep!)), shot('/other', place('other', other!))]);
    const review = async (...answers: Array<'accept' | 'skip'>) => {
      const asked: string[] = [];
      const out = await runReview({ cwd: repoDir, reportDir, confirmBaselines: true, config: baseConfig(reportDir), ask: async (item) => { asked.push(item.route); return answers.shift()!; } });
      return { asked, out };
    };
    expect((await review('accept', 'skip')).asked).toEqual(['/keep', '/other']);
    expect((await review('accept')).asked).toEqual(['/other']);
    const last = await review();
    expect(last.asked).toEqual([]);
    const done = { exitCode: 0, message: expect.stringMatching(/^Every shot of this report is saved already\. If CI does not have them yet, push them:\n +git push origin frontguard-baselines$/), written: [] };
    expect(last.out).toMatchObject(done);
    // R-889: the command itself passes no `ask`. It opens the terminal later.
    expect(await runReview({ cwd: repoDir, reportDir, confirmBaselines: true, config: baseConfig(reportDir), interactive: true })).toMatchObject(done);
  });

  it('saves nothing when a person stops', async () => {
    const keep = pngBytes('keep');
    writeManifest([shot('/keep', place('keep', keep)), shot('/other', place('other', keep))]);
    const answers = ['accept', 'stop'] as const;
    let asked = 0;
    const out = await runReview({ cwd: repoDir, reportDir, confirmBaselines: true, config: baseConfig(reportDir), ask: async () => answers[asked++]! });
    expect(out).toMatchObject({ exitCode: 130, message: 'Stopped. Nothing was saved.', written: [] });
    expect(await stored('/keep')).toBeNull();
  });

  it('writes down the commit of the report, and why a shot has no picture', async () => {
    writeManifest([{ ...failedShot('/gone'), error: 'The page answered HTTP 404.' }, shot('/keep', place('keep', pngBytes('keep')))]);
    const file = join(reportDir, 'review.json');
    const source = { commit: 'a'.repeat(40), branch: 'feat' };
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), source }));
    const warned: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line) => void warned.push(String(line)));
    const out = await runReview({ cwd: repoDir, reportDir, confirmBaselines: true, all: true, config: baseConfig(reportDir) });
    vi.mocked(console.error).mockRestore();
    expect(out.written).toEqual(['/keep']);
    expect(warned.join('\n') + logs.join('\n')).toContain('HTTP 404');
    const manifest = await (await compareStorage(repoDir)).readManifest();
    expect(manifest?.routes['/keep']?.snapshots?.['800/chromium']?.savedFrom).toEqual(source);
  });

  it('refuses a filter that only matches a shot with no current image', async () => {
    const gone = Buffer.from('gone-png');
    const goneSha = sha256(gone);
    const writer = new GitOrphanStorage(repoDir, { mode: 'update', offline: true });
    await writer.init();
    const now = '2026-01-01T00:00:00.000Z';
    await writer.writeBaselines(
      [{ route: '/gone', viewport: 800, browser: 'chromium', buffer: gone }],
      {
        schemaVersion: 2,
        createdBy: 'test',
        updatedAt: now,
        routes: {
          '/gone': {
            viewports: [800],
            browsers: ['chromium'],
            lastUpdated: now,
            sha256: goneSha,
            snapshots: { '800/chromium': { sha256: goneSha, updatedAt: now } },
          },
        },
      },
    );
    writeManifest([failedShot('/gone')]);
    const out = await runReview({
      cwd: repoDir,
      reportDir,
      confirmBaselines: true,
      filter: '/gone',
      config: baseConfig(reportDir),
    });
    expect(out.exitCode).toBe(2);
    expect(out.message).toContain('no shots with a current image');
    expect(await stored('/gone')).toEqual(gone);
  });

  it('stamps the captured color scheme instead of the global setting', async () => {
    const png = pngBytes('dark-png');
    const config = { ...baseConfig(reportDir), colorScheme: 'light' as const };
    mkdirSync(reportDir, { recursive: true });
    writeReviewManifest(
      {
        summary: { total: 1, passed: 0, regressions: 1, warnings: 0, newPages: 0, errors: 0 },
        diffs: [
          {
            route: { path: '/pricing', colorScheme: 'dark' },
            viewport: 800,
            browser: 'chromium',
            status: 'regression',
            diffPercentage: 4,
            currentImage: png,
          },
        ],
        timing: { discovery: 0, render: 0, compare: 0, ai: 0, total: 0 },
        config,
      },
      reportDir,
    );
    const sidecar = JSON.parse(readFileSync(join(reportDir, 'review.json'), 'utf8')) as {
      shots: Array<{ current?: string; colorScheme?: string }>;
    };
    expect(sidecar.shots[0]?.colorScheme).toBe('dark');
    mkdirSync(join(reportDir, 'images'), { recursive: true });
    writeFileSync(join(reportDir, sidecar.shots[0]?.current ?? ''), png);

    const out = await runReview({
      cwd: repoDir,
      reportDir,
      all: true,
      confirmBaselines: true,
      config,
    });
    expect(out.exitCode).toBe(0);
    expect(await stored('/pricing')).toEqual(png);
    expect(await storedScheme('/pricing')).toBe('dark');
  });

  describe('with text snapshots', () => {
    const reportOf = (status: 'regression' | 'pass'): RunResult => ({
      summary: { total: 1, passed: 0, regressions: 1, warnings: 0, newPages: 0, errors: 0 },
      diffs: [{ route: { path: '/pricing' }, viewport: 800, browser: 'chromium', status, diffPercentage: 4, currentImage: pngBytes('next') }],
      textSnapshots: [
        { route: '/pricing', viewport: 800, browser: 'chromium', kind: 'json', status: 'mismatch', body: '{"price":"51"}' },
        { route: '/pricing', viewport: 800, browser: 'chromium', kind: 'aria', status: 'match' },
        { route: '/other', viewport: 800, browser: 'chromium', kind: 'json', status: 'new', body: '{}' },
      ],
      timing: { discovery: 0, render: 0, compare: 0, ai: 0, total: 0 },
      config: baseConfig(reportDir),
    });
    const review = (): ReturnType<typeof runReview> => {
      place('0_pricing_800_chromium_0_current', pngBytes('next'));
      return runReview({ cwd: repoDir, reportDir, all: true, confirmBaselines: true, config: baseConfig(reportDir) });
    };

    it('saves the text of an accepted page too', async () => {
      mkdirSync(reportDir, { recursive: true });
      writeReviewManifest(reportOf('regression'), reportDir);
      const out = await review();
      expect(out).toMatchObject({ exitCode: 0, message: 'Accepted 1 shot with 1 text snapshot.' });
      const storage = await compareStorage(repoDir);
      expect(await storage.textFile('/pricing', 800, 'chromium', '.json')).toBe('{"price":"51"}');
      expect(await storage.textFile('/pricing', 800, 'chromium', '.aria.txt')).toBeNull();
      expect(await storage.textFile('/other', 800, 'chromium', '.json')).toBeNull();
    });

    it.each([
      ['the text of the report', '{"price":"49"}', 0],
      ['the new text', '{"price":"51"}', 0],
      ['a newer text', '{"price":"60"}', 2],
    ])('saves over %s with exit code %i', async (_name, saved, exitCode) => {
      const storage = new GitOrphanStorage(repoDir, { mode: 'update', offline: true });
      await storage.init();
      await storage.textFile('/pricing', 800, 'chromium', '.json', saved);
      mkdirSync(reportDir, { recursive: true });
      const report = reportOf('regression');
      report.textSnapshots![0]!.before = '{"price":"49"}';
      writeReviewManifest(report, reportDir);
      expect((await review()).exitCode).toBe(exitCode);
      expect(await (await compareStorage(repoDir)).textFile('/pricing', 800, 'chromium', '.json')).toBe(exitCode ? saved : '{"price":"51"}');
    });

    it('names the command for a page where only the text changed', async () => {
      mkdirSync(reportDir, { recursive: true });
      writeReviewManifest(reportOf('pass'), reportDir);
      const out = await review();
      expect(out.exitCode).toBe(0);
      expect(out.message).toContain('To save the texts, run `npx -p @frontguard/cli frontguard update-baselines --confirm-baselines`');
    });
  });

  it('refuses a current image whose real path leaves the report directory', async () => {
    const secret = Buffer.from('secret-bytes');
    writeFileSync(join(repoDir, 'secret.png'), secret);
    mkdirSync(join(reportDir, 'images'), { recursive: true });
    symlinkSync(join(repoDir, 'secret.png'), join(reportDir, 'images', 'link.png'));
    writeManifest([shot('/pricing', 'images/link.png')]);
    const out = await runReview({
      cwd: repoDir,
      reportDir,
      all: true,
      confirmBaselines: true,
      config: baseConfig(reportDir),
    });
    expect(out.exitCode).toBe(2);
    expect(out.message).toContain('Nothing was written.');
    expect(await stored('/pricing')).toBeNull();
  });

  it('accepts a symlink that stays inside the report directory', async () => {
    const png = pngBytes('inside-png');
    const rel = place('real', png);
    symlinkSync(join(reportDir, rel), join(reportDir, 'images', 'link.png'));
    writeManifest([shot('/pricing', 'images/link.png')]);
    const out = await runReview({
      cwd: repoDir,
      reportDir,
      all: true,
      confirmBaselines: true,
      config: baseConfig(reportDir),
    });
    expect(out.exitCode).toBe(0);
    expect(await stored('/pricing')).toEqual(png);
  });

  it('refuses a current path that escapes the report directory', async () => {
    writeFileSync(join(repoDir, 'secret.png'), Buffer.from('secret'));
    writeManifest([shot('/pricing', '../secret.png')]);
    const out = await runReview({
      cwd: repoDir,
      reportDir,
      all: true,
      confirmBaselines: true,
      config: baseConfig(reportDir),
    });
    expect(out.exitCode).toBe(2);
    expect(out.message).toContain('Nothing was written.');
    expect(await stored('/pricing')).toBeNull();
  });

  it('exposes review on the CLI', () => {
    writeFileSync(
      join(repoDir, 'frontguard.config.json'),
      `${JSON.stringify({ version: 1, baseUrl: 'http://127.0.0.1:9', outputDir: './report' })}\n`,
    );
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(join(reportDir, 'review.json'), '{"shots":[]}\n');

    const help = runCli(['review', '--help'], repoDir);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain('--from');
    expect(help.stdout).toContain('--all');
    expect(help.stdout).toContain('--filter');
    expect(help.stdout).toContain('--confirm-baselines');

    const blocked = runCli(['review', '--all'], repoDir);
    expect(blocked.exitCode).toBe(2);
    expect(blocked.stderr).toContain('--confirm-baselines');

    const judge = runCli(['review', '--confirm-baselines', '--mode', 'judge'], repoDir);
    expect(judge.exitCode).toBe(2);
    expect(judge.stderr).toContain('judge');

    const empty = runCli(
      ['review', '--confirm-baselines', '--all', '--from', 'report', '-c', 'frontguard.config.json'],
      repoDir,
    );
    expect(empty.exitCode).toBe(0);
    expect(empty.stderr).toContain('Nothing to review.');
  }, 45_000);
});

async function writeCiReport(dir: string, route: string, png: Buffer): Promise<void> {
  const config: FrontguardConfig = {
    version: 1,
    baseUrl: 'http://127.0.0.1:9',
    viewports: [800],
    browsers: ['chromium'],
    threshold: 0.1,
    ignore: [],
    smartRender: true,
    workers: 1,
    pageTimeout: 30_000,
    maxHeight: 5_000,
    outputDir: dir,
  };
  const result: RunResult = {
    summary: { total: 1, passed: 0, regressions: 1, warnings: 0, newPages: 0, errors: 0 },
    diffs: [
      {
        route: { path: route },
        viewport: 800,
        browser: 'chromium',
        status: 'regression',
        diffPercentage: 4,
        currentImage: png,
      },
    ],
    timing: { discovery: 0, render: 0, compare: 0, ai: 0, total: 0 },
    config,
  };
  await new HTMLReporter().writeReport(result, dir);
}

function runCli(args: string[], cwd?: string): { stdout: string; stderr: string; exitCode: number } {
  const result = spawnSync(process.execPath, [TSX_PATH, CLI_PATH, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 20_000,
    env: { ...process.env, CI: 'false', NODE_ENV: 'test' },
  });
  return {
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    exitCode: result.status ?? 1,
  };
}

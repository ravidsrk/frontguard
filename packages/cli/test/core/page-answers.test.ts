/**
 * What a page that breaks does to a run, for every way in which its page can be found.
 * The rule: a page with a baseline is checked until somebody prunes it, and no answer drops it quietly.
 */
import { expect, it } from 'vitest';
import { buildConfig } from '../../src/cli/index.js';
import { updateBaselines } from '../../src/core/pipeline.js';
import { verdict } from '../../src/report/verdict.js';
import { app, git, quiet, run, save, setUp, SOURCES, start, statusOf, type Answer, type Source } from '../fixtures/page-app.js';

const REASONS: Record<Exclude<Answer, 200>, RegExp> = {
  404: /HTTP 404/,
  500: /HTTP 500/,
  timeout: /Timeout/,
  crash: /ERR_EMPTY_RESPONSE|ERR_CONNECTION_RESET|ERR_SOCKET/,
};
const ANSWERS: Answer[] = [200, 404, 500, 'timeout', 'crash'];
/** `/404-old` answers 404 and has a baseline. `/404-new` has none. */
const TABLE = ANSWERS.flatMap((given) => [true, false].map((baseline) => ({ given, baseline, path: `/${given}-${baseline ? 'old' : 'new'}` })));

/** Links and files are only hints. Someone who lists a page says that it is there. */
const isHint = (source: Source): boolean => source === 'files' || source === 'crawl';

it.each(SOURCES)('no answer drops a page from %s quietly', async (source) => {
  const paths = ['/', ...TABLE.map(({ path }) => path)];
  const all = paths.join(',');
  start();
  app.links = paths;
  setUp(source, source === 'routes' ? { routes: paths } : {}, paths);
  await updateBaselines(await buildConfig({ routes: ['/', ...TABLE.filter(({ baseline }) => baseline).map(({ path }) => path)].join(',') }), quiet);

  // Everything breaks.
  app.broken = ['404', '500', 'timeout', 'crash'];
  {
    const result = await run(source, all);
    expect(result.exit).toBe(2);
    const seen = TABLE.map(({ path }) => [path, statusOf(result, path) ?? result.notCheckedReasons?.[path]]);
    expect(Object.fromEntries(seen)).toEqual({
      '/200-old': 'pass',
      '/200-new': 'new',
      '/404-old': 'error',
      '/404-new': isHint(source) ? 'the app answered HTTP 404' : 'error',
      '/500-old': 'error',
      '/500-new': 'error',
      '/timeout-old': 'error',
      '/timeout-new': 'error',
      '/crash-old': 'error',
      '/crash-new': 'error',
    });
    for (const { route, status, error, currentImage } of result.diffs) {
      if (status !== 'error') continue;
      expect(error).toMatch(REASONS[route.path.slice(1, -4) as '404']);
      expect(error!.includes('prune-baselines --apply')).toBe(route.path.startsWith('/404'));
      // `review` saves whatever has a picture.
      expect(currentImage).toBeUndefined();
    }
  }

  // Some pages are only gone.
  app.broken = ['404'];
  {
    const result = await run(source, isHint(source) ? '' : '/,/200-old,/404-old');
    expect([statusOf(result, '/404-old'), result.exit]).toEqual(['error', 2]);
    expect(verdict(result)).toMatch(/could not be compared/);
  }

  // A save.
  {
    const before = git('rev-parse', 'frontguard-baselines');
    app.broken = ['404', '500'];
    const failure = await save(source, all).then(() => '', (err: Error) => err.message);
    expect(failure).toContain('/500-old: The page answered HTTP 500');
    expect(failure).toContain('/500-new: The page answered HTTP 500');
    expect(failure.includes('/404-')).toBe(!isHint(source));
    expect(git('rev-parse', 'frontguard-baselines')).toBe(before);

    app.broken = ['crash'];
    await expect(save(source, all)).rejects.toThrow('2 captures failed');
    expect(git('rev-parse', 'frontguard-baselines')).toBe(before);

    if (!isHint(source)) return;
    app.broken = ['404'];
    app.printed = [];
    const result = await save(source, all);
    expect(result.savedBaselines).toEqual({ saved: 4, replaced: 0, unchanged: 5 });
    expect(result.notCheckedReasons).toEqual({ '/404-old': 'the app answered HTTP 404', '/404-new': 'the app answered HTTP 404' });
    expect(app.printed.join('\n')).toMatch(/Kept the old baseline of \/404-old\..*HTTP 404.*prune-baselines/);
    const files = git('ls-tree', '-r', '--name-only', 'frontguard-baselines');
    expect([files.includes('404-old'), files.includes('404-new')]).toEqual([true, false]);
  }
}, 120_000);

/** Pages that only answer with a slash at the end: found, saved, compared and pruned under one name. */
import { expect, it } from 'vitest';
import { app, errorOf, git, run, save, setUp, start, statusOf } from '../fixtures/page-app.js';

it('saves and compares pages that only answer with a slash at the end', async () => {
  start();
  app.site = { '/': { links: ['/docs/', '/other/'] }, '/docs/': { links: ['deep/'] }, '/docs/deep/': {}, '/other/': {} };
  setUp('crawl');
  expect((await save('crawl')).baselineRefusal).toBeUndefined();
  expect(Object.keys(JSON.parse(git('show', 'frontguard-baselines:manifest.json')).routes).sort()).toEqual(['/', '/docs/', '/docs/deep/', '/other/']);
  expect(await run('crawl')).toMatchObject({ exit: 0, summary: { total: 4, passed: 4 } });
  // It is gone: one error, and no second row under another name.
  delete app.site['/other/'];
  const broken = await run('crawl');
  expect(broken.exit).toBe(2);
  expect(statusOf(broken, '/other/')).toBe('error');
  expect(errorOf(broken, '/other/')).toContain('404');
  expect(broken.notChecked ?? []).toEqual([]);
});

it('goes on with a baseline that was saved without the slash', async () => {
  start();
  app.site = { '/': { links: ['/docs'] }, '/docs': {}, '/docs/': { text: '/docs' } };
  setUp('crawl');
  await save('crawl');
  app.site['/'] = { links: ['/docs/'] };
  const result = await run('crawl');
  expect(result).toMatchObject({ exit: 0, summary: { total: 2, passed: 2 } });
  app.site = { '/': { links: ['/docs/'] } };
  const gone = await run('crawl');
  expect(statusOf(gone, '/docs')).toBe('error');
  expect(gone.notChecked ?? []).toEqual([]);
});

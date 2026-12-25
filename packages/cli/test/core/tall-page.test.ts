/** A page that is too tall for one picture. Only its first `maxHeight` px count, as for any other page. */
import { expect, it } from 'vitest';
import { app, run, save, setUp, start, statusOf } from '../fixtures/page-app.js';

const tall = (top: string, bottom: string): object => ({ text: `${top}<div style="height:60000px"></div>${bottom}` });

it('compares the first part of a page of more than 50,000 px', async () => {
  start();
  setUp('files', { routes: ['/'], maxHeight: 1000 });
  app.site = { '/': tall('Top', 'Bottom') };
  await save('files');
  app.site = { '/': tall('Top', 'Another end') };
  const same = await run('files');
  expect(same).toMatchObject({ exit: 0, summary: { total: 1, passed: 1 } });
  expect(same.diffs[0]!.truncatedHeight).toBeGreaterThan(60_000);
  app.site = { '/': tall('Another start', 'Bottom') };
  expect(statusOf(await run('files'), '/')).toBe('regression');
}, 60_000);

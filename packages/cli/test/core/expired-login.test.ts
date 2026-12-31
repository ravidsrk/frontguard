/** An app that shows its login page in place of the pages: the picture is of another page, and a person has to hear about it. */
import { beforeEach, expect, it } from 'vitest';
import { runReview } from '../../src/cli/review-command.js';
import { isElsewhere } from '../../src/core/pipeline-pages.js';
import { runPipeline } from '../../src/core/pipeline.js';
import { HTMLReporter } from '../../src/report/html.js';
import { JSONReporter } from '../../src/report/json.js';
import { renderComment } from '../../src/report/pr-comment.js';
import { app, load, quiet, run, save, setUp, start } from '../fixtures/page-app.js';
import { writeFiles } from '../fixtures/helpers.js';

const auth = { auth: { storageState: 'state.json' } };
const pages = ['/', '/a1', '/a2', '/a3'];
/** Sends these pages to one address. */
const send = (to: string, from: string[]): void => void (app.site = { ...Object.fromEntries(pages.map((page) => [page, from.includes(page) ? { to } : { links: page === '/' ? pages : [] }])), [to.split('?')[0]!]: { text: 'Other page' } });
const told = (): string[] => app.printed.filter((line) => line.includes('the app showed'));

beforeEach(() => {
  start();
  writeFiles(app.dir, { 'state.json': '{"cookies":[],"origins":[]}' });
});

it('says so when a login has expired, before and after the first save', async () => {
  send('/login?next=x', ['/a1', '/a2', '/a3']);
  setUp('files', { ...auth, routes: pages });
  await run('files');
  expect(told()).toEqual([expect.stringContaining('Instead of /a1, /a2, /a3 the app showed /login. If the login has expired, save a new one to state.json and run this again.')]);
  app.printed = [];
  expect((await save('files')).baselineRefusal).toBeUndefined();
  expect(told()).toHaveLength(1);
  // The pages have these baselines now, so there is nothing new to say.
  app.printed = [];
  expect((await run('files')).exit).toBe(0);
  expect(told()).toEqual([]);
});

it('names an expired login as the cause of regressions, also in the report and the comment', async () => {
  send('/login', []);
  setUp('files', { ...auth, routes: pages });
  await save('files');
  send('/login', ['/a1', '/a2']);
  const result = await run('files');
  const line = 'Instead of /a1, /a2 the app showed /login. If the login has expired, save a new one to state.json and run this again.';
  expect(told()).toEqual([expect.stringContaining(line)]);
  expect(result.otherPages).toEqual([line]);
  expect(renderComment(result)).toContain('the app showed /login');
  expect(new HTMLReporter().generateReport(result)).toContain(line);

  // `review` says it before it asks.
  await runPipeline(await load('files'), new HTMLReporter(quiet));
  app.printed = [];
  const toldFirst: number[] = [];
  const ask = async () => (toldFirst.push(told().length), 'skip' as const);
  await runReview({ cwd: app.dir, reportDir: result.config.outputDir, confirmBaselines: true, config: result.config, ask });
  expect(toldFirst[0]).toBe(1);
});

it.each([
  ['one page that leads to a login, with auth', '/login', ['/a1'], auth, 1],
  ['one page that leads to a login, without auth', '/login', ['/a1'], {}, 0],
  ['several pages that lead to one other page', '/welcome', ['/a1', '/a2'], {}, 1],
  ['several pages that lead to a login that is checked', '/sign-in', ['/a1', '/a2'], { ...auth, routes: [...pages, '/sign-in'] }, 1],
  ['several pages that lead to a checked page', '/a3', ['/a1', '/a2'], auth, 0],
  ['a start page in a language', '/en', ['/'], auth, 0],
  ['a page about logins', '/docs/login-guide', ['/a1'], auth, 0],
  ['a slash at the end', '/a1/', ['/a1'], auth, 0],
])('knows %s', async (_name, to, from, extra, count) => {
  send(to, from);
  setUp('files', { routes: pages, ...extra });
  await save('files');
  expect(told()).toHaveLength(count);
});

it('hears of it from the crawl, which gives such a page the name of the login', async () => {
  send('/login', ['/a1', '/a2']);
  setUp('crawl', auth);
  await save('crawl');
  expect(told()).toEqual([expect.stringContaining('Instead of /a1, /a2 the app showed /login.')]);
  app.site!['/'] = { links: ['/a1/', '/a2/'] };
  app.site!['/a1/'] = app.site!['/a2/'] = { to: '/login' };
  app.printed = [];
  await save('crawl');
  expect(told()).toEqual([expect.stringContaining('Instead of /a1, /a2 the app showed /login.')]);
  app.site!['/'] = { links: ['/logout', '/a3'] };
  app.site!['/logout'] = { to: '/login' };
  app.printed = [];
  await save('crawl');
  expect(told()).toEqual([]);
});

// R-1197: one page that led to the login of another host was a new page like any other.
it('names another site that a page without a baseline led to, also in the JSON', async () => {
  const other = app.baseUrl.replace('127.0.0.1', 'localhost');
  send('/login', []);
  app.site!['/a1'] = { to: `${other}/login?token=abc` };
  setUp('files', { routes: ['/', '/a1'] });
  const result = await run('files');
  expect(told()).toEqual([expect.stringContaining(`Instead of /a1 the app showed ${other}/login`)]);
  let printed = '';
  await new JSONReporter((text) => void (printed += text)).onComplete(result);
  const { diffs } = JSON.parse(printed) as { diffs: Array<{ route: string; landed?: string }> };
  expect(diffs.map(({ route, landed }) => [route, landed])).toEqual([['/', undefined], ['/a1', `${other}/login`]]);
});

it('knows another site from a new address of the same one', () => {
  const from = 'https://example.com/pricing';
  expect(['https://www.example.com/pricing', 'http://example.com/pricing/', 'https://example.com/login', 'https://example.org/pricing', 'https://www.example.com/en/pricing', 'https://vercel.com/sso-api', 'https://login.example.com/pricing'].map((to) => isElsewhere(from, to))).toEqual([false, false, false, false, false, true, true]);
});

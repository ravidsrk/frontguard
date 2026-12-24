/** The verdict of a run: the same words for the API, GitHub, Slack and Netlify (R-314, R-326). */
import { beforeEach, expect, it } from 'vitest';
import { allocateDemoUserId } from '../src/auth/demo-user.js';
import { getMemoryStore, resetMemoryStore } from '../src/db/factory.js';
import { app } from '../src/index.js';
import { NO_COMPARISON_ERROR, runVerdict } from '../src/outcome.js';
import type { Run } from '../src/types.js';
import { makeRun, result } from './helpers/d1-app.js';

beforeEach(() => resetMemoryStore());

const refused = { ...result('/pricing', 'error'), error: 'page.goto: net::ERR_CONNECTION_REFUSED\nCall log' };
const wholeFailure = {
  firstRun: false,
  title: 'Nothing was compared, because the run failed',
  summary:
    'Nothing was compared, because the run failed: The sandbox stopped.\n\n' +
    'So this result says nothing about how the pages look. The problem is with the Frontguard service, or with the site that it opens. Start the run again. If it fails again, check that the site opens in a browser.',
};
const nothing = { status: 'failed', error: NO_COMPARISON_ERROR } as const;

it.each<[string, Partial<Run>, object]>([
  ['two regressions', { status: 'completed', results: [result('/', 'regression'), result('/a', 'regression'), result('/b', 'pass')] },
    { conclusion: 'failure', title: '2 visual regressions', summary: 'Frontguard found 2 visual regressions in 3 screenshots.' }],
  ['one page that did not load beside a new one', { ...nothing, results: [refused, result('/', 'new')] },
    { conclusion: 'failure', firstRun: false, title: '1 screenshot could not be compared', errors: 1, total: 2,
      summary: '1 of 2 screenshots could not be compared.\n\n- `/pricing` at 1440px: `page.goto: net::ERR_CONNECTION_REFUSED`\n\nThe other screenshots are new. Open the run to save them as baselines.' }],
  ['both', { status: 'completed', results: [refused, result('/', 'regression')] },
    { conclusion: 'failure', title: '1 visual regression, 1 screenshot not compared' }],
  ['a first run', { ...nothing, results: [result('/', 'new')] },
    { conclusion: 'neutral', firstRun: true, title: 'First run, nothing to compare with yet' }],
  ['a run that failed as a whole, before there are baselines', { status: 'failed', error: 'The sandbox stopped.' }, { conclusion: 'neutral', ...wholeFailure }],
  ['a run that failed as a whole, with baselines to compare with', { status: 'failed', error: 'The sandbox stopped.', hasBaseline: true }, { conclusion: 'failure', ...wholeFailure }],
  ['a small change', { status: 'completed', results: [result('/', 'changed')] },
    { conclusion: 'success', title: '1 small visual change, no regressions' }],
  ['no change', { status: 'completed', results: [result('/', 'pass')] },
    { conclusion: 'success', title: 'No visual regressions', summary: 'Frontguard found no visual regressions in 1 screenshot.' }],
])('says what %s means', async (_what, over, verdict) => {
  const run = makeRun('r', over);
  expect(runVerdict(run)).toMatchObject(verdict);

  const store = getMemoryStore();
  await store.createRun(run, await allocateDemoUserId(store, 'k'));
  const res = await app.request('/v1/runs/r', { headers: { Authorization: 'Bearer k' } });
  expect(((await res.json()) as { outcome: object }).outcome).toEqual(runVerdict(run));
});

it('gives no verdict on a run that is still going on', async () => {
  const store = getMemoryStore();
  await store.createRun(makeRun('r', { status: 'running' }), await allocateDemoUserId(store, 'k'));
  const res = await app.request('/v1/runs/r', { headers: { Authorization: 'Bearer k' } });
  expect(await res.json()).not.toHaveProperty('outcome');
});

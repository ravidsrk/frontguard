/** What Frontguard writes into a project by itself is no uncommitted work. The files are real ones. */
import { expect, it } from 'vitest';
import { createMonitorPlugin } from '../../src/plugins/monitor.js';
import { createPerfBudgetPlugin } from '../../src/plugins/perf-budgets.js';
import { createThirdPartyScriptPlugin } from '../../src/plugins/third-party-scripts.js';
import { runPipeline, updateBaselines } from '../../src/core/pipeline.js';
import { HTMLReporter } from '../../src/report/html.js';
import { currentSource } from '../../src/storage/saved-from.js';
import { app, git, load, quiet, run, save, setUp, start, statusOf } from '../fixtures/page-app.js';
import { writeFiles } from '../fixtures/helpers.js';

it('a page saved on a branch keeps its commit, with reports and histories that git does not ignore', async () => {
  start();
  setUp('routes', { outputDir: './shots-report' });
  const plugins = [
    createMonitorPlugin({ urls: [app.baseUrl], historyDir: './state/monitor' }),
    createPerfBudgetPlugin({ budgets: {}, trackRegressions: true, historyDir: './state/perf' }),
    createThirdPartyScriptPlugin({ historyDir: './state/scripts' }),
  ];
  for (let time = 0; time < 2; time++) {
    await updateBaselines({ ...(await load('routes')), plugins }, new HTMLReporter(quiet));
    await runPipeline({ ...(await load('routes')), plugins }, new HTMLReporter(quiet));
  }
  const files = git('ls-files', '--others').split('\n');
  expect(files.some((file) => /^state\/monitor\/.+\/\d{13}\.json$/.test(file)), files.join(' ')).toBe(true);
  for (const name of ['shots-report/report.html', 'shots-report/review.json', 'state/monitor/last-run.json', 'state/perf/metrics.json']) expect(files).toContain(name);
  expect(currentSource()).not.toHaveProperty('uncommitted');
  expect(git('show', 'frontguard-baselines:manifest.json')).not.toContain('uncommitted');
  writeFiles(app.dir, { 'shots-report/page.tsx': '' });
  expect(currentSource()).toHaveProperty('uncommitted', true);
});

// R-1270: a stricter setting on Windows.
it('saves baselines where git refuses to change line ends', async () => {
  start();
  git('config', 'core.autocrlf', 'true');
  git('config', 'core.safecrlf', 'true');
  setUp('crlf', { baseUrl: app.baseUrl, routes: ['/'] });
  await save('crlf');
  expect(statusOf(await run('crlf'), '/')).toBe('pass');
});

/** `run --url` works without a config, so the prune that it advises has to work too. */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, it } from 'vitest';
import { buildConfig } from '../../src/cli/index.js';
import { runPruneBaselines } from '../../src/cli/prune-baselines.js';
import { runPipeline, updateBaselines } from '../../src/core/pipeline.js';
import { redact } from '../../src/utils/redact.js';
import { app, errorOf, git, quiet, start } from '../fixtures/page-app.js';
import { writeFiles } from '../fixtures/helpers.js';

beforeEach(() => {
  start();
  writeFiles(app.dir, { 'README.md': '' });
  git('add', '-A');
  git('commit', '-qm', 'app');
});
async function prune(options: object): Promise<string> {
  const text: string[] = [];
  await runPruneBaselines({ cwd: app.dir, apply: true, stdout: (line) => text.push(line), ...options });
  return text.join('\n');
}

it.each([['', ''], ['me:pa55word@', '?token=abc123']])('prunes without a config, as the run says: %s', { timeout: 60_000 }, async (login, token) => {
  app.site = { '/': { links: ['/a', '/b', '/c'] }, '/a': {}, '/b': {}, '/c': {} };
  const url = `${app.baseUrl.replace('//', `//${login}`)}/${token}`;
  await updateBaselines(await buildConfig({ url }), quiet);
  app.site = { '/': { links: ['/a', '/b'] }, '/a': {}, '/b': {} };
  const error = redact(errorOf(await runPipeline(await buildConfig({ url }), quiet), '/c'));
  expect(error).toContain(`prune-baselines --apply --url ${app.baseUrl}/\``);
  expect(error).not.toMatch(/pa55word|abc123|REDACTED/);
  expect(error.includes('put the secret back into the address')).toBe(login !== '');
  expect(await prune({ url })).toMatch(/Stale shots removed from the tip:\n {2}\/c 375/);
  await expect(prune({})).rejects.toThrow('No Frontguard config found');
});

it('a broken config is not taken for a missing one', async () => {
  writeFiles(app.dir, { 'frontguard.config.json': '{"baseUrl": 3}' });
  await expect(prune({ url: app.baseUrl })).rejects.toThrow('Invalid Frontguard config');
  rmSync(join(app.dir, 'frontguard.config.json'));
});

it('says what to do in a project without a commit', { timeout: 60_000 }, async () => {
  app.site = { '/': {} };
  await updateBaselines(await buildConfig({ url: app.baseUrl }), quiet);
  git('checkout', '-q', '--orphan', 'fresh');
  await expect(prune({ url: app.baseUrl })).rejects.toThrow('Commit your project once, then run this again.');
});

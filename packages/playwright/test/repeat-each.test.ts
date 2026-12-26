import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';

const cli = path.join(path.dirname(createRequire(import.meta.url).resolve('@playwright/test')), 'cli.js');
const dir = path.resolve(import.meta.dirname, '.repeat-each');

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Playwright itself gives the ids, because they are what must not decide the name of a baseline. */
describe('visualTest with --repeat-each', () => {
  it('compares every run of a test with the same baseline', () => {
    fs.mkdirSync(path.join(dir, 'shop'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'shop', 'cart.spec.ts'),
      `import { test } from '@playwright/test';
       import { PNG } from 'pngjs';
       import { visualTest } from '../../../src/visual-test.js';
       const png = PNG.sync.write(new PNG({ width: 8, height: 8 }));
       const page = {
         viewportSize: () => ({ width: 8, height: 8 }),
         context: () => ({ browser: () => null }),
         screenshot: async () => png,
         evaluate: async () => undefined,
       };
       test.describe('cart', () => {
         test('empty', async () => {
           const { baselinePath } = await visualTest(page as never, 'cart', { baselineDir: process.env.BASELINES });
           console.log('BASELINE ' + baselinePath);
         });
         test('full', async () => {
           const { baselinePath } = await visualTest(page as never, 'cart', { baselineDir: process.env.BASELINES });
           console.log('BASELINE ' + baselinePath);
         });
       });`,
    );
    fs.writeFileSync(
      path.join(dir, 'playwright.config.ts'),
      `export default { testDir: '.', outputDir: './results', reporter: 'line', workers: 2, fullyParallel: true, projects: [{ name: 'desktop' }, { name: 'phone' }] };`,
    );
    const baselines = path.join(dir, 'baselines');
    const run = (...args: string[]): string[] => {
      const env: NodeJS.ProcessEnv = { ...process.env, BASELINES: baselines, CI: '' };
      // Vitest sets it, and Playwright then thinks that it runs inside of another runner.
      delete env.NODE_OPTIONS;
      const output = execFileSync(process.execPath, [cli, 'test', ...args], { cwd: dir, env, encoding: 'utf8' });
      return [...new Set([...output.matchAll(/BASELINE (.*\.png)/g)].map((match) => match[1]!))].sort();
    };

    const once = run();
    expect(once).toHaveLength(4);
    expect(run('--repeat-each', '3')).toEqual(once);
    expect(fs.readdirSync(baselines).filter((name) => /^[^.]+\.png$/.test(name))).toHaveLength(4);
    expect(fs.readdirSync(baselines).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  }, 60_000);

  // R-988
  // R-1016: a name is also that of a file, which has a limit.
  it.each(['home', 'é'.repeat(130)])('gives the three pictures of a change to the report of Playwright: %s', (name) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'page.spec.ts'),
      `import { test } from '@playwright/test';
       import { PNG } from 'pngjs';
       import { expectVisual } from '../../src/visual-test.js';
       const png = new PNG({ width: 40, height: 40 });
       png.data.fill(process.env.COLOR === 'white' ? 255 : 0);
       for (let i = 3; i < png.data.length; i += 4) png.data[i] = 255;
       const page = { viewportSize: () => ({ width: 40, height: 40 }), context: () => ({ browser: () => null }), screenshot: async () => PNG.sync.write(png), evaluate: async () => undefined };
       test('home', async () => { await expectVisual(page as never, '${name}', { baselineDir: process.env.BASELINES }); });`,
    );
    fs.writeFileSync(path.join(dir, 'playwright.config.ts'), `export default { testDir: '.', outputDir: './results', reporter: 'json' };`);
    const run = (color: string): { name: string; path: string }[] => {
      const env: NodeJS.ProcessEnv = { ...process.env, BASELINES: path.join(dir, 'baselines'), COLOR: color, CI: '' };
      delete env.NODE_OPTIONS;
      const { stdout } = spawnSync(process.execPath, [cli, 'test'], { cwd: dir, env, encoding: 'utf8' });
      return JSON.parse(stdout).suites[0].specs[0].tests[0].results[0].attachments.filter((one: { contentType: string }) => one.contentType === 'image/png');
    };
    expect(run('white')).toEqual([]);
    const pictures = run('black');
    const shown = name === 'home' ? name : expect.stringMatching(/^é+-[0-9a-f]{8}$/);
    expect(pictures.map((one) => one.name.replace(/-(expected|actual|diff)\.png$/, ''))).toEqual([shown, shown, shown]);
    expect(new Set(pictures.map((one) => one.name.replace(/^.*-/, '')))).toEqual(new Set(['expected.png', 'actual.png', 'diff.png']));
    expect(pictures.every((one) => fs.statSync(one.path).size > 0)).toBe(true);
  }, 60_000);
});

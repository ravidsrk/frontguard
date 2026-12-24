import { execFileSync } from 'node:child_process';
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
});

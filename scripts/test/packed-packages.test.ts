import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '../..');
const TSC = join(ROOT, 'node_modules/typescript/bin/tsc');

const LIBRARIES = [
  { directory: 'packages/cli', name: '@frontguard/cli' },
  { directory: 'packages/playwright', name: '@frontguard/playwright' },
];

const IMPORTS = `import { defineConfig, type FrontguardPlugin } from '@frontguard/cli';
import { createAccessibilityPlugin } from '@frontguard/cli/plugins';
import { expectVisual, visualTest, type VisualTestOptions } from '@frontguard/playwright';

const plugin: FrontguardPlugin = createAccessibilityPlugin();
const options: VisualTestOptions = { threshold: 0.01 };
// @ts-expect-error A threshold is a number. If the types were missing, this would pass.
const wrong: VisualTestOptions = { threshold: 'low' };
export default defineConfig({ version: 1, baseUrl: 'http://localhost:3000', plugins: [plugin] });
export { expectVisual, options, visualTest, wrong };
`;

/** The folder of a package that `from` can use. Works for packages that do not export their package.json. */
function packageFolder(name: string, from: string): string {
  const folders = createRequire(join(from, 'package.json')).resolve.paths(name) ?? [];
  const found = folders.map((folder) => join(folder, name)).find((folder) => existsSync(folder));
  if (!found) throw new Error(`${name} is not installed for ${from}`);
  return found;
}

/** What people get from npm, in a project of each kind. `npm init -y` makes the CommonJS one. */
describe('packages installed from npm', () => {
  let work: string;
  const project = (kind: string) => join(work, kind);

  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), 'fg-packed-'));
    const modules = join(work, 'node_modules');
    const link = (name: string, from: string) => {
      const path = join(modules, name);
      if (existsSync(path)) return;
      mkdirSync(dirname(path), { recursive: true });
      symlinkSync(packageFolder(name, from), path, 'junction');
    };

    for (const { directory, name } of LIBRARIES) {
      const source = join(ROOT, directory);
      const [packed] = JSON.parse(
        execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', work], {
          cwd: source,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }),
      ) as Array<{ filename: string }>;
      const folder = join(modules, name);
      mkdirSync(folder, { recursive: true });
      execFileSync('tar', ['-xzf', join(work, packed.filename), '--strip-components=1', '-C', folder]);

      const manifest = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as {
        dependencies: Record<string, string>;
      };
      for (const dependency of Object.keys(manifest.dependencies)) link(dependency, source);
    }
    link('@playwright/test', join(ROOT, 'packages/playwright'));
    link('@types/pngjs', join(ROOT, 'packages/cli'));
    link('@types/node', join(ROOT, 'packages/cli'));

    for (const [kind, manifest] of [['commonjs', {}], ['module', { type: 'module' }]] as const) {
      mkdirSync(project(kind));
      writeFileSync(join(project(kind), 'package.json'), JSON.stringify(manifest));
      writeFileSync(join(project(kind), 'index.ts'), IMPORTS);
    }
  }, 60_000);

  afterAll(() => rmSync(work, { recursive: true, force: true }));

  const node = (kind: string, code: string) =>
    execFileSync(process.execPath, ['--input-type', kind, '--eval', code], {
      cwd: project(kind),
      encoding: 'utf8',
    }).trim();

  const CHECK = `console.log([defineConfig, createAccessibilityPlugin, visualTest, expectVisual].map((it) => typeof it).join())`;

  it('load in a CommonJS project', () => {
    expect(
      node(
        'commonjs',
        `const { defineConfig } = require('@frontguard/cli');
         const { createAccessibilityPlugin } = require('@frontguard/cli/plugins');
         const { visualTest, expectVisual } = require('@frontguard/playwright');
         ${CHECK}`,
      ),
    ).toBe('function,function,function,function');
  });

  it('load in an ES module project', () => {
    expect(
      node(
        'module',
        `import { defineConfig } from '@frontguard/cli';
         import { createAccessibilityPlugin } from '@frontguard/cli/plugins';
         import { visualTest, expectVisual } from '@frontguard/playwright';
         ${CHECK}`,
      ),
    ).toBe('function,function,function,function');
  });

  it('give the Playwright plugin to a CommonJS project without require() of an ES module', () => {
    // Node.js before 22.12 has no such thing.
    const code = `const { visualTest } = require('@frontguard/playwright'); console.log(typeof visualTest)`;
    expect(
      execFileSync(process.execPath, ['--no-experimental-require-module', '--eval', code], {
        cwd: project('commonjs'),
        encoding: 'utf8',
      }).trim(),
    ).toBe('function');
  });

  it('run a test with the Playwright plugin in a CommonJS project', () => {
    const cwd = project('commonjs');
    writeFileSync(
      join(cwd, 'page.spec.ts'),
      `import { test, expect } from '@playwright/test';
import { visualTest } from '@frontguard/playwright';
test('is loaded', () => expect(typeof visualTest).toBe('function'));
`,
    );
    const cli = join(packageFolder('@playwright/test', join(ROOT, 'packages/playwright')), 'cli.js');
    expect(execFileSync(process.execPath, [cli, 'test', '--reporter=line'], { cwd, encoding: 'utf8' })).toContain(
      '1 passed',
    );
  });

  it.each([
    ['commonjs', 'node16', 'node16'],
    ['commonjs', 'nodenext', 'nodenext'],
    ['commonjs', 'esnext', 'bundler'],
    ['module', 'node16', 'node16'],
    ['module', 'nodenext', 'nodenext'],
    ['module', 'esnext', 'bundler'],
  ])('have types in a %s project with module %s and moduleResolution %s', (kind, module, moduleResolution) => {
    const options = ['--module', module, '--moduleResolution', moduleResolution, '--target', 'es2022'];
    try {
      execFileSync(process.execPath, [TSC, '--noEmit', '--strict', '--skipLibCheck', ...options, 'index.ts'], {
        cwd: project(kind),
        encoding: 'utf8',
      });
    } catch (error) {
      expect.unreachable((error as { stdout: string }).stdout);
    }
  });
});

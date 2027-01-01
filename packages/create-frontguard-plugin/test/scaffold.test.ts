import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { toShortName, buildSpec, generateFiles, pascal } from '../src/templates.js';
import { parseArgs, writeProject, run } from '../src/index.js';

describe('toShortName', () => {
  it('slugifies arbitrary input', () => {
    expect(toShortName('My Cool Plugin')).toBe('my-cool-plugin');
  });
  it('strips the frontguard-plugin- prefix', () => {
    expect(toShortName('frontguard-plugin-slack')).toBe('slack');
  });
  it('handles scoped names', () => {
    expect(toShortName('@acme/frontguard-plugin-x')).toBe('x');
  });
  it('falls back to my-plugin for empty input', () => {
    expect(toShortName('!!!')).toBe('my-plugin');
  });
});

describe('pascal', () => {
  it('PascalCases kebab names', () => {
    expect(pascal('my-cool-plugin')).toBe('MyCoolPlugin');
  });
  it('prefixes digit-leading names so emitted TypeScript identifiers stay valid', () => {
    expect(pascal('123-alerts')).toBe('Plugin123Alerts');
    expect(pascal('0')).toBe('Plugin0');
  });
});

describe('buildSpec', () => {
  it('builds a full spec with the prefix', () => {
    const spec = buildSpec('slack', { description: 'Slack alerts', author: 'Jane' });
    expect(spec.packageName).toBe('frontguard-plugin-slack');
    expect(spec.shortName).toBe('slack');
    expect(spec.description).toBe('Slack alerts');
    expect(spec.author).toBe('Jane');
  });
  it('provides a default description', () => {
    expect(buildSpec('x').description).toContain('x');
  });
});

describe('generateFiles', () => {
  const files = generateFiles(buildSpec('slack', { description: 'Slack alerts' }));
  const byPath = Object.fromEntries(files.map((f) => [f.path, f.content]));

  it('generates the expected file set', () => {
    expect(Object.keys(byPath).sort()).toEqual(
      ['.gitignore', 'README.md', 'package.json', 'src/index.ts', 'test/index.test.ts', 'tsconfig.json', 'vitest.config.ts'].sort(),
    );
  });

  it('package.json has the right name and is valid JSON', () => {
    const pkg = JSON.parse(byPath['package.json']);
    expect(pkg.name).toBe('frontguard-plugin-slack');
    expect(pkg.keywords).toContain('frontguard-plugin');
  });

  it('uses the Vitest that this repository runs on', () => {
    // npm 10 crashes on the peer dependencies of Vitest 4, so a new plugin could not be installed.
    const own = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(JSON.parse(byPath['package.json']).devDependencies.vitest).toBe(own.devDependencies.vitest);
  });

  it('source exports a factory with the plugin name', () => {
    expect(byPath['src/index.ts']).toContain("name: 'slack'");
    expect(byPath['src/index.ts']).toContain('createSlackPlugin');
  });

  it('keeps a scope, and says which hooks the template has', () => {
    expect(buildSpec('@Acme/foo').packageName).toBe('@acme/frontguard-plugin-foo');
    const readme = (template?: 'lifecycle' | 'reporter'): string =>
      generateFiles(buildSpec('@acme/foo', { template })).find((file) => file.path === 'README.md')!.content;
    expect(readme()).toContain('frontguard plugin install @acme/foo');
    expect(readme()).toContain('implements the `setup` and `afterRun` hooks');
    expect(readme('lifecycle')).toContain('implements all nine hooks');
    expect(readme('reporter')).toContain('`teardown`');
  });

  it('test references the factory', () => {
    expect(byPath['test/index.test.ts']).toContain('createSlackPlugin');
  });

  it('the reporter template writes the numbers of a run where outputPath says', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fg-reporter-'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      writeProject(dir, generateFiles(buildSpec('numbers', { template: 'reporter' })));
      const { default: createPlugin } = await import(join(dir, 'src/index.ts'));
      const result = { summary: { total: 3, regressions: 1 } };
      await createPlugin().afterRun(result);
      expect(existsSync(join(dir, 'numbers.json'))).toBe(false);
      await createPlugin({ outputPath: join(dir, 'numbers.json') }).afterRun(result);
      expect(JSON.parse(readFileSync(join(dir, 'numbers.json'), 'utf8'))).toEqual(result.summary);
      // Standard output is for `--output json`.
      expect(log).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalled();
    } finally {
      log.mockRestore();
      error.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('neutralizes JSDoc comment breakouts in description and digit-leading names', () => {
    const evil = generateFiles(
      buildSpec('123-check', { description: 'Safe */ console.log("pwn"); /*' }),
    );
    const src = evil.find((f) => f.path === 'src/index.ts')!.content;
    expect(src).toContain('export interface Plugin123CheckOptions');
    expect(src).toContain('export function createPlugin123CheckPlugin');
    expect(src).not.toContain('Safe */ console.log');
    expect(src).toContain('Safe *\\/ console.log');
  });
});

describe('parseArgs', () => {
  // R-1058
  it('takes a value after =, and refuses what it does not know', () => {
    expect(parseArgs(['--template=reporter', '--directory=out', 'x'])).toMatchObject({ name: 'x', template: 'reporter', directory: 'out' });
    expect(parseArgs(['x', '--templat', 'reporter']).problem).toContain("Unknown option '--templat'");
    expect(parseArgs(['x', '--description']).problem).toContain('--description');
    expect(parseArgs(['x', 'y']).problem).toContain('"y"');
    expect(run(['x', '--templat', 'reporter'])).toBe(1);
    // R-1073
    expect(parseArgs(['x', '--', '--template', 'reporter'])).toMatchObject({ name: 'x', template: 'reporter' });
  });

  it('parses name and flags', () => {
    const args = parseArgs(['my-plugin', '--description', 'Hi', '--author', 'Jane', '--force']);
    expect(args).toEqual({ name: 'my-plugin', description: 'Hi', author: 'Jane', force: true });
  });
  it('supports short flags and directory', () => {
    const args = parseArgs(['x', '-d', 'desc', '-C', 'out']);
    expect(args.directory).toBe('out');
    expect(args.description).toBe('desc');
  });
  it('defaults name to empty when absent', () => {
    expect(parseArgs(['--force']).name).toBe('');
  });
});

describe('writeProject', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fg-scaffold-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes all generated files to disk', () => {
    const spec = buildSpec('slack');
    const written = writeProject(dir, generateFiles(spec));
    expect(written.length).toBe(7);
    expect(existsSync(join(dir, 'package.json'))).toBe(true);
    expect(existsSync(join(dir, 'src/index.ts'))).toBe(true);
    expect(existsSync(join(dir, 'test/index.test.ts'))).toBe(true);
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    expect(pkg.name).toBe('frontguard-plugin-slack');
  });

  it('refuses to overwrite without --force', () => {
    const files = generateFiles(buildSpec('slack'));
    writeProject(dir, files);
    expect(() => writeProject(dir, files)).toThrow(/Refusing to overwrite/);
  });

  it('writes nothing when one file exists, and names all that do (R-1423)', () => {
    writeFileSync(join(dir, 'README.md'), 'mine');
    expect(() => writeProject(dir, generateFiles(buildSpec('slack')))).toThrow(/existing file: .*README\.md \(use --force\)/);
    expect(readdirSync(dir)).toEqual(['README.md']);
  });

  it('overwrites with force', () => {
    const files = generateFiles(buildSpec('slack'));
    writeProject(dir, files);
    expect(() => writeProject(dir, files, { force: true })).not.toThrow();
  });

  it('rejects paths escaping targetDir', () => {
    expect(() =>
      writeProject(dir, [{ path: '../outside.txt', content: 'x' }]),
    ).toThrow(/outside target directory/);
    expect(() =>
      writeProject(dir, [{ path: '/tmp/abs.txt', content: 'x' }]),
    ).toThrow(/unsafe file path/);
  });
});

describe('run (CLI entrypoint)', () => {
  let dir: string;
  let stdout: string;
  let stderr: string;
  let outSpy: ReturnType<typeof vi.spyOn>;
  let errSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fg-run-'));
    stdout = '';
    stderr = '';
    outSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((s: string) => {
      stdout += s;
      return true;
    }) as typeof process.stdout.write);
    errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((s: string) => {
      stderr += s;
      return true;
    }) as typeof process.stderr.write);
  });

  afterEach(() => {
    outSpy.mockRestore();
    errSpy.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });

  it('returns 1 and prints usage when no name is given', () => {
    const code = run([]);
    expect(code).toBe(1);
    expect(stderr).toContain('Usage:');
  });

  it('scaffolds a project and returns 0', () => {
    const code = run(['slack', '--directory', join(dir, 'out'), '--description', 'Slack alerts']);
    expect(code).toBe(0);
    expect(stdout).toContain('Created frontguard-plugin-slack');
    expect(stdout).toContain('Next steps');
    expect(existsSync(join(dir, 'out', 'package.json'))).toBe(true);
  });

  it('returns 1 when refusing to overwrite an existing project', () => {
    const target = join(dir, 'dup');
    expect(run(['slack', '--directory', target])).toBe(0);
    const code = run(['slack', '--directory', target]);
    expect(code).toBe(1);
    expect(stderr).toMatch(/Error:.*overwrite/);
  });

  it('overwrites when --force is passed', () => {
    const target = join(dir, 'forced');
    expect(run(['slack', '--directory', target])).toBe(0);
    expect(run(['slack', '--directory', target, '--force'])).toBe(0);
  });
});

/** Builds the project in `dir` as `npm run build` does, or only checks its types, and returns what the compiler says. */
function build(dir: string, noEmit = false): string[] {
  symlinkSync(fileURLToPath(new URL('../../../node_modules', import.meta.url)), join(dir, 'node_modules'));
  const { config } = ts.readConfigFile(join(dir, 'tsconfig.json'), ts.sys.readFile);
  const { options, fileNames, errors } = ts.parseJsonConfigFileContent(config, ts.sys, dir, undefined, join(dir, 'tsconfig.json'));
  const program = ts.createProgram(fileNames, { ...options, noEmit });
  const { diagnostics } = noEmit ? { diagnostics: [] } : program.emit();
  return [...errors, ...ts.getPreEmitDiagnostics(program), ...diagnostics].map(({ code, messageText }) => `TS${code}: ${ts.flattenDiagnosticMessageText(messageText, ' ')}`);
}

describe('a new project', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fg-build-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(['basic', 'lifecycle', 'reporter'] as const)('builds from the template %s', (template) => {
    writeProject(dir, generateFiles(buildSpec('slack', { template })));
    expect(build(dir)).toEqual([]);
    // Where its package.json says that they are.
    expect(existsSync(join(dir, 'dist/index.js'))).toBe(true);
    expect(existsSync(join(dir, 'dist/index.d.ts'))).toBe(true);
  }, 120_000);

  // R-905
  it('writes the numbers of a run also when the folder is not there yet', async () => {
    writeProject(dir, generateFiles(buildSpec('slack', { template: 'reporter' })));
    expect(build(dir)).toEqual([]);
    const { default: create } = await import(pathToFileURL(join(dir, 'dist/index.js')).href);
    const outputPath = join(dir, 'out/numbers/run.json');
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    await create({ outputPath }).afterRun({ summary: { regressions: 2 } });
    said.mockRestore();
    expect(JSON.parse(readFileSync(outputPath, 'utf8'))).toEqual({ regressions: 2 });
  }, 120_000);

  it('declares the hooks as the CLI calls them', () => {
    writeProject(dir, generateFiles(buildSpec('slack', { template: 'lifecycle' })));
    const real = fileURLToPath(new URL('../../cli/src/core/plugins.js', import.meta.url));
    writeFileSync(join(dir, 'src/check.ts'), `
import type { FrontguardPlugin as Real } from ${JSON.stringify(real)};
import type { FrontguardPlugin as Template } from './index.js';
type Hooks<T> = { [K in Exclude<keyof T, 'name' | 'version'>]-?: Parameters<Extract<T[K], (...args: never[]) => unknown>>['length'] };
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : { template: A; real: B }) : { template: A; real: B };
export const same: Same<Hooks<Template>, Hooks<Real>> = true;
`);
    // It must not write: the sources of the CLI are in this program too. They are outside of its folder, which is fine here.
    expect(build(dir, true).filter((line) => !/'rootDir'/.test(line))).toEqual([]);
  }, 120_000);
});

#!/usr/bin/env node
/**
 * `create-frontguard-plugin` — scaffolds a new Frontguard plugin project
 * (Task 8.5).
 *
 * Usage:
 *   npm create frontguard-plugin@latest my-plugin
 *   npx create-frontguard-plugin my-plugin --description "Slack alerts"
 *
 * Generates a working, tested plugin following the `frontguard-plugin-*`
 * naming convention.
 *
 * @module index
 */

import { mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs as parseOptions } from 'node:util';
import {
  buildSpec,
  generateFiles,
  type GeneratedFile,
  type PluginTemplate,
} from './templates.js';

const VALID_TEMPLATES = new Set<PluginTemplate>(['basic', 'lifecycle', 'reporter']);

/** Parsed CLI arguments. */
export interface ScaffoldArgs {
  name: string;
  description?: string;
  author?: string;
  directory?: string;
  template?: PluginTemplate;
  force?: boolean;
  help?: boolean;
  version?: boolean;
  invalidTemplate?: string;
  /** What is wrong with the other arguments. */
  problem?: string;
}

/** Parses argv (excluding node + script) into {@link ScaffoldArgs}. */
export function parseArgs(argv: string[]): ScaffoldArgs {
  let parsed;
  try {
    parsed = parseOptions({
      // npx and pnpm pass on a `--` that is only meant for them.
      args: argv.filter((arg, i) => arg !== '--' || i !== argv.indexOf('--')),
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'V' },
        description: { type: 'string', short: 'd' },
        author: { type: 'string', short: 'a' },
        directory: { type: 'string', short: 'C' },
        template: { type: 'string', short: 't' },
        force: { type: 'boolean', short: 'f' },
      },
    });
  } catch (err) {
    return { name: '', problem: (err as Error).message.split('\n')[0] };
  }
  const { values, positionals } = parsed;
  const { template, ...rest } = values;
  const args: ScaffoldArgs = { ...rest, name: positionals[0] ?? '' };
  if (positionals.length > 1) args.problem = `Only one name is expected, but there is also "${positionals[1]}"`;
  if (VALID_TEMPLATES.has(template as PluginTemplate)) args.template = template as PluginTemplate;
  else if (template !== undefined) args.invalidTemplate = template;
  return args;
}

/**
 * Writes the generated files into a target directory.
 *
 * @returns The list of absolute paths written.
 * @throws if the target exists and `force` is not set.
 */
export function writeProject(
  targetDir: string,
  files: GeneratedFile[],
  opts: { force?: boolean; writeFileImpl?: typeof writeFileSync; mkdirImpl?: typeof mkdirSync; existsImpl?: typeof existsSync } = {},
): string[] {
  const writeFn = opts.writeFileImpl ?? writeFileSync;
  const mkdirFn = opts.mkdirImpl ?? mkdirSync;
  const existsFn = opts.existsImpl ?? existsSync;

  const base = resolve(targetDir);
  // All of them are checked before the first is written, so that a refusal leaves nothing behind.
  const paths = files.map((file) => {
    if (!file.path || file.path.includes('\0') || isAbsolute(file.path)) {
      throw new Error(`Refusing to write unsafe file path: ${file.path}`);
    }
    const abs = resolve(base, file.path);
    const rel = relative(base, abs);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new Error(`Refusing to write path outside target directory: ${file.path}`);
    }
    return abs;
  });
  const existing = opts.force ? [] : paths.filter((path) => existsFn(path));
  if (existing.length > 0) {
    throw new Error(`Refusing to overwrite existing ${existing.length === 1 ? 'file' : 'files'}: ${existing.join(', ')} (use --force)`);
  }
  files.forEach((file, i) => {
    mkdirFn(dirname(paths[i]!), { recursive: true });
    writeFn(paths[i]!, file.content, 'utf8');
  });
  return paths;
}

const USAGE =
  'Usage: create-frontguard-plugin <name> [--template <basic|lifecycle|reporter>] [--description <text>] [--author <name>] [--directory <dir>] [--force]\n';

function readOwnVersion(): string {
  try {
    const pkgPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** Runs the scaffolder. Returns the process exit code. */
export function run(argv: string[]): number {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (args.version) {
    process.stdout.write(`${readOwnVersion()}\n`);
    return 0;
  }
  if (args.problem !== undefined) {
    process.stderr.write(`Error: ${args.problem}\n${USAGE}`);
    return 1;
  }
  if (args.invalidTemplate !== undefined) {
    process.stderr.write(
      `Error: invalid --template "${args.invalidTemplate}". Expected one of: basic, lifecycle, reporter\n`,
    );
    return 1;
  }
  if (!args.name) {
    process.stderr.write(USAGE);
    return 1;
  }

  const spec = buildSpec(args.name, {
    description: args.description,
    author: args.author,
    template: args.template,
  });
  const targetDir = resolve(args.directory ?? spec.packageName.replace(/^@.*\//, ''));
  const files = generateFiles(spec);

  try {
    writeProject(targetDir, files, { force: args.force });
  } catch (err) {
    process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  process.stdout.write(
    [
      `✓ Created ${spec.packageName} in ${targetDir}`,
      '',
      'Next steps:',
      `  cd ${targetDir}`,
      '  npm install',
      '  npm test',
      '  npm run build',
      '',
      'Publish when ready:',
      '  npm publish --access public',
      '',
    ].join('\n'),
  );
  return 0;
}

/**
 * Returns true when this module is the process entrypoint.
 *
 * Resolves both paths via the real filesystem path so it works for a direct
 * `node dist/index.js` invocation AND for the `create-frontguard-plugin` bin
 * symlink created by npm/npx (where `process.argv[1]` does not end in
 * `index.js`).
 */
export function isEntrypoint(argv1: string | undefined, moduleUrl: string): boolean {
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

// Auto-run when executed directly.
if (isEntrypoint(process.argv[1], import.meta.url)) {
  process.exit(run(process.argv.slice(2)));
}

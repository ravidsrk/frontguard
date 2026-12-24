/**
 * Static import/dependency graph parser.
 *
 * Extracts import relationships from source files (JS/TS/CSS) using
 * regex-based parsing. Used for smart rendering — determines which
 * components/styles changed and which routes to re-test.
 *
 * @module graph/parser
 */

import { readFileSync, existsSync, statSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { resolve, dirname, extname, isAbsolute, join } from 'node:path';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Maximum files to visit during graph traversal (prevents runaway builds).
 * A walk that stops here is incomplete: callers must render every route.
 */
export const DEPENDENCY_GRAPH_FILE_CAP = 10_000;

/** Extensions to try when resolving extensionless import specifiers. */
const TRY_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.css', '.module.css', '.vue', '.svelte'];

/** Extensions to try for index-file resolution. */
const INDEX_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx'];

// ---------------------------------------------------------------------------
// Regex patterns
// ---------------------------------------------------------------------------

/**
 * ES module static imports:
 *   import X from 'specifier';
 *   import { X } from 'specifier';
 *   import 'specifier';
 *   import type { X } from 'specifier'; (also matched — harmless)
 */
const ESM_IMPORT_RE = /^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm;

/**
 * ES module barrel re-exports:
 *   export * from './Button';
 *   export * as ns from './utils';
 *   export { A, B } from './components';
 *   export type { Props } from './types';
 */
const ESM_REEXPORT_RE =
  /^\s*export\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[\s\S]*?\})\s+from\s+['"]([^'"]+)['"]/gm;

/**
 * CommonJS require:
 *   const x = require('specifier');
 *   require('specifier');
 */
const REQUIRE_RE = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

/**
 * Dynamic import():
 *   import('specifier')
 *   const x = await import('specifier');
 */
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

/**
 * CSS @import:
 *   @import 'file.css';
 *   @import url('file.css');
 *   @import url("file.css");
 */
const CSS_IMPORT_RE = /@import\s+(?:url\s*\(\s*)?['"]([^'"]+)['"]\s*\)?/g;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface PathAliasRule {
  prefix: string;
  suffix: string;
  /** No `*` in the pattern: it stands for one module, not for all that start with it. */
  exact: boolean;
  targets: string[];
}

interface AliasConfig {
  baseDir: string;
  /** Set when the config has a `baseUrl`: `components/Button` is then a file below it. */
  baseUrl?: string;
  rules: PathAliasRule[];
}

const aliasCache = new Map<string, AliasConfig | null>();

/** Leaves strings alone: `"@/*"` and `"**\/*.ts"` look like the start and end of a comment. */
function parseJsonc(raw: string): unknown {
  return JSON.parse(
    raw
      .replace(/^\uFEFF/, '')
      .replace(/("(?:\\.|[^"\\])*")|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '$1')
      .replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, '$1'),
  );
}

/** `dir`, the folder above it, and so on up to the root. */
function* foldersUp(dir: string): Generator<string> {
  for (let current = dir; ; current = dirname(current)) {
    yield current;
    if (dirname(current) === current) return;
  }
}

interface PathSettings {
  baseUrl?: string;
  paths?: Record<string, string[]>;
  pathsDir?: string;
}

/** The file an `extends` or a reference points at: a path, or a file of an npm package. */
function configFileFor(name: string, fromDir: string): string | undefined {
  const starts = name.startsWith('.') || isAbsolute(name)
    ? [resolve(fromDir, name)]
    : [...foldersUp(fromDir)].map((dir) => join(dir, 'node_modules', name));
  return starts
    .flatMap((start) => [start, `${start}.json`, join(start, 'tsconfig.json')])
    .find((file) => existsSync(file) && !isDirectory(file));
}

/** Reads `baseUrl` and `paths` the way TypeScript does: what a config sets wins over what it extends. */
function readPathSettings(file: string, open: readonly string[] = []): PathSettings {
  const settings: PathSettings = {};
  if (open.includes(file)) return settings;
  let parsed: {
    extends?: string | string[];
    references?: Array<{ path?: string }>;
    compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
  };
  try {
    parsed = parseJsonc(readFileSync(file, 'utf-8')) as typeof parsed;
  } catch {
    return settings;
  }
  const dir = dirname(file);
  const readOther = (name: unknown): PathSettings => {
    const other = typeof name === 'string' ? configFileFor(name, dir) : undefined;
    return other ? readPathSettings(other, [...open, file]) : {};
  };
  for (const name of [parsed.extends ?? []].flat()) Object.assign(settings, readOther(name));
  const { baseUrl, paths } = parsed.compilerOptions ?? {};
  if (typeof baseUrl === 'string') settings.baseUrl = resolve(dir, baseUrl);
  if (paths && typeof paths === 'object') Object.assign(settings, { paths, pathsDir: dir });
  // Vite's starter keeps the real settings in tsconfig.app.json, which this file only refers to.
  for (const { path } of settings.paths ? [] : (parsed.references ?? [])) {
    const other = readOther(path);
    if (other.paths) return other;
  }
  return settings;
}

function loadAliasConfig(projectDir?: string): AliasConfig | null {
  if (!projectDir) return null;
  const root = resolve(projectDir);
  const cached = aliasCache.get(root);
  if (cached !== undefined) return cached;
  let config: AliasConfig | null = null;
  for (const file of ['tsconfig.json', 'jsconfig.json']) {
    const { baseUrl, paths, pathsDir } = readPathSettings(join(root, file));
    if (!paths && !baseUrl) continue;
    const rules: PathAliasRule[] = [];
    for (const [pattern, targets] of Object.entries(paths ?? {})) {
      if (!Array.isArray(targets)) continue;
      const [prefix = '', ...suffix] = pattern.split('*');
      rules.push({
        prefix,
        suffix: suffix.join('*'),
        exact: suffix.length === 0,
        targets: targets.map((target) => target.replace('${configDir}', root)),
      });
    }
    config = { baseDir: baseUrl ?? pathsDir ?? root, baseUrl, rules };
    break;
  }
  aliasCache.set(root, config);
  return config;
}

const declaredCache = new Map<string, ReadonlySet<string>>();

/** Names in the package.json of one folder: its own, and those of its dependencies. */
function namesDeclaredIn(dir: string): ReadonlySet<string> {
  let names = declaredCache.get(dir);
  if (!names) {
    let pkg: Record<string, unknown> = {};
    try {
      pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')) as typeof pkg;
    } catch {
      // No package.json here, or one that npm could not read either.
    }
    names = new Set([
      String(pkg.name),
      ...['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap((key) =>
        Object.keys(pkg[key] ?? {}),
      ),
    ]);
    declaredCache.set(dir, names);
  }
  return names;
}

/** Modules a framework or runtime provides itself. None of them is a file of the project. */
const PROVIDED_MODULE = /^(?:(?:https?|data|node|bun|astro|cloudflare):|(?:server|client)-only$|\$(?:app|env|service-worker)\b)/;

/**
 * True when `specifier` is known to come from outside the project. Anything else can be
 * an alias that only the bundler knows, so it must not be dropped without a word.
 */
function isPackage(specifier: string, fromDir: string): boolean {
  if (/^[./~#]|^@\//.test(specifier)) return false;
  if (PROVIDED_MODULE.test(specifier) || isBuiltin(specifier)) return true;
  const name = specifier.split('/', specifier.startsWith('@') ? 2 : 1).join('/');
  const types = `@types/${name.replace(/^@/, '').replace('/', '__')}`;
  for (const dir of foldersUp(fromDir)) {
    const declared = namesDeclaredIn(dir);
    if (declared.has(name) || declared.has(types) || existsSync(join(dir, 'node_modules', name))) return true;
  }
  return false;
}

/** Safely check if a path is a directory. */
function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function resolveCandidateFile(target: string): string | null {
  if (extname(target) && existsSync(target) && !isDirectory(target)) {
    return target;
  }
  if (!extname(target)) {
    for (const ext of TRY_EXTENSIONS) {
      const withExt = target + ext;
      if (existsSync(withExt) && !isDirectory(withExt)) {
        return withExt;
      }
    }
  }
  if (existsSync(target) && isDirectory(target)) {
    for (const ext of INDEX_EXTENSIONS) {
      const indexPath = join(target, `index${ext}`);
      if (existsSync(indexPath)) return indexPath;
    }
  }
  if (!extname(target)) {
    for (const ext of INDEX_EXTENSIONS) {
      const indexPath = join(target, `index${ext}`);
      if (existsSync(indexPath)) return indexPath;
    }
  }
  return null;
}

function resolveImportPath(
  specifier: string,
  fromDir: string,
  projectDir?: string,
  aliases: AliasConfig | null = null,
): string | null {
  if (aliases) {
    for (const r of aliases.rules) {
      if (
        r.exact
          ? specifier === r.prefix
          : specifier.startsWith(r.prefix) &&
            specifier.endsWith(r.suffix) &&
            specifier.length >= r.prefix.length + r.suffix.length
      ) {
        const wildcard = specifier.slice(r.prefix.length, specifier.length - r.suffix.length);
        for (const t of r.targets) {
          const mapped = t.includes('*') ? t.replace('*', wildcard) : t;
          const found = resolveCandidateFile(resolve(aliases.baseDir, mapped));
          if (found) return found;
        }
      }
    }
  }

  // SvelteKit's own alias.
  if (projectDir && /^\$lib(?:\/|$)/.test(specifier)) {
    return resolveCandidateFile(join(resolve(projectDir), 'src', specifier.slice(1)));
  }

  if (specifier.startsWith('@/') || specifier.startsWith('~/')) {
    const rest = specifier.slice(2);
    const root = projectDir ? resolve(projectDir) : fromDir;
    for (const candidate of [resolve(root, 'src', rest), resolve(root, rest)]) {
      const found = resolveCandidateFile(candidate);
      if (found) return found;
    }
    return null;
  }

  if (/^[./]/.test(specifier)) return resolveCandidateFile(resolve(fromDir, specifier));
  return aliases?.baseUrl ? resolveCandidateFile(resolve(aliases.baseUrl, specifier)) : null;
}

// ---------------------------------------------------------------------------
// Core API
// ---------------------------------------------------------------------------

function readSource(filePath: string): string | null {
  try {
    return readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }
}

/** Import and require specifiers in source order, including ones that do not resolve. */
function rawSpecifiersFromSource(source: string, filePath: string): string[] {
  const rawSpecifiers: string[] = [];
  const ext = extname(filePath).toLowerCase();
  const isCssFile = ext === '.css' || ext === '.module.css';
  const hasJsImport = /(?:^|[^@])import\s+/m.test(source);
  const hasJsExport = /^\s*export\s+(?:type\s+)?(?:\*|\{)/m.test(source);
  const hasRequire = source.includes('require(');
  const hasCssImport = source.includes('@import');
  const looksLikeCss = isCssFile || (hasCssImport && !hasJsImport && !hasJsExport && !hasRequire);

  if (looksLikeCss) {
    CSS_IMPORT_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = CSS_IMPORT_RE.exec(source)) !== null) {
      rawSpecifiers.push(match[1]);
    }
    return rawSpecifiers;
  }

  ESM_IMPORT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ESM_IMPORT_RE.exec(source)) !== null) {
    rawSpecifiers.push(match[1]);
  }
  ESM_REEXPORT_RE.lastIndex = 0;
  while ((match = ESM_REEXPORT_RE.exec(source)) !== null) {
    rawSpecifiers.push(match[1]);
  }
  REQUIRE_RE.lastIndex = 0;
  while ((match = REQUIRE_RE.exec(source)) !== null) {
    rawSpecifiers.push(match[1]);
  }
  DYNAMIC_IMPORT_RE.lastIndex = 0;
  while ((match = DYNAMIC_IMPORT_RE.exec(source)) !== null) {
    rawSpecifiers.push(match[1]);
  }
  return rawSpecifiers;
}

/** Files that `filePath` imports, and the specifiers that led nowhere. */
function readImports(filePath: string, projectDir?: string): { files: string[]; missing: string[] } {
  const files = new Set<string>();
  const missing = new Set<string>();
  const source = readSource(filePath);
  if (source !== null) {
    const fromDir = dirname(filePath);
    const aliases = loadAliasConfig(projectDir);
    for (const specifier of rawSpecifiersFromSource(source, filePath)) {
      const found =
        resolveImportPath(specifier, fromDir, projectDir, aliases) ??
        // In a stylesheet, `@import 'reset.css'` is the file beside it.
        (extname(filePath) === '.css' && !specifier.includes(':')
          ? resolveCandidateFile(resolve(fromDir, specifier))
          : null);
      if (found) files.add(found);
      else if (!isPackage(specifier, fromDir)) missing.add(specifier);
    }
  }
  return { files: [...files], missing: [...missing] };
}

/**
 * Parses a source file and returns all resolved absolute import paths.
 */
export function parseImports(filePath: string, projectDir?: string): string[] {
  return readImports(filePath, projectDir).files;
}

/**
 * Specifiers in `filePath` that did not resolve to a file. That includes a bare name
 * that no package.json declares: it can be an alias from the bundler's config.
 */
export function unresolvedImports(filePath: string, projectDir?: string): string[] {
  return readImports(filePath, projectDir).missing;
}

/** Forward import map plus a flag when the walk stopped at {@link DEPENDENCY_GRAPH_FILE_CAP}. */
export class DependencyGraph extends Map<string, Set<string>> {
  truncated = false;
}

export function buildDependencyGraph(
  entryFiles: string[],
  projectDir: string,
): DependencyGraph {
  const graph = new DependencyGraph();
  const visited = new Set<string>();
  const queue: string[] = [];

  // Seed the BFS queue with all entry files
  for (const entry of entryFiles) {
    const absEntry = resolve(entry);
    if (existsSync(absEntry) && !isDirectory(absEntry) && !visited.has(absEntry)) {
      queue.push(absEntry);
      visited.add(absEntry);
    }
  }

  // BFS traversal
  while (queue.length > 0) {
    if (graph.size >= DEPENDENCY_GRAPH_FILE_CAP) {
      graph.truncated = true;
      break;
    }

    const current = queue.shift()!;
    const imports = parseImports(current, projectDir);
    graph.set(current, new Set(imports));

    // Add unvisited imports to the queue
    for (const imp of imports) {
      if (!visited.has(imp)) {
        visited.add(imp);
        queue.push(imp);
      }
    }
  }

  return graph;
}

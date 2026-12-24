/**
 * Static import/dependency graph parser.
 *
 * Extracts import relationships from source files (JS/TS/CSS) using
 * regex-based parsing. Used for smart rendering — determines which
 * components/styles changed and which routes to re-test.
 *
 * @module graph/parser
 */

import { readFileSync, readdirSync, existsSync, realpathSync, statSync } from 'node:fs';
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
const TRY_EXTENSIONS = [
  '.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs', '.cts', '.cjs', '.css', '.module.css', '.vue', '.svelte', '.astro', '.mdx', '.json', '.d.ts',
];

/** TypeScript lets an import name the file that it will write: `./a.js` for `a.ts`. */
const WRITTEN_AS: Record<string, readonly string[]> = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
};

/** Style languages that are not plain CSS. */
const STYLE_EXTENSIONS = ['.scss', '.sass', '.less', '.styl', '.pcss', '.postcss', '.css'];
export const PREPROCESSED_STYLE_RE = /\.(?:s[ac]ss|less|styl|pcss|postcss)$/i;

/** Pages in Markdown. `.svx` is what SvelteKit calls them. */
export const MARKDOWN_RE = /\.(?:mdx?|markdown|mdoc|svx)$/i;

/** Extensions to try for index-file resolution. */
const INDEX_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs', '.cts', '.cjs', '.vue', '.svelte', '.json', '.d.ts'];

// ---------------------------------------------------------------------------
// Regex patterns
// ---------------------------------------------------------------------------

/**
 * `import … from 'x'` and `export … from 'x'`, wherever they are on a line and also when minified.
 * It gives up at the next `import` or `export`: a long file without quotes would otherwise be read to its end
 * for each one.
 */
const FROM_RE =
  /(?<![\w$.@])(?:import|export)\b(?:\{[^{}]*\}|(?!\b(?:import|export)\b)[^'"`;{}])*?\bfrom\s*(['"])([^'"\n]+)\1/g;

/** `import 'x'`, for what the file does when it loads. */
const SIDE_EFFECT_RE = /(?<![\w$.@])import\s*(['"])([^'"\n]+)\1/g;

/** `import('x')`, `require('x')` and `require.resolve('x')`, also with settings after the path. */
const CALL_RE = /(?<![\w$.@])(?:import(?:\.meta\.resolve)?|require(?:\.resolve)?)\s*\(\s*(['"`])([^'"`$\n]+)\1\s*[,)]/g;

/** The start of every such call, and of those that take a pattern: any of them can load any file. */
const ANY_CALL_RE = /(?<![\w$.@])(?:import(?:\.meta\.(?:glob\w*|resolve|webpackContext))?|require(?:\.(?:context|resolve))?|Astro\.glob)\s*\(/g;

/** `new URL('./worker.ts', import.meta.url)`: a bundler packs that file too. */
const URL_RE = /\bnew\s+URL\s*\(/g;
const BESIDE_THIS_FILE_RE = /\s*,\s*import\.meta\.url\s*,?\s*\)$/;

/** `@import 'x.css'`, `@import url(x.css)`, and what Tailwind reads the same way: `@reference`, `@plugin`, `@config`. */
const CSS_IMPORT_RE = /@(?:import|reference|plugin|config)\s*(?:(?:url\(\s*)?(['"])([^'"\n]+)\1|url\(\s*([^\s'"()]+))/g;

/** What CSS modules take from another file: `composes: a from 'x'` and `@value a from 'x'`. */
const CSS_FROM_RE = /(?:\bcomposes\s*:|@value\b)[^'"`;{}]*?\bfrom\s*(['"])([^'"\n]+)\1/g;

/** What Sass, Less and Stylus load: one name or more in quotes, or without them up to the end of the line. */
const SASS_IMPORT_RE =
  /@(?:use|forward|import|require|plugin)\s+((?:\([^)]*\)\s*)?(['"])[^'"\n]+\2(?:\s*,\s*(['"])[^'"\n]+\3)*|[^\s'"(;{}][^\n;{}]*)/g;
const SASS_BLOCK_RE = /<style\b[^>]*\slang\s*=\s*['"]?(?:s[ac]ss|less|styl(?:us)?|postcss|pcss)\b[^>]*>([\s\S]*?)<\/style>/g;

/** The script, template or style of a component that has a file of its own. */
const BLOCK_SRC_RE = /<(?:script|template|style)\b[^>]*?\ssrc\s*=\s*(['"])([^'"\n]+)\1/g;

/** The settings at the top of a Markdown page, and the layout they name: `layout: ../layouts/Post.astro`. */
const FRONTMATTER_RE = /^(---|\+\+\+)\r?\n[\s\S]*?\r?\n\1/;
const LAYOUT_RE = /^layout\s*[:=]\s*(['"]?)([^'"\s]*\/[^'"\s]*)\1\s*$/m;

/** Code that a Markdown page shows. Its imports are not those of the page. */
const CODE_BLOCK_RE = /^(\s*)(```+|~~~+)[\s\S]*?^\s*\2/gm;

/** With one of these a file can read any other, and the path is only known when it runs. */
const READS_FILES_RE =
  /^(?:(?:node:)?(?:fs|fs\/promises|module|child_process|worker_threads)|fs-extra|graceful-fs|globby|fast-glob|glob|tinyglobby)$/;
/** The same without an import. */
const READS_FILES_CODE_RE = /\b(?:Deno\.(?:read|open)|Bun\.(?:file|Glob))/;

/** `.contentlayer/generated`: a tool made it from other files, which it does not name. */
const GENERATED_RE = /[\\/]\.(?!\.?[\\/])[^\\/]+[\\/]/;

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
export function* foldersUp(dir: string): Generator<string> {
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
const PROVIDED_MODULE =
  /^(?:(?:https?|data|node|bun|cloudflare):|astro:(?:assets|components|config|env|fonts|i18n|middleware|prefetch|schema|ssr-manifest|static|transitions|zod)\b|virtual:(?:pwa-|uno\b|windi)|(?:server|client)-only$|\$(?:app|env|service-worker)\b)/;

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

/** The folder that holds the packages of this repository, when `specifier` is one of them. */
function workspaceFolder(specifier: string, fromDir: string): string | undefined {
  const name = specifier.split('/', specifier.startsWith('@') ? 2 : 1).join('/');
  for (const dir of foldersUp(fromDir)) {
    const installed = join(dir, 'node_modules', name);
    if (!existsSync(installed)) continue;
    const folder = realpathSync(installed);
    return /[\\/]node_modules[\\/]/.test(folder) ? undefined : dirname(folder);
  }
  return undefined;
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
  const isFile = (path: string): boolean => existsSync(path) && !isDirectory(path);
  const written = extname(target);
  // The last part of `./Chart.client` looks like an extension and is a part of the name.
  const candidates = [
    ...(written ? [target] : []),
    ...(WRITTEN_AS[written] ?? []).map((ext) => target.slice(0, -written.length) + ext),
    ...TRY_EXTENSIONS.map((ext) => target + ext),
    ...INDEX_EXTENSIONS.map((ext) => join(target, `index${ext}`)),
  ];
  return candidates.find(isFile) ?? null;
}

/** True when an alias leads to files that a tool generated, also before it did. */
function isGenerated(specifier: string, aliases: AliasConfig | null): boolean {
  if (GENERATED_RE.test(`/${specifier}/`)) return true;
  return !!aliases?.rules.some(
    ({ prefix, exact, targets }) =>
      prefix !== '' &&
      (exact ? specifier === prefix : specifier.startsWith(prefix)) &&
      targets.some((target) => GENERATED_RE.test(`/${target}/`)),
  );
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
    // Nuxt 4 and Remix start at `app/`. With a file in two of these places, nobody here can tell which one it is.
    const found = new Set(['src', '', 'app'].flatMap((dir) => resolveCandidateFile(resolve(root, dir, rest)) ?? []));
    return found.size === 1 ? [...found][0]! : null;
  }

  // For Vite, `/src/main.ts` starts at the project.
  if (projectDir && specifier.startsWith('/')) {
    const found = resolveCandidateFile(join(resolve(projectDir), specifier));
    if (found) return found;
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

/** `source` without its comments. Strings stay: `'https://…'` and `'**\/*.ts'` have none. */
function withoutComments(source: string, isCss: boolean): string {
  const strings = /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`)/.source;
  const comments = isCss ? String.raw`\/\*[\s\S]*?\*\/` : String.raw`\/\*[\s\S]*?\*\/|\/\/[^\n]*`;
  return source.replace(new RegExp(`${strings}|${comments}`, 'g'), (_match, text?: string) => text ?? ' ');
}

const allOf = (source: string, ...patterns: RegExp[]): string[] =>
  patterns.flatMap((pattern) => [...source.matchAll(pattern)].map((match) => match[2] ?? match[3]!));

/** Paths that a file names, and calls whose path is only known when they run. */
function readSpecifiers(source: string, filePath: string): { paths: string[]; calls: string[]; styles: string[] } {
  const ext = extname(filePath).toLowerCase();
  const isCss = ext === '.css';
  const isMarkdown = MARKDOWN_RE.test(ext);
  const layout = isMarkdown && LAYOUT_RE.exec(FRONTMATTER_RE.exec(source)?.[0] ?? '')?.[2];
  if (isMarkdown) source = source.replace(CODE_BLOCK_RE, '');
  // In plain Markdown an import is text, except in a script, which SvelteKit runs.
  if (ext !== '.mdx' && isMarkdown) source = (source.match(/<script\b[\s\S]*?<\/script>/g) ?? []).join('\n');
  if (isCss) {
    const paths = allOf(withoutComments(source, true), CSS_IMPORT_RE, CSS_FROM_RE).filter((path) => !path.startsWith('//'));
    return { paths, calls: [], styles: [] };
  }
  if (PREPROCESSED_STYLE_RE.test(ext)) return { paths: [], calls: [], styles: sassImports(source) };
  const code = withoutComments(source, false);

  // Text in JSX can look like the start of a comment or a string, and hide what follows. So
  // the source as it is counts too: one import too many is better than one that is missed.
  const paths = [source, code].flatMap((text) => allOf(text, FROM_RE, SIDE_EFFECT_RE, CALL_RE));
  if (layout) paths.push(layout);
  let styles: string[] = [];
  if (/^\.(?:vue|svelte|astro)$/.test(ext)) {
    // A path from the top is a file in `public/`, unless the project has it.
    paths.push(...allOf(source, BLOCK_SRC_RE).filter((path) => ext === '.vue' || /^\/?(?:\.|~|@|src\/)/.test(path)));
    styles = [...source.matchAll(SASS_BLOCK_RE)].flatMap((match) => sassImports(match[1]!));
  }
  // Styles of a component.
  paths.push(...allOf(source, CSS_IMPORT_RE).filter((path) => path.endsWith('.css') && !path.startsWith('//')));

  const plain = new Set([...code.matchAll(CALL_RE)].map((match) => match.index));
  const calls = [...code.matchAll(ANY_CALL_RE)]
    .filter((match) => !plain.has(match.index))
    .map((match) => wholeCall(code, match.index, match.index + match[0].length));
  for (const match of code.matchAll(URL_RE)) {
    const call = wholeCall(code, match.index, match.index + match[0].length);
    if (BESIDE_THIS_FILE_RE.test(call)) calls.push(call.replace(BESIDE_THIS_FILE_RE, ')'));
  }
  return { paths, calls, styles };
}

/** Names of the stylesheets that a Sass, Less or Stylus file loads. */
function sassImports(source: string): string[] {
  return [...withoutComments(source, false).matchAll(SASS_IMPORT_RE)]
    .flatMap(([, names, quoted]) => (quoted ? allOf(names!, /(['"])([^'"\n]+)\1/g) : [names!.trim()]))
    .filter((name) => !/^(?:sass:|(?:https?:)?\/\/|url\()/.test(name));
}

/** The files that a name in a stylesheet can mean. Settings can add folders, so the usual ones count too. */
function sassFiles(name: string, fromDir: string, projectDir?: string): string[] {
  const path = name.replace(/^~(?=[^/])/, '');
  const [, folder = '', last = ''] = /^(.*\/)?([^/]*)$/.exec(path) ?? [];
  const files = ['', '_'].flatMap((start) => [
    `${folder}${start}${last}`,
    ...STYLE_EXTENSIONS.flatMap((ext) => [`${folder}${start}${last}${ext}`, `${path}/${start}index${ext}`]),
  ]);
  const top = projectDir ? resolve(projectDir) : fromDir;
  return [fromDir, top, join(top, 'src'), join(top, 'styles'), join(top, 'src', 'styles')]
    .flatMap((dir) => files.map((file) => resolve(dir, file)))
    .filter((file) => existsSync(file) && !isDirectory(file));
}

/** The call that starts at `start`, up to the bracket that closes the one before `inside`. */
function wholeCall(code: string, start: number, inside: number): string {
  let end = inside;
  for (let open = 1; open > 0 && end < code.length; end++) {
    if (code[end] === '(') open++;
    else if (code[end] === ')') open--;
  }
  return code.slice(start, end);
}

/**
 * Every file that a call such as `import(`./texts/${language}.json`)` can mean: a bundler
 * packs them all. Nothing when the call does not name a folder.
 */
function filesOfCall(call: string, fromDir: string): string[] {
  const [, folder, rest] =
    /^(?:import|require|new\s+URL)\s*\(\s*[`'"](\.{1,2}\/(?:[^`'"$]*\/)?)([\s\S]*)$/.exec(call) ?? [];
  if (!folder) return [];
  const suffix = /[}'"]([^}'"`$/]*)[`'"]\s*\)$/.exec(rest!)?.[1] ?? '';
  return filesBelow(resolve(fromDir, folder)).filter((file) => file.endsWith(suffix));
}

/** Every file in `folder` and the folders in it. */
export function filesBelow(folder: string): string[] {
  const files: string[] = [];
  const open = [folder];
  while (open.length > 0 && files.length <= DEPENDENCY_GRAPH_FILE_CAP) {
    const dir = open.pop()!;
    if (!isDirectory(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) open.push(join(dir, entry.name));
      else files.push(join(dir, entry.name));
    }
  }
  return files;
}

/**
 * What an Astro page can show through `astro:content`: the collections, and what their posts import.
 * Undefined when the config does not say where the posts are.
 */
function astroContent(projectDir: string): string[] | undefined {
  const src = join(resolve(projectDir), 'src');
  const configs = ['content.config', 'live.config', 'content/config']
    .flatMap((name) => ['.ts', '.js', '.mjs', '.mts'].map((ext) => join(src, name + ext)))
    .filter((file) => existsSync(file));
  const files = [...configs];
  const folders = [join(src, 'content')];
  for (const config of configs) {
    const code = withoutComments(readSource(config) ?? '', false);
    const bases = code.match(/\bbase\s*:\s*['"]/g)?.length ?? 0;
    if (bases < (code.match(/\bglob\s*\(/g)?.length ?? 0) || /\bbase\s*(?::\s*[^'"\s]|[,}])/.test(code)) {
      return undefined;
    }
    for (const [, , path] of code.matchAll(/(['"])([^'"\n]+)\1/g)) {
      const target = resolve(projectDir, path!);
      if (isDirectory(target)) folders.push(target);
      else if (existsSync(target)) files.push(target);
    }
  }
  // Pictures stay out: a page can show one that no import names.
  const posts = folders.flatMap(filesBelow).filter((file) => /\.(?:mdx?|markdown|mdoc|[jt]sx?|json|ya?ml|toml|csv)$/i.test(file));
  return [...new Set([...files, ...posts])];
}

interface Imports {
  files: string[];
  /** Specifiers that led nowhere. */
  missing: string[];
  /** The file can load others that it does not name. */
  readsFiles: boolean;
  /** Folders with packages of this repository that the file uses. */
  packages: string[];
  /** Names of everything it imports from outside the project. */
  external: string[];
}

function readImports(filePath: string, projectDir?: string): Imports {
  const files = new Set<string>();
  const missing = new Set<string>();
  const packages = new Set<string>();
  const external = new Set<string>();
  const source = readSource(filePath);
  let readsFiles = false;
  if (source !== null) {
    const fromDir = dirname(filePath);
    const aliases = loadAliasConfig(projectDir);
    const { paths, calls, styles } = readSpecifiers(source, filePath);
    readsFiles = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i.test(filePath) && READS_FILES_CODE_RE.test(source);
    const addPackage = (specifier: string): void => {
      external.add(specifier);
      const folder = workspaceFolder(specifier, fromDir);
      if (folder) packages.add(folder);
    };
    for (const written of paths) {
      // `./icon.svg?react` is that file.
      const specifier = written.replace(/(?<=.)\?.*$/, '');
      if (projectDir && specifier === 'astro:content') {
        const content = astroContent(projectDir);
        for (const file of content ?? []) files.add(file);
        readsFiles ||= !content;
        continue;
      }
      const found =
        resolveImportPath(specifier, fromDir, projectDir, aliases) ??
        (projectDir && specifier === 'astro:actions'
          ? resolveCandidateFile(join(resolve(projectDir), 'src', 'actions'))
          : null) ??
        // In a stylesheet, `@import 'reset.css'` is the file beside it.
        ((specifier.endsWith('.css') || extname(filePath) === '.css') && !specifier.includes(':')
          ? resolveCandidateFile(resolve(fromDir, specifier))
          : null);
      readsFiles ||= READS_FILES_RE.test(specifier) || isGenerated(specifier, aliases);
      if (found) files.add(found);
      else if (!isPackage(specifier, fromDir)) missing.add(specifier);
      else addPackage(specifier);
    }
    for (const name of styles) {
      const found = sassFiles(name, fromDir, projectDir);
      const inAlias = found.length === 0 && resolveImportPath(name, fromDir, projectDir, aliases);
      if (inAlias) found.push(inAlias);
      for (const file of found) files.add(file);
      if (found.length > 0) continue;
      if (isPackage(name.replace(/^~(?=[^/])/, ''), fromDir)) addPackage(name.replace(/^~/, ''));
      else missing.add(name);
    }
    for (const call of calls) {
      const isUrl = call.startsWith('new');
      const named = isUrl && /\(\s*(['"`])([^'"`$]+)\1\s*\)$/.exec(call)?.[2];
      const one = named && resolveCandidateFile(resolve(fromDir, named));
      const found = one ? [one] : filesOfCall(call, fromDir);
      for (const file of found) files.add(file);
      if (found.length > 0) continue;
      if (isUrl) readsFiles = true;
      else missing.add(call.length > 80 ? `${call.slice(0, 80)}…` : call);
    }
  }
  return { files: [...files], missing: [...missing], readsFiles, packages: [...packages], external: [...external] };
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

/** Names of everything that `filePath` imports from outside the project. */
export function externalImports(filePath: string, projectDir?: string): string[] {
  return readImports(filePath, projectDir).external;
}

/** The text of a file without its comments, or nothing when it cannot be read. */
export function codeOf(filePath: string): string {
  return withoutComments(readSource(filePath) ?? '', /\.(?:css|html?)$/i.test(filePath));
}

/** Files of the project that `filePath` names in a string, such as `css: ['~/main.css']` in a config. */
export function namedFiles(filePath: string, projectDir: string): string[] {
  const code = withoutComments(readSource(filePath) ?? '', false);
  return [...code.matchAll(/(['"`])([^'"`\s${}*]+\.\w+)\1/g)]
    .map(([, , path]) => resolveImportPath(path!, resolve(projectDir), projectDir) ?? resolveCandidateFile(resolve(projectDir, path!)))
    .filter((file) => file !== null);
}

/** Forward import map, and what it cannot say: which files a page loads without naming them. */
export class DependencyGraph extends Map<string, Set<string>> {
  /** The walk stopped at {@link DEPENDENCY_GRAPH_FILE_CAP}. */
  truncated = false;
  /** Files that can load any other file. */
  readonly readsFiles = new Set<string>();
  /** Files that use packages of this repository, with the folders of those packages. */
  readonly packages = new Map<string, string[]>();
}

/** @param isBorder - Files that are part of the graph but whose imports are not */
export function buildDependencyGraph(
  entryFiles: string[],
  projectDir: string,
  isBorder: (file: string) => boolean = () => false,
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
    const { files: imports, readsFiles, packages } = readImports(current, projectDir);
    graph.set(current, new Set(imports));
    if (readsFiles) graph.readsFiles.add(current);
    if (packages.length > 0) graph.packages.set(current, packages);

    // Add unvisited imports to the queue
    for (const imp of imports) {
      if (!visited.has(imp) && !isBorder(imp)) {
        visited.add(imp);
        queue.push(imp);
      }
    }
  }

  return graph;
}

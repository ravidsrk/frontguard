/**
 * Route-to-file resolver and change-impact analysis for Frontguard.
 *
 * Maps routes to their source file entry points across multiple frameworks
 * (Next.js, Remix, SvelteKit, Nuxt, Astro), detects changed files via Git, and
 * determines which routes are affected by a set of file changes using
 * transitive dependency analysis.
 *
 * @module graph/resolver
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, relative, basename, extname, sep } from 'node:path';
import { gitLines } from '../utils/git.js';
import { logger } from '../utils/logger.js';
import { baseFolder, isInFolder } from '../discovery/story-url.js';
import type { Route } from '../core/types.js';
import {
  DEPENDENCY_GRAPH_FILE_CAP,
  DependencyGraph,
  MARKDOWN_RE,
  PREPROCESSED_STYLE_RE,
  unresolvedImports,
} from './parser.js';
import { type Framework, nuxtFolders } from './app.js';
import { isHarmless } from './harmless.js';
import { pinnedDiffBase, pushedFromCommit } from './diff-base.js';
import {
  FolderReader,
  nextAppFiles,
  pageFiles,
  remixFiles,
  routeSegments,
  svelteKitFiles,
} from './route-files.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Files whose changes affect ALL routes (global impact).
 * Matched against the basename or relative path of a changed file.
 */
const GLOBAL_IMPACT_PATTERNS = [
  // Config files
  'package.json',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'npm-shrinkwrap.json',
  'bun.lock',
  'bun.lockb',
  'deno.lock',
  'next.config.js',
  'next.config.mjs',
  'next.config.ts',
  'vite.config.ts',
  'vite.config.js',
  'svelte.config.js',
  'nuxt.config.ts',
  'nuxt.config.js',
  'remix.config.js',
  'remix.config.ts',
  'tailwind.config.js',
  'tailwind.config.ts',
  'tailwind.config.cjs',
  'postcss.config.js',
  'postcss.config.cjs',
  'postcss.config.mjs',
  'tsconfig.json',
  'jsconfig.json',
  // Global styles
  'globals.css',
  'global.css',
  'app.css',
  'index.css',
  'styles/globals.css',
  'styles/global.css',
  'src/styles/globals.css',
  'src/app/globals.css',
  'src/index.css',
  // Theme files
  'theme.ts',
  'theme.js',
  'theme.css',
  'variables.css',
  'tokens.css',
];

/** File extensions for route entry points across frameworks. */
const px = ['.tsx', '.jsx', '.ts', '.js', '.vue', '.svelte'];

// ---------------------------------------------------------------------------
// Framework Detection
// ---------------------------------------------------------------------------

type FrameworkType = 'nextjs-app' | 'nextjs-pages' | 'remix' | 'sveltekit' | 'nuxt' | 'generic';

/** Astro names its pages the way the Pages Router does. */
const ROUTE_RULES: Record<Framework, FrameworkType[]> = {
  next: ['nextjs-app', 'nextjs-pages'],
  nuxt: ['nuxt'],
  sveltekit: ['sveltekit'],
  astro: ['nextjs-pages'],
  remix: ['remix'],
};

/**
 * Detects the frontend framework in use by checking for characteristic
 * directory structures.
 */
function detectFramework(proj: string): FrameworkType[] {
  const frameworks: FrameworkType[] = [];

  // Next.js App Router
  if (
    existsSync(join(proj, 'app')) ||
    existsSync(join(proj, 'src', 'app'))
  ) {
    frameworks.push('nextjs-app');
  }

  // Next.js Pages Router
  if (
    existsSync(join(proj, 'pages')) ||
    existsSync(join(proj, 'src', 'pages'))
  ) {
    frameworks.push('nextjs-pages');
  }

  // Remix
  if (existsSync(join(proj, 'app', 'routes'))) {
    frameworks.push('remix');
  }

  // SvelteKit
  if (existsSync(join(proj, 'src', 'routes'))) {
    frameworks.push('sveltekit');
  }

  // Nuxt
  if (
    existsSync(join(proj, 'pages')) &&
    (existsSync(join(proj, 'nuxt.config.ts')) ||
      existsSync(join(proj, 'nuxt.config.js')))
  ) {
    frameworks.push('nuxt');
  }

  if (frameworks.length === 0) {
    frameworks.push('generic');
  }

  return frameworks;
}

// ---------------------------------------------------------------------------
// Route → File Mapping
// ---------------------------------------------------------------------------

/** The files of `names` in `dir`, with any of the route extensions. */
function withExtensions(dir: string, ...names: string[]): string[] {
  return names.flatMap((name) => px.map((ext) => join(dir, `${name}${ext}`)));
}

/** The page behind a route and the files around it, for every framework that has one. */
function getRouteFiles(rpath: string, proj: string, reader: FolderReader, frameworks: FrameworkType[]): string[] {
  const segments = routeSegments(rpath);
  const files: string[] = [];
  /** Adds the page, and what wraps every page. Without a page the route stays unknown. */
  const add = (page: string[], ...shared: string[]): void => {
    if (page.length > 0) files.push(...page, ...shared);
  };

  for (const framework of frameworks) {
    switch (framework) {
      case 'nextjs-app':
        for (const dir of ['app', 'src/app']) add(nextAppFiles(reader, join(proj, dir), segments));
        break;

      case 'nextjs-pages':
        for (const dir of ['pages', 'src/pages']) {
          const pagesDir = join(proj, dir);
          add(pageFiles(reader, pagesDir, segments), ...withExtensions(pagesDir, '_app', '_document'));
        }
        break;

      case 'remix':
        add(
          remixFiles(reader, join(proj, 'app', 'routes'), segments),
          ...withExtensions(join(proj, 'app'), 'root'),
        );
        break;

      case 'sveltekit':
        add(svelteKitFiles(reader, join(proj, 'src', 'routes'), segments));
        break;

      case 'nuxt':
        for (const dir of nuxtFolders(proj)) {
          add(pageFiles(reader, join(proj, dir, 'pages'), segments));
        }
        // A page picks its layout by name, so any of them may be the one.
        for (const dir of files.length > 0 ? nuxtFolders(proj) : []) {
          const layouts = join(proj, dir, 'layouts');
          files.push(
            ...reader.read(layouts).files.map((file) => join(layouts, file)),
            join(proj, dir, 'app.vue'),
            join(proj, dir, 'error.vue'),
          );
        }
        break;

      default:
        for (const dir of ['src/views', 'views']) add(pageFiles(reader, join(proj, dir), segments));
    }
  }

  return files;
}

/**
 * Maps each route to its entry file(s) on disk.
 *
 * For each route, finds the page by the framework's own naming rules, together
 * with the layouts around it. A route whose page is not found has an empty array,
 * even when a layout exists, and is then always included as a safety fallback.
 *
 * @param routes     - Routes to map
 * @param projectDir - Project root directory
 * @param baseUrl    - Address of the app. Its path is often a setting and not a folder in the project
 * @param framework - What makes the pages. Without it, the folders of the project tell
 * @returns Map from route path to array of existing entry file paths
 */
export function mapRoutesToFiles(
  routes: Route[],
  proj: string,
  baseUrl = 'http://localhost',
  framework?: Framework,
): Map<string, string[]> {
  const folder = baseFolder(baseUrl);
  const routeFileMap = new Map<string, string[]>();
  const frameworks = framework ? ROUTE_RULES[framework] : detectFramework(proj);

  logger.debug(`Detected framework(s): ${frameworks.join(', ')}`);
  const reader = new FolderReader();

  for (const route of routes) {
    // `/shop/cart` can be `app/cart`, with a base path in the settings, or `app/shop/cart`.
    const within = isInFolder(route.path, folder) ? route.path.slice(folder.length) : route.path;
    const existing = [...new Set([within, folder + within, route.path])]
      .flatMap((path) => getRouteFiles(path.replaceAll('%20', ' '), proj, reader, frameworks))
      .filter((c) => existsSync(c));
    const unique = [...new Set(existing)];

    routeFileMap.set(route.path, unique);

    if (unique.length > 0) {
      logger.debug(`Route ${route.path} → ${unique.length} file(s)`);
    } else {
      logger.debug(`Route ${route.path} → no files found (will always be included)`);
    }
  }

  return routeFileMap;
}

// ---------------------------------------------------------------------------
// Git Change Detection
// ---------------------------------------------------------------------------

/** Changed paths, from the top folder of the repository. `-z` keeps names with spaces or accents as they are. */
function gitDiff(proj: string, ...args: string[]): string[] | null {
  return gitLines(proj, ['-c', 'diff.relative=false', 'diff', '--name-only', '--no-renames', '-z', ...args, '--']);
}

export interface ChangedPaths {
  present: string[];
  removed: string[];
  /**
   * Set when `FRONTGUARD_DIFF_BASE` is set but git cannot compare it.
   * Callers render every route. An empty successful diff does not set this.
   */
  pinnedDiffError?: string;
  /** Set when there is no commit to compare with. Callers render every route. */
  unknownBase?: string;
}

/**
 * The branch this work goes into: the pull request's target, or else the default
 * branch. Null when none of the usual names exists here.
 */
function findBaseBranch(proj: string, env: NodeJS.ProcessEnv): string | null {
  const exists = (ref: string): boolean =>
    gitLines(proj, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) !== null;
  const target = env.GITHUB_BASE_REF?.trim();
  if (target) {
    if (exists(`origin/${target}`)) return `origin/${target}`;
    // GitHub checks a pull request out as a merge. Its first parent is the target branch.
    if (exists('HEAD^2')) return 'HEAD^1';
  }
  for (const ref of ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']) {
    if (exists(ref)) return ref;
  }
  return null;
}

/** True on the default branch, and on a commit without a branch. */
function isOnBaseBranch(proj: string, env: NodeJS.ProcessEnv): boolean {
  const nameOf = (ref: string): string | undefined => gitLines(proj, ['rev-parse', '--abbrev-ref', ref])?.[0];
  const base = findBaseBranch(proj, env);
  const current = nameOf('HEAD');
  return current === 'HEAD' || (base !== null && nameOf(base)?.replace(/^origin\//, '') === current);
}

/**
 * Detects every file that differs from the base branch.
 *
 * 1. Committed: `<base>...HEAD`. The base is `FRONTGUARD_DIFF_BASE` when that is set,
 *    otherwise the pull request's target or the default branch.
 * 2. When that is empty in a push run, it is what the push brought. On the base branch
 *    itself nothing else says what to compare with.
 * 3. On top of either: files changed but not committed, and new files git does not track.
 *
 * A base that git cannot compare is reported, because an incomplete list would skip
 * pages that did change. Missing paths are returned separately so that a deletion is
 * not treated as "no change".
 *
 * @param projectDir - Project root directory (must be inside a git repo)
 * @returns Absolute paths that still exist, and absolute paths that were removed
 */
export function getChangedPaths(
  proj: string,
  env: NodeJS.ProcessEnv = process.env,
): ChangedPaths {
  const resolvedDir = resolve(proj);
  const pinnedBase = pinnedDiffBase(env);
  const unknown = (why: string): ChangedPaths => ({
    present: [],
    removed: [],
    unknownBase: `${why}; rendering all routes`,
  });

  const hasCommits = gitLines(resolvedDir, ['rev-parse', '--verify', '--quiet', 'HEAD']) !== null;
  let committed: string[] = [];
  if (pinnedBase) {
    const pinnedFiles = gitDiff(resolvedDir, `${pinnedBase}...HEAD`);
    if (pinnedFiles === null) {
      const pinnedDiffError = `FRONTGUARD_DIFF_BASE ${pinnedBase} could not be compared; rendering all routes`;
      return { present: [], removed: [], pinnedDiffError };
    }
    committed = pinnedFiles;
  } else if (hasCommits) {
    const base = findBaseBranch(resolvedDir, env);
    const branchFiles = base && gitDiff(resolvedDir, `${base}...HEAD`);
    if (branchFiles) committed = branchFiles;
    // A clone that was cut off looks like a repository with one commit, and that commit can have changes.
    else if (!base && gitLines(resolvedDir, ['rev-parse', '--is-shallow-repository'])?.[0] === 'true') {
      return unknown('this checkout does not have the history to compare with (in GitHub Actions, set fetch-depth: 0)');
    }
    // One commit and no other branch: only the working tree can differ.
    else if (base || gitLines(resolvedDir, ['rev-parse', '--verify', '--quiet', 'HEAD~1'])) {
      return unknown(base ? `could not compare with ${base}` : 'found no base branch to compare with');
    }
  }

  if (committed.length === 0 && hasCommits && !pinnedBase) {
    const pushedFrom = pushedFromCommit(resolvedDir, env);
    const pushed = pushedFrom && gitDiff(resolvedDir, pushedFrom, 'HEAD');
    if (pushed) committed = pushed;
    else if (pushedFrom) return unknown('this checkout does not have the commit to compare with');
    // Nobody knows which of its commits the baselines have. Work that starts on another branch has only its own changes.
    else if (isOnBaseBranch(resolvedDir, env)) return unknown('this is the branch that others are compared with');
  }

  // Before the first commit, everything that was staged is a change.
  const uncommitted = gitDiff(resolvedDir, hasCommits ? 'HEAD' : '--cached') ?? [];
  // An app in a monorepo runs from its own folder, and a change to a package beside it counts too.
  const top = resolve(resolvedDir, gitLines(resolvedDir, ['rev-parse', '--show-cdup'])?.[0] ?? '');
  const untracked = (gitLines(top, ['ls-files', '--others', '--exclude-standard', '-z']) ?? [])
    .filter((path) => !isHarmless(resolve(top, path), resolvedDir));

  const present: string[] = [];
  const removed: string[] = [];
  for (const relPath of new Set([...committed, ...uncommitted, ...untracked])) {
    const absPath = resolve(top, relPath);
    if (existsSync(absPath)) present.push(absPath);
    else removed.push(absPath);
  }

  logger.debug(`Git detected ${present.length} changed file(s), ${removed.length} removed`);
  return { present, removed };
}

/** Existing changed files. Deletions are omitted; use {@link getChangedPaths} to see them. */
export function getChangedFiles(
  proj: string,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return getChangedPaths(proj, env).present;
}

const STATIC_ASSET_EXTENSIONS = new Set([
  '.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.bmp',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
]);

const SOURCE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs', '.vue', '.svelte', '.astro', '.css',
]);

function toProjectRelative(filePath: string, proj: string): string {
  return relative(resolve(proj), resolve(filePath)).split(sep).join('/');
}

/** Without the way up to a file outside the project, `..` would count as a hidden folder. */
const withoutWayUp = (relativePath: string): string => relativePath.replace(/^(?:\.\.\/)+/, '');

/** Public and static directories are addressed by URL, which the import graph does not record. */
function isPublicOrStaticAsset(relativePath: string): boolean {
  return /^(?:public|static)(?:\/|$)/.test(relativePath)
    || /\/(?:public|static)\//.test(relativePath);
}

/** The first file of the graph that names the picture in text, such as `url(a.png)`, and not in an import. */
function namesPicture(graph: Map<string, Set<string>>, picture: string): string | undefined {
  const name = basename(picture);
  const names = [name, encodeURI(name), encodeURIComponent(name)];
  return [...graph.keys()].find((file) => {
    if (graph.get(file)!.has(resolve(picture)) || !existsSync(file)) return false;
    const text = readFileSync(file, 'utf-8');
    return names.some((written) => text.includes(written));
  });
}

function graphImports(graph: Map<string, Set<string>>, filePath: string): boolean {
  const abs = resolve(filePath);
  for (const deps of graph.values()) {
    if (deps.has(abs) || deps.has(filePath)) return true;
  }
  return false;
}

/**
 * Why a changed set cannot prove which routes to skip.
 *
 * Returns null when the import graph is complete enough to scope the run.
 * A string means every route must be rendered, and the string is the user-facing reason.
 *
 * Policy:
 * - A removed path has no reverse edges left to walk.
 * - A file under `public/` or `static/` can be referenced by URL (`src`, CSS `url()`)
 *   without an import edge. An image or font that no parsed import names is the same gap.
 * - An import that does not resolve, in any source file the walk already opened,
 *   means the graph dropped an edge. That includes route entries, changed files, and
 *   unchanged intermediate files recorded as graph keys. A bare name counts too when
 *   no package.json declares it: it can be an alias that only the bundler knows.
 * - A walk that hit the file cap is not a complete graph.
 * - Any other changed file that the graph never met can be anything: data that a page reads, `.env`, a patch
 *   for a package. Only the files that `harmless.ts` lists are known to do nothing.
 */
export function incompleteAnalysisReason(input: {
  changedFiles: string[];
  removedFiles: string[];
  graph: Map<string, Set<string>>;
  entryFiles: string[];
  projectDir: string;
}): string | null {
  if (input.graph instanceof DependencyGraph && input.graph.truncated) {
    return `dependency graph truncated at ${DEPENDENCY_GRAPH_FILE_CAP} files — rendering all routes`;
  }

  if (input.removedFiles.length > 0) {
    const sample = input.removedFiles
      .slice(0, 3)
      .map((file) => toProjectRelative(file, input.projectDir))
      .join(', ');
    return `removed file(s) cannot be traced (${sample}) — rendering all routes`;
  }

  for (const file of input.changedFiles) {
    const relative = toProjectRelative(file, input.projectDir);
    const extension = extname(file).toLowerCase();
    const publicAsset = isPublicOrStaticAsset(withoutWayUp(relative));
    const unimportedAsset = STATIC_ASSET_EXTENSIONS.has(extension)
      && (!graphImports(input.graph, file) || namesPicture(input.graph, file) !== undefined);
    if (publicAsset || unimportedAsset) {
      return `untraced static asset ${relative} — rendering all routes`;
    }
  }

  const sources = new Set<string>();
  const changed = input.changedFiles.filter((file) => !isHarmless(file, input.projectDir));
  for (const file of [...input.entryFiles, ...changed, ...input.graph.keys()]) {
    if (!SOURCE_EXTENSIONS.has(extname(file).toLowerCase()) && !MARKDOWN_RE.test(file) && !PREPROCESSED_STYLE_RE.test(file)) continue;
    if (!existsSync(file)) continue;
    sources.add(resolve(file));
  }
  for (const file of sources) {
    const missing = unresolvedImports(file, input.projectDir);
    if (missing.length === 0) continue;
    return `unresolved import ${missing[0]} in ${toProjectRelative(file, input.projectDir)} — rendering all routes`;
  }

  // The graph is the only proof. A file that it does not have can be anything.
  const known = new Set([...input.graph.keys(), ...input.entryFiles.map((file) => resolve(file))]);
  for (const deps of input.graph.values()) for (const dep of deps) known.add(dep);
  for (const file of input.changedFiles) {
    if (known.has(resolve(file)) || isHarmless(file, input.projectDir) || isGlobalImpactFile(file, input.projectDir)) continue;
    return `no page is known to use ${toProjectRelative(file, input.projectDir)}, which changed — rendering all routes`;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Impact Analysis
// ---------------------------------------------------------------------------

/**
 * Checks if a file path matches a global-impact pattern.
 * Returns the matched pattern name, or null if no match.
 */
function isGlobalImpactFile(filePath: string, proj: string): string | null {
  const relative = toProjectRelative(filePath, proj);

  const fileBasename = basename(filePath);

  // Check exact matches against known global-impact patterns
  for (const pattern of GLOBAL_IMPACT_PATTERNS) {
    if (relative === pattern || fileBasename === pattern) {
      return pattern;
    }
  }

  // Wildcard match: any tailwind.config.* or *.config.* file
  if (
    fileBasename.startsWith('tailwind.config') ||
    fileBasename.startsWith('postcss.config') ||
    fileBasename.match(/^[a-z]+\.config\.[a-z]+$|^[jt]sconfig\..*json$/)
  ) {
    return fileBasename;
  }

  return null;
}

/**
 * Builds a reverse dependency map from a forward edge map.
 * Forward: A → {B, C} means "A imports B and C"
 * Reverse: B → {A} means "B is imported by A"
 */
function buildReverseGraph(
  graph: Map<string, Set<string>>,
): Map<string, Set<string>> {
  const reverse = new Map<string, Set<string>>();

  for (const [file, deps] of graph) {
    for (const dep of deps) {
      if (!reverse.has(dep)) {
        reverse.set(dep, new Set());
      }
      reverse.get(dep)!.add(file);
    }
  }

  return reverse;
}

/**
 * Finds all files that transitively depend on a given file.
 * Uses BFS through the reverse dependency graph.
 */
function getTransitiveDependents(
  file: string,
  reverseGraph: Map<string, Set<string>>,
): Set<string> {
  const affected = new Set<string>();
  const queue = [file];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (affected.has(current)) continue;
    affected.add(current);

    const dependents = reverseGraph.get(current);
    if (dependents) {
      for (const dep of dependents) {
        if (!affected.has(dep)) queue.push(dep);
      }
    }
  }

  return affected;
}

/**
 * Filters routes to only those affected by changed files, using the
 * dependency graph for transitive impact analysis.
 *
 * Special cases that cause ALL routes to be affected:
 * - Global CSS changes (globals.css, tailwind config, theme files)
 * - Package manifest/lock file changes
 * - Build config changes (next.config, vite.config, etc.)
 * - Any *.config.* file change
 *
 * Routes with no file mapping are always included (safe default).
 *
 * @param routes       - All discovered routes
 * @param changedFiles - Files that changed (absolute paths)
 * @param graph        - Forward edge map: file → set of files it imports
 * @param routeFileMap - Route path → entry file paths mapping
 * @returns Filtered array of affected routes
 */
export function filterAffectedRoutes(
  routes: Route[],
  changedFiles: string[],
  graph: Map<string, Set<string>>,
  routeFileMap: Map<string, string[]>,
): Route[] {
  const proj = process.cwd();

  // Check for global impact files first — if any match, ALL routes are affected
  for (const file of changedFiles) {
    if (!graph.has(file) && isHarmless(file, proj)) continue;
    const globalPattern = isGlobalImpactFile(file, proj);
    if (globalPattern) {
      logger.info(
        `Global impact file changed: ${globalPattern} — all routes affected`,
      );
      return [...routes];
    }
  }

  // Build reverse dependency graph
  const reverseGraph = buildReverseGraph(graph);

  // Find ALL transitively affected files
  const allAffected = new Set<string>();
  for (const changedFile of changedFiles) {
    allAffected.add(changedFile);
    const dependents = getTransitiveDependents(changedFile, reverseGraph);
    for (const dep of dependents) allAffected.add(dep);
  }
  // A file that reads others may read the changed one. A package of this repository may use it.
  if (graph instanceof DependencyGraph && changedFiles.length > 0) {
    const inPackages = (folders: string[]): boolean =>
      changedFiles.some((file) => !file.startsWith(proj + sep) || folders.some((dir) => file.startsWith(dir + sep)));
    const unsure = [...graph.readsFiles, ...[...graph.packages].filter(([, dirs]) => inPackages(dirs)).map(([file]) => file)];
    for (const file of unsure) for (const dep of getTransitiveDependents(file, reverseGraph)) allAffected.add(dep);
  }

  // Determine which routes are affected
  const affected: Route[] = [];

  for (const route of routes) {
    const entryFiles = routeFileMap.get(route.path);

    // No file mapping → include route (safe default — never miss a regression)
    if (!entryFiles || entryFiles.length === 0) {
      affected.push(route);
      continue;
    }

    // Check if any of the route's entry files are in the affected set
    if (entryFiles.some((file) => allAffected.has(file))) {
      affected.push(route);
    }
  }

  return affected;
}

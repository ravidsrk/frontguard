/**
 * Route discovery via filesystem analysis.
 *
 * Detects popular frameworks (Next.js, Remix, SvelteKit, Nuxt) by checking
 * for characteristic config files and directory structures, then extracts
 * static routes from their file-based routing conventions.
 *
 * Dynamic segments like `[id]` and `[...slug]` are skipped with a warning
 * since they require runtime parameters that can't be inferred from the
 * filesystem alone.
 *
 * @module discovery/filesystem
 */

import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, join, relative, parse as parsePath } from 'node:path';
import type { Route } from '../core/types.js';
import { buildConfigs, nuxtFolders, routesFollowNames } from '../graph/app.js';
import { codeOf } from '../graph/parser.js';
import { remixRouteParts } from '../graph/route-files.js';
import { logger } from '../utils/logger.js';

/** Supported framework identifiers */
type Framework = 'nextjs-app' | 'nextjs-pages' | 'remix' | 'sveltekit' | 'nuxt';

/** File extensions that represent page/route files */
const px = ['tsx', 'jsx', 'ts', 'js', 'vue', 'svelte', 'mdx', 'md'];
/** For Next.js the last two are pages only when `pageExtensions` names them. */
const NEXT_EXTENSIONS = ['tsx', 'jsx', 'ts', 'js'];

/**
 * Files that are framework internals, not renderable pages.
 * Checked against the filename stem (without extension).
 */
const SKIP_FILES = new Set([
  '_app', '_document', '_error', '_middleware',
  'layout', 'loading', 'error', 'not-found', 'template', 'default',
  'global-error', 'route', 'middleware',
]);

/**
 * Directories to skip where every file is a page (Next.js Pages Router, Remix,
 * Nuxt), because they usually hold code that pages share.
 */
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.next', '.nuxt', '.svelte-kit',
  'dist', 'build', '__tests__', '__mocks__', 'api',
  'components', 'lib', 'utils', 'hooks', 'styles',
]);

/**
 * Whether a folder holds no pages. In the App Router and in SvelteKit only
 * `page` and `+page` files are pages, so `docs/api` and `docs/hooks` are normal
 * parts of an address there.
 */
function isSkippedDir(name: string, framework: Framework, atRoot: boolean): boolean {
  if (framework === 'nextjs-app') return name.startsWith('_') || name === 'node_modules';
  if (framework === 'sveltekit') return name === 'node_modules' || name.startsWith('__');
  // Only `pages/api` is an API folder. `pages/docs/api` has pages.
  if (framework === 'nextjs-pages' && name === 'api') return atRoot;
  return SKIP_DIRS.has(name);
}

/**
 * Checks if a filename or directory name contains a dynamic segment.
 *
 * Matches patterns used by common frameworks:
 * - Next.js / Nuxt: `[id]`, `[...slug]`, `[[...slug]]`
 * - Remix: `$param`, `($param)`, `concerts.$id`
 * - SvelteKit: `[slug]`, `[...rest]`
 */
function isDynamicSegment(name: string, framework: Framework): boolean {
  // `+page@[id].svelte` names the layout it uses.
  if (framework === 'sveltekit' && name.startsWith('+page')) return false;
  return (
    (framework === 'remix' && /(^|\.)\$/.test(name)) ||
    name.includes('[') ||    // Next.js, Nuxt, SvelteKit: [slug], [...slug]
    name.startsWith('$') ||  // Remix: $slug
    name.includes('($')      // Remix optional: ($param)
  );
}

/**
 * Checks if a glob pattern matches common config filenames for a framework.
 *
 * @param projectDir - Project root
 * @param baseName - Config file base name (e.g. 'next.config')
 * @returns true if any matching config file exists
 */
function hasConfigFile(proj: string, baseName: string): boolean {
  const extensions = ['.ts', '.js', '.mjs', '.cjs', '.mts'];
  return extensions.some((ext) => existsSync(join(proj, baseName + ext)));
}

interface RouteFolder {
  framework: Framework;
  routeDir: string;
  /** What the names of pages end in, when it is not the usual. */
  extensions?: string[];
}

/** The endings of a page in Next.js. Undefined when the config makes them up as it runs. */
function nextExtensions(proj: string): string[] | undefined {
  const config = buildConfigs(proj).find((file) => basename(file).startsWith('next.config.'));
  const code = config ? codeOf(config) : '';
  if (!/\bpageExtensions\b/.test(code)) return NEXT_EXTENSIONS;
  const list = /\bpageExtensions['"]?\s*:\s*\[([^\]]*)\]/.exec(code)?.[1];
  if (list === undefined || !/^(?:\s*(['"`])[\w.]+\1\s*,?)*\s*$/.test(list)) return undefined;
  return [...list.matchAll(/['"`]([\w.]+)['"`]/g)].map((match) => match[1]!);
}

/**
 * Detects which framework is being used based on config files and directory structure.
 *
 * Detection order (first match wins):
 * 1. Next.js — `next.config.*` + `app/` or `pages/`, also below `src/`. An app can use both routers.
 * 2. Remix, or React Router with `flatRoutes()` — `app/routes/`
 * 3. SvelteKit — `svelte.config.*` + `src/routes/`
 * 4. Nuxt — `nuxt.config.*` + `pages/`, or `app/pages/` as in Nuxt 4
 *
 * @param proj - Root directory of the project
 * @returns Every folder with routes, and the rules for the names in it
 */
function detectFramework(proj: string): RouteFolder[] {
  if (hasConfigFile(proj, 'next.config')) {
    const extensions = nextExtensions(proj);
    if (!extensions) {
      logger.info('pageExtensions in the Next.js config is not a plain list, so file names do not tell which files are pages');
      return [];
    }
    // Next.js looks into `src/` only when neither folder is at the top.
    const parent = ['', 'src'].find((dir) => ['app', 'pages'].some((name) => existsSync(join(proj, dir, name))));
    const found = parent === undefined ? [] : (['app', 'pages'] as const).flatMap((name) => {
      const dir = join(parent, name);
      if (!existsSync(join(proj, dir))) return [];
      logger.info(`Detected Next.js ${name === 'app' ? 'App' : 'Pages'} Router (${dir}/)`);
      return [{ framework: `nextjs-${name}` as const, routeDir: join(proj, dir), extensions }];
    });
    if (found.length > 0) return found;
  }

  const remixRoutesDir = join(proj, 'app', 'routes');
  if (routesFollowNames(proj) === false) {
    logger.info('app/routes.ts lists the routes, so file names do not tell their addresses');
    return [];
  }
  if (existsSync(remixRoutesDir)) {
    logger.info('Detected Remix (app/routes/)');
    return [{ framework: 'remix', routeDir: remixRoutesDir }];
  }

  // SvelteKit — svelte.config.* + src/routes/
  const hasSvelteConfig = hasConfigFile(proj, 'svelte.config');
  const svelteRoutesDir = join(proj, 'src', 'routes');
  if (hasSvelteConfig && existsSync(svelteRoutesDir)) {
    logger.info('Detected SvelteKit (src/routes/)');
    return [{ framework: 'sveltekit', routeDir: svelteRoutesDir }];
  }

  // Nuxt — nuxt.config.* + pages/
  const hasNuxtConfig = hasConfigFile(proj, 'nuxt.config');
  const nuxtPages = hasNuxtConfig ? nuxtFolders(proj).map((dir) => join(dir, 'pages')).filter((dir) => existsSync(join(proj, dir))) : [];
  if (nuxtPages.length > 0) {
    logger.info(`Detected Nuxt (${nuxtPages.join(', ')})`);
    return nuxtPages.map((dir) => ({ framework: 'nuxt', routeDir: join(proj, dir) }));
  }

  return [];
}

/**
 * Checks if a file should be treated as a route entry point for the given framework.
 *
 * - Next.js App Router: only `page.{tsx,jsx,ts,js}` files
 * - Next.js Pages Router: any page-extension file except internals
 * - Remix: any page-extension file except internals
 * - SvelteKit: only `+page.svelte` files, also with another layout (`+page@.svelte`)
 * - Nuxt: any `.vue` file except internals
 */
function isRouteFile(stem: string, ext: string, framework: Framework): boolean {
  switch (framework) {
    case 'nextjs-app':
      return stem === 'page';
    case 'nextjs-pages':
      return !SKIP_FILES.has(stem);
    case 'remix':
      return !SKIP_FILES.has(stem);
    case 'sveltekit':
      return /^\+page(?:@.*)?$/.test(stem);
    case 'nuxt':
      return ext === '.vue' && !SKIP_FILES.has(stem);
    default:
      return false;
  }
}

/**
 * Converts a relative file path to a URL route path based on framework conventions.
 *
 * @param relativePath - Path relative to the route directory
 * @param framework - Detected framework
 * @returns Normalized route path (e.g. `/checkout`, `/about`)
 */
export function filePathToRoute(relativePath: string, framework: Framework): string | null {
  // Normalize separators to forward slashes
  let rpath = relativePath.replace(/\\/g, '/');

  // Remove the file extension
  const { ext } = parsePath(rpath);
  rpath = rpath.slice(0, -ext.length);

  // Ignore Next.js parallel route slots (@slot) and intercepting routes ((.)x, (..)x, (...)x)
  if (/(^|\/)@[^/]+(\/|$)/.test(rpath) || /\(\.+[^)]*\)/.test(rpath)) {
    return null;
  }

  // Strip route groups like (marketing) or (auth)
  rpath = rpath.replace(/\([^/]+\)\/?/g, '');

  switch (framework) {
    case 'nextjs-app':
      // app/checkout/page.tsx → /checkout
      // app/page.tsx → /
      rpath = rpath.replace(/(?:\/|^)page$/, '');
      if (rpath === 'page') rpath = '';
      break;

    case 'nextjs-pages':
      // pages/checkout.tsx → /checkout
      // pages/index.tsx → /
      rpath = rpath.replace(/\/index$/, '');
      if (rpath === 'index') rpath = '';
      break;

    case 'remix': {
      // Remix uses `.` as path separator in flat routes
      // e.g., `about.tsx` → `/about`, `checkout.step-1.tsx` → `/checkout/step-1`
      // `_index.tsx` → `/`, `dashboard._index.tsx` → `/dashboard`, `_auth.login.tsx` → `/login`
      // `about/route.tsx` → `/about`, `concerts_.mine.tsx` → `/concerts/mine`
      const rawSegments = remixRouteParts(rpath + ext).map((seg) => seg.replace(/_$/, ''));
      const hasIndex = rawSegments.some((seg) => seg === 'index' || seg === '_index');
      const filtered = rawSegments.filter(
        (seg) => seg !== 'index' && seg !== '_index' && !seg.startsWith('_'),
      );
      if (filtered.length === 0 && !hasIndex) {
        return null;
      }
      rpath = filtered.join('/');
      break;
    }

    case 'sveltekit':
      // src/routes/checkout/+page.svelte → /checkout
      rpath = rpath.replace(/(?:\/|^)\+page(?:@.*)?$/, '');
      break;

    case 'nuxt':
      // pages/checkout.vue → /checkout
      // pages/index.vue → /
      rpath = rpath.replace(/\/index$/, '');
      if (rpath === 'index') rpath = '';
      break;
  }

  // Ensure leading slash
  rpath = '/' + rpath;

  // Normalize double slashes and trailing slash
  rpath = rpath.replace(/\/+/g, '/');
  if (rpath.length > 1 && rpath.endsWith('/')) {
    rpath = rpath.slice(0, -1);
  }

  return rpath;
}

export { filePathToRoute as fileToRoute };

/**
 * Recursively scans a directory for route files.
 *
 * @param dir - Current directory to scan
 * @param baseDir - Root route directory (for relative path calculation)
 * @param framework - Detected framework (determines which files are routes)
 * @param routes - Accumulator for discovered routes
 * @param dynamicWarnings - Set of dynamic segments already warned about
 * @param extensions - What the names of pages end in
 */
function scanDirectory(
  dir: string,
  baseDir: string,
  framework: Framework,
  routes: Route[],
  dw: Set<string>,
  extensions: readonly string[] = px,
  visitedDirs: Set<string> = new Set(),
): void {
  let realDir: string;
  try {
    realDir = realpathSync(dir);
  } catch {
    return;
  }
  if (visitedDirs.has(realDir)) return;
  visitedDirs.add(realDir);

  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }

  // In a Remix folder route only `route` is the page. The rest are its helpers.
  const folderRoute =
    framework === 'remix' &&
    dir !== baseDir &&
    entries.some((entry) => /^route\.[jt]sx?$/.test(entry));

  for (const entry of entries) {
    // Skip hidden files/dirs
    if (entry.startsWith('.')) continue;

    const fullPath = join(dir, entry);
    let stat;
    try {
      stat = statSync(fullPath);
    } catch {
      continue;
    }

    if (stat.isDirectory()) {
      // Skip known non-route directories
      if (folderRoute || isSkippedDir(entry, framework, dir === baseDir)) continue;

      // Skip dynamic segment directories with a warning
      if (isDynamicSegment(entry, framework)) {
        if (!dw.has(entry)) {
          dw.add(entry);
          logger.warn(
            `Skipping dynamic segment "${entry}" — ` +
              'add routes with parameters explicitly in your frontguard config'
          );
        }
        continue;
      }

      scanDirectory(fullPath, baseDir, framework, routes, dw, extensions, visitedDirs);
    } else if (stat.isFile()) {
      // `about.page.tsx` ends in `page.tsx` when the config says so.
      const ending = extensions.find((one) => entry.toLowerCase().endsWith(`.${one}`));
      if (!ending) continue;
      const stem = entry.slice(0, -ending.length - 1);
      if (folderRoute && stem !== 'route') continue;

      // Skip dynamic segment files
      if (isDynamicSegment(stem, framework)) {
        if (!dw.has(entry)) {
          dw.add(entry);
          logger.warn(
            `Skipping dynamic file "${entry}" — ` +
              'add parameterized routes explicitly in your frontguard config'
          );
        }
        continue;
      }

      // Check if this file is a route entry for the framework
      if (!folderRoute && !isRouteFile(stem, `.${ending}`, framework)) continue;

      // The rules for names know one ending, whatever the config calls it.
      const relativePath = join(relative(baseDir, dir), `${stem}.${ending.split('.').at(-1)}`);
      const rpath = filePathToRoute(relativePath, framework);
      if (rpath === null) continue;

      // Deduplicate
      if (!routes.some((r) => r.path === rpath)) {
        routes.push({
          path: rpath,
          label: rpath === '/' ? 'Home' : rpath,
          discoveredVia: 'filesystem',
        });
      }
    }
  }
}

/**
 * Discovers routes by analyzing the project's filesystem structure.
 *
 * Detects the framework and extracts routes from its file-based routing convention.
 *
 * Supported frameworks:
 * - **Next.js App Router** — scans `app/` (or `src/app/`) for `page.{tsx,jsx,ts,js}`
 * - **Next.js Pages Router** — scans `pages/` (or `src/pages/`) for page files
 * - **Remix** — scans `app/routes/` with flat-route dot notation
 * - **SvelteKit** — scans `src/routes/` for `+page.svelte` files
 * - **Nuxt** — scans `pages/` for `.vue` files
 *
 * Dynamic segments (`[slug]`, `$param`, etc.) are skipped with a warning.
 * API routes, layout files, loading files, and error boundaries are excluded.
 *
 * @param projectDir - Root directory of the project
 * @returns Array of discovered routes with `discoveredVia: 'filesystem'`, or null if no framework detected
 */
export function discoverRoutesFromFilesystem(proj: string): Route[] | null {
  const found = detectFramework(proj);
  if (found.length === 0) {
    logger.debug(
      'No supported framework detected for filesystem route discovery. ' +
        'Checked for: Next.js, Remix, SvelteKit, Nuxt.'
    );
    return null;
  }

  const routes: Route[] = [];
  const dw = new Set<string>();
  for (const { framework, routeDir, extensions } of found) {
    scanDirectory(routeDir, routeDir, framework, routes, dw, extensions);
  }
  // A folder called `app` without a page in it is something else.
  if (routes.length === 0 && dw.size === 0) return null;

  // Ensure root route exists (most apps have one)
  if (!routes.some((r) => r.path === '/')) {
    routes.unshift({
      path: '/',
      label: 'Home',
      discoveredVia: 'filesystem',
    });
  }

  logger.info(
    `Filesystem discovery (${found.map(({ framework }) => framework).join(', ')}): found ${routes.length} route(s)` +
      (dw.size > 0
        ? ` (skipped ${dw.size} dynamic segment(s))`
        : '')
  );

  return routes;
}

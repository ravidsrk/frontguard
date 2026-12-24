/**
 * Finds code that a page depends on without importing it.
 *
 * A framework runs middleware, plugins and MDX components for every page, and a page can
 * fetch any endpoint. No import leads there from the page. A change to such code, or to
 * anything it imports, can therefore show on any page.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { buildDependencyGraph, filesBelow, namedFiles, unresolvedImports } from './parser.js';

const CODE_RE = /\.(?:[cm]?[jt]sx?|vue)$/;

/** Settings of the build. Those of test tools and linters do not reach a page. */
const BUILD_CONFIG_RE =
  /^(?!(?:playwright|vitest|jest|eslint|cypress|stylelint|commitlint|prettier|lint-staged|release|frontguard)\.)[\w.-]+\.config\.[cm]?[jt]s$/;

/** Files that a framework, or the page that starts an app, wraps around every page. In the project or in `src/`. */
const WRAPPER_RE =
  /^(?:middleware|proxy|instrumentation(?:-client)?|mdx-components|main|index|App|app|router|routes|hooks(?:\.server|\.client)?|entry\.(?:server|client))\.(?:[cm]?[jt]sx?|vue|svelte)$/;
const WRAPPER_FOLDERS = ['middleware', 'router', 'i18n'];

/** Folders whose files Nuxt imports by itself. */
const NUXT_FOLDERS = ['components', 'composables', 'utils', 'plugins', 'middleware', 'layers', 'modules', 'stores', 'shared'];

function filesIn(dir: string): string[] {
  try {
    return readdirSync(dir).map((name) => join(dir, name));
  } catch {
    return [];
  }
}

/** Files that answer a request of a page. */
function endpoints(proj: string, isAstro: boolean): string[] {
  const below = (dir: string, pattern: RegExp): string[] =>
    filesBelow(join(proj, dir)).filter((file) => pattern.test(file.split(sep).join('/')));
  return [
    ...['app', 'src/app'].flatMap((dir) => below(dir, /\/route\.[jt]s$/)),
    ...['pages/api', 'src/pages/api', 'server'].flatMap((dir) => below(dir, CODE_RE)),
    ...below('src/routes', /\/\+server\.[jt]s$/),
    // A feed or a sitemap is not something that a page shows.
    ...(isAstro ? below('src/pages', /(?<!\.(?:xml|txt))\.[jt]s$/) : []),
  ];
}

/**
 * Why a change can show on pages that do not import it, or null when it cannot.
 *
 * @param changed - Changed files, as absolute paths
 * @param entryFiles - The pages. A change to one of them shows on that page
 */
export function sharedCodeReason(
  changed: string[],
  entryFiles: string[],
  projectDir: string,
  nameOf: (file: string) => string,
): string | null {
  const proj = resolve(projectDir);
  const entries = new Set(entryFiles.map((file) => resolve(file)));
  const others = changed.map((file) => resolve(file)).filter((file) => !entries.has(file));
  if (others.length === 0) return null;

  const top = filesIn(proj);
  const configs = top.filter((file) => BUILD_CONFIG_RE.test(basename(file)));
  const configOf = (name: string): string | undefined => configs.find((file) => basename(file).startsWith(`${name}.config.`));
  const read = (file: string): string => (existsSync(file) ? readFileSync(file, 'utf-8') : '');

  const nuxt = configOf('nuxt');
  const importsByItself = /"unplugin-(?:auto-import|vue-components)"/.test(read(join(proj, 'package.json')))
    ? 'package.json has a plugin that imports components by itself'
    : nuxt && /\b(?:components|imports|extends|srcDir|dirs?)\s*:/.test(read(nuxt)) && `${nameOf(nuxt)} sets folders that Nuxt imports by itself`;
  if (importsByItself) return `${importsByItself}, and ${nameOf(others[0]!)} changed`;

  const wrappers = [
    ...[...top, ...filesIn(join(proj, 'src'))].filter((file) => WRAPPER_RE.test(basename(file))),
    ...filesIn(join(proj, 'app')).filter((file) => /^entry\.(?:server|client)\./.test(basename(file))),
    ...WRAPPER_FOLDERS.flatMap((dir) => [join(proj, dir), join(proj, 'src', dir)]).flatMap(filesBelow),
    ...(nuxt ? NUXT_FOLDERS.flatMap((dir) => filesBelow(join(proj, dir))) : []),
    ...endpoints(proj, !!configOf('astro')),
  ].filter((file) => CODE_RE.test(file) || file.endsWith('.svelte'));

  const roots = [...wrappers, ...configs, ...configs.flatMap((file) => namedFiles(file, proj))];
  // A wrapper that lists the pages does not depend on what each of them imports.
  const graph = buildDependencyGraph(roots, proj, (file) => entries.has(file));
  const used = others.find((file) => graph.has(file));
  if (used) return `${nameOf(used)} changed, and pages can use it without an import`;
  for (const file of graph.keys()) {
    if (configs.includes(file)) continue;
    const [missing] = unresolvedImports(file, proj);
    if (missing) return `unresolved import ${missing} in ${nameOf(file)}`;
  }
  return null;
}

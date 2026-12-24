/**
 * What kind of app a project is, and whether the files behind its addresses can be known.
 *
 * A page is only skipped on proof, and the proof starts here: the framework has to be one whose
 * rules we follow, and nothing in the project may send an address to another page.
 *
 * @module graph/app
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { FRAMEWORK_TEMPLATES } from '../templates/index.js';
import { addsRoutes } from './packages.js';
import { buildDependencyGraph, codeOf, externalImports, filesBelow } from './parser.js';

export type Framework = 'next' | 'nuxt' | 'sveltekit' | 'astro' | 'remix';

/** The frameworks whose rules we follow, by their names in {@link FRAMEWORK_TEMPLATES}. */
const FOLLOWED: Readonly<Record<string, Framework>> = {
  'Next.js': 'next',
  Nuxt: 'nuxt',
  SvelteKit: 'sveltekit',
  Astro: 'astro',
  Remix: 'remix',
  'React Router': 'remix',
};

/** The package that says what builds the pages. Those without a name we know, and cannot follow. */
const FRAMEWORKS: ReadonlyArray<[RegExp, Framework | null]> = [
  ...Object.entries(FOLLOWED).map(([name, framework]): [RegExp, Framework] => [
    new RegExp(`^(?:${FRAMEWORK_TEMPLATES[name]!.dependencyNames.join('|')})$`),
    framework,
  ]),
  [/^(?:gatsby|@docusaurus\/core|vitepress|vuepress|@angular\/core|@tanstack\/(?:react|solid)?-?start|@solidjs\/start|@builder\.io\/qwik-city|expo|expo-router|vike|vite-plugin-ssr|waku|@redwoodjs\/.*|blitz|@11ty\/eleventy|hexo|umi|@umijs\/max|ember-source|@analogjs\/.*)$/, null],
];

/** Packages that give one page several addresses. */
const LOCALIZED_ROUTES =
  /^(?:next-intl|next-i18next|next-i18n-router|next-international|next-translate|next-multilingual|@nuxtjs\/i18n|nuxt-i18n.*|astro-i18n.*|@astrolicious\/i18n|astro-i18next|@inlang\/paraglide.*|sveltekit-i18n|typesafe-i18n|remix-i18next|remix-i18n-routes)$/;

/** Plugins that import code which no file names. */
const IMPORTS_BY_ITSELF = /^unplugin-(?:auto-import|vue-components)$/;

/** Tools that write one stylesheet from the class names in every file. A class that one page adds can win on all of them. */
const COLLECTS_CLASSES = /^(?:tailwindcss|@tailwindcss\/.+|windicss|(?:.+-)?plugin-windicss|unocss|@unocss\/.+|@pandacss\/.+|@stylexjs\/.+|@master\/css.*|twind|@twind\/.+)$/;
const COLLECTS_CLASSES_CONFIG = /^(?:tailwind|windi|uno|unocss|panda)\.config\./;

/** Settings that move pages, add some or change their address. */
const MOVES_PAGES =
  /i18n|\bintl|locale|rewrite|redirect|reroute|\b(?:routes?|pages|router|routeRules|pageExtensions|srcDir|appDirectory|ignoredRouteFiles|files|extends|dirs?|components|imports)['"]?\s*[:(]/i;
const FRAMEWORK_CONFIG = /^(?:next|nuxt|svelte|astro|remix|react-router|vite)\.config\./;

/** Code that runs before every page and can answer with another one. */
const SENDS_ELSEWHERE = /rewrite|redirect|reroute|navigateTo|abortNavigation|addRoute|i18n|\bintl|locale/i;
/** Packages that such code can use without that. */
const PLAIN_PACKAGES =
  /^(?:next(?:\/(?:server|headers))?|@sveltejs\/kit(?:\/hooks)?|\$(?:app|env)\/.*|astro:.*|astro|#(?:app|imports|build)(?:\/.*)?|h3|react|vue|svelte|(?:node:)?(?:crypto|url|path|buffer|util))$/;

/** Settings of a host that can do the same. */
const HOST_SETTINGS = ['vercel.json', 'vercel.ts', 'netlify.toml', 'firebase.json', 'staticwebapp.config.json', 'public/_redirects', 'static/_redirects', 'public/staticwebapp.config.json'];

const SCRIPT = '\\.[cm]?[jt]sx?';

export interface App {
  framework: Framework;
  /** Where the pages of Nuxt are, from the project: `app/pages/`. */
  nuxtPages?: string[];
}

function read(file: string): string {
  try {
    return readFileSync(file, 'utf-8');
  } catch {
    return '';
  }
}

function filesIn(dir: string): string[] {
  try {
    return readdirSync(dir).map((name) => join(dir, name));
  } catch {
    return [];
  }
}

/** Settings of what builds the app, in the project folder. */
export function buildConfigs(proj: string): string[] {
  const builds = new RegExp(`^(?:next|nuxt|svelte|astro|remix|react-router|vite|webpack|rspack|rollup|babel|postcss|tailwind|uno|unocss|panda|windi)\\.config${SCRIPT}$`);
  return filesIn(proj).filter((file) => builds.test(basename(file)));
}

const NUXT_SOURCE = /\bsrcDir\s*:\s*(['"`])([^'"`$]+)\1/;

/**
 * The folders that can hold the pages, layouts and `app.vue` of a Nuxt app, from the project:
 * what `srcDir` says, or else `app` for Nuxt 4 and the project itself for Nuxt 3. Both, when both look like it.
 */
export function nuxtFolders(proj: string): string[] {
  const config = buildConfigs(proj).find((file) => basename(file).startsWith('nuxt.config.'));
  const named = config && NUXT_SOURCE.exec(codeOf(config))?.[2];
  if (named) return [join(named).replace(/[\\/]+$/, '').replace(/^\.$/, '')];
  const has = (dir: string): boolean => ['pages', 'layouts', 'app.vue', 'app.tsx'].some((name) => existsSync(join(proj, dir, name)));
  return ['', 'app'].filter(has);
}

/** Code that a framework runs before a page, and that can answer with another page. */
function guards(proj: string, framework: Framework): string[] {
  const named = (dir: string, names: string): string[] =>
    filesIn(join(proj, dir)).filter((file) => new RegExp(`^(?:${names})${SCRIPT}$`).test(basename(file)));
  const code = (dir: string): string[] => filesBelow(join(proj, dir)).filter((file) => new RegExp(`${SCRIPT}$`).test(file));
  switch (framework) {
    case 'next':
      return ['', 'src'].flatMap((dir) => named(dir, 'middleware|proxy'));
    case 'sveltekit':
      return [...named('src', 'hooks(?:\\.server|\\.client)?'), ...code('src/hooks')];
    case 'astro':
      return [...named('src', 'middleware'), ...code('src/middleware')];
    case 'nuxt':
      return [
        ...['modules', 'server/middleware', 'server/plugins'].flatMap(code),
        ...nuxtFolders(proj).flatMap((dir) => [
          ...['middleware', 'plugins'].flatMap((name) => code(join(dir, name))),
          ...named(join(dir, 'app'), 'router\\.options'),
        ]),
      ];
    default:
      return [];
  }
}

/** The packages that a config hands to the framework. Nuxt also takes them by name. */
function pluginsIn(config: string, proj: string, framework: Framework): string[] {
  const lists = framework === 'nuxt' ? (codeOf(config).match(/\bmodules\s*:\s*\[[^]*?\]/g) ?? []) : [];
  const named = lists.flatMap((list) => [...list.matchAll(/(['"`])([@\w][^'"`\s]*)\1/g)].map((match) => match[2]!));
  return [...externalImports(config, proj), ...named];
}

/**
 * Whether the routes in `app/routes.ts` are the ones that the names in `app/routes/` give.
 * Undefined without that file, as in Remix.
 */
export function routesFollowNames(proj: string): boolean | undefined {
  const file = filesIn(join(proj, 'app')).find((one) => /^routes\.[cm]?[jt]s$/.test(basename(one)));
  return file === undefined ? undefined : /\bexport\s+default\s+(?:await\s+)?flatRoutes\(\s*\)/.test(codeOf(file));
}

/**
 * The framework of the app, or why the files behind its pages cannot be known. An app whose
 * routes are written in code, such as one with React Router and `src/pages`, gives its pages any address it likes.
 */
export function readApp(projectDir: string): App | { unknown: string } {
  const proj = resolve(projectDir);
  let packages: string[];
  try {
    const pkg = JSON.parse(readFileSync(join(proj, 'package.json'), 'utf-8')) as Record<string, object | undefined>;
    packages = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap((key) => Object.keys(pkg[key] ?? {}));
  } catch {
    return { unknown: 'there is no package.json that names the framework' };
  }
  const found = new Set(FRAMEWORKS.flatMap(([name, framework]) => (packages.some((one) => name.test(one)) ? [framework] : [])));
  const [framework] = found;
  if (!framework || found.size > 1) {
    return { unknown: 'package.json does not name one framework whose pages have files with fixed names' };
  }

  const localized = packages.find((name) => LOCALIZED_ROUTES.test(name));
  if (localized) return { unknown: `${localized} gives a page several addresses` };
  const collector =
    packages.find((name) => COLLECTS_CLASSES.test(name)) ??
    buildConfigs(proj).map((file) => basename(file)).find((name) => COLLECTS_CLASSES_CONFIG.test(name)) ??
    filesIn(proj).filter((file) => /^(?:postcss\.config\.|\.postcssrc)/.test(basename(file))).map(read).join('\n').match(/tailwindcss|windicss|unocss|pandacss/)?.[0];
  if (collector) return { unknown: `${collector} makes one stylesheet from the classes in all files` };
  const importer = packages.find((name) => IMPORTS_BY_ITSELF.test(name));
  if (importer) return { unknown: `${importer} imports code that no file names` };

  if (framework === 'remix') {
    const byName = routesFollowNames(proj);
    if (byName === undefined ? packages.includes('@react-router/dev') : !byName) {
      return { unknown: 'app/routes.ts decides which file is behind an address' };
    }
  }

  const configs = buildConfigs(proj).filter((file) => FRAMEWORK_CONFIG.test(basename(file)));
  for (const file of [...buildDependencyGraph(configs, proj).keys()]) {
    const code = codeOf(file).replace(NUXT_SOURCE, '');
    const setting = MOVES_PAGES.exec(code)?.[0];
    if (setting) return { unknown: `${basename(file)} can change which page is behind an address ("${setting.trim()}")` };
  }
  if (framework === 'astro' || framework === 'nuxt') {
    const plugin = configs.flatMap((file) => pluginsIn(file, proj, framework)).find((name) => addsRoutes(name, proj));
    if (plugin) return { unknown: `${plugin} can add pages, or code that runs before them` };
  }
  const host = HOST_SETTINGS.find((name) => /rewrite|redirect|route|\/\s/i.test(read(join(proj, name))));
  if (host) return { unknown: `${host} can change which page is behind an address` };
  const server = filesIn(proj).find((file) => new RegExp(`^server${SCRIPT}$`).test(basename(file)));
  if (server) return { unknown: `${basename(server)} can answer with any page` };

  const before = guards(proj, framework);
  for (const file of buildDependencyGraph(before, proj).keys()) {
    const strange = externalImports(file, proj).find((name) => !PLAIN_PACKAGES.test(name));
    if (strange || SENDS_ELSEWHERE.test(codeOf(file))) {
      return { unknown: `${join(basename(dirname(file)), basename(file))} runs before a page and can answer with another one` };
    }
  }

  if (framework === 'nuxt') {
    if (existsSync(join(proj, 'layers'))) return { unknown: 'a layer of Nuxt can add pages' };
    const folders = nuxtFolders(proj);
    const own = folders.flatMap((dir) => filesBelow(join(proj, dir, 'pages'))).find((file) =>
      /\bdefinePage(?:Meta)?\s*\([^]*?\b(?:path|alias|redirect)\s*:/.test(codeOf(file)),
    );
    if (own) return { unknown: `${basename(own)} sets its own address` };
    return { framework, nuxtPages: folders.map((dir) => `${dir && `${dir.replaceAll('\\', '/')}/`}pages/`) };
  }
  return { framework };
}

const PAGE = '\\.(?:[cm]?[jt]sx?|vue|svelte|astro|mdx?|markdown|mdoc|svx|html)$';
const NEXT_APP = new RegExp(`^(?:src/)?app/(?!(?:.*/)?@)(?!(?:.*/)?\\(\\.)(?:.*/)?(?:page|layout|template|loading|error|not-found|default|forbidden|unauthorized)${PAGE}`);
const NEXT_PAGES = new RegExp(`^(?:src/)?pages/(?!api(?:/|\\.))(?:.*/)?(?!_)[^/]+${PAGE}`);

/**
 * True for the file of a page or its layout. The framework draws it at its own address, so it does
 * nothing for another page. `path` starts at the project.
 */
export function isPageFile(path: string, { framework, nuxtPages }: App, file: string): boolean {
  switch (framework) {
    case 'next':
      return NEXT_APP.test(path) || NEXT_PAGES.test(path);
    case 'nuxt':
      return path.endsWith('.vue') && !!nuxtPages?.some((dir) => path.startsWith(dir));
    case 'sveltekit':
      return /^src\/routes\/(?:.*\/)?\+(?:page|layout|error)[@.]/.test(path);
    case 'astro':
      return /^src\/pages\/.*\.(?:astro|mdx?|markdown|mdoc|html)$/.test(path);
    default:
      // Without a component it is an endpoint, and any page can ask it for data.
      return /^app\/routes\//.test(path) && /\.(?:[jt]sx?|mdx?)$/.test(path) && (/\.mdx?$/.test(path) || /\bexport\s+default\b|\bas\s+default\b/.test(codeOf(file)));
  }
}


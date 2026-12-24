/**
 * What npm packages can do to a page without naming a file of the project.
 *
 * `await auth.protect()` can answer with the sign-in page of the app, and no address in the
 * page says so. A package can only do that with the help of the framework, so its
 * package.json and its code tell which ones may.
 *
 * @module graph/packages
 */

import { existsSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { extname, join } from 'node:path';
import { codeOf, externalImports, filesBelow, foldersUp } from './parser.js';

/** What a package needs to open another page. */
const FRAMEWORK = /^(?:next|nuxt|@nuxt\/kit|@sveltejs\/kit|astro|vue-router|react-router(?:-dom)?|@remix-run\/.+|@react-router\/.+)$/;
/** Part of the framework, or without any way to it. Calls such as `redirect()` are followed by name. */
const KNOWN =
  /^(?:react|react-dom|vue|svelte|scheduler|server-only|client-only|typescript|tailwindcss|vite|@next\/.+|@nuxt\/.+|@astrojs\/.+|@sveltejs\/.+|@vitejs\/.+|@tailwindcss\/.+|@types\/.+)$/;

const REDIRECTS = /redirect|useRouter|useNavigate|navigateTo|\bgoto\b/i;
const ADDS_ROUTES = /injectRoute|addMiddleware|extendPages|addRouteMiddleware|extendRouteRules/;

const nameOf = (specifier: string): string => specifier.split('/', specifier.startsWith('@') ? 2 : 1).join('/');

const isPlain = (name: string): boolean =>
  FRAMEWORK.test(name) || KNOWN.test(name) || isBuiltin(name) || /^[$#]|:/.test(name);

function folderOf(name: string, fromDir: string): string | undefined {
  return [...foldersUp(fromDir)].map((dir) => join(dir, 'node_modules', name)).find((dir) => existsSync(join(dir, 'package.json')));
}

const hasCode = new Map<string, boolean>();

/** True when some code of the package in `dir` has `pattern`. */
function contains(dir: string, pattern: RegExp): boolean {
  const key = `${dir}\0${pattern.source}`;
  let found = hasCode.get(key);
  if (found === undefined) {
    found = filesBelow(dir).some((file) => /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/.test(file) && pattern.test(readFileSync(file, 'utf-8')));
    hasCode.set(key, found);
  }
  return found;
}

/** Whether a package, or one that it uses, can send the browser to a page. One that is not installed may. */
function canRedirect(name: string, fromDir: string, open: Set<string>): boolean {
  const dir = folderOf(name, fromDir);
  if (!dir) return open.size === 0;
  if (open.has(dir)) return false;
  open.add(dir);
  let pkg: Record<string, object | undefined>;
  try {
    pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')) as typeof pkg;
  } catch {
    return true;
  }
  const uses = Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies });
  if (uses.some((one) => FRAMEWORK.test(one)) && contains(dir, REDIRECTS)) return true;
  return Object.keys(pkg.dependencies ?? {}).some((one) => !isPlain(one) && canRedirect(one, dir, open));
}

/** A component shows something. These are the ones that go somewhere instead. */
const MOVING_COMPONENT = /redirect|protect|require|guard|navigate/i;

/** True when `file` takes nothing from a package but components, which draw where they are. */
function takesOnlyComponents(code: string, specifier: string): boolean {
  const from = specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const all = code.match(new RegExp(`['"]${from}['"]`, 'g'))?.length ?? 0;
  const lists = [...code.matchAll(new RegExp(`\\b(?:im|ex)port\\s+(type\\s[^'"]*?|[^'";]*?)\\s*\\bfrom\\s*['"]${from}['"]`, 'g'))];
  return (
    lists.length === all &&
    lists.every(
      ([, names = '']) =>
        /^type\s/.test(names) ||
        names
          .split(/[{},]/)
          .map((name) => name.trim().replace(/^\*\s*as\s+/, ''))
          .filter((name) => name && !name.startsWith('type '))
          .every((name) => /^[A-Z]/.test(name) && !MOVING_COMPONENT.test(name)),
    )
  );
}

/** The package through which `file` can answer with another page of the app, if there is one. */
export function redirectingPackage(file: string, projectDir: string): string | undefined {
  if (!/\.(?:[cm]?[jt]sx?|vue|svelte|astro|mdx)$/i.test(file)) return undefined;
  const code = codeOf(file);
  return externalImports(file, projectDir).find(
    (specifier) =>
      !isPlain(nameOf(specifier)) &&
      !/^\.(?:css|s[ac]ss|less|json|woff2?|svg|png)$/.test(extname(specifier)) &&
      !takesOnlyComponents(code, specifier) &&
      canRedirect(nameOf(specifier), projectDir, new Set()),
  );
}

/** Whether a plugin of the framework can add pages, or code that runs before them. */
export function addsRoutes(specifier: string, projectDir: string): boolean {
  const name = nameOf(specifier);
  if (isPlain(name)) return false;
  const dir = folderOf(name, projectDir);
  return !dir || contains(dir, ADDS_ROUTES);
}

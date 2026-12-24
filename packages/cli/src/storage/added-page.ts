/**
 * Whether a branch added a page: the proof that a page which is gone here was never here.
 *
 * Only a file that is the page by its name counts, and only when nothing says that the page existed before. A
 * router in code, a CMS or a server can have any page, so for those the answer is no.
 *
 * @module storage/added-page
 */

import { routeSegments } from '../graph/route-files.js';

const PAGE_FILE = /\.(?:[jt]sx?|vue|svelte|astro|mdx?|html?)$/;
/** The folders whose file names are addresses, from the folder of the project. */
const PAGES_IN = /^(?:(?:src|app)\/)?(app|pages|routes|public|static)\/(.+)$/;

interface PageFile {
  /** The name of the folder that the pages are in. Empty for plain HTML next to the config. */
  root: string;
  /** The parts of the address, with `[slug]` or `$slug` for one that can be anything. */
  parts: string[];
}

const partsOf = (path: string): string[] =>
  path
    .replace(PAGE_FILE, '')
    .split('/')
    // Remix has `blog.new.tsx` for `/blog/new`.
    .flatMap((part) => (part.includes('[') || part.startsWith('+') ? [part] : part.split('.')))
    .filter((part) => part && !/^\(.*\)$/.test(part) && !part.startsWith('_') && !part.startsWith('@'))
    .filter((part, i, all) => !(i === all.length - 1 && /^(?:page|index|route|\+page.*)$/.test(part)));

/** How a file below the project says which page it is. A file can be read in two ways, as `app/routes/a.tsx`. */
function pageFiles(file: string): PageFile[] {
  if (!PAGE_FILE.test(file)) return [];
  const found: PageFile[] = /\.html?$/.test(file) ? [{ root: '', parts: partsOf(file) }] : [];
  for (let rest = file, match = PAGES_IN.exec(rest); match; rest = match[2]!, match = PAGES_IN.exec(rest)) {
    const [, root, path] = match;
    // In `app/`, only `page` files are pages. The others are the code of a page.
    if (root !== 'app' || /(?:^|\/)page\.[^/]+$/.test(path!)) found.push({ root: root!, parts: partsOf(path!) });
  }
  return found;
}

const isDynamic = (part: string): boolean => part.includes('[') || part.startsWith('$');

/** Whether a file can answer for the page. */
function canServe({ parts }: PageFile, page: readonly string[]): boolean {
  const [part, ...rest] = parts;
  if (part === undefined) return page.length === 0;
  // The rest of the address, or a part that may be missing.
  if (part.includes('...') || part === '$' || part.startsWith('[[')) return true;
  if (page.length === 0 || !(isDynamic(part) || part === page[0])) return false;
  return canServe({ root: '', parts: rest }, page.slice(1));
}

/**
 * @param page - Its path
 * @param project - The folder of the project in the repository, with a slash at its end, or empty
 * @param added - The files that the branch added
 * @param before - All files that were there without the branch, at any time since
 */
export function isAddedPage(page: string, project: string, added: readonly string[], before: readonly string[]): boolean {
  const wanted = routeSegments(page);
  if (wanted.length === 0) return false;
  const path = wanted.join('/');
  const inProject = (files: readonly string[]): PageFile[] =>
    files.filter((file) => file.startsWith(project)).flatMap((file) => pageFiles(file.slice(project.length)));
  if (!inProject(added).some(({ parts }) => parts.join('/') === path)) return false;
  // It can have moved, so a file of this name anywhere counts too.
  const isNamed = (file: string): boolean => PAGE_FILE.test(file) && `/${partsOf(file).join('/')}`.endsWith(`/${path}`);
  return !before.some(isNamed) && !inProject(before).some((file) => canServe(file, wanted));
}

/** Matches where code, content or a config names the path of a page. For `git grep -E`. */
export function mentionOf(page: string): string {
  const path = `/${routeSegments(page).join('/')}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const last = path.split('/').at(-1)!;
  return `(^|[^A-Za-z0-9_.-])${path}($|[^A-Za-z0-9_/-])|["'\`]/?${last}/?["'\`]`;
}

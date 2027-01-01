/**
 * Whether a branch added a page: the proof that a page which is gone here was never here.
 *
 * Only a file that is the page by its name counts, and only when nothing says that the page existed before. A
 * router in code, a CMS or a server can have any page, so for those the answer is no.
 *
 * @module storage/added-page
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readApp } from '../graph/app.js';
import { routeSegments } from '../graph/route-files.js';
import { gitIn, lines, touched } from './saved-from.js';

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

/** `/docs/a.html` is the page that a server without the ending calls `/docs/a`. */
const segmentsOf = (page: string): string[] => routeSegments(page.replace(/[?#].*$/s, '').replace(/(?:\/index)?\.html?$/, ''));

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
function isAddedPage(page: string, project: string, added: readonly string[], before: readonly string[]): boolean {
  const wanted = segmentsOf(page);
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
function mentionOf(page: string): string {
  const path = `/${segmentsOf(page).join('/')}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const last = path.split('/').at(-1)!;
  return `(^|[^A-Za-z0-9_.-])${path}($|[^A-Za-z0-9_/-])|["'\`]/?${last}/?["'\`]`;
}

interface BranchFiles {
  added: string[];
  before: string[];
}
/** What git said about a commit, so that it is asked once. */
export type FilesByCommit = Map<string, BranchFiles | undefined>;

function filesOf(git: ReturnType<typeof gitIn>, commit: string): BranchFiles | undefined {
  const bases = lines(git('merge-base', '--all', 'HEAD', commit));
  // Without one common start there is no list of what the branch added.
  if (bases.length !== 1) return undefined;
  const names = (text: string | undefined): string[] | undefined => text?.split('\0').filter(Boolean);
  const added = names(git('diff', '--diff-filter=A', '--no-renames', '--name-only', '-z', bases[0]!, commit, '--'));
  const atBase = names(git('ls-tree', '-r', '--name-only', '--full-tree', '-z', bases[0]!));
  const since = touched(git, bases[0]!, 'HEAD');
  const now = names(git('ls-files', '--full-name', '--cached', '--others', '--exclude-standard', '-z', ':/'));
  return added && atBase && since && now && { added, before: [...atBase, ...since, ...now] };
}

/** Whether the merge of a pull request has the file of a page that its branch, `head`, does not have. */
export function mergeAddsPage(cwd: string, head: string, page: string): boolean {
  const git = gitIn(cwd);
  const added = git('diff', '--diff-filter=A', '--no-renames', '--name-only', '-z', head, 'HEAD', '--');
  const before = git('ls-tree', '-r', '--name-only', '--full-tree', '-z', head);
  const project = git('rev-parse', '--show-prefix');
  return added !== undefined && before !== undefined && project !== undefined && isAddedPage(page, project, added.split('\0'), before.split('\0'));
}

/** Whether the way to `commit` added the file of a page that nothing here ever had, by a rule that cannot be wrong. */
export function addsPage(cwd: string, commit: string, page: string, known: FilesByCommit): boolean {
  const git = gitIn(cwd);
  if (!known.has(commit)) known.set(commit, filesOf(git, commit));
  const files = known.get(commit);
  const project = git('rev-parse', '--show-prefix');
  if (!files || project === undefined || !isAddedPage(page, project, files.added, files.before)) return false;
  // An app without known rules can have any page. A folder of HTML files has none but its files.
  const isHtml = files.added.some((file) => /\.html?$/.test(file) && isAddedPage(page, project, [file], []));
  if ((!isHtml || existsSync(join(cwd, 'package.json'))) && 'unknown' in readApp(cwd)) return false;
  // `git grep` fails when it finds nothing, and also when it cannot look. The first search tells them apart.
  if (git('grep', '-qE', '', 'HEAD') === undefined) return false;
  const base = git('merge-base', 'HEAD', commit)!;
  return ['HEAD', base].every((tree) => git('grep', '-qIE', mentionOf(page), tree) === undefined);
}

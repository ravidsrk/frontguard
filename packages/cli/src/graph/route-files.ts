/**
 * Finds the source files behind a route.
 *
 * Each framework names its page files in its own way: route groups such as
 * `(shop)`, dynamic parts such as `[slug]` or `$slug`, layouts at every level.
 * These functions walk the route folder the way the framework does. They return
 * an empty list unless the page file itself was found. A layout alone would say
 * "this route is known", and a change to its page would then go unnoticed.
 *
 * When two pages could serve a route (`blog/new` and `blog/[slug]`), both count.
 * Too many files only means that a page is checked when it did not have to be.
 */

import { readdirSync } from 'node:fs';
import { join, parse as parsePath } from 'node:path';

const PAGE_EXTENSIONS = new Set(['.tsx', '.jsx', '.ts', '.js', '.vue', '.svelte', '.astro', '.mdx', '.md', '.markdown', '.mdoc']);

/** Next.js App Router files that wrap or stand in for the pages below them. */
const APP_ROUTER_SHARED = new Set([
  'layout', 'template', 'loading', 'error', 'not-found', 'default',
  'global-error', 'global-not-found', 'forbidden', 'unauthorized',
]);

interface Folder {
  dirs: string[];
  files: string[];
}

/** Reads folders, each one once. A missing folder is an empty one. */
export class FolderReader {
  private readonly seen = new Map<string, Folder>();

  read(dir: string): Folder {
    let folder = this.seen.get(dir);
    if (!folder) {
      folder = { dirs: [], files: [] };
      try {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
          if (entry.isDirectory()) folder.dirs.push(entry.name);
          // A symbolic link may be either. Try it as both.
          else if (entry.isSymbolicLink()) {
            folder.dirs.push(entry.name);
            folder.files.push(entry.name);
          } else folder.files.push(entry.name);
        }
      } catch {
        // Not a folder, or not readable.
      }
      this.seen.set(dir, folder);
    }
    return folder;
  }
}

/** `/blog/hello/?page=2` → `['blog', 'hello']` */
export function routeSegments(route: string): string[] {
  return route.replace(/[?#].*$/, '').split('/').filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
}

/**
 * How many leading route parts a folder or file name can stand for.
 * Understands `[x]`, `[...x]`, `[[x]]`, `[[...x]]` and names with a dynamic piece
 * in them, such as `post-[id]`. An empty list means that it does not match.
 */
function takes(name: string, segments: readonly string[]): number[] {
  const upToAll = (from: number): number[] =>
    Array.from({ length: Math.max(0, segments.length - from + 1) }, (_, i) => from + i);
  if (/^\[\[\.\.\..+\]\]$/.test(name)) return upToAll(0);
  // SvelteKit's `[...rest]` also matches nothing at all; for Next.js this only adds a page.
  if (/^\[\.\.\..+\]$/.test(name)) return upToAll(0);
  if (/^\[\[.+\]\]$/.test(name)) return segments.length > 0 ? [0, 1] : [0];
  if (segments.length === 0) return [];
  if (name === segments[0]) return [1];
  if (!name.includes('[')) return [];
  const pattern = name
    .split(/(\[+[^\]]+\]+)/)
    .map((piece) => (piece.startsWith('[') ? '.+' : piece.replace(/[.*+?^${}()|\\]/g, '\\$&')))
    .join('');
  return new RegExp(`^${pattern}$`).test(segments[0]!) ? [1] : [];
}

function isGroup(name: string): boolean {
  return /^\([^.)][^)]*\)$/.test(name);
}

/** Walks folders where each folder is a part of the route (Next.js App Router, SvelteKit). */
function walkFolders(
  reader: FolderReader,
  dir: string,
  segments: readonly string[],
  isPage: (file: string) => boolean,
  isShared: (file: string) => boolean,
): string[] {
  const { dirs, files } = reader.read(dir);
  const found: string[] = [];
  if (segments.length === 0) {
    for (const file of files) if (isPage(file)) found.push(join(dir, file));
  }
  const slots: string[] = [];
  for (const name of dirs) {
    const child = join(dir, name);
    if (name.startsWith('@')) {
      // A parallel route is drawn beside the page. It does not make the page known.
      slots.push(...reader.read(child).files.filter(isShared).map((file) => join(child, file)));
      slots.push(...walkFolders(reader, child, segments, isPage, isShared));
      continue;
    }
    const counts = isGroup(name) ? [0] : takes(name, segments);
    for (const count of counts) {
      found.push(...walkFolders(reader, child, segments.slice(count), isPage, isShared));
    }
  }
  if (found.length === 0) return [];
  return [...found, ...slots, ...files.filter(isShared).map((file) => join(dir, file))];
}

export function nextAppFiles(reader: FolderReader, appDir: string, segments: readonly string[]): string[] {
  const named = (match: (stem: string) => boolean) => (file: string): boolean => {
    const { name, ext } = parsePath(file);
    return PAGE_EXTENSIONS.has(ext) && match(name);
  };
  return walkFolders(
    reader,
    appDir,
    segments,
    named((stem) => stem === 'page'),
    named((stem) => APP_ROUTER_SHARED.has(stem)),
  );
}

export function svelteKitFiles(reader: FolderReader, routesDir: string, segments: readonly string[]): string[] {
  return walkFolders(
    reader,
    routesDir,
    segments,
    (file) => /^\+page[@.]/.test(file),
    (file) => /^\+(?:layout[@.]|error\.svelte$)/.test(file),
  );
}

/** Walks folders where each file is a page (Next.js Pages Router, Nuxt, plain `src/pages`). */
export function pageFiles(reader: FolderReader, dir: string, segments: readonly string[]): string[] {
  const { dirs, files } = reader.read(dir);
  const found: string[] = [];
  const pages = files
    .map((file) => ({ file, ...parsePath(file) }))
    .filter(({ name, ext }) => PAGE_EXTENSIONS.has(ext) && !name.startsWith('_'));
  for (const { file, name } of pages) {
    const isHere = name === 'index' ? segments.length === 0 : takes(name, segments).includes(segments.length);
    if (isHere) found.push(join(dir, file));
  }
  for (const name of dirs) {
    for (const count of isGroup(name) ? [0] : takes(name, segments)) {
      const below = pageFiles(reader, join(dir, name), segments.slice(count));
      if (below.length === 0) continue;
      found.push(...below);
      // In Nuxt, `users.vue` wraps every page in `users/`.
      for (const page of pages) if (page.name === name) found.push(join(dir, page.file));
    }
  }
  return found;
}

/**
 * Splits a Remix route id into its parts. `concerts_.$id` → `['concerts_', '$id']`.
 * Folder routes (`about/route.tsx`) and nested folders give the same list.
 */
export function remixRouteParts(relativePath: string): string[] {
  const id = relativePath.replace(/\\/g, '/').replace(/\.[^./]+$/, '').replace(/\/route$/, '');
  const parts: string[] = [];
  let part = '';
  let escaped = false;
  for (const char of id) {
    // Text in square brackets is taken as it is: `sitemap[.]xml` is one part.
    if (char === '[') escaped = true;
    else if (char === ']') escaped = false;
    else if (!escaped && (char === '.' || char === '/')) {
      parts.push(part);
      part = '';
    } else part += char;
  }
  parts.push(part);
  return parts.filter(Boolean);
}

/** Whether a Remix route's parts lead to the page at `segments`. */
function remixMatches(parts: readonly string[], segments: readonly string[]): boolean {
  if (parts.length === 0) return segments.length === 0;
  const [part, ...rest] = parts;
  if (part === '$') return true;
  if (part!.startsWith('_') || part === 'index') return remixMatches(rest, segments);
  const optional = /^\((.+)\)$/.exec(part!);
  if (optional && remixMatches(rest, segments)) return true;
  const name = (optional?.[1] ?? part!).replace(/_$/, '');
  if (segments.length === 0 || (!name.startsWith('$') && name !== segments[0])) return false;
  return remixMatches(rest, segments.slice(1));
}

export function remixFiles(reader: FolderReader, routesDir: string, segments: readonly string[]): string[] {
  const all: { path: string; parts: string[] }[] = [];
  const collect = (dir: string, prefix: string, depth: number): void => {
    const { dirs, files } = reader.read(dir);
    // In a folder route only `route` is the page. The other files are its helpers,
    // which the import graph finds.
    const folderRoute = prefix !== '' && files.some((file) => parsePath(file).name === 'route');
    for (const file of files) {
      const { name, ext } = parsePath(file);
      if (!PAGE_EXTENSIONS.has(ext) || (folderRoute && name !== 'route')) continue;
      all.push({ path: join(dir, file), parts: remixRouteParts(prefix + file) });
    }
    if (folderRoute || depth > 20) return;
    for (const name of dirs) collect(join(dir, name), `${prefix}${name}/`, depth + 1);
  };
  collect(routesDir, '', 0);

  // `_auth.tsx` alone leads nowhere: it only wraps the routes whose names start with `_auth.`.
  const pages = all.filter(
    ({ parts }) =>
      remixMatches(parts, segments) &&
      (parts.some((part) => !part.startsWith('_')) || parts.at(-1) === '_index'),
  );
  if (pages.length === 0) return [];
  const wraps = (parts: readonly string[]): boolean =>
    pages.some((page) => parts.length <= page.parts.length && parts.every((part, i) => part === page.parts[i]));
  return all.filter(({ parts }) => wraps(parts)).map(({ path }) => path);
}

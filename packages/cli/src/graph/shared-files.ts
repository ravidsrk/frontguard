/**
 * Finds what a page depends on without importing it.
 *
 * A framework runs plugins, endpoints and MDX components for every page, a page can send the
 * browser to another page, and a script can read any file. No import leads there from the page.
 * No list of names covers all of that, so this turns it around: every file with code that no page
 * imports counts as code that any page may use, whatever it is called.
 */

import { existsSync } from 'node:fs';
import { basename, extname, resolve, sep } from 'node:path';
import { gitLines } from '../utils/git.js';
import { type App, buildConfigs, isPageFile } from './app.js';
import { isHarmless } from './harmless.js';
import { redirectingPackage } from './packages.js';
import { buildDependencyGraph, codeOf, DependencyGraph, MARKDOWN_RE, namedFiles, PREPROCESSED_STYLE_RE, unresolvedImports } from './parser.js';

const CODE_RE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|mdx|html)$/i;
const STYLE_RE = /\.css$/i;
const isStyle = (file: string): boolean => STYLE_RE.test(file) || PREPROCESSED_STYLE_RE.test(file);

/** Files that a framework or a person picks up by name, also when some page imports them too. */
const WRAPPER_RE =
  /^(?:src\/)?(?:(?:middleware|proxy|instrumentation(?:-client)?|mdx-components|hooks(?:\.server|\.client)?|service-worker)\.|(?:middleware|hooks|params)\/)|^app\/entry\.(?:server|client)\.|(?:^|\/)(?:pages\/api\/.*|route|\+server)\.[cm]?[jt]s$/;

const addTo = (graph: DependencyGraph, other: DependencyGraph): void => {
  for (const [file, imports] of other) graph.set(file, imports);
  for (const file of other.readsFiles) graph.readsFiles.add(file);
  for (const [file, folders] of other.packages) graph.packages.set(file, folders);
  graph.truncated ||= other.truncated;
};

// ---------------------------------------------------------------------------
// Pages that show other pages
// ---------------------------------------------------------------------------

/** Functions that open another page, wherever they come from. */
const OPENS_CALL_RE = /(?<![\w$])(?:redirect|permanentRedirect|redirectDocument|rewrite|navigateTo|goto|preloadData|location\s*\.\s*(?:assign|replace))\s*\(\s*/g;
/** The same without a call. A variable called `location` is only a name. */
const OPENS_VALUE_RE =
  /(?:(?:\bLocation|['"]location['"])\s*:|\blocation\s*\.\s*href\s*=(?!=)|(?<!\b(?:const|let|var)\s+)(?<![\w$'"-])(?:(?:window|document|self|top)\s*\.\s*)?location\s*=(?!=)|<Navigate\b[^>]*?\sto\s*=\s*\{?)\s*/g;
const REDIRECT_SETTING_RE = /\bdestination\s*:\s*/g;
const REFRESH_RE = /http-equiv\s*=\s*['"]?refresh/i;
/** Another name for one of these: `import { redirect as leave }`. */
const RENAMED_RE =
  /\b(?:redirect|permanentRedirect|redirectDocument|rewrite|navigateTo|goto|preloadData|useRouter|useNavigate|useFetcher|useSubmit|Navigate)\s+as\s/;
/** `const router = useRouter()`: what it is called decides what to look for. */
const ROUTER_RE = /(?:\b(?:const|let|var)\s+(?:([\w$]+)|(\{[^{}=]*\}))\s*=\s*)?\b(useRouter|useNavigate|useFetcher|useSubmit)\s*(?:<[^>()]*>)?\s*\(/g;
/** What draws another page: a frame, or htmx with `hx-get="/news"`. */
const FRAME_RE = /<(iframe|frame|embed|object)\b|\b(?:data-)?hx-(?:get|post|boost)\s*=\s*/g;
/** The same without a tag. */
const MADE_FRAME_RE = /['"`](?:iframe|frame|embed|object)['"`]\s*[,)]|\bcontentWindow\b/;
const FETCH_RE = /(?<![\w$])fetch\s*\(\s*/g;

/** The path in the first argument of a call. Undefined when only a run shows it, and an empty string when there is none. */
function pathAt(code: string, from: number): string | undefined {
  const text = code.slice(from, from + 400).replace(/^\d+\s*,\s*/, '');
  // `navigate(-1)`, and a call or a function without arguments.
  if (/^(?:\)|-?\d)/.test(text)) return '';
  const [whole = '', , written] = /^(['"`])((?:\\.|(?!\1)[^\\])*)\1/.exec(text) ?? [];
  // `'/news/' + id`
  if (/^\s*\+/.test(text.slice(whole.length)) && !/^[a-z][a-z\d+.-]*:\/\/[^/]+\//i.test(written ?? '')) return undefined;
  if (written === undefined) return undefined;
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(written)) return '';
  if (!written.startsWith('/')) return undefined;
  return written.replace(/\$\{[^}]*\}/g, 'x').replace(/[?#].*$/, '');
}

/** The pages of this app that `code` can open by itself. Undefined when only a run shows which ones. */
function opens(code: string): string[] | undefined {
  const paths = new Set<string | undefined>();
  const collect = (pattern: RegExp): void => {
    for (const match of code.matchAll(pattern)) paths.add(pathAt(code, match.index + match[0].length));
  };
  collect(OPENS_CALL_RE);
  collect(OPENS_VALUE_RE);
  if (/redirect/i.test(code)) collect(REDIRECT_SETTING_RE);
  if (REFRESH_RE.test(code) || RENAMED_RE.test(code)) paths.add(undefined);
  const routers = [...code.matchAll(/\bimport\s+(?:([\w$]+)|\{\s*default\s+as\s+([\w$]+))[^'"]*?\bfrom\s*['"]next\/router['"]/g)];
  for (const [, name, parts, hook] of [
    ...routers.map(([, first, second]): (string | undefined)[] => ['', first ?? second]),
    ...code.matchAll(ROUTER_RE),
  ]) {
    // `const { query } = useRouter()` only reads.
    if (parts && !/\b(?:push|replace|navigate|load|submit)\b|\.\.\./.test(parts)) continue;
    if (!name) {
      paths.add(undefined);
      continue;
    }
    const call = name.replaceAll('$', '\\$');
    const isFunction = hook === 'useNavigate' || hook === 'useSubmit';
    // Given to other code, it can go anywhere. The list of an effect is only a list.
    if (new RegExp(`[(,]\\s*${call}\\s*[,)]`).test(code.replace(/,\s*\[[^\]]*\]\s*\)/g, ')'))) paths.add(undefined);
    collect(new RegExp(isFunction ? `(?<![\\w$.])${call}\\s*\\(\\s*` : `(?<![\\w$.])${call}\\s*\\??\\.\\s*(?:push|replace|navigate|load|submit)\\s*\\(\\s*`, 'g'));
    if (hook === 'useFetcher') collect(new RegExp(`<${call}\\.Form\\b[^>]*?\\saction\\s*=\\s*\\{?\\s*`, 'g'));
  }
  if (paths.has(undefined)) return undefined;
  return [...paths].filter((path): path is string => Boolean(path));
}

/** The tag that starts at `from`, up to the `>` that ends it. `onLoad={() => go()}` has one of its own. */
function tagAt(code: string, from: number): string {
  let depth = 0;
  let quote = '';
  for (let at = from; at < code.length; at++) {
    const char = code[at]!;
    if (quote) quote = char === quote ? '' : quote;
    else if (/['"`]/.test(char)) quote = char;
    else if (char === '{') depth++;
    else if (char === '}') depth--;
    else if (char === '>' && depth <= 0) return code.slice(from, at);
  }
  return code.slice(from);
}

/** What a page draws can be any page once a part of the address is only known in a run: `/${name}`. */
const drawnAt = (code: string, from: number): string | undefined =>
  /^`[^`]*\$\{/.test(code.slice(from, from + 400)) ? undefined : pathAt(code, from);

/** The address of a frame. Undefined when it is not written in the tag. */
function frameAddress(tag: string): string | undefined {
  const attribute = /\s(:|v-bind:)?(?:src|data)\s*=\s*(\{\s*)?/.exec(tag);
  if (!attribute) return /\ssrcdoc\s*=/i.test(tag) && !/\{\s*\.\.\.|v-bind\s*=/.test(tag) ? '' : undefined;
  if (/\{\s*\.\.\./.test(tag)) return undefined;
  const rest = tag.slice(attribute.index + attribute[0].length);
  // Vue has the expression in quotes: `:src="'/news'"`.
  const value = attribute[1] ? rest.slice(1) : rest;
  // Html needs no quotes.
  return drawnAt(/^[/\w]/.test(value) && !attribute[1] && !attribute[2] ? `"${/^[^\s>]*/.exec(value)![0]}"` : value, 0);
}

/** The pages that a file draws or reads. Undefined when only a run shows which ones. An endpoint or an asset counts anyway. */
function includes(source: string): string[] | undefined {
  // `${host}/news` is a page of this app as often as one of another.
  const code = source.replace(/(?<=`)\$\{[^}]*\}(?=\/)/g, '');
  const paths = new Set<string | undefined>();
  if (MADE_FRAME_RE.test(code)) paths.add(undefined);
  for (const match of code.matchAll(FRAME_RE)) {
    const from = match.index + match[0].length;
    paths.add(match[1] ? frameAddress(tagAt(code, from)) : drawnAt(code, from));
  }
  const fetched = [...code.matchAll(FETCH_RE)].map((match) => drawnAt(code, match.index + match[0].length));
  for (const path of fetched) if (path !== undefined) paths.add(path);
  // A page is not JSON, so what is read as that comes from somewhere else.
  const unknown = fetched.filter((path) => path === undefined).length;
  if (unknown > (code.match(/\.json\s*\(/g)?.length ?? 0)) paths.add(undefined);
  if (paths.has(undefined)) return undefined;
  return [...paths].filter((path): path is string => Boolean(path));
}

/**
 * Adds what no import shows: the pages that a page opens, and files that a tool wrote from
 * others. Git leaves those out, so it never says that they changed.
 *
 * @param filesOf - The files behind an address
 */
export function completeGraph(graph: Map<string, Set<string>>, projectDir: string, filesOf: (path: string) => string[]): void {
  if (!(graph instanceof DependencyGraph)) return;
  const seen = new Set<string>();
  for (let open = [...graph.keys()]; open.length > 0; open = [...graph.keys()].filter((file) => !seen.has(file))) {
    for (const file of open) {
      seen.add(file);
      if (!CODE_RE.test(file) && !MARKDOWN_RE.test(file)) continue;
      const code = codeOf(file);
      const opened = opens(code)?.map((path) => filesOf(path));
      const drawn = includes(code)?.map((path) => filesOf(path));
      const isUnsure = !drawn || !opened || opened.some((files) => files.length === 0) || redirectingPackage(file, projectDir);
      if (isUnsure) graph.readsFiles.add(file);
      for (const page of new Set([...(opened ?? []), ...(drawn ?? [])].flat())) {
        graph.get(file)!.add(resolve(page));
        if (!graph.has(resolve(page))) addTo(graph, buildDependencyGraph([page], projectDir, (one) => graph.has(one)));
      }
    }
  }
  const files = [...graph.keys()].filter((file) => file.startsWith(resolve(projectDir) + sep));
  for (let from = 0; from < files.length; from += 500) {
    for (const file of gitLines(projectDir, ['check-ignore', '-z', '--', ...files.slice(from, from + 500)]) ?? []) graph.readsFiles.add(file);
  }
}

// ---------------------------------------------------------------------------
// Code that no page imports
// ---------------------------------------------------------------------------

/** True when `text` names `file` by the last part of its path, with or without its extension. */
function names(text: string, file: string): boolean {
  const stem = basename(file, extname(file)).replace(/^_/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`[/'"\`_]${stem}(?:[.'"\`/;\\s]|$)`).test(text);
}

/**
 * True when code that reads files may read this source file. Most projects have a script that reads
 * something, and data can be anything it reads. Source is only read by code that walks folders,
 * or that names the kind of file or a folder it is in.
 */
function mayRead(code: string, path: string): boolean {
  const folders = path.split('/').slice(0, -1).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const kind = extname(path).slice(1);
  return (
    /\b(?:readdir|opendir|glob|walk)|\*\*/i.test(code) ||
    new RegExp(`(?:\\.|\\b)${kind}\\b`).test(code) ||
    folders.some((name) => new RegExp(`[/'"\`]${name}[/'"\`]`).test(code))
  );
}

/** The first file that has the name of one of `targets` in its text, and does not import it. */
function whoNames(graphs: ReadonlyArray<Map<string, Set<string>>>, targets: readonly string[]): [file: string, target: string] | undefined {
  const written = targets.map((target) => {
    const name = basename(target);
    return { target, forms: [name, encodeURI(name), encodeURIComponent(name)] };
  });
  for (const graph of graphs) {
    for (const [file, imports] of graph) {
      const text = codeOf(file);
      const found = written.find(({ target, forms }) => file !== target && !imports.has(target) && forms.some((form) => text.includes(form)));
      if (found) return [file, found.target];
    }
  }
  return undefined;
}

/**
 * Why a change can show on pages that do not import it, or null when it cannot.
 *
 * @param changed - Changed files, as absolute paths. Harmless ones do not count
 * @param entryFiles - The pages. A change to one of them shows on that page
 * @param graph - What the pages import
 */
export function sharedCodeReason(
  changed: string[],
  entryFiles: string[],
  projectDir: string,
  graph: Map<string, Set<string>>,
  app: App,
): string | null {
  const proj = resolve(projectDir);
  const inProject = (file: string): string => file.slice(proj.length + 1).split(sep).join('/');
  const nameOf = (file: string): string => (file.startsWith(proj + sep) ? inProject(file) : file);
  const changedFiles = new Set(changed.map((file) => resolve(file)));
  const entries = new Set(entryFiles.map((file) => resolve(file)));
  const others = [...changedFiles].filter((file) => !entries.has(file) && (graph.has(file) || !isHarmless(file, proj)));

  // Nuxt and its modules import by name, from folders that any of them can add. Only a page is a page.
  const elsewhere = app.nuxtPages && others.find((file) => !app.nuxtPages!.some((dir) => inProject(file).startsWith(dir)));
  if (elsewhere) return `${nameOf(elsewhere)} changed, and Nuxt imports code without naming its file`;

  const tracked = gitLines(proj, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
  if (!tracked) return 'git does not list the files of the project';
  const code = tracked
    .map((path) => resolve(proj, path))
    .filter((file) => (CODE_RE.test(file) || isStyle(file)) && !isHarmless(file, proj) && existsSync(file));

  const configs = buildConfigs(proj);
  const settings = buildDependencyGraph(configs, proj);
  const settingsText = [...settings.keys()].map(codeOf).join('\n');
  const named = others.find((file) => names(settingsText, file) || (isStyle(file) && /additionalData|prependData/.test(settingsText)));
  if (named) return `${nameOf(named)} changed, and the settings of the build name it`;

  // What only a page outside this run uses does nothing for the pages in it.
  const pages = code.filter((file) => isPageFile(inProject(file), app, file));
  const ofOtherPages = buildDependencyGraph(pages.filter((file) => !graph.has(file)), proj, (file) => graph.has(file));
  const isWrapper = (file: string): boolean => WRAPPER_RE.test(inProject(file));
  const roots = [
    ...code.filter((file) => isWrapper(file) || (!graph.has(file) && !ofOtherPages.has(file))),
    ...configs,
    ...configs.flatMap((file) => namedFiles(file, proj)),
  ];
  const unseen = buildDependencyGraph(roots, proj);
  if (unseen.truncated) return 'the project has too many files to follow';
  const used = [...changedFiles].find((file) => unseen.has(file));
  if (used) return `${nameOf(used)} changed, and pages can use it without an import`;
  const who = whoNames([graph, unseen], [...changedFiles].filter((file) => !entries.has(file)));
  if (who) return `${nameOf(who[0])} names ${nameOf(who[1])}, which changed, and does not import it`;
  // A page is what it draws. For anything else, somebody may read it as a file.
  if (others.length === 0) return null;
  for (const reader of unseen.readsFiles) {
    const read = others.find((file) => !(CODE_RE.test(file) || isStyle(file)) || mayRead(codeOf(reader), inProject(file)));
    if (read) return `${nameOf(reader)} can read any file, and ${nameOf(read)} changed`;
  }
  const inPackages = (folders: string[]): boolean =>
    others.some((file) => !file.startsWith(proj + sep) || folders.some((dir) => file.startsWith(dir + sep)));
  const user = [...unseen.packages].find(([, folders]) => inPackages(folders));
  if (user) return `${nameOf(user[0])} uses a package of this repository, and ${nameOf(others[0]!)} changed`;
  for (const file of unseen.keys()) {
    // The settings of a build name packages that only the build knows.
    const missing = unresolvedImports(file, proj).find((name) => !configs.includes(file) || name.startsWith('.'));
    if (missing) return `unresolved import ${missing} in ${nameOf(file)}`;
  }
  return null;
}

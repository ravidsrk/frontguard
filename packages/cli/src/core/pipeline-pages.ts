/**
 * Which pages a run checks beyond the ones it finds, and what an answer such as 404 means for a page.
 *
 * A page with a baseline is checked until somebody prunes it. A page that breaks often loses its links or
 * its file too, so a run that only looked at what it finds would pass.
 */

import type { BaselineManifest, CaptureRunnerName, FrontguardConfig, Route, RunResult, ScreenshotResult } from './types.js';
import { resolveRouteModes } from './config.js';
import { STORY_PATH_RE, selectedCaptureRunner } from '../discovery/capture-runner.js';
import { canonicalize } from '../discovery/canonical.js';
import { LOGIN, LOGS_OUT, PATTERN_ADVICE, uselessPatterns, reasonLeftOut } from '../discovery/left-out.js';
import { nameWithoutHash } from '../discovery/page-names.js';
import { baseFolder, isHttpUrl, isInFolder, isOriginBoundPath, routeUrl, startPage, slashForms } from '../discovery/story-url.js';
import { hasLogin, shotsFromManifest } from '../storage/prune-baselines.js';
import type { ProjectFolder } from '../storage/project-folder.js';
import { pruneAdvice, type Origins } from '../storage/saved-from.js';
import { CLI_COMMAND, plural } from '../utils/text.js';
import { logger } from '../utils/logger.js';

/** What `discoverAllRoutes` learns besides the pages. */
export class Discovery {
  /** How the app was searched. Absent when the config lists its pages, or compares stories. */
  via?: 'crawl' | 'filesystem';
  /** Pages that were found but are not checked, and why. */
  readonly leftOut = new Map<string, string>();
  /** The folder that the crawl stayed in: that of `baseUrl`, or empty for the whole host. */
  scope?: string;
  /** Linked pages that the crawl had no room to look at. They can be many. */
  beyond?: { pages: Set<string>; limit: number };
  /** Linked pages that are more than `limit` links from `start`. */
  deeper?: { pages: Set<string>; limit: number; start: string };
  /** The first pages are the same for somebody without the saved login. */
  idleLogin?: boolean;
  /** Pages that were found and that `discover.exclude` leaves out. Absent when it does not apply. */
  excluded?: Set<string>;
  /** Linked pages that led to another page of the app, and its address. */
  readonly redirects = new Map<string, string>();
  /** Pages that did not answer as they should. A filter that looks at the code only must not skip them. */
  readonly failing = new Set<string>();
  /** Pages that have a file in this project, so they are not only on another branch. */
  readonly withFile = new Set<string>();
  /** The paths of all stories in the index, also of the ones that the config leaves out. Absent when it could not be read. */
  stories?: ReadonlySet<string>;
  /** Stories that are in the index, but that this run does not compare, and why. */
  storiesLeftOut?: ReadonlyMap<string, string>;
}

export const RUNNER_NAMES: Record<CaptureRunnerName, string> = { storybook: 'Storybook', ladle: 'Ladle', histoire: 'Histoire' };

/** Then another search would compare the app in place of the stories, and a prune would remove all of their baselines. */
export const noStoryLeft = (runner: CaptureRunnerName): string =>
  `The settings leave out every story of ${RUNNER_NAMES[runner]}, so there is nothing to check. Check ${runner}.stories and ${runner}.exclude.`;

const isGone = (status: number): boolean => status === 404 || status === 410;

/** True for a page that Frontguard found by itself. Nobody has said that it exists. */
const wasFound = ({ discoveredVia }: Route): boolean => discoveredVia === 'crawl' || discoveredVia === 'filesystem';

/** What took the baselines of a page: `routes` for a page of the app, or the name of a story runner. */
export function savedRunner(page: string, manifest: BaselineManifest): string {
  const runners = Object.values(manifest.routes[page]?.snapshots ?? {}).map(({ fingerprint }) => fingerprint?.captureRunner);
  const runner = runners.find((name) => name && name !== 'routes');
  if (runner || runners.includes('routes') || !STORY_PATH_RE.test(page)) return runner ?? 'routes';
  // An old manifest does not say, but the path does.
  return page.startsWith('/iframe') ? 'storybook' : page.startsWith('/?') ? 'ladle' : 'histoire';
}

/**
 * Whose baseline that of `page` is. `app`: a search of this app checks it. `other`: it belongs to `frontguard monitor`,
 * to stories, or to an app in another folder, and a run for those checks it. Otherwise nothing
 * checks it, and this is why.
 */
export function ownerOf(
  page: string,
  manifest: BaselineManifest,
  config: Pick<FrontguardConfig, 'baseUrl'>,
  { via, scope = baseFolder(config.baseUrl) }: Pick<Discovery, 'via' | 'scope'>,
  folder?: ProjectFolder,
): 'app' | 'other' | { why: string } {
  if (isHttpUrl(page) || folder?.isElsewhere(manifest.routes[page]?.folder) || savedRunner(page, manifest) !== 'routes') return 'other';
  if (!isOriginBoundPath(page, config.baseUrl)) return { why: 'its name is not an address in this app' };
  if (via === 'filesystem') {
    const start = startPage(config.baseUrl);
    return page !== '/' || start === '/' ? 'app' : { why: `baseUrl leads to ${start} now` };
  }
  return isInFolder(new URL(page, config.baseUrl).pathname, scope) ? 'app' : { why: `it is outside ${scope}/, where the crawl looks for pages` };
}

/** The stories of the runner that have a baseline, but are not in `stories`. */
export function lostStories(manifest: BaselineManifest, config: FrontguardConfig, stories: ReadonlySet<string>, folder?: ProjectFolder): string[] {
  const runner = selectedCaptureRunner(config);
  return Object.keys(manifest.routes ?? {}).filter(
    (page) => !stories.has(page) && savedRunner(page, manifest) === runner && !folder?.isElsewhere(manifest.routes[page]?.folder),
  );
}

/**
 * `routes`, where a page that the app or the config now gives with or without a last slash keeps the name of its baseline. `/docs` and
 * `/docs/` have one baseline file, so they are one page. It is still opened as given, because some servers
 * answer one of the two with something else. When the baseline shows the other one, a listed page that is not there
 * is looked for at that address too.
 */
export function withSavedNames(routes: Route[], manifest: BaselineManifest | null, found: Discovery, unlisted: readonly string[] = []): Route[] {
  const names = new Set(routes.map(({ path }) => path));
  return routes.map((route) => {
    const { path, label } = route;
    const saved = slashForms(path)[1];
    if (unlisted.includes(path)) {
      // The name in a report does not say how the page was opened, and somebody can type either form.
      const name = !manifest?.routes?.[path] && saved && manifest?.routes?.[saved] && !names.has(saved) ? saved : path;
      return { ...route, path: name, ...savedForm(name, manifest), ...(label === path ? { label: name } : {}) };
    }
    const isListed = route.discoveredVia === 'config';
    if (!saved || !(wasFound(route) || isListed)) return route;
    const name = !manifest?.routes?.[path] && manifest?.routes?.[saved] && !names.has(saved) ? saved : path;
    const lastSlash = path.endsWith('/');
    // The form that the baseline shows. Opening the other one is only right when that is it: a listed page that is gone has to fail.
    const shown = manifest?.routes?.[name]?.lastSlash ?? name.endsWith('/');
    const eitherSlash = isListed && route.status === undefined && shown !== lastSlash ? true : undefined;
    if (name === path) return eitherSlash ? { ...route, eitherSlash, lastSlash } : route;
    for (const pages of [found.failing, found.withFile]) if (pages.has(path)) pages.add(saved);
    return { ...route, path: name, ...(eitherSlash && { eitherSlash }), lastSlash, ...(label === path ? { label: name } : {}) };
  });
}

/** How to open a page that is known only by the name of its baseline. */
const savedForm = (page: string, manifest: BaselineManifest | null): Pick<Route, 'lastSlash' | 'eitherSlash'> =>
  slashForms(page)[1] ? { eitherSlash: true, lastSlash: manifest?.routes?.[page]?.lastSlash } : {};

/** Whether the address of the page that a name had when its baseline was saved held a secret. */
export const hadSecret = (page: string, manifest: BaselineManifest): boolean =>
  Object.values(manifest.routes[page]?.snapshots ?? {}).some(({ hasSecret }) => hasSecret);

/** Why a page with a secret in its address is not checked when no link leads to it. */
export const NOT_FOUND_WITH_SECRET = 'its address has a secret that is not saved, and no page of this run has its name';

/**
 * The pages of `routes` whose baseline has another name now, or whose name has the baseline of another page.
 * That happens to pages that only a secret tells apart: their secret was replaced, or they got or lost
 * their hash, because that depends on the other pages (see `nameRoutes`). They are not new.
 */
export function renamedPages(routes: readonly Route[], manifest: BaselineManifest | null): Set<string> {
  if (!manifest?.routes) return new Set();
  const names = new Set(routes.map(({ path }) => path));
  /** The names of pages, without a hash, that have a baseline which no page of this run can be sure to own. */
  const loose = new Set(Object.keys(manifest.routes).filter((page) => !names.has(page)).map(nameWithoutHash));
  const renamed = new Set<string>();
  for (const { path, address, discoveredVia } of routes) {
    // A crawl checks each path once, with whatever secret its first link has.
    if (discoveredVia !== 'config' || !manifest.routes[path] || hadSecret(path, manifest) === (address !== undefined)) continue;
    renamed.add(path);
    loose.add(nameWithoutHash(path));
  }
  for (const { path, address } of routes) {
    if (address !== undefined && !manifest.routes[path] && loose.has(nameWithoutHash(path))) renamed.add(path);
  }
  return renamed;
}

/** Older versions saved a monitored page under its whole address, with the login in it. */
export function warnAboutLogins(manifest: BaselineManifest | null, config?: FrontguardConfig): void {
  const old = Object.keys(manifest?.routes ?? {}).filter(hasLogin);
  if (old.length === 0) return;
  logger.warn(
    `${plural(old.length, 'page')} in the baselines ${old.length === 1 ? 'has' : 'have'} a name and password in the address: ${old.join(', ')}. ` +
    `They are not used any more, so the same pages are new now. Save them again, ${pruneAdvice(config)}, and change the password: it is in the git history.`,
  );
}

export const RENAMED =
  'Only a secret in its address tells this page from another one, so its name can change with that secret and with the list of pages. ' +
  `This run has no baseline that is surely of this page. If it looks right, run \`${CLI_COMMAND} update-baselines\`.`;

/** Names the patterns of `discover.exclude` that match no page, because a typo there changes nothing that anybody sees. */
export function warnAboutUselessExclude({ excluded }: Discovery, config: FrontguardConfig, manifest: BaselineManifest | null = null): void {
  if (!excluded) return;
  for (const pattern of uselessPatterns([...excluded, ...Object.keys(manifest?.routes ?? {})], config)) {
    logger.warn(`discover.exclude has "${pattern}", but no page that was found is called that, so it leaves out nothing. ${PATTERN_ADVICE}`);
  }
}

/**
 * The pages with a baseline for the sizes, browsers and modes of this run that the search did not find.
 * Also completes the pages that are left out.
 */
export function lostPages(...given: Parameters<typeof findLost>): Route[] {
  const [, manifest, config, found] = given;
  const lost = findLost(...given);
  warnAboutUselessExclude(found, config, manifest);
  const { pages = new Set<string>(), limit } = found.beyond ?? {};
  for (const { path } of lost) for (const name of slashForms(path)) {
    pages.delete(name);
    found.deeper?.pages.delete(name);
  }
  nameDeeper(found.deeper);
  // Their names would fill the report, so only their number is in it.
  if (pages.size > 0) found.leftOut.set(plural(pages.size, 'more linked page'), `the crawl stops after ${limit} addresses`);
  return lost;
}

function nameDeeper(deeper: Discovery['deeper']): void {
  if (!deeper?.pages.size) return;
  const { limit, start } = deeper;
  const names = [...deeper.pages];
  logger.note(
    `Not opened, because more than ${plural(limit, 'link')} from ${start}: ${names.slice(0, 3).join(', ')}${names.length > 3 ? `, and ${names.length - 3} more` : ''}. ` +
      'To check them, raise discover.maxDepth, or list your pages under routes',
  );
}

function findLost(
  routes: readonly Route[],
  manifest: BaselineManifest | null,
  config: FrontguardConfig,
  found: Discovery,
  folder: () => ProjectFolder | undefined,
): Route[] {
  const { via } = found;
  if (!manifest?.routes) return [];
  const runner = config.routes?.length ? null : selectedCaptureRunner(config);
  if (runner) {
    const name = RUNNER_NAMES[runner];
    const why = found.stories ? `it is not in ${name} any more` : `${name} could not be read`;
    const compared = new Set([...(found.stories ?? [])].filter((story) => !found.storiesLeftOut?.has(story)));
    for (const story of lostStories(manifest, config, compared, folder())) found.leftOut.set(story, found.storiesLeftOut?.get(story) ?? why);
  }
  if (!via) return [];
  const known = new Set(routes.flatMap(({ path }) => slashForms(path)));
  const saved = new Set<string>();
  for (const { route, viewport, browser, mode } of shotsFromManifest(manifest)) {
    if (known.has(route) || !config.viewports.includes(viewport) || !config.browsers.some((name) => name === browser)) continue;
    if (resolveRouteModes(route, config.modes).some(({ name }) => (name ?? '') === (mode ?? ''))) saved.add(route);
  }
  if (saved.size === 0) return [];
  const mine = folder();
  const lost: string[] = [];
  const renamed = new Set([...renamedPages(routes, manifest)].map(nameWithoutHash));
  const withSecret = new Set(routes.filter(({ address }) => address !== undefined).map(({ path }) => nameWithoutHash(path)));
  for (const page of saved) {
    const owner = ownerOf(page, manifest, config, found, mine);
    // Only the address of a page of this host can be compared with the patterns.
    if (owner === 'other') continue;
    const why = reasonLeftOut(page, config);
    if (why) {
      found.leftOut.set(page, why);
      continue;
    }
    const plain = nameWithoutHash(page);
    // Its address had a secret that is not known any more, so nothing can open it.
    if (owner === 'app' && (hadSecret(page, manifest) || renamed.has(plain) || (plain !== page && withSecret.has(plain)))) {
      found.leftOut.set(page, NOT_FOUND_WITH_SECRET);
    } else if (owner === 'app') lost.push(page);
    else found.leftOut.set(page, owner.why);
  }
  if (lost.length > 0) logger.info(`Also checking ${plural(lost.length, 'page')} that ${lost.length === 1 ? 'has a baseline but was' : 'have a baseline but were'} not found: ${lost.join(', ')}`);
  return lost.map((path) => {
    const [, other] = slashForms(path);
    // The crawl can have seen the link and stopped before it.
    const isLinked = (name: string): boolean => found.beyond?.pages.has(name) === true || found.deeper?.pages.has(name) === true || found.leftOut.has(name);
    const linked = other && isLinked(other) && !isLinked(path);
    for (const name of slashForms(path)) found.leftOut.delete(name);
    return { path, label: path, discoveredVia: via, ...(linked ? { lastSlash: other.length > path.length } : savedForm(path, manifest)) };
  });
}

/** `routes` as a plugin gave them back. When it added one of `lost` itself, its settings win. */
export function withoutDoubles(routes: Route[], lost: readonly Route[]): Route[] {
  if (lost.length === 0) return routes;
  const own = new Set(routes.filter((route) => !lost.includes(route)).flatMap(({ path }) => slashForms(path)));
  return routes.flatMap((route) => {
    if (lost.includes(route)) return own.has(route.path) ? [] : [route];
    // It keeps the name of its baseline, as in `withSavedNames`.
    const saved = lost.find(({ path }) => path !== route.path && slashForms(path).includes(route.path))?.path;
    return [saved && !isHttpUrl(route.path) ? { ...route, path: saved, lastSlash: saved.length < route.path.length } : route];
  });
}

/** Names the pages with a baseline that a plugin took out of the run, and no page that it put in. */
export function noteTakenOut(before: readonly Route[], after: readonly Route[], manifest: BaselineManifest | null, found: Discovery): void {
  const kept = new Set(after.flatMap(({ path }) => slashForms(path)));
  for (const path of kept) found.leftOut.delete(path);
  for (const { path } of before) {
    if (!kept.has(path) && manifest?.routes?.[path]) found.leftOut.set(path, 'a plugin took it out');
  }
}

/** A page that nobody listed, has no baseline, and does not exist: a link that leads nowhere. */
export function isDeadLink({ httpStatus, route }: ScreenshotResult, hasBaseline: boolean): boolean {
  return httpStatus !== undefined && isGone(httpStatus) && !hasBaseline && wasFound(route);
}

/**
 * What to do about a page with a baseline that is gone. With `leftOut`, the reason, it is a page of another
 * branch, so nothing is wrong here. A `note` goes to the error, and says what is known and what to do.
 */
export async function goneProblem(
  { httpStatus, route }: ScreenshotResult,
  manifest: BaselineManifest | null,
  found: Discovery,
  origins: Origins,
): Promise<{ leftOut?: string; note?: string }> {
  if (httpStatus === undefined || !isGone(httpStatus) || !wasFound(route)) return {};
  // With its file here, it is not a page of another branch.
  return found.withFile.has(route.path) && !origins.isBehindFiles ? { note: origins.goneHere(manifest, route.path) } : origins.gone(manifest, route.path);
}

/** What is wrong with a page that answered, but not with the status that it should have. */
export function statusProblem({ route, httpStatus: status = 0, openedByActions }: Pick<ScreenshotResult, 'route' | 'httpStatus' | 'openedByActions'>, config?: FrontguardConfig): string {
  if (openedByActions) {
    return `The actions of the route led to a page that answered HTTP ${status}${route.status === undefined ? '' : `, and the route has status: ${route.status}`}. Check the actions. If you want to see that page, set status: ${status} on the route.`;
  }
  const what = `The page answered HTTP ${status}.`;
  if (route.status !== undefined) return `The page answered HTTP ${status}, and its route has status: ${route.status}.`;
  if (status === 401 || status === 403) return `${what} If it needs a login, set auth.storageState.`;
  if (route.discoveredVia === 'monitor') return what;
  // `goneProblem` has more to say.
  if (wasFound(route)) return what;
  const gone = isGone(status) ? ` If it is gone on purpose, ${config?.unlisted?.length ? '' : 'take it out of routes and '}${pruneAdvice(config)}.` : '';
  return `${what}${gone} If it should answer like this, set status: ${status} on its route.`;
}

/**
 * True when a listed page may pass with an answer such as 404: it still looks like its baseline, so
 * the answer is nothing new. Some hosts send every page of an app with 404, and the page is fine.
 */
export function mayPassWithStatus(route: Route): boolean {
  return route.status === undefined && !wasFound(route);
}

/** True when a page led to another site, such as the login of a host. `www`, `https` and a new domain with the same page are the same site. */
export function isElsewhere(asked: string, landed: string): boolean {
  const [from, to] = [asked, landed].map((url) => new URL(url)) as [URL, URL];
  const hostOf = ({ hostname, port }: URL): string => `${hostname.replace(/^www\./, '')}:${port}`;
  return hostOf(from) !== hostOf(to) && (from.pathname.replace(/\/$/, '') !== to.pathname.replace(/\/$/, '') || LOGIN.test(to.host));
}

/**
 * Warns when the app shows another page in place of the ones that were opened, as it does when a login has expired:
 * several of them end at one page that is not checked, or one of them ends at a login although there is `auth`.
 * Or the search saw no difference that the login makes.
 * Only pages for which `isOpen` is true count. The baseline of any other page looks the same, so somebody has said yes to it.
 * Returns what it said, for the report.
 */
export function warnAboutRedirects(shots: readonly ScreenshotResult[], { redirects, idleLogin }: Discovery, config: FrontguardConfig, isOpen?: (page: string) => boolean): string[] {
  const said: string[] = [];
  const checked = new Set(shots.map(({ route }) => canonicalize(routeUrl(config.baseUrl, route))));
  const from = new Map<string, Set<string>>();
  // The crawl has a page as it was linked, and the shot has its name.
  const open = (page: string, landed: string): void =>
    void from.set(canonicalize(landed), (from.get(canonicalize(landed)) ?? new Set()).add(page.replace(/(.)\/$/, '$1')));
  for (const [page, landed] of redirects) if (!isOpen || isOpen(new URL(landed).pathname)) open(page, landed);
  for (const { route, landed } of shots) if (landed && (!isOpen || isOpen(route.path))) open(route.path, landed);
  for (const [address, pages] of from) {
    const shown = address.replace(new URL(config.baseUrl).origin, '');
    const toLogin = LOGIN.test(shown) ? [...pages].filter((page) => !LOGIN.test(page) && !LOGS_OUT.test(page)) : [];
    if (!(config.auth && toLogin.length > 0) && (pages.size < 2 || checked.has(address)) && !isElsewhere(config.baseUrl, address)) continue;
    const logout = [...pages].find((page) => LOGS_OUT.test(page));
    const advice = config.auth?.storageState
      ? logout
        ? `Opening ${logout} ended the login. ${config.routes?.length ? 'Take it out of routes' : 'Put it in discover.exclude'}, save a new login to ${config.auth.storageState} and run this again.`
        : `If the login has expired, save a new one to ${config.auth.storageState} and run this again.`
      : 'If they need a login, set auth.storageState.';
    said.push(`Instead of ${[...pages].slice(0, 5).join(', ')}${pages.size > 5 ? ` and ${pages.size - 5} more` : ''} the app showed ${shown}. ${advice}`);
  }
  if (idleLogin && said.length === 0 && (!isOpen || shots.some(({ route }) => isOpen(route.path)))) {
    said.push(`The first pages show nothing that needs the login in ${config.auth?.storageState}. If it holds more than settings, such as a theme, it has expired: save a new one and run this again.`);
  }
  for (const line of said) logger.warn(line);
  return said;
}

/** Puts the pages that were not checked on the result. */
export function noteNotChecked(result: RunResult, unreached: readonly string[], leftOut: ReadonlyMap<string, string>): void {
  const pages = new Set([...unreached, ...leftOut.keys()]);
  if (pages.size > 0) result.notChecked = [...pages];
  if (leftOut.size > 0) result.notCheckedReasons = Object.fromEntries(leftOut);
}

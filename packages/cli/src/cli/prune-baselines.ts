/**
 * `frontguard prune-baselines` removes tip shots the full config does not
 * declare, or whose pages the app answers with 404 when Frontguard finds the
 * pages by itself, and drops orphan-branch commits that are not merge-base ancestors.
 * Dry run unless `--apply` is set. `--routes` and `--shard` refuse.
 */

import { loadConfigOr } from '../core/config.js';
import { RUNNER_NAMES, hadSecret, lostStories, noStoryLeft, ownerOf, savedRunner } from '../core/pipeline-pages.js';
import { atAddress } from '../core/pipeline-plugins.js';
import { DivergedBaselinesError, UnknownBaselinesError } from '../core/pipeline-errors.js';
import type { FrontguardPlugin } from '../core/plugins.js';
import type { BaselineManifest, FrontguardConfig } from '../core/types.js';
import { comparedRunner, selectedCaptureRunner, STORY_PATH_RE } from '../discovery/capture-runner.js';
import { discoverRoutesFromFilesystem } from '../discovery/filesystem.js';
import { discoverHistoireRoutesForConfig } from '../discovery/histoire.js';
import { discoverLadleRoutesForConfig } from '../discovery/ladle.js';
import { ENDS_LOGIN, NOTHING_LEFT, reasonLeftOut } from '../discovery/left-out.js';
import { whyLeftOut } from '../discovery/story-match.js';
import { readableName } from '../discovery/story-url.js';
import { discoverStorybookRoutesForConfig } from '../discovery/storybook.js';
import { assertHttpUrl, baseFolder, isHttpUrl, isInFolder, isOriginBoundPath, pageUrl, slashForms } from '../discovery/story-url.js';
import { certificateOptions, fetchFrom, proxyHint, signedIn } from '../utils/local-https.js';
import { getLogLevel, setLogLevel } from '../utils/logger.js';
import { decoded, redact } from '../utils/redact.js';
import { plural } from '../utils/text.js';
import {
  applyBaselinePrune,
  formatPrunePlan,
  isMergeBaseAncestor,
  mergeBaseCommit,
  planBaselinePrune,
  readBaselineCommits,
  targetKey,
  tipManifest,
  type PruneShot,
} from '../storage/prune-baselines.js';
import { kindOf, listedKeys, OtherConfigs } from '../storage/other-configs.js';
import { BASELINE_BRANCH, baselineBranch, beforePush, elsewhereHint, notePruned, pushCommand } from '../storage/baseline-state.js';
import { ProjectFolder } from '../storage/project-folder.js';
import { addsPage, type FilesByCommit } from '../storage/added-page.js';
import { elsewhereReason, Origins } from '../storage/saved-from.js';

// `update-baselines --undo` is as rare, so it shares this file outside of the bin.
export { undoLastBaselines } from '../storage/undo-baselines.js';

/** Only a run knows the pages of such a plugin, so its shots must not look forgotten. */
export function pluginCanAddPages(plugin: FrontguardPlugin): boolean {
  // Ours for performance budgets uses `beforeRender` to pass on a script, and leaves the pages alone.
  if (plugin.name === 'frontguard-perf-budgets') return false;
  return Boolean(plugin.beforeDiscover || plugin.afterDiscover || plugin.beforeRender);
}

type Asker = { of(url: string): Promise<{ status: number; url: string; html?: string }>; close(): Promise<void> };

/** Opens pages without a browser. Signs in like the capture does. */
async function openAsker(config: FrontguardConfig): Promise<Asker> {
  const timeout = config.pageTimeout ?? 30_000;
  if (!config.auth?.storageState) {
    return {
      of: async (address) => {
        const response = await fetchFrom(address, { signal: AbortSignal.timeout(timeout) });
        const { status, url } = response;
        return { status, url, html: await response.text() };
      },
      close: async () => {},
    };
  }
  const { request } = await import('playwright');
  const { username, password } = new URL(config.baseUrl);
  const context = await request.newContext({
    storageState: config.auth.storageState,
    ...(username ? { httpCredentials: { username: decoded(username), password: decoded(password) } } : {}),
    ...certificateOptions(config.baseUrl),
  });
  return {
    of: async (address) => {
      const response = await context.get(signedIn(address).url, { timeout });
      return { status: response.status(), url: response.url(), html: await response.text() };
    },
    close: () => context.dispose(),
  };
}

/** What a prune may remove, when the config does not list the pages. */
interface Declared {
  keys: Set<string>;
  complete: boolean;
  /** Why nothing is removed, when `complete` is false. */
  reason?: string;
  /** Pages that stay although this config does not check them, and why. */
  kept?: Map<string, string>;
  /** Pages that the config leaves out, and why. They can be fine, so the plan says it. */
  excluded?: Map<string, string>;
  /** What was asked, and which pages it does not have. */
  answered?: { where: string; asked: string[]; gone: string[] };
  /** What was asked. */
  note?: string;
}

/** What to say when too much is gone at once. That is more often another app, or a broken one, than a clean-up. */
function doubtAbout(asked: readonly string[], gone: readonly string[], where: string): string | undefined {
  const isMost = gone.length >= 3 && gone.length * 2 > asked.length;
  const isAllButStart = gone.length > 0 && asked.filter((page) => !gone.includes(page)).every((page) => page === '/');
  if (!isMost && !isAllButStart) return undefined;
  return `${gone.length} of ${plural(asked.length, 'page')} with a baseline ${gone.length === 1 ? 'is' : 'are'} gone at ${where}. If that is the right app, and they are gone on purpose, add --confirm-gone.`;
}

/** Collects the pages that the config leaves out. A plugin can put one back into every run, so then its baseline stays. */
function leftOutPages(config: FrontguardConfig, isConfirmed: boolean): { excluded: Map<string, string>; kept: Map<string, string>; leaveOut(page: string, why: string): void } {
  const excluded = new Map<string, string>();
  const kept = new Map<string, string>();
  const pluginMayAdd = !isConfirmed && config.plugins?.some(pluginCanAddPages);
  return {
    excluded,
    kept,
    leaveOut(page, why) {
      if (pluginMayAdd) kept.set(page, `${why.replace(/\bit\b/, 'them')}, but a plugin can add them again. If none does, add --confirm-gone`);
      else excluded.set(page, why);
    },
  };
}

/**
 * The shots that stay when Frontguard finds the pages by itself: all of them, but for the pages that the
 * app answers with 404, and the ones that `discover.exclude` leaves out. A page that fails in another way stays.
 */
async function stillThere(
  shots: readonly PruneShot[],
  manifest: BaselineManifest,
  config: FrontguardConfig,
  cwd: string,
  folder: ProjectFolder | undefined,
  isConfirmed: boolean,
): Promise<Declared> {
  const via = config.discover?.startUrl || !discoverRoutesFromFilesystem(cwd)?.length ? 'crawl' : 'filesystem';
  const asker = await openAsker(config);
  const read = async (address: string): Promise<Awaited<ReturnType<Asker['of']>> | undefined> => {
    try {
      return await asker.of(address);
    } catch {
      return undefined;
    }
  };
  try {
    const { startUrl = '/' } = config.discover ?? {};
    const start = await read(startUrl.startsWith('/') ? pageUrl(config.baseUrl, startUrl) : startUrl);
    // The crawl searches the whole host when the app leads out of the folder of `baseUrl`.
    const base = baseFolder(config.baseUrl);
    const scope = start && !isInFolder(new URL(start.url).pathname, base) ? '' : base;

    const gone = new Set<string>();
    const { excluded, kept, leaveOut } = leftOutPages(config, isConfirmed);
    const asked: string[] = [];
    for (const page of new Set(shots.map(({ route }) => route))) {
      const owner = ownerOf(page, manifest, config, { via, scope }, folder);
      if (owner === 'other') continue;
      const why = reasonLeftOut(page, config);
      if (why === ENDS_LOGIN && !isConfirmed) kept.set(page, 'opening them would end the login in auth.storageState. If they are gone, add --confirm-gone');
      else if (why) leaveOut(page, why);
      else if (owner === 'app' && !isConfirmed && hadSecret(page, manifest)) kept.set(page, 'their address has a secret that is not saved, so this command cannot open them. If they are gone, add --confirm-gone');
      else if (owner === 'app' || (isConfirmed && isOriginBoundPath(page, config.baseUrl))) asked.push(page);
      else kept.set(page, owner.why);
    }

    if (asked.length === 0 && excluded.size > 0 && !isConfirmed) return { keys: new Set(), complete: false, reason: `${NOTHING_LEFT} To remove the baselines of all of them, add --confirm-gone.` };

    let answers = 0;
    const missing: string[] = [];
    const open = [...asked];
    const ask = async (): Promise<void> => {
      for (let page = open.shift(); page !== undefined; page = open.shift()) {
        // A run keeps this name when the app links the page with or without the last slash now, so one that answers is enough.
        const statuses: (number | undefined)[] = [];
        for (const name of slashForms(page)) {
          statuses.push((await read(pageUrl(config.baseUrl, name, via)))?.status);
          if (statuses.at(-1) !== 404 && statuses.at(-1) !== 410) break;
        }
        // One that does not answer can answer next time, so its baseline stays.
        if (statuses.some(Boolean)) answers++;
        if (statuses.every((status) => status === 404 || status === 410)) missing.push(page);
      }
    };
    await Promise.all([ask(), ask(), ask(), ask()]);
    for (const page of missing) gone.add(page);

    const title = /<title[^>]*>([^<]*)/i.exec(start?.html ?? '')?.[1]?.replace(/\s+/g, ' ').trim();
    const where = `${config.baseUrl}${title ? ` ("${title.slice(0, 80)}")` : ''}`;
    const keys = new Set(shots.filter(({ route }) => !gone.has(route) && !excluded.has(route) && !kept.has(route)).map(targetKey));
    const complete = asked.length === 0 || (answers > 0 && missing.length < asked.length);
    if (!complete) {
      const reason = answers === 0
        ? `Nothing answers at ${config.baseUrl}, so this command cannot tell which pages are gone. Start your app, or pass --url.${proxyHint(config.baseUrl)}`
        : `${where} answers 404 for every page that has a baseline, so nothing is removed. Check the address, or pass --url.`;
      return { keys, complete, reason };
    }
    return { keys, complete, kept, excluded, answered: { where, asked, gone: missing }, ...(asked.length > 0 ? { note: `Asked ${where} for ${plural(asked.length, 'page')}.` } : {}) };
  } finally {
    await asker.close();
  }
}

/** The shots that stay when the config compares stories: all, but for the stories that the index does not have or that the settings leave out. */
async function stillStories(
  shots: readonly PruneShot[],
  manifest: BaselineManifest,
  config: FrontguardConfig,
  folder: ProjectFolder | undefined,
  isConfirmed: boolean,
): Promise<Declared> {
  const runner = selectedCaptureRunner(config)!;
  // The index is enough. Leaving all stories out keeps their settings from being read in a browser.
  const only = { ...config, [runner]: { ...config[runner], stories: undefined, exclude: ['**'] } };
  // They would say that they found no story.
  const level = getLogLevel();
  if (level === 'info') setLogLevel('warn');
  const found = await { storybook: discoverStorybookRoutesForConfig, ladle: discoverLadleRoutesForConfig, histoire: discoverHistoireRoutesForConfig }[runner](only).finally(() => setLogLevel(level));
  const name = RUNNER_NAMES[runner];
  if (!found?.known.length) {
    return { keys: new Set(), complete: false, reason: `The index of ${name} could not be read or has no stories, so this command cannot tell which stories are gone.` };
  }
  const all = lostStories(manifest, config, new Set(), folder);
  // Baselines have readable names, and the index gives addresses, where each letter outside ASCII is encoded.
  const known = new Set(found.known.map(readableName));
  const gone = all.filter((story) => !known.has(readableName(story)));
  const { excluded, kept, leaveOut } = leftOutPages(config, isConfirmed);
  let isAnyLeft = false;
  for (const [story, targets] of found.targets) {
    const why = whyLeftOut(runner, config[runner]!, targets);
    if (!why) isAnyLeft = true;
    else for (const saved of all) if (readableName(saved) === readableName(story)) leaveOut(saved, why);
  }
  if (!isAnyLeft && !isConfirmed) return { keys: new Set(), complete: false, reason: `${noStoryLeft(runner)} To remove the baselines of all of them, add --confirm-gone.` };
  const where = config[runner]?.url ?? `${name} (${plural(found.known.length, 'story', 'stories')})`;
  const isGoing = ({ route }: PruneShot): boolean => gone.includes(route) || excluded.has(route) || kept.has(route);
  return { keys: new Set(shots.filter((shot) => !isGoing(shot)).map(targetKey)), complete: true, kept, excluded, answered: { where, asked: all.filter((story) => !excluded.has(story)), gone }, note: 'Stories with frontguard.skip are in the index too, so their baselines stay.' };
}

export async function runPruneBaselines(options: {
  cwd: string;
  apply: boolean;
  /** A person says that the pages are gone on purpose, however many they are. */
  confirmGone?: boolean;
  configPath?: string;
  url?: string;
  routesFlag?: string;
  shardFlag?: string;
  env?: NodeJS.ProcessEnv;
  stdout?: (text: string) => void;
}): Promise<number> {
  const print = options.stdout ?? ((text: string) => process.stdout.write(`${text}\n`));
  const write = (text: string): unknown => print(redact(text));
  const env = options.env ?? process.env;
  const filtered = (options.routesFlag ?? '').trim().length > 0;
  const sharded = (options.shardFlag ?? env.FRONTGUARD_SHARD ?? '').trim().length > 0;

  if (filtered || sharded) {
    const plan = planBaselinePrune({
      commitsNewestFirst: [],
      declared: new Set(),
      declaredComplete: false,
      discoveryIncomplete: false,
      isMergeBaseAncestor: () => 'unknown',
      filtered,
      sharded,
    });
    write(formatPrunePlan(plan, options.apply));
    return 2;
  }

  const previous = process.cwd();
  let config: FrontguardConfig;
  try {
    process.chdir(options.cwd);
    config = await loadConfigOr(options.configPath, options.url);
  } finally {
    process.chdir(previous);
  }
  if (options.url) {
    config = atAddress(config, assertHttpUrl(options.url, '--url').href);
    const runner = comparedRunner(config);
    if (runner && config[runner]?.url) config[runner].url = config.baseUrl;
    config.explicitBaseUrl = true;
  }

  const found = baselineBranch(options.cwd);
  const { state, remote, name, problem } = found;
  if (state === 'unknown' || state === 'diverged') {
    write(`Refusing to prune: ${(state === 'unknown' ? new UnknownBaselinesError(BASELINE_BRANCH, name, problem!) : new DivergedBaselinesError(BASELINE_BRANCH, name)).message}`);
    return 2;
  }
  const hint = elsewhereHint(found);
  if (hint) write(hint);
  if (found.note) write(found.note);
  if (problem) write(`Could not refresh ${name}/${BASELINE_BRANCH}, so this goes by what the last fetch brought: ${problem}`);
  if (state === 'only-remote' || state === 'behind') {
    write(
      `Refusing to prune: ${state === 'behind' ? `${name}/frontguard-baselines has newer baselines than your branch` : `frontguard-baselines exists only as ${name}/frontguard-baselines`}. ` +
        `Get it first, with \`git fetch ${name} frontguard-baselines:frontguard-baselines\`. This command does not rewrite the remote.`,
    );
    return 2;
  }

  const commits = readBaselineCommits(options.cwd, undefined, config.project);
  const folder = ProjectFolder.of(config, options.cwd);
  const isListed = (config.routes?.length ?? 0) > 0;
  const comparesStories = selectedCaptureRunner(config) !== null;
  // A run with `routes` checks those and nothing else, unless a plugin adds a page.
  const incomplete = isListed && config.plugins?.some(pluginCanAddPages) === true;
  const manifest = tipManifest(options.cwd, config.project);
  const shots = commits[0]?.shots ?? [];
  const declared: Declared = isListed
    ? listedKeys(config)
    : !manifest
      ? { keys: new Set<string>(), complete: false }
      : comparesStories
        ? await stillStories(shots, manifest, config, folder, options.confirmGone === true)
        : await stillThere(shots, manifest, config, options.cwd, folder, options.confirmGone === true);
  const others = await OtherConfigs.of(config, options.cwd, manifest);
  const myKind = kindOf(config);
  const kindOfPage = (page: string): string => (manifest ? savedRunner(page, manifest) : 'routes');
  /** Not what this config compares: stories for a config of pages, and the other way around. A listed story can be saved as a page. */
  const isForeign = (page: string): boolean => {
    const kind = kindOfPage(page);
    return kind !== myKind && !(kind === 'routes' && STORY_PATH_RE.test(page));
  };
  const foreignName = (page: string): string => {
    const kind = kindOfPage(page);
    return kind === 'routes' ? 'they are pages, and this config compares stories' : `they are stories of ${RUNNER_NAMES[kind as keyof typeof RUNNER_NAMES] ?? kind}, and this config does not compare those`;
  };
  // What is not listed as declared needs a reason to stay, and that names it.
  if (!isListed) for (const shot of shots) if (!isHttpUrl(shot.route) && isForeign(shot.route)) declared.keys.delete(targetKey(shot));
  const origins = new Origins(options.cwd, config);
  const branchFiles: FilesByCommit = new Map();
  /** All branches share the baselines, so one that this branch does not need can be another's. */
  const keepReason = (shot: PruneShot): string | undefined => {
    const why = declared.kept?.get(shot.route);
    if (why) return why;
    const kind = kindOfPage(shot.route);
    const named = others.namedBy(shot, kind);
    if (named) return named;
    if (isForeign(shot.route)) {
      if (kind === 'routes') return `${foreignName(shot.route)}. Prune them with the config of the pages`;
      if (!options.confirmGone) return `${foreignName(shot.route)}. If no other config does, ${others.confirm}`;
      return undefined;
    }
    const finder = options.confirmGone ? undefined : others.foundBy(shot, kind, declared.answered?.gone.includes(shot.route) === true);
    if (finder) return `${finder} looks for ${kind === 'routes' ? 'pages' : 'stories'} by itself and can compare them. If they are gone there too, ${others.confirm}. If not, give one of the two configs a project of its own`;
    if (others.unknown && !options.confirmGone) return others.unknown;
    const origin = origins.of(shot.savedFrom);
    if (!origins.needsConfirm(origin)) return undefined;
    const main = origins.mainOf(origin);
    if (main) return `its baseline was saved on ${main} after this branch began. Merge ${main} into this branch first`;
    if (origin.at !== 'here' && origin.branch && addsPage(options.cwd, shot.savedFrom!.commit, shot.route, branchFiles)) return elsewhereReason(origin.branch);
    if (options.confirmGone) return undefined;
    if (origin.at === 'elsewhere') return `${elsewhereReason(origin.branch)}. Add --confirm-gone when the page is gone for good`;
    if (origin.at === 'here' || !origin.from) return undefined;
    if (origin.branch) return `they were saved on branch ${origin.branch}, and it is not known whether all of it was merged. Add --confirm-gone when it was`;
    const { branch, commit } = origin.from;
    return `it is not known whether the branch they were saved on${branch ? `, ${branch},` : ''} was merged: this clone does not have commit ${commit.slice(0, 7)}, or not all of its history. Run git fetch first, or add --confirm-gone`;
  };
  const mergeBase = commits.length > 0 ? mergeBaseCommit(options.cwd) : '';
  const plan = planBaselinePrune({
    commitsNewestFirst: commits,
    declared: declared.keys,
    declaredComplete: declared.complete,
    discoveryIncomplete: incomplete,
    staleUnknownReason: declared.reason,
    isMergeBaseAncestor: (source) =>
      mergeBase.length > 0 ? isMergeBaseAncestor(options.cwd, source, mergeBase) : 'unknown',
    keepReason,
    staleReason: (shot) => declared.excluded?.get(shot.route) ?? (isForeign(shot.route) ? foreignName(shot.route) : undefined),
    isElsewhere: (shot) => folder?.isElsewhere(shot.folder) === true,
    filtered: false,
    sharded: false,
  });
  const { where, asked, gone } = declared.answered ?? { where: '', asked: [], gone: [] };
  // The pages that stay for another reason say nothing about the app.
  const isStale = (page: string): boolean => plan.staleShots.some(({ route }) => route === page);
  const goneHere = gone.filter(isStale);
  const doubt = options.confirmGone ? undefined : doubtAbout(asked.filter((page) => !gone.includes(page) || isStale(page)), goneHere, where);
  if (declared.note && !doubt) write(declared.note);
  if (doubt) write(`${options.apply ? 'Nothing was removed. ' : ''}${doubt}`);
  if (doubt && options.apply) return 2;
  write(formatPrunePlan(plan, options.apply));
  if (plan.blockedReason || plan.unreachableApprovalHashes.length > 0) return 2;
  if (options.apply && plan.staleShots.length + plan.dropCommitIds.length > 0) {
    applyBaselinePrune(options.cwd, plan, undefined, config.project);
    notePruned(options.cwd, remote);
    write(`${beforePush(options.cwd)}To share this with CI: ${pushCommand(options.cwd)}`);
  }
  return 0;
}

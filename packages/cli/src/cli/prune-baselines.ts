/**
 * `frontguard prune-baselines` removes tip shots the full config does not
 * declare, or whose pages the app answers with 404 when Frontguard finds the
 * pages by itself, and drops orphan-branch commits that are not merge-base ancestors.
 * Dry run unless `--apply` is set. `--routes` and `--shard` refuse.
 */

import { loadConfig } from '../core/config.js';
import { isFoundPage, isLeftOutByConfig } from '../core/pipeline-pages.js';
import type { FrontguardPlugin } from '../core/plugins.js';
import type { BaselineManifest, FrontguardConfig } from '../core/types.js';
import { discoverRoutesFromFilesystem } from '../discovery/filesystem.js';
import { routeNames } from '../discovery/page-names.js';
import { assertHttpUrl, pageUrl } from '../discovery/story-url.js';
import { certificateOptions, fetchFrom } from '../utils/local-https.js';
import {
  applyBaselinePrune,
  baselineBranchState,
  declaredTargetKeys,
  formatPrunePlan,
  isMergeBaseAncestor,
  mergeBaseCommit,
  planBaselinePrune,
  readBaselineCommits,
  targetKey,
  tipManifest,
  type PruneShot,
} from '../storage/prune-baselines.js';
import { ProjectFolder } from '../storage/project-folder.js';

// `update-baselines --undo` is as rare, so it shares this file outside of the bin.
export { undoLastBaselines } from '../storage/undo-baselines.js';

function comparesStories(config: FrontguardConfig): boolean {
  return Boolean(
    config.storybook ||
      config.ladle?.url ||
      config.ladle?.dir ||
      config.histoire?.url ||
      config.histoire?.dir,
  );
}

/** Only a run knows the pages of such a plugin, so its shots must not look forgotten. */
export function pluginCanAddPages(plugin: FrontguardPlugin): boolean {
  // Ours for performance budgets uses `beforeRender` to pass on a script, and leaves the pages alone.
  if (plugin.name === 'frontguard-perf-budgets') return false;
  return Boolean(plugin.beforeDiscover || plugin.afterDiscover || plugin.beforeRender);
}

/** The status of a page, or nothing when it does not answer. Signs in like the capture does. */
async function openStatus(config: FrontguardConfig): Promise<{ of(page: string): Promise<number | undefined>; close(): Promise<void> }> {
  const timeout = config.pageTimeout ?? 30_000;
  if (!config.auth?.storageState) {
    return {
      of: async (url) => {
        const response = await fetchFrom(url, { signal: AbortSignal.timeout(timeout) });
        await response.body?.cancel();
        return response.status;
      },
      close: async () => {},
    };
  }
  const { request } = await import('playwright');
  const context = await request.newContext({
    storageState: config.auth.storageState,
    ...certificateOptions(config.baseUrl),
  });
  return {
    of: async (url) => (await context.get(url, { timeout })).status(),
    close: () => context.dispose(),
  };
}

/**
 * The shots that stay when Frontguard finds the pages by itself: all of them, but for the pages that the
 * app answers with 404, and the ones that `discover.exclude` leaves out. A page that fails in another way stays.
 */
async function stillThere(
  shots: readonly PruneShot[],
  manifest: BaselineManifest | null,
  config: FrontguardConfig,
  cwd: string,
  folder: ProjectFolder | undefined,
): Promise<{ keys: Set<string>; complete: boolean; reason?: string }> {
  const via = config.discover || !discoverRoutesFromFilesystem(cwd)?.length ? 'crawl' : 'filesystem';
  const pages = [...new Set(shots.map(({ route }) => route))].filter(
    (page) => manifest !== null && isFoundPage(page, manifest, config, via, folder),
  );
  const excluded = pages.filter((page) => isLeftOutByConfig(page, config));
  const asked = pages.filter((page) => !excluded.includes(page));
  const gone = new Set(excluded);
  let answers = 0;
  const status = await openStatus(config);
  const open = [...asked];
  const ask = async (): Promise<void> => {
    for (let page = open.shift(); page !== undefined; page = open.shift()) {
      try {
        const code = await status.of(pageUrl(config.baseUrl, page, via));
        answers++;
        if (code === 404 || code === 410) gone.add(page);
      } catch {
        // It can answer next time, so its baseline stays.
      }
    }
  };
  await Promise.all([ask(), ask(), ask(), ask()]).finally(() => status.close());

  const complete = asked.length === 0 || (answers > 0 && asked.some((page) => !gone.has(page)));
  const keys = new Set(shots.filter(({ route }) => !gone.has(route)).map(targetKey));
  if (complete) return { keys, complete };
  const reason = answers === 0
    ? `Nothing answers at ${config.baseUrl}, so this command cannot tell which pages are gone. Start your app, or pass --url.`
    : `${config.baseUrl} answers 404 for every page that has a baseline, so nothing is removed. Check the address, or pass --url.`;
  return { keys, complete, reason };
}

export async function runPruneBaselines(options: {
  cwd: string;
  apply: boolean;
  configPath?: string;
  url?: string;
  routesFlag?: string;
  shardFlag?: string;
  env?: NodeJS.ProcessEnv;
  stdout?: (text: string) => void;
}): Promise<number> {
  const write = options.stdout ?? ((text: string) => process.stdout.write(`${text}\n`));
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
    config = await loadConfig(options.configPath);
  } finally {
    process.chdir(previous);
  }
  if (options.url) config.baseUrl = assertHttpUrl(options.url, '--url').href;

  if (baselineBranchState(options.cwd) === 'remote-only') {
    write(
      'Refusing to prune: frontguard-baselines exists only as origin/frontguard-baselines. Fetch it into a local branch before pruning. This command does not rewrite the remote.',
    );
    return 2;
  }

  const commits = readBaselineCommits(options.cwd, undefined, config.project);
  const folder = ProjectFolder.of(config, options.cwd);
  const isListed = (config.routes?.length ?? 0) > 0;
  const incomplete = comparesStories(config) || Boolean(isListed && (config.discover || config.plugins?.some(pluginCanAddPages)));
  const names = routeNames(config.routes ?? [], config.baseUrl);
  const declared: { keys: Set<string>; complete: boolean; reason?: string } = isListed
    ? declaredTargetKeys({
        // The names that runs save the baselines under, not the paths in the config.
        routes: (config.routes ?? []).map((entry, i) => (typeof entry === 'string' ? names[i]! : { ...entry, path: names[i]! })),
        viewports: config.viewports,
        browsers: config.browsers,
        modes: config.modes,
      })
    : incomplete || commits.length === 0
      ? { keys: new Set<string>(), complete: false }
      : await stillThere(commits[0]!.shots, tipManifest(options.cwd, config.project), config, options.cwd, folder);
  const mergeBase = commits.length > 0 ? mergeBaseCommit(options.cwd) : '';
  const plan = planBaselinePrune({
    commitsNewestFirst: commits,
    declared: declared.keys,
    declaredComplete: declared.complete,
    discoveryIncomplete: incomplete,
    staleUnknownReason: declared.reason,
    isMergeBaseAncestor: (source) =>
      mergeBase.length > 0 ? isMergeBaseAncestor(options.cwd, source, mergeBase) : 'unknown',
    isElsewhere: (shot) => folder?.isElsewhere(shot.folder) === true,
    filtered: false,
    sharded: false,
  });
  write(formatPrunePlan(plan, options.apply));
  if (plan.blockedReason || plan.unreachableApprovalHashes.length > 0) return 2;
  if (options.apply) applyBaselinePrune(options.cwd, plan, undefined, config.project);
  return 0;
}

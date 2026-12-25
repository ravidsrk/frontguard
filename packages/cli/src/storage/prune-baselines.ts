/**
 * Prune undeclared shots and unreachable PNG history on `frontguard-baselines`.
 *
 * The default is a dry run. A route filter or a shard refuses the command,
 * because that run cannot see every baseline. Merge-base ancestor commits stay
 * reachable. Approved candidate and baseline SHA-256 values stay reachable.
 * Pixelmatch is not involved.
 */

import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { resolveRouteModes } from '../core/config.js';
import { isNamedMode, parseBaselineManifest } from '../core/fingerprint.js';
import type { BaselineManifest, CaptureModeConfig, RouteEntry, SavedFrom } from '../core/types.js';
import { isHttpUrl } from '../discovery/story-url.js';
import { BASELINE_GIT_ARGS, gitEnv } from '../utils/git.js';
import { baselineStoragePath, projectPrefix } from './baseline-path.js';
import { gitIn } from './saved-from.js';

const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const BRANCH = 'frontguard-baselines';
const VALID_BROWSERS = new Set(['chromium', 'firefox', 'webkit']);
const SAFE_MODE_RE = /^[a-zA-Z0-9_-]+$/;

export interface PruneShot {
  route: string;
  viewport: number;
  browser: string;
  mode?: string;
  sha256: string;
  /** The folder it was saved from, when the manifest says so. */
  folder?: string;
  /** The commit it was first saved from, when the manifest says so. */
  savedFrom?: SavedFrom;
}

export interface ApprovalByteRecord {
  baselineSha256: string;
  candidateSha256: string;
}

export interface BaselineHistoryCommit {
  id: string;
  parentCount: number;
  sourceCommitSha?: string;
  shots: readonly PruneShot[];
  imageHashes: readonly string[];
  approvalRecords: readonly ApprovalByteRecord[];
}

export interface PrunePlan {
  blockedReason?: string;
  staleSkippedReason?: string;
  /** Tip the plan was read from. Apply refuses if the branch no longer points here. */
  tipId?: string;
  staleShots: PruneShot[];
  /** Why some of them are stale, when the app did not say so. */
  staleReasons?: Map<PruneShot, string>;
  /** Shots of whole URLs. `frontguard monitor` saves those, and the config does not declare them. */
  monitoredShots?: PruneShot[];
  /** Shots that another app in this repository saved. Its own config declares them. */
  elsewhereShots?: PruneShot[];
  /** Shots that stay for another reason. */
  keptShots?: { shot: PruneShot; why: string }[];
  dropCommitIds: string[];
  keepCommitIdsOldestFirst: string[];
  keptForApproval: string[];
  unreachableImageHashes: string[];
  unreachableApprovalHashes: string[];
}

export function targetKey(shot: Pick<PruneShot, 'route' | 'viewport' | 'browser' | 'mode'>): string {
  const mode = isNamedMode(shot.mode) ? shot.mode.trim() : '';
  return mode
    ? `${shot.route}\0${shot.viewport}\0${mode}\0${shot.browser}`
    : `${shot.route}\0${shot.viewport}\0${shot.browser}`;
}

export function parseSnapshotKey(
  key: string,
): { viewport: number; browser: string; mode?: string } | null {
  const parts = key.split('/');
  if (parts.length !== 2 && parts.length !== 3) return null;
  const viewport = Number(parts[0]);
  if (!Number.isInteger(viewport) || viewport <= 0) return null;
  if (parts.length === 2) {
    const browser = parts[1]!;
    return VALID_BROWSERS.has(browser) ? { viewport, browser } : null;
  }
  const mode = parts[1]!;
  const browser = parts[2]!;
  if (!SAFE_MODE_RE.test(mode) || !VALID_BROWSERS.has(browser)) return null;
  return { viewport, browser, ...(isNamedMode(mode) ? { mode } : {}) };
}

/**
 * Declared shots are the config's routes crossed with effective viewports,
 * modes, and browsers. A path selected twice unions explicit widths. An entry
 * with no override also keeps the global widths. An empty global list with no
 * explicit widths is incomplete, so nothing is declared.
 */
export function declaredTargetKeys(config: {
  routes?: readonly RouteEntry[];
  viewports: readonly number[];
  browsers: readonly string[];
  modes?: Record<string, CaptureModeConfig>;
}): { keys: Set<string>; complete: boolean } {
  const entries = config.routes ?? [];
  if (entries.length === 0 || config.browsers.length === 0) {
    return { keys: new Set(), complete: false };
  }

  const keys = new Set<string>();
  for (const entry of entries) {
    const path = typeof entry === 'string' ? entry : entry.path;
    const widths =
      typeof entry === 'string' || !entry.viewport || entry.viewport.length === 0
        ? config.viewports
        : entry.viewport;
    if (widths.length === 0) return { keys: new Set(), complete: false };
    const modes = resolveRouteModes(entry, config.modes);
    for (const width of widths) {
      for (const mode of modes) {
        for (const browser of config.browsers) {
          keys.add(targetKey({ route: path, viewport: width, browser, mode: mode.name }));
        }
      }
    }
  }
  return { keys, complete: true };
}

/** `null` means the file is not a list of approval records. */
export function parseApprovalRecords(raw: string): ApprovalByteRecord[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const records: ApprovalByteRecord[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') return null;
    const record = entry as Record<string, unknown>;
    if (typeof record.baselineSha256 !== 'string' || typeof record.candidateSha256 !== 'string') {
      return null;
    }
    if (record.baselineSha256.length === 0 || record.candidateSha256.length === 0) return null;
    records.push({
      baselineSha256: record.baselineSha256,
      candidateSha256: record.candidateSha256,
    });
  }
  return records;
}

export function shotsFromManifest(manifest: BaselineManifest | null): PruneShot[] {
  if (!manifest?.routes) return [];
  const shots: PruneShot[] = [];
  for (const [route, info] of Object.entries(manifest.routes)) {
    const folder = info?.folder ? { folder: info.folder } : {};
    const snapshots = info?.snapshots;
    if (snapshots && Object.keys(snapshots).length > 0) {
      for (const [key, snapshot] of Object.entries(snapshots)) {
        const parsed = parseSnapshotKey(key);
        if (!parsed || !snapshot?.sha256) continue;
        shots.push({
          route,
          viewport: parsed.viewport,
          browser: parsed.browser,
          ...(parsed.mode ? { mode: parsed.mode } : {}),
          sha256: snapshot.sha256,
          ...(snapshot.savedFrom ? { savedFrom: snapshot.savedFrom } : {}),
          ...folder,
        });
      }
      continue;
    }
    const browsers = (info?.browsers?.length ? info.browsers : ['chromium']).filter((b) =>
      VALID_BROWSERS.has(b),
    );
    for (const viewport of info?.viewports ?? []) {
      if (!Number.isInteger(viewport) || viewport <= 0) continue;
      for (const browser of browsers) {
        shots.push({ route, viewport, browser, sha256: info?.sha256 ?? '', ...folder });
      }
    }
  }
  return shots;
}

export function manifestWithoutStaleShots<T extends BaselineManifest>(
  manifest: T,
  stale: readonly PruneShot[],
): T {
  const staleKeys = new Set(stale.map((shot) => targetKey(shot)));
  const routes: BaselineManifest['routes'] = { ...(manifest.routes ?? {}) };
  for (const [route, info] of Object.entries(routes)) {
    if (!info) continue;
    const originalSnapshots = info.snapshots ?? {};
    if (Object.keys(originalSnapshots).length === 0) {
      const browsers = info.browsers?.length ? info.browsers : ['chromium'];
      const viewports = info.viewports ?? [];
      const kept = viewports.filter((viewport) =>
        browsers.some((browser) => !staleKeys.has(targetKey({ route, viewport, browser }))),
      );
      if (kept.length === viewports.length) continue;
      if (kept.length === 0) {
        delete routes[route];
        continue;
      }
      routes[route] = { ...info, viewports: kept };
      continue;
    }
    const snapshots = { ...originalSnapshots };
    for (const key of Object.keys(snapshots)) {
      const parsed = parseSnapshotKey(key);
      if (!parsed) continue;
      if (staleKeys.has(targetKey({ route, ...parsed }))) delete snapshots[key];
    }
    const remaining = Object.entries(snapshots);
    if (remaining.length === 0) {
      delete routes[route];
      continue;
    }
    const parsedRemaining = remaining
      .map(([key]) => parseSnapshotKey(key))
      .filter((p): p is NonNullable<typeof p> => p !== null);
    const viewports = [...new Set(parsedRemaining.map((p) => p.viewport))];
    const browsers = [...new Set(parsedRemaining.map((p) => p.browser))];
    const shaStillPresent = remaining.some(([, snapshot]) => snapshot.sha256 === info.sha256);
    routes[route] = {
      ...info,
      viewports,
      browsers: browsers as typeof info.browsers,
      snapshots,
      sha256: shaStillPresent ? info.sha256 : remaining[0]?.[1].sha256,
    };
  }
  return {
    ...manifest,
    routes,
    updatedAt: new Date().toISOString(),
  };
}

function hashesOf(commit: BaselineHistoryCommit): Set<string> {
  return new Set(commit.imageHashes.filter((hash) => hash.length > 0));
}

function recordKey(record: ApprovalByteRecord): string {
  return `${record.baselineSha256}:${record.candidateSha256}`;
}

/**
 * Decide what a prune would drop. Does not read or write git.
 * Commits are newest first. The tip is always kept. A commit whose
 * `sourceCommitSha` is an ancestor of the merge base is kept. Unknown
 * ancestry is kept. A non-linear history is refused.
 */
export function planBaselinePrune(input: {
  commitsNewestFirst: readonly BaselineHistoryCommit[];
  declared: ReadonlySet<string>;
  declaredComplete: boolean;
  discoveryIncomplete: boolean;
  /** Why it is not known which pages are gone. */
  staleUnknownReason?: string;
  isMergeBaseAncestor: (sourceCommitSha: string) => boolean | 'unknown';
  isElsewhere?: (shot: PruneShot) => boolean;
  /** Why an undeclared shot stays. */
  keepReason?: (shot: PruneShot) => string | undefined;
  /** Why it goes, when the app did not say so. */
  staleReason?: (shot: PruneShot) => string | undefined;
  filtered: boolean;
  sharded: boolean;
}): PrunePlan {
  const empty: PrunePlan = {
    staleShots: [],
    dropCommitIds: [],
    keepCommitIdsOldestFirst: [],
    keptForApproval: [],
    unreachableImageHashes: [],
    unreachableApprovalHashes: [],
  };

  if (input.filtered || input.sharded) {
    const why = [
      input.filtered ? 'a --routes filter does not see every baseline' : '',
      input.sharded ? 'a shard does not see every baseline' : '',
    ].filter(Boolean);
    return {
      ...empty,
      blockedReason: `Refusing to prune: ${why.join(', and ')}. Run prune-baselines on the full config.`,
    };
  }

  if (input.commitsNewestFirst.length === 0) return empty;

  if (input.commitsNewestFirst.some((commit) => commit.parentCount > 1)) {
    return {
      ...empty,
      blockedReason: 'Refusing to prune: baseline history is not linear.',
    };
  }

  const byId = new Map(input.commitsNewestFirst.map((commit) => [commit.id, commit]));
  const tip = input.commitsNewestFirst[0];
  if (!tip) return empty;
  const keep = new Set<string>([tip.id]);
  for (const commit of input.commitsNewestFirst) {
    const ancestry = commit.sourceCommitSha
      ? input.isMergeBaseAncestor(commit.sourceCommitSha)
      : 'unknown';
    if (ancestry !== false) keep.add(commit.id);
  }

  const reachable = (): Set<string> => {
    const hashes = new Set<string>();
    for (const id of keep) {
      const commit = byId.get(id);
      if (!commit) continue;
      for (const hash of hashesOf(commit)) hashes.add(hash);
    }
    return hashes;
  };

  const keptForApproval: string[] = [];
  const needed = new Set<string>();
  for (const commit of input.commitsNewestFirst) {
    for (const record of commit.approvalRecords) {
      needed.add(record.baselineSha256);
      needed.add(record.candidateSha256);
    }
  }

  let reachableNow = reachable();
  const rescue = (holds: (commit: BaselineHistoryCommit) => boolean): void => {
    for (const commit of input.commitsNewestFirst) {
      if (keep.has(commit.id) || !holds(commit)) continue;
      keep.add(commit.id);
      keptForApproval.push(commit.id);
      for (const hash of hashesOf(commit)) reachableNow.add(hash);
    }
  };

  rescue((commit) => commit.imageHashes.some((hash) => needed.has(hash) && !reachableNow.has(hash)));
  reachableNow = reachable();

  const keptRecordKeys = new Set<string>();
  for (const id of keep) {
    const commit = byId.get(id);
    if (!commit) continue;
    for (const record of commit.approvalRecords) keptRecordKeys.add(recordKey(record));
  }
  // One kept copy of a record is enough. Update the set as this walk keeps
  // commits, or every duplicate of the same approval stays reachable.
  for (const commit of input.commitsNewestFirst) {
    if (keep.has(commit.id)) continue;
    const missingRecord = commit.approvalRecords.some(
      (record) => !keptRecordKeys.has(recordKey(record)),
    );
    if (!missingRecord) continue;
    keep.add(commit.id);
    keptForApproval.push(commit.id);
    for (const hash of hashesOf(commit)) reachableNow.add(hash);
    for (const record of commit.approvalRecords) keptRecordKeys.add(recordKey(record));
  }
  reachableNow = reachable();

  const unreachableApprovalHashes = [...needed].filter((hash) => !reachableNow.has(hash)).sort();
  const dropCommitIds = input.commitsNewestFirst
    .filter((commit) => !keep.has(commit.id))
    .map((commit) => commit.id);
  const unreachableImageHashes = [
    ...new Set(
      dropCommitIds.flatMap((id) => {
        const commit = byId.get(id);
        if (!commit) return [];
        return [...hashesOf(commit)].filter((hash) => !reachableNow.has(hash));
      }),
    ),
  ].sort();

  let staleSkippedReason: string | undefined;
  let staleShots: PruneShot[] = [];
  let monitoredShots: PruneShot[] = [];
  let elsewhereShots: PruneShot[] = [];
  let keptShots: { shot: PruneShot; why: string }[] = [];
  if (input.discoveryIncomplete) {
    staleSkippedReason =
      'Stale-shot removal skipped: a plugin can add pages to the discovery, so this command cannot see every declared target.';
  } else if (!input.declaredComplete) {
    staleSkippedReason =
      input.staleUnknownReason ?? 'Stale-shot removal skipped: the config has no complete route and viewport list, so missing entries are not treated as deleted.';
  } else {
    const undeclared = tip.shots.filter((shot) => !input.declared.has(targetKey(shot)));
    elsewhereShots = undeclared.filter((shot) => input.isElsewhere?.(shot) === true);
    staleShots = undeclared.filter((shot) => (!isHttpUrl(shot.route) || hasLogin(shot.route)) && !elsewhereShots.includes(shot));
    keptShots = staleShots.flatMap((shot) => {
      const why = hasLogin(shot.route) ? undefined : input.keepReason?.(shot);
      return why ? [{ shot, why }] : [];
    });
    staleShots = staleShots.filter((shot) => !keptShots.some((kept) => kept.shot === shot));
    monitoredShots = undeclared.filter((shot) => isHttpUrl(shot.route) && !hasLogin(shot.route));
  }

  const keepCommitIdsOldestFirst = [...input.commitsNewestFirst]
    .reverse()
    .filter((commit) => keep.has(commit.id))
    .map((commit) => commit.id);

  const blockedReason = unreachableApprovalHashes.length
    ? `Dry run failed: pruning would make approved image bytes unreachable (${unreachableApprovalHashes.join(', ')}).`
    : undefined;

  return {
    blockedReason,
    staleSkippedReason: blockedReason ? undefined : staleSkippedReason,
    tipId: blockedReason ? undefined : tip.id,
    staleShots: blockedReason ? [] : staleShots,
    staleReasons: new Map(staleShots.flatMap((shot) => { const why = input.staleReason?.(shot); return why ? [[shot, why] as const] : []; })),
    monitoredShots: blockedReason ? [] : monitoredShots,
    elsewhereShots: blockedReason ? [] : elsewhereShots,
    keptShots: blockedReason ? [] : keptShots,
    dropCommitIds: blockedReason ? [] : dropCommitIds,
    keepCommitIdsOldestFirst: blockedReason ? [] : keepCommitIdsOldestFirst,
    keptForApproval,
    unreachableImageHashes: blockedReason ? [] : unreachableImageHashes,
    unreachableApprovalHashes,
  };
}

/** Whether the name of a page is an address with a login. No page is called that any more. */
export const hasLogin = (page: string): boolean => /^https?:\/\/[^/?#]*@/i.test(page);

const MAX_KEPT = 20;

export function formatPrunePlan(plan: PrunePlan, apply: boolean): string {
  const lines: string[] = [];
  if (plan.blockedReason) {
    lines.push(plan.blockedReason);
  } else if (apply) {
    lines.push('Applying baseline prune on frontguard-baselines.');
  } else {
    lines.push('Dry run. Pass --apply to rewrite frontguard-baselines.');
  }
  if (plan.staleSkippedReason) lines.push(plan.staleSkippedReason);

  if (plan.staleShots.length === 0) lines.push('Stale shots: none');
  else {
    lines.push('Stale shots removed from the tip:');
    for (const shot of plan.staleShots) {
      const modeTag = shot.mode ? ` (${shot.mode})` : '';
      const why = plan.staleReasons?.get(shot);
      lines.push(`  ${shot.route} ${shot.viewport}${modeTag} ${shot.browser} ${shot.sha256}${why ? `, because ${why}` : ''}`);
    }
  }

  if (plan.monitoredShots?.length) {
    const pages = [...new Set(plan.monitoredShots.map((shot) => shot.route))];
    lines.push('Kept, because frontguard monitor compares with them:', ...pages.map((page) => `  ${page}`));
  }

  if (plan.elsewhereShots?.length) {
    const pages = new Set(plan.elsewhereShots.map((shot) => `  ${shot.route} (${shot.folder})`));
    lines.push('Kept, because another folder saved them:', ...pages);
  }

  for (const why of new Set(plan.keptShots?.map((kept) => kept.why))) {
    const pages = [...new Set(plan.keptShots!.filter((kept) => kept.why === why).map(({ shot }) => `  ${shot.route}`))];
    // The stories of another config can be hundreds.
    lines.push(`Kept, because ${why}:`, ...pages.slice(0, MAX_KEPT), ...(pages.length > MAX_KEPT ? [`  and ${pages.length - MAX_KEPT} more`] : []));
  }

  if (plan.dropCommitIds.length === 0) {
    lines.push('History commits that would become unreachable: none');
  } else {
    lines.push('History commits that would become unreachable:');
    for (const id of plan.dropCommitIds) lines.push(`  ${id}`);
  }

  if (plan.keptForApproval.length > 0) {
    lines.push('Commits kept so approved image bytes stay reachable:');
    for (const id of plan.keptForApproval) lines.push(`  ${id}`);
  }
  if (plan.unreachableImageHashes.length > 0) {
    lines.push('Image hashes that would become unreachable:');
    for (const hash of plan.unreachableImageHashes) lines.push(`  ${hash}`);
  }
  if (plan.unreachableApprovalHashes.length > 0) {
    lines.push('Approved image hashes that would become unreachable:');
    for (const hash of plan.unreachableApprovalHashes) lines.push(`  ${hash}`);
  }
  if (
    !plan.blockedReason &&
    plan.staleShots.length === 0 &&
    plan.dropCommitIds.length === 0
  ) {
    lines.push('Nothing to prune.');
  }
  return lines.join('\n');
}

function gitText(repoDir: string, args: readonly string[]): string {
  return execFileSync('git', [...BASELINE_GIT_ARGS, ...args], {
    cwd: repoDir,
    encoding: 'utf8',
    maxBuffer: GIT_MAX_BUFFER,
    env: gitEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function gitBuffer(repoDir: string, args: readonly string[]): Buffer {
  return execFileSync('git', args, {
    cwd: repoDir,
    maxBuffer: GIT_MAX_BUFFER,
    env: gitEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function pathMissing(err: unknown): boolean {
  const error = err as { message?: string; stderr?: string | Buffer; status?: number };
  const stderr = Buffer.isBuffer(error.stderr) ? error.stderr.toString('utf8') : (error.stderr ?? '');
  const text = `${error.message ?? ''}\n${stderr}`;
  return /does not exist in|exists on disk, but not in|invalid object name|unknown revision or path not in the working tree/i.test(
    text,
  );
}

function refExists(repoDir: string, ref: string): boolean {
  try {
    gitText(repoDir, ['show-ref', '--verify', '--quiet', ref]);
    return true;
  } catch {
    return false;
  }
}

/** Gets what origin has now, for the answer of {@link baselineBranchState}. Without a connection, what the last fetch brought counts. */
export function refreshOrigin(repoDir: string, branch = BRANCH): void {
  if (!gitIn(repoDir)('remote', 'get-url', 'origin')) return;
  gitIn(repoDir)('fetch', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`);
}

/**
 * Local branch, remote-tracking ref only, or neither. `behind`: origin has all of the local branch, and more. Prune never
 * creates the branch, and does not begin from an old one: what it writes then could only be shared by overwriting the newer baselines.
 */
export function baselineBranchState(
  repoDir: string,
  branch = BRANCH,
): 'local' | 'behind' | 'remote-only' | 'absent' {
  const git = gitIn(repoDir);
  const [local, remote] = [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`];
  if (refExists(repoDir, local)) {
    const isBehind = refExists(repoDir, remote) && git('merge-base', '--is-ancestor', local, remote) !== undefined && git('rev-parse', local) !== git('rev-parse', remote);
    return isBehind ? 'behind' : 'local';
  }
  if (refExists(repoDir, `refs/remotes/origin/${branch}`)) return 'remote-only';
  return 'absent';
}

/**
 * Stale shots whose PNG path is not also the path of a shot that stays.
 * Sanitized routes can collide (`/foo?a` and `/foo_a`), and deleting the shared
 * file would remove the kept baseline.
 */
export function staleFilesToDelete(
  stale: readonly PruneShot[],
  retained: readonly PruneShot[],
): PruneShot[] {
  const retainedPaths = new Set(retained.map((shot) => storagePath(shot)));
  return stale.filter((shot) => !retainedPaths.has(storagePath(shot)));
}

function storagePath(shot: PruneShot): string {
  if (!VALID_BROWSERS.has(shot.browser)) {
    throw new Error(`Invalid baseline browser in prune plan: "${shot.browser}"`);
  }
  return baselineStoragePath(shot.route, shot.viewport, shot.browser as 'chromium', shot.mode);
}

function showOptional(repoDir: string, spec: string): string | null {
  try {
    return execFileSync('git', ['show', spec], {
      cwd: repoDir,
      encoding: 'utf8',
      maxBuffer: GIT_MAX_BUFFER,
      env: gitEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    if (pathMissing(err)) return null;
    throw err;
  }
}

export function tipManifest(repoDir: string, project?: string, branch = BRANCH): BaselineManifest | null {
  const raw = showOptional(repoDir, `${branch}:${projectPrefix(project)}manifest.json`);
  return raw === null ? null : parseBaselineManifest(raw);
}

export function readBaselineCommits(
  repoDir: string,
  branch = BRANCH,
  project?: string,
): BaselineHistoryCommit[] {
  if (!refExists(repoDir, `refs/heads/${branch}`)) return [];
  let listed: string;
  try {
    listed = gitText(repoDir, ['rev-list', '--parents', branch]);
  } catch (err) {
    if (pathMissing(err)) return [];
    throw err;
  }
  if (listed.length === 0) return [];

  const newestFirst = listed.split('\n').filter(Boolean);
  const commits: BaselineHistoryCommit[] = [];
  const blobDigest = new Map<string, string>();
  for (const line of newestFirst) {
    const [id, ...parents] = line.split(/\s+/);
    if (!id) continue;
    const manifestRaw = showOptional(repoDir, `${id}:${projectPrefix(project)}manifest.json`);
    const manifest = manifestRaw === null ? null : parseBaselineManifest(manifestRaw);
    const shots = shotsFromManifest(manifest);
    const hashes = new Set<string>();
    const tree = gitText(repoDir, ['ls-tree', '-r', '--full-tree', id]);
    for (const entry of tree.split('\n')) {
      if (entry.length === 0) continue;
      const tab = entry.indexOf('\t');
      if (tab < 0) continue;
      const file = entry.slice(tab + 1);
      // Every app's images: they all share this history.
      if (!/^(projects\/[^/]+\/)?baselines\/.+\.png$/.test(file)) continue;
      const oid = entry.slice(0, tab).split(/\s+/)[2];
      if (!oid) continue;
      let digest = blobDigest.get(oid);
      if (!digest) {
        digest = createHash('sha256').update(gitBuffer(repoDir, ['cat-file', 'blob', oid])).digest('hex');
        blobDigest.set(oid, digest);
      }
      hashes.add(digest);
    }
    const approvalRaw = showOptional(repoDir, `${id}:approvals.json`);
    if (approvalRaw !== null) {
      const records = parseApprovalRecords(approvalRaw);
      if (records === null) {
        throw new Error(
          `approvals.json on ${id} is not a list of baselineSha256 and candidateSha256 records. Refusing to prune.`,
        );
      }
      commits.push({
        id,
        parentCount: parents.length,
        sourceCommitSha: manifest?.sourceCommitSha,
        shots,
        imageHashes: [...hashes],
        approvalRecords: records,
      });
      continue;
    }
    commits.push({
      id,
      parentCount: parents.length,
      sourceCommitSha: manifest?.sourceCommitSha,
      shots,
      imageHashes: [...hashes],
      approvalRecords: [],
    });
  }
  return commits;
}

export function mergeBaseCommit(repoDir: string): string {
  const ks = ['origin/HEAD', 'origin/main', 'main', 'origin/master', 'master'];
  for (const name of ks) {
    try {
      if (name === 'origin/HEAD') {
        const ref = gitText(repoDir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
        return gitText(repoDir, ['merge-base', 'HEAD', ref]);
      }
      gitText(repoDir, ['rev-parse', '--verify', '--quiet', name]);
      return gitText(repoDir, ['merge-base', 'HEAD', name]);
    } catch {
      // Try the next default-branch name.
    }
  }
  return gitText(repoDir, ['rev-parse', 'HEAD']);
}

function repositoryIsShallow(repoDir: string): boolean {
  try {
    return gitText(repoDir, ['rev-parse', '--is-shallow-repository']) === 'true';
  } catch {
    return true;
  }
}

export function isMergeBaseAncestor(
  repoDir: string,
  sourceCommitSha: string,
  mergeBase: string,
): boolean | 'unknown' {
  if (!/^[0-9a-f]{4,64}$/i.test(sourceCommitSha)) return 'unknown';
  try {
    gitText(repoDir, ['cat-file', '-e', `${sourceCommitSha}^{commit}`]);
  } catch {
    return 'unknown';
  }
  try {
    gitText(repoDir, ['merge-base', '--is-ancestor', sourceCommitSha, mergeBase]);
    return true;
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status !== 1) return 'unknown';
    // A shallow clone can contain the source object while omitting the
    // commits between it and the merge base. Exit 1 is not proof it is safe
    // to drop. Unknown ancestry stays reachable.
    return repositoryIsShallow(repoDir) ? 'unknown' : false;
  }
}

function commitTree(repoDir: string, tree: string, parent: string | undefined, message: string): string {
  const args = [
    '-c',
    'user.name=Frontguard',
    '-c',
    'user.email=frontguard@local',
    '-c',
    'commit.gpgsign=false',
    'commit-tree',
    tree,
  ];
  if (parent) args.push('-p', parent);
  args.push('-F', '-');
  return execFileSync('git', args, {
    cwd: repoDir,
    encoding: 'utf8',
    input: message.endsWith('\n') ? message : `${message}\n`,
    maxBuffer: GIT_MAX_BUFFER,
    env: gitEnv(),
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
}

/** Fails if `branch` is no longer `expected`. A newer baseline write is left in place. */
function compareAndSwap(repoDir: string, branch: string, next: string, expected: string): void {
  try {
    gitText(repoDir, ['update-ref', `refs/heads/${branch}`, next, expected]);
  } catch {
    throw new Error(`Refusing to prune: ${branch} moved while the plan was being applied.`);
  }
}

function rewriteKeptCommits(
  repoDir: string,
  branch: string,
  keepCommitIdsOldestFirst: readonly string[],
  expectedTip: string,
): string {
  let parent: string | undefined;
  for (const id of keepCommitIdsOldestFirst) {
    const tree = gitText(repoDir, ['rev-parse', `${id}^{tree}`]);
    const message = execFileSync('git', ['log', '-1', '--format=%B', id], {
      cwd: repoDir,
      encoding: 'utf8',
      maxBuffer: GIT_MAX_BUFFER,
      env: gitEnv(),
    });
    parent = commitTree(repoDir, tree, parent, message);
  }
  if (!parent) return expectedTip;
  compareAndSwap(repoDir, branch, parent, expectedTip);
  return parent;
}

function removeStaleShots(
  repoDir: string,
  branch: string,
  stale: readonly PruneShot[],
  expectedTip: string,
  project?: string,
): void {
  if (stale.length === 0) return;
  const prefix = projectPrefix(project);
  const scratch = mkdtempSync(join(tmpdir(), 'frontguard-prune-'));
  chmodSync(scratch, 0o700);
  const worktree = join(scratch, 'wt');
  gitText(repoDir, ['worktree', 'add', '--detach', worktree, expectedTip]);
  try {
    const manifestRaw = showOptional(worktree, `HEAD:${prefix}manifest.json`);
    const manifest = manifestRaw === null ? null : parseBaselineManifest(manifestRaw);
    if (!manifest) {
      throw new Error('The baseline tip has no manifest.json. Refusing to delete shots.');
    }
    const tipShots = shotsFromManifest(manifest);
    const staleKeys = new Set(stale.map((shot) => targetKey(shot)));
    const retained = tipShots.filter((shot) => !staleKeys.has(targetKey(shot)));
    const baselinesRoot = resolve(worktree, prefix, 'baselines');
    const assertUnderBaselines = (relPath: string): void => {
      const full = resolve(worktree, relPath);
      const rel = relative(baselinesRoot, full);
      if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || rel.includes('\0')) {
        throw new Error(`Refusing to delete path outside baselines/: ${relPath}`);
      }
    };
    for (const shot of staleFilesToDelete(stale, retained)) {
      const png = prefix + storagePath(shot);
      assertUnderBaselines(png);
      gitText(worktree, ['rm', '-f', '--ignore-unmatch', '--', png]);
      for (const suffix of ['.aria.txt', '.json', '.md']) {
        const sibling = png.replace(/\.png$/, suffix);
        assertUnderBaselines(sibling);
        gitText(worktree, ['rm', '-f', '--ignore-unmatch', '--', sibling]);
      }
    }
    const next = manifestWithoutStaleShots(manifest, stale);
    writeFileSync(join(worktree, prefix, 'manifest.json'), `${JSON.stringify(next, null, 2)}\n`);
    gitText(worktree, ['add', '-A', '--force']);
    let clean = true;
    try {
      gitText(worktree, ['diff', '--cached', '--quiet']);
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status !== 1) throw err;
      clean = false;
    }
    if (clean) return;
    gitText(worktree, [
      '-c',
      'user.name=Frontguard',
      '-c',
      'user.email=frontguard@local',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-m',
      'Remove baseline shots the config no longer declares',
    ]);
    const tip = gitText(worktree, ['rev-parse', 'HEAD']);
    compareAndSwap(repoDir, branch, tip, expectedTip);
  } finally {
    try {
      gitText(repoDir, ['worktree', 'remove', worktree, '--force']);
    } catch {
      rmSync(worktree, { recursive: true, force: true });
      try {
        gitText(repoDir, ['worktree', 'prune']);
      } catch {
        // A leftover worktree entry is reported by the next git command.
      }
    }
    rmSync(scratch, { recursive: true, force: true });
  }
}

function branchIsCheckedOut(repoDir: string, branch: string): boolean {
  const porcelain = gitText(repoDir, ['worktree', 'list', '--porcelain']);
  return porcelain.split('\n').some((line) => line === `branch refs/heads/${branch}`);
}

/**
 * Rewrite the orphan branch from a plan. Refuses a blocked plan and refuses
 * to run while the branch is checked out. Does not run git gc.
 */
export function applyBaselinePrune(
  repoDir: string,
  plan: PrunePlan,
  branch = BRANCH,
  project?: string,
): void {
  if (plan.blockedReason || plan.unreachableApprovalHashes.length > 0) {
    throw new Error(plan.blockedReason ?? 'Refusing to prune approved image bytes.');
  }
  if (plan.dropCommitIds.length === 0 && plan.staleShots.length === 0) return;
  if (!plan.tipId) {
    throw new Error('Refusing to prune without the planned baseline tip.');
  }
  if (branchIsCheckedOut(repoDir, branch)) {
    throw new Error(`Refusing to rewrite ${branch} while it is checked out in a worktree.`);
  }

  const current = gitText(repoDir, ['rev-parse', `refs/heads/${branch}`]);
  if (current !== plan.tipId) {
    throw new Error(`Refusing to prune: ${branch} moved after the plan was read.`);
  }

  let expected = plan.tipId;
  if (plan.dropCommitIds.length > 0) {
    expected = rewriteKeptCommits(repoDir, branch, plan.keepCommitIdsOldestFirst, expected);
  }
  removeStaleShots(repoDir, branch, plan.staleShots, expected, project);
}

/**
 * What the worker remembers between webhooks: observed preview URLs, pull
 * requests that wait for one, and which run completes which Check Run. Kept in
 * KV when it is bound, with the isolate's memory in front.
 *
 * @module state
 */

import type { GitHubAppEnv, KVNamespace } from './env.js';
import { previewProject, type ObservedPreview } from './preview-url.js';
import type { CloudRunConfig } from './repo-config.js';

/** Long, so that a check can be re-run days later. A deployed preview does not change. */
const PREVIEW_TTL_SEC = 7 * 24 * 60 * 60;
const PREVIEW_TTL_MS = PREVIEW_TTL_SEC * 1000;
/** Much longer than the wait itself, so that the schedule sees an entry before it is gone. */
const PENDING_TTL_SEC = 24 * 60 * 60;
/** Longer than the schedule tries, so that it can still end the check. */
const BEGUN_TTL_SEC = 2 * PENDING_TTL_SEC;
const BINDING_TTL_SEC = 24 * 60 * 60;
const BINDING_TTL_MS = BINDING_TTL_SEC * 1000;
const MAX_PREVIEW_CACHE_ENTRIES = 500;
const MAX_BINDING_CACHE_ENTRIES = 1_000;

interface CacheEntry<V> {
  value: V;
  expiresAt: number;
}

/** Bounded in-memory Map with TTL expiration and oldest-first eviction. */
class BoundedTtlMap<V> {
  private readonly store = new Map<string, CacheEntry<V>>();

  constructor(
    private readonly maxEntries: number,
    private readonly ttlMs: number,
  ) {}

  get(key: string): V | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() >= entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  set(key: string, value: V): void {
    const now = Date.now();
    this.store.delete(key);
    if (this.store.size >= this.maxEntries) {
      for (const [k, v] of this.store) {
        if (now >= v.expiresAt) this.store.delete(k);
      }
    }
    while (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      this.store.delete(oldest);
    }
    this.store.set(key, { value, expiresAt: now + this.ttlMs });
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  values(): V[] {
    return [...this.store.keys()].flatMap((key) => this.get(key) ?? []);
  }

  clear(): void {
    this.store.clear();
  }
}

/** A pull request to test. */
export interface RunRequest {
  owner: string;
  repo: string;
  prNumber: number;
  commitSha: string;
  branch: string;
  baseRef: string;
  installationId?: number;
  /** It stays when the repository is renamed. */
  repositoryId?: number;
}

/** A pull request whose preview is not deployed yet. */
export interface PendingRun extends RunRequest {
  checkRunId?: number;
  config: CloudRunConfig;
  /** The settings that the pull request changes `config` to. They are only checked, never used. */
  proposed?: CloudRunConfig['settings'];
  /** Milliseconds since the epoch. */
  since: number;
  /** The id of its {@link BegunCheck}. */
  begun?: string;
  /** Where KV has it, if it was read from there. */
  key?: string;
}

/** A Check Run that has to end without a run, because GitHub did not take that yet. */
export interface EndingCheck extends RunRequest {
  checkRunId: number;
  reason: string;
  /** `neutral` when it is missing. */
  conclusion?: 'neutral' | 'action_required';
  /** It is about the configuration that the pull request repairs. An earlier check that could not run for that must not block it. */
  isRepair?: true;
  detailsUrl?: string;
  /** Milliseconds since the epoch. */
  since: number;
}

/**
 * A pull request whose check has begun, but has no run and no end yet. It is kept from before the check is created, so
 * that the schedule goes on when the worker stops in between.
 */
export interface BegunCheck extends RunRequest {
  /** The check has it as `external_id`. The time in it is when somebody asked for the check, in milliseconds since the epoch. */
  id: string;
  /** Missing while it is not known whether GitHub has created it. */
  checkRunId?: number;
  /** A worker can be at it until then, in milliseconds since the epoch. Missing when it gave up. */
  until?: number;
}

const BEGUN_ID = /^frontguard-(\d+)-/;

export const newBegunId = (): string => `frontguard-${Date.now()}-${crypto.randomUUID()}`;

/** When somebody asked for the check with this `external_id`. */
export const begunAt = (id: string | null | undefined): number => Number(BEGUN_ID.exec(id ?? '')?.[1] ?? 0);

/** Server-side binding created when `github-app` registers a run for a Check Run. */
export interface CheckRunBinding {
  /** Missing until the Cloud API has answered. */
  runId?: string;
  owner: string;
  repo: string;
  commitSha: string;
  installationId: number;
  createdAt: string;
  /** The preview it tests, when no setting names one. */
  preview?: ObservedPreview;
  /** Something the check has to say about the repo's configuration. */
  note?: string;
}

/** A preview, and when the first one of its project and environment was seen. */
export type SeenPreview = ObservedPreview & { at?: number };

/** The check that a preview of a commit was tested for, and which preview that was. */
export interface TestedPreview {
  checkRunId: number;
  installationId: number;
  preview: ObservedPreview;
}

const previewUrlCache = new BoundedTtlMap<SeenPreview[]>(
  MAX_PREVIEW_CACHE_ENTRIES,
  PREVIEW_TTL_MS,
);
const pendingCache = new BoundedTtlMap<PendingRun>(MAX_PREVIEW_CACHE_ENTRIES, PENDING_TTL_SEC * 1000);
/** Pending runs this isolate has taken, so that two events at once start one run. */
const takenCache = new BoundedTtlMap<true>(MAX_PREVIEW_CACHE_ENTRIES, PENDING_TTL_SEC * 1000);
const testedCache = new BoundedTtlMap<TestedPreview>(MAX_PREVIEW_CACHE_ENTRIES, PREVIEW_TTL_MS);
const endingCache = new BoundedTtlMap<EndingCheck>(MAX_PREVIEW_CACHE_ENTRIES, PENDING_TTL_SEC * 1000);
const begunCache = new BoundedTtlMap<BegunCheck>(MAX_PREVIEW_CACHE_ENTRIES, PENDING_TTL_SEC * 1000);
const checkRunBindingCache = new BoundedTtlMap<CheckRunBinding>(
  MAX_BINDING_CACHE_ENTRIES,
  BINDING_TTL_MS,
);

function previewCacheKey(owner: string, repo: string, sha: string): string {
  return `${owner}/${repo}@${sha}`;
}

function kvPreviewKey(owner: string, repo: string, sha: string): string {
  return `preview:${previewCacheKey(owner, repo, sha)}`;
}

function kvCheckRunKey(checkRunId: number): string {
  return `checkrun:${checkRunId}`;
}

function parseJson<T>(raw: string | null): T | null {
  try {
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

async function deleteKvKey(kv: KVNamespace, key: string): Promise<void> {
  if (typeof kv.delete === 'function') {
    await kv.delete(key);
  } else {
    await kv.put(key, '', { expirationTtl: 60 });
  }
}

/** Every check that waits has an entry of its own: several events, in several workers, can start one for the same commit. */
const pendingId = (pending: PendingRun): string =>
  `${previewCacheKey(pending.owner, pending.repo, pending.commitSha)}:${pending.checkRunId ?? `at-${pending.since}`}`;

const kvPendingKey = (pending: PendingRun): string => pending.key ?? `pending:${pendingId(pending)}`;

export async function rememberPending(env: GitHubAppEnv, pending: PendingRun): Promise<void> {
  const id = pendingId(pending);
  takenCache.delete(id);
  pendingCache.set(id, pending);
  await env.KV?.put(kvPendingKey(pending), JSON.stringify(pending), { expirationTtl: PENDING_TTL_SEC });
}

/**
 * The runs that wait, the newest first: those of one commit, or all that can be read. Another
 * worker may have taken one of them a moment ago, because KV is slow to say so.
 */
export async function listPending(env: GitHubAppEnv, commit?: Pick<RunRequest, 'owner' | 'repo' | 'commitSha'>): Promise<PendingRun[]> {
  const of = commit ? previewCacheKey(commit.owner, commit.repo, commit.commitSha) : '';
  const kept = await readEntries<PendingRun>(env, `pending:${of}`, commit ? 'throw' : 'skip');
  const found = new Map<string, PendingRun>(kept.map(([key, pending]) => [pendingId(pending), { ...pending, key }]));
  for (const pending of pendingCache.values()) if (pendingId(pending).startsWith(of)) found.set(pendingId(pending), pending);
  return [...found].filter(([id]) => !takenCache.get(id)).map(([, pending]) => pending).sort((a, b) => (isOlder(a, b) ? 1 : -1));
}

/**
 * Moves the runs that wait for a commit to the name that their repository has now, and to its installation: with another
 * owner it is another one, with an API key of its own. False when there are none under another name.
 */
export async function renamePending(
  env: GitHubAppEnv,
  commit: Pick<RunRequest, 'owner' | 'repo' | 'commitSha'>,
  { repositoryId, installationId }: { repositoryId: number; installationId: number },
): Promise<boolean> {
  const at = `@${commit.commitSha}:`;
  const waiting = pendingCache.values().filter((pending) => pendingId(pending).includes(at));
  // Only the keys are listed, because most commits with a preview have no run that waits.
  for (const key of env.KV?.list ? await listKeys(env.KV, 'pending:') : []) {
    const kept = key.includes(at) && parseJson<PendingRun>(await env.KV!.get(key));
    if (kept) waiting.push({ ...kept, key });
  }
  const own = waiting.filter((pending) => pending.repositoryId === repositoryId);
  for (const { key, ...pending } of own) {
    await rememberPending(env, { ...pending, ...commit, installationId });
    await forgetPending(env, { ...pending, key });
  }
  return own.length > 0;
}

/** Checks get rising numbers. */
export const isOlder = (a: Pick<PendingRun, 'checkRunId' | 'since'>, b: Pick<PendingRun, 'checkRunId' | 'since'>): boolean =>
  a.checkRunId != null && b.checkRunId != null ? a.checkRunId < b.checkRunId : a.since < b.since;

/**
 * Takes a pending run. Only one caller of this isolate gets it, and the others get false.
 * Another isolate can get it too, which the idempotency key of the run makes harmless. KV keeps it until
 * {@link forgetPending}, so that it is not lost when the worker stops.
 */
export function takePending(pending: PendingRun): boolean {
  const id = pendingId(pending);
  if (takenCache.get(id)) return false;
  takenCache.set(id, true);
  return true;
}

/** Nobody has it any more, so the next webhook or the schedule may take it. */
export const leavePending = (pending: PendingRun): void => takenCache.delete(pendingId(pending));

/** Removes a pending run that is taken. */
export async function forgetPending(env: GitHubAppEnv, pending: PendingRun): Promise<void> {
  if (env.KV) await deleteKvKey(env.KV, kvPendingKey(pending));
  pendingCache.delete(pendingId(pending));
}

/** Every check that still has to end. */
export const listEndings = async (env: GitHubAppEnv): Promise<EndingCheck[]> =>
  env.KV?.list ? (await readEntries<EndingCheck>(env, 'ending:', 'skip')).map(([, ending]) => ending) : endingCache.values();

export async function rememberEnding(env: GitHubAppEnv, ending: EndingCheck): Promise<void> {
  endingCache.set(String(ending.checkRunId), ending);
  await env.KV?.put(`ending:${ending.checkRunId}`, JSON.stringify(ending), { expirationTtl: PENDING_TTL_SEC });
}

export async function forgetEnding(env: GitHubAppEnv, checkRunId: number): Promise<void> {
  endingCache.delete(String(checkRunId));
  if (env.KV) await deleteKvKey(env.KV, `ending:${checkRunId}`);
}

const kvBegunKey = ({ owner, repo, commitSha }: RunRequest, id: string): string => `begun:${previewCacheKey(owner, repo, commitSha)}:${id}`;

/** Every check that has begun, the newest first. */
export async function listBegun(env: GitHubAppEnv): Promise<BegunCheck[]> {
  const found = env.KV?.list ? (await readEntries<BegunCheck>(env, 'begun:', 'skip')).map(([, begun]) => begun) : begunCache.values();
  return found.sort((a, b) => begunAt(b.id) - begunAt(a.id));
}

export async function rememberBegun(env: GitHubAppEnv, begun: BegunCheck): Promise<void> {
  begunCache.set(begun.id, begun);
  await env.KV?.put(kvBegunKey(begun, begun.id), JSON.stringify(begun), { expirationTtl: BEGUN_TTL_SEC });
}

export async function forgetBegun(env: GitHubAppEnv, request: RunRequest, id: string): Promise<void> {
  begunCache.delete(id);
  if (env.KV) await deleteKvKey(env.KV, kvBegunKey(request, id));
}

async function readEntries<V>(env: GitHubAppEnv, prefix: string, onError: 'throw' | 'skip'): Promise<[key: string, entry: V][]> {
  const found: [string, V][] = [];
  if (!env.KV?.list) return found;
  for (const name of await listKeys(env.KV, prefix)) {
    try {
      const entry = parseJson<V>(await env.KV.get(name));
      if (entry) found.push([name, entry]);
    } catch (err) {
      if (onError === 'throw') throw err;
      console.error(`[github-app] ${name} could not be read and is left for the next time`, err);
    }
  }
  return found;
}

async function listKeys(kv: KVNamespace, prefix: string): Promise<string[]> {
  const names: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await kv.list?.({ prefix, cursor });
    names.push(...(page?.keys ?? []).map(({ name }) => name));
    cursor = page?.list_complete ? undefined : page?.cursor;
  } while (cursor);
  return names;
}

/** Short enough for a key of KV, and the same for each deployment of a project to an environment, so that the newest one replaces the others. */
const previewId = (preview: ObservedPreview): string => `${previewProject(preview)}|${preview.environment ?? ''}`.slice(0, 100);

/** Puts previews together, in the order in which their projects were first seen. */
function mergePreviews(known: SeenPreview[], more: SeenPreview[]): SeenPreview[] {
  const byId = new Map(known.map((preview) => [previewId(preview), preview]));
  for (const preview of more) {
    const at = Math.min(byId.get(previewId(preview))?.at ?? Infinity, preview.at ?? 0);
    byId.set(previewId(preview), { ...preview, at });
  }
  return [...byId.values()].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
}

/**
 * Records a provider-observed preview URL for later lookup by the PR handler.
 * Exported for tests.
 */
export function rememberPreviewUrl(
  owner: string,
  repo: string,
  sha: string,
  preview: ObservedPreview,
): void {
  const key = previewCacheKey(owner, repo, sha);
  previewUrlCache.set(key, mergePreviews(previewUrlCache.get(key) ?? [], [{ ...preview, at: Date.now() }]));
}

/** Each preview has a key of its own, because KV cannot add to a value that two workers change at once. */
export async function rememberPreviewUrlDurable(
  env: GitHubAppEnv,
  owner: string,
  repo: string,
  sha: string,
  preview: ObservedPreview,
): Promise<void> {
  rememberPreviewUrl(owner, repo, sha, preview);
  if (!env.KV) return;
  const key = `${kvPreviewKey(owner, repo, sha)}:${previewId(preview)}`;
  const earlier = parseJson<SeenPreview>(await env.KV.get(key));
  await env.KV.put(key, JSON.stringify({ ...preview, at: earlier?.at ?? Date.now() }), { expirationTtl: PREVIEW_TTL_SEC });
}

/** Records previews that GitHub still knows, the oldest first. Answers with all that are known now. */
export async function rememberPreviews(env: GitHubAppEnv, owner: string, repo: string, sha: string, found: SeenPreview[]): Promise<ObservedPreview[]> {
  const key = previewCacheKey(owner, repo, sha);
  const all = mergePreviews(previewUrlCache.get(key) ?? [], found);
  if (found.length === 0) return all;
  previewUrlCache.set(key, all);
  for (const preview of all) {
    await env.KV?.put(`${kvPreviewKey(owner, repo, sha)}:${previewId(preview)}`, JSON.stringify(preview), { expirationTtl: PREVIEW_TTL_SEC }).catch((err: unknown) => {
      console.warn(`[github-app] A preview of ${owner}/${repo}@${sha} was not kept: ${err instanceof Error ? err.message : String(err)}`);
    });
  }
  return all;
}

/** Look up the first observed preview URL from the isolate cache. */
export function recallPreviewUrl(
  owner: string,
  repo: string,
  sha: string,
): ObservedPreview | null {
  return previewUrlCache.get(previewCacheKey(owner, repo, sha))?.[0] ?? null;
}

/** The previews that were reported for a commit, the first one first. */
export async function recallPreviews(env: GitHubAppEnv, owner: string, repo: string, sha: string): Promise<ObservedPreview[]> {
  const cached = previewUrlCache.get(previewCacheKey(owner, repo, sha)) ?? [];
  if (!env.KV) return cached;
  const prefix = kvPreviewKey(owner, repo, sha);
  // Workers from before December 2026 kept one preview, under the prefix itself.
  const names = [prefix, ...(await listKeys(env.KV, `${prefix}:`))];
  const kept = await Promise.all(names.map(async (name) => parseJson<SeenPreview>(await env.KV!.get(name))));
  const usable = kept.filter((entry): entry is SeenPreview => typeof entry?.url === 'string' && typeof entry.source === 'string');
  return mergePreviews(cached, usable);
}

export async function rememberTested(env: GitHubAppEnv, { owner, repo, commitSha }: RunRequest, tested: TestedPreview): Promise<void> {
  const key = previewCacheKey(owner, repo, commitSha);
  testedCache.set(key, tested);
  await env.KV?.put(`tested:${key}`, JSON.stringify(tested), { expirationTtl: PREVIEW_TTL_SEC });
}

export async function recallTested(env: GitHubAppEnv, owner: string, repo: string, sha: string): Promise<TestedPreview | null> {
  const key = previewCacheKey(owner, repo, sha);
  return parseJson<TestedPreview>((await env.KV?.get(`tested:${key}`)) ?? null) ?? testedCache.get(key);
}

export async function rememberCheckRunBinding(
  env: GitHubAppEnv,
  checkRunId: number,
  binding: CheckRunBinding,
): Promise<void> {
  checkRunBindingCache.set(String(checkRunId), binding);
  if (env.KV) {
    await env.KV.put(kvCheckRunKey(checkRunId), JSON.stringify(binding), {
      expirationTtl: BINDING_TTL_SEC,
    });
  }
}

/** Look up a server-side Check Run binding (exported for tests). */
export async function recallCheckRunBinding(
  checkRunId: number,
  env?: GitHubAppEnv,
): Promise<CheckRunBinding | null> {
  const cached = checkRunBindingCache.get(String(checkRunId));
  if (cached) return cached;
  if (env?.KV) {
    const raw = await env.KV.get(kvCheckRunKey(checkRunId));
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as CheckRunBinding;
        if (parsed && parsed.owner && parsed.repo && parsed.commitSha) {
          checkRunBindingCache.set(String(checkRunId), parsed);
          return parsed;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Test-only: wipes the in-memory caches between runs. */
export function clearPreviewUrlCache(): void {
  previewUrlCache.clear();
  pendingCache.clear();
  takenCache.clear();
  endingCache.clear();
  begunCache.clear();
  testedCache.clear();
  checkRunBindingCache.clear();
}

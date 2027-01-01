/**
 * Storage abstraction for the Frontguard Cloud API (Task 5.2).
 *
 * Defines a `Store` interface used by all routes, with two implementations:
 * - {@link InMemoryStore} — default, used for local dev and tests.
 * - `D1Store` (see `./d1-store.ts`) — Cloudflare D1 (SQLite at the edge).
 *
 * Routes depend only on this interface, so swapping the backend never changes
 * the API surface. Existing API contracts are preserved.
 *
 * @module db/store
 */

import { highestPlanId } from '../billing/plans.js';
import { refundRun } from '../billing/refund.js';
import type { BillingEvent } from '../billing/stripe.js';
import type { TeamBilling } from '../billing/subscription.js';
import type { Run, RunJob, RunOrigin, RunResult, StoredRun } from '../types.js';
import { erasureBlockedBySoleOwnership, keepsImagesOf } from './account-erasure.js';
import { STOPPED_WITH_ACCOUNT } from '../stop-reasons.js';
import { withUserMutation } from './account-writes.js';
import { historyKey, type KnownPageStore, type PageHistory } from './known-pages.js';
import { deleteCasMemoryPrefix } from '../storage/cas-memory.js';
import { clampLimit, clampOffset, MAX_RUNNING_MINUTES, SWEEP_AFTER_MINUTES } from '../limits.js';
import { DELETED_RUN_ERROR, DELETED_RUNNING_ERROR, NO_COMPARISON_ERROR } from '../outcome.js';
import { shotKey } from '../expected-pages.js';
import { pageOf } from '../monitor-screenshots.js';
import { pageKey, pageName } from '../page-spelling.js';
import { namedMonitor, pagePath, runIdentity } from '../run-identity.js';
import { selectApprovedBaselineScreenshots } from '../storage/persist-screenshots.js';
import type { ScreenshotStore } from '../storage/screenshots.js';
import type { ChangeOfMonitor, DueMonitor, Monitor, MonitorNews, MonitorRun, MonitorRunStatus, MonitorAlertState, MonitorScreenshotRef, MonitorStop, MonitorStore, PagesOfMonitors, PictureChange } from './monitors.js';
import { changeOfMonitor, checkedSomething, hasChannel, isMonitorDue, isOfThisAddress, newNews, newsOfStop, newStop } from './monitors.js';
import { DELETED, roleAtLeast } from './teams.js';
import { userMatchesInvitation } from '../teams/invitation-match.js';
import type {
  Team,
  TeamMember,
  TeamInvitation,
  TeamProject,
  TeamRole,
  TeamStore,
  BaselineApproval,
  TeamActivity,
  TeamUsage,
  PayerReads,
} from './teams.js';
import type { IgnoreMask, MaskStore } from './masks.js';
import type { RunAttachment, AttachmentStore } from './attachments.js';
import type {
  BackgroundFailure,
  BackgroundFailureStore,
  ListBackgroundFailuresOptions,
} from './background-failures.js';

/** A per-screenshot accept/reject decision recorded from the diff viewer. */
export interface ScreenshotDecision {
  id: string;
  screenshotId: string;
  runId: string;
  userId: string;
  decision: 'accepted' | 'rejected';
  createdAt: string;
}

/** A user record. */
export interface User {
  id: string;
  githubId?: string;
  /** GitHub handle (login) — used for githubLogin invitation binding (SEC-4). */
  githubLogin?: string;
  email?: string;
  plan: string;
  createdAt: string;
}

/** An API key record (hash only — never plaintext). */
export interface ApiKeyRecord {
  keyHash: string;
  userId: string;
  name: string;
  createdAt: string;
  lastUsedAt?: string;
}

/** A screenshot metadata record (image bytes live in R2). */
export interface ScreenshotRecord {
  id: string;
  runId: string;
  route: string;
  viewport: number;
  browser: string;
  type: 'baseline' | 'current' | 'diff';
  r2Key: string;
  sizeBytes?: number;
  /** Size of the picture in pixels. Pictures that an older version stored have none. */
  width?: number;
  height?: number;
  createdAt: string;
  /** The run is approved without this picture, so it is no baseline. */
  leftOut?: boolean;
  /** The run in which somebody accepted the look that this page was compared with. None once this one is accepted as another look. */
  acceptedIn?: string;
}

/** Monthly usage counters. */
export interface UsageRecord {
  userId: string;
  month: string;
  runsCount: number;
  screenshotsCount: number;
  sandboxMinutesUsed?: number;
  aiCallsUsed?: number;
}

/** Deletes the images of an account while it is erased. */
export type RunBlobDeleter = Pick<ScreenshotStore, 'deleteMany' | 'deletePrefix'>;

/** Result of erasing one account. Counts are what that account owned before deletion. */
export interface AccountErasureResult {
  erased: boolean;
  userId: string;
  runs: number;
  baselines: number;
  reports: number;
  /**
   * Why the account was left in place. Omitted when `erased` is true.
   * `sole-owner` means another member would be left with nobody who can grant owner.
   * `blob-delete-failed` means object bytes may still exist, so the rows were kept.
   * `subscription-active` means a team of the account would go on being charged; `error` says which.
   */
  reason?: 'sole-owner' | 'blob-delete-failed' | 'subscription-active';
  error?: string;
}

/** A run that is still to be deleted, with the images that are not in the folder of its owner. */
export interface HiddenRun {
  id: string;
  userId: string;
  elsewhere: string[];
}

/** Options for {@link Store.listRuns}. */
export interface ListRunsOptions {
  /** Cap on the number of runs returned (default 50). */
  limit?: number;
  /**
   * Also include runs whose `projectId` belongs to one of these teams. Lets a
   * personal key see the runs a CI service account submitted under a shared
   * team, instead of only the key owner's own runs (mcp-7).
   */
  teamIds?: string[];
  /** Include the caller's own runs (user_id match). Default true. */
  includeOwn?: boolean;
}

/**
 * Tracks the highest spend-cap warning tier already emailed per (user, month).
 * Tiers: 0 = none, 80 = 80%-warning sent, 95 = 95%-warning sent. We never
 * re-send a tier we've already crossed; resets next month.
 */
export interface UsageAlertState {
  userId: string;
  month: string;
  lastTier: 0 | 80 | 95;
  lastAlertAt?: string;
}

/**
 * Persistent storage contract. All methods are async to accommodate D1.
 */
export interface Store extends MonitorStore, TeamStore, MaskStore, AttachmentStore, BackgroundFailureStore, KnownPageStore {
  // Users
  createUser(user: User): Promise<void>;
  getUser(id: string): Promise<User | null>;
  getUsers(ids: string[]): Promise<User[]>;
  getUserByGithubId(githubId: string): Promise<User | null>;
  /** Several people can get it at once. */
  updateUserPlan(ids: string | string[], plan: string): Promise<void>;
  /**
   * Sets what GitHub says about a person. Another account that signs in with GitHub loses the same address or login: it
   * is out of date there, and an invitation or a warning would reach the wrong person.
   */
  updateUserIdentity(id: string, patch: { email?: string; githubLogin?: string }): Promise<void>;
  /**
   * Deletes one account and the baselines, reports, and other rows it owns.
   * Other accounts are left intact. Closes writes, then deletes blobs, then
   * deletes rows. A blob-delete failure keeps the account so a later call can
   * retry. Refuses when the user is the only owner of a team that still has
   * another member. Does not touch accounts that do not match `userId`.
   * `endSubscriptions` runs once the images are gone, and keeps the account when it returns why.
   * Teams that go with the account are deleted as {@link TeamStore.deleteTeam} does it.
   */
  eraseAccount(
    userId: string,
    blobs?: RunBlobDeleter,
    endSubscriptions?: () => Promise<string | undefined>,
  ): Promise<AccountErasureResult>;
  /** Stop new screenshot writes for this account until erasure finishes or reopens. */
  closeAccountWrites(userId: string): Promise<void>;
  /** Allow screenshot writes again after an erasure attempt that kept the account. */
  reopenAccountWrites(userId: string): Promise<void>;
  /** True while an erasure attempt has closed writes and has not reopened them. */
  accountWritesClosed(userId: string): Promise<boolean>;
  /** When the write lock was closed, or null while writes are open. */
  accountWriteLockClosedAt(userId: string): Promise<string | null>;
  /** Accounts that are there but have been closed for writing since before `before`: their erasure ended without opening them. */
  listAbandonedErasures(before: string, limit: number): Promise<string[]>;
  /** Erased accounts and, after `DELETED`, deleted teams whose image folder is to be looked at once more, in any order. */
  listAccountsToSweep(now: string, limit: number): Promise<string[]>;
  accountSwept(userId: string): Promise<void>;
  /** Those of these runs that exist. */
  existingRuns(ids: string[]): Promise<Set<string>>;
  /**
   * Persist a finished run. While erasure has closed writes and the account
   * still exists, park the payload and apply it if writes reopen. Skip when
   * the account is already gone. `afterWritten` runs in the same per-user
   * queue as the update, before another mutation for this user can start.
   */
  commitFinishedRun(
    userId: string,
    run: Run,
    afterWritten?: () => Promise<void>,
  ): Promise<FinishedRunCommit>;

  // API keys
  /** Saves a key. False, and nothing saved, when its user has `limit` keys already. */
  createApiKey(key: ApiKeyRecord, limit?: number): Promise<boolean>;
  getApiKey(keyHash: string): Promise<ApiKeyRecord | null>;
  listApiKeys(userId: string): Promise<ApiKeyRecord[]>;
  deleteApiKey(keyHash: string, userId: string): Promise<boolean>;
  touchApiKey(keyHash: string, at: string): Promise<void>;

  // Runs
  /** Rejects when the user already has a run with the idempotency key of `origin`. */
  createRun(run: Run, userId: string, job?: RunJob, origin?: RunOrigin): Promise<void>;
  getRunByIdempotencyKey(userId: string, key: string): Promise<Run | null>;
  /** A run together with its owner and job, for background work. */
  getStoredRun(id: string): Promise<StoredRun | null>;
  /** Moves a queued run to `running`. False when it was already started, so work is done once, and when it is hidden. */
  startRun(id: string, at: string): Promise<boolean>;
  /**
   * Ids of runs still queued since before `queuedBefore` or running since before `startedBefore`, and of queued ones that are hidden.
   * Not those that have ended and wait until their account is open again.
   */
  listStaleRuns(queuedBefore: string, startedBefore: string, limit: number): Promise<string[]>;
  /** Fails a run that is still queued or running and gives back what its job reserved, both or neither. False when it finished meanwhile. */
  failUnfinishedRun(id: string, error: string, hasBaseline?: boolean): Promise<boolean>;
  /**
   * Finished runs whose GitHub check was not told the result, the one tried longest ago first.
   * A run waits for that from its creation on, so that no failure in between can lose it.
   */
  listChecksDue(limit: number): Promise<string[]>;
  /** Notes when a check was told in vain, or with null that nothing is left to do. */
  setCheckDue(id: string, triedAt: string | null): Promise<void>;
  getRun(id: string): Promise<Run | null>;
  getRunOwner(id: string): Promise<string | null>;
  /** The monitor that made a run, or null. */
  getRunMonitor(id: string): Promise<string | null>;
  listRuns(userId: string, opts?: ListRunsOptions): Promise<Run[]>;
  updateRun(id: string, patch: Partial<Run>): Promise<void>;
  deleteRun(id: string, userId: string): Promise<boolean>;
  /** The same for many at once. */
  deleteRuns(ids: string[]): Promise<void>;
  /** Nobody finds the run any more, but it is deleted only after its GitHub check was told the result. Like a deleted project it notes first whether there may be a baseline. */
  hideRun(id: string): Promise<void>;
  /** Finished runs of deleted teams and projects, and hidden ones, in any order. Not while a GitHub check waits for the result. */
  listHiddenRuns(limit: number): Promise<HiddenRun[]>;
  /** Runs of deleted teams and projects that did not begin yet. */
  listHiddenQueuedRuns(limit: number): Promise<string[]>;
  /** What is left of runs whose account was erased while a GitHub check waited, when it is due. `setCheckDue` changes it too. */
  listChecksOfErasedRuns(now: string, limit: number): Promise<Run[]>;

  // Screenshots
  addScreenshot(rec: ScreenshotRecord): Promise<void>;
  /** Many at once, all or none. One that is there already stays. */
  addScreenshots(records: readonly ScreenshotRecord[]): Promise<void>;
  listScreenshots(runId: string): Promise<ScreenshotRecord[]>;
  /**
   * Makes these pictures of a run baselines, and the run approved if it has any. Those that are baselines already stay.
   * In one step with what is stored then, because somebody else can save or reject other pages at the same moment.
   * With those in `newLooks` somebody accepts another look of the page.
   */
  savePictures(runId: string, ids: string[], newLooks?: string[]): Promise<void>;
  /**
   * These pictures of an approved run are no baselines any more, and when none is left, the run is not approved either.
   * In one step, like `savePictures`. Returns whether that changed anything.
   */
  leaveOut(runId: string, ids: string[]): Promise<boolean>;

  // Usage
  incrementUsage(userId: string, month: string, runs: number, screenshots: number): Promise<void>;
  /**
   * Atomically reserves one monthly run if usage is below `limit`.
   * Returns false when the limit is already reached (CONC-1).
   */
  tryReserveRun(userId: string, month: string, limit: number): Promise<boolean>;
  /**
   * Atomically reserves `amount` monthly screenshots if usage + amount ≤ `limit`.
   * Returns false when the reservation would exceed the limit (COST-1).
   */
  tryReserveScreenshots(
    userId: string,
    month: string,
    limit: number,
    amount: number,
  ): Promise<boolean>;
  /**
   * Atomically reserves one monthly run against a team pool (DM-3).
   * Returns false when the team limit is already reached.
   */
  tryReserveTeamRun(teamId: string, month: string, limit: number): Promise<boolean>;
  /**
   * Atomically reserves screenshots against a team pool (DM-3).
   */
  tryReserveTeamScreenshots(
    teamId: string,
    month: string,
    limit: number,
    amount: number,
  ): Promise<boolean>;
  incrementTeamUsage(teamId: string, month: string, runs: number, screenshots: number): Promise<void>;
  /** Monotonically adds sandbox compute minutes for a user (never decremented on run deletion). */
  addSandboxMinutes(userId: string, month: string, minutes: number): Promise<void>;
  /** Monotonically adds sandbox compute minutes for a team (never decremented on run deletion). */
  addTeamSandboxMinutes(teamId: string, month: string, minutes: number): Promise<void>;
  /** Atomically reserves `amount` AI calls if usage + amount <= limit. */
  tryReserveAiCalls(userId: string, month: string, limit: number, amount: number): Promise<boolean>;
  /** Atomically reserves `amount` team AI calls if usage + amount <= limit. */
  tryReserveTeamAiCalls(teamId: string, month: string, limit: number, amount: number): Promise<boolean>;
  incrementAiCalls(userId: string, month: string, amount: number): Promise<void>;
  incrementTeamAiCalls(teamId: string, month: string, amount: number): Promise<void>;
  /**
   * Saves a Stripe event, the entry it adds to the activity log and the plan it sets: all of it
   * or nothing, so that Stripe's next try after a failure starts from the beginning.
   *
   * An event that was saved before changes nothing (`duplicate`). One that is older than the
   * last one, or about another subscription than the team's, is saved with its entry, but
   * leaves the plan alone (`stale`).
   */
  applyStripeEvent(
    teamId: string,
    event: BillingEvent,
    activity?: TeamActivity,
  ): Promise<'applied' | 'duplicate' | 'stale'>;
  /** Counts the changes of a team, to notice one that comes in between. */
  getTeamVersion(teamId: string): Promise<number | null>;
  /**
   * Like {@link applyStripeEvent}, with the state that was read at Stripe. `conflict` when the team has changed
   * since `version`: then nothing is written, and the state has to be read again.
   */
  applySubscription(
    teamId: string,
    version: number,
    event: BillingEvent,
    next: TeamBilling,
    activity?: TeamActivity,
  ): Promise<'applied' | 'duplicate' | 'conflict'>;
  /** The name for the runs of a GitHub repository: the one of its first run, so that a new name does not lose its baselines. */
  nameOfRepository(userId: string, githubId: number, repository: string): Promise<string>;
  /** The name of this database, which stays the same when its address changes. */
  getInstallationId(): Promise<string>;
  getUsage(userId: string, month: string): Promise<UsageRecord>;
  /** Returns the spend-cap warning tier already alerted for (user, month), or null. */
  getUsageAlertState(userId: string, month: string): Promise<UsageAlertState | null>;
  /** Whether the caller is the one that sends this usage warning. Only one is, and none after a higher one. */
  claimUsageWarning(userId: string, month: string, tier: 80 | 95, at: string): Promise<boolean>;
  /** Gives the claim back when the warning did not go out. */
  releaseUsageWarning(userId: string, month: string, tier: 80 | 95): Promise<void>;

  // Screenshot decisions (bulk approve/reject, Task 15.4) -------------------
  /** Records a per-screenshot accept/reject decision. */
  addScreenshotDecision(d: ScreenshotDecision): Promise<void>;
  /** Many at once, all or none. */
  addScreenshotDecisions(decisions: readonly ScreenshotDecision[]): Promise<void>;
  /** Lists decisions for a run, newest first, also within one millisecond. */
  listScreenshotDecisions(runId: string): Promise<ScreenshotDecision[]>;
}

/** What happened to a finished run that raced an account erasure. */
export type FinishedRunCommit = 'written' | 'pending' | 'skipped';

// ---------------------------------------------------------------------------
// In-memory implementation (default — dev & tests)
// ---------------------------------------------------------------------------

/** What a GitHub check needs of a run whose account is erased, and nothing about the person. */
function checkOfErasedRun({ run, job, checkDue, startedAt }: { run: Run; job?: RunJob; checkDue?: string; startedAt?: string }, now: Date): { run: Run; due: string } | undefined {
  if (!checkDue || !run.github?.commitSha) return undefined;
  const { id, createdAt, hasBaseline, github } = run;
  const isRunning = run.status === 'running';
  const isOver = !isRunning && run.status !== 'queued';
  const error = isOver ? (run.error === NO_COMPARISON_ERROR ? run.error : undefined) : isRunning ? DELETED_RUNNING_ERROR : DELETED_RUN_ERROR;
  return {
    run: {
      id, createdAt, hasBaseline, error,
      status: isOver ? run.status : 'failed',
      results: run.results?.map(({ status }) => ({ status })) ?? null,
      github: { owner: github.owner, repo: github.repo, commitSha: github.commitSha },
      checkRunId: job?.checkRunId,
      installationId: job?.installationId,
    } as Run,
    due: isRunning ? new Date(Date.parse(startedAt ?? createdAt) + MAX_RUNNING_MINUTES * 60_000).toISOString() : now.toISOString(),
  };
}

/**
 * In-memory store. Data is lost on restart — used for local dev and tests.
 */
export class InMemoryStore implements Store {
  /** Serializes usage mutations per (userId, month) for atomic reservations. */
  private usageLocks = new Map<string, Promise<void>>();
  /** Serializes team usage mutations per (teamId, month) (DM-3). */
  private teamUsageLocks = new Map<string, Promise<void>>();
  /** Serializes monitor lease claims per monitor id (CONC-3). */
  private monitorClaimLocks = new Map<string, Promise<void>>();

  private repositories = new Map<string, Map<number, string>>();
  private readonly installationId = crypto.randomUUID();
  private users = new Map<string, User>();
  /** Accounts whose screenshot writes must no-op until erasure reopens or finishes. */
  private closedWrites = new Map<string, string>();
  /** Erased accounts, and when their images are to be deleted again. */
  private sweeps = new Map<string, string>();
  /** Finished runs waiting for an erasure lock to reopen. */
  private pendingRunUpdates = new Map<string, { userId: string; run: Run }>();
  private apiKeys = new Map<string, ApiKeyRecord>();
  private runs = new Map<string, StoredRun & { startedAt?: string; origin?: RunOrigin; checkDue?: string }>();
  private runVersions = new Map<string, number>();
  private monitorVersions = new Map<string, number>();
  private teamVersions = new Map<string, number>();
  private screenshots = new Map<string, ScreenshotRecord[]>();
  private usage = new Map<string, UsageRecord>();
  private teamUsage = new Map<
    string,
    {
      teamId: string;
      month: string;
      runsCount: number;
      screenshotsCount: number;
      sandboxMinutesUsed: number;
      aiCallsUsed: number;
    }
  >();
  /** By team, member and month. */
  private teamMemberUsage = new Map<string, { runsCount: number; screenshotsCount: number }>();
  /** The highest usage warning sent, by team and month. */
  private teamWarnings = new Map<string, number>();
  private stripeEvents = new Map<string, { eventType: string; created: number; teamId?: string; processedAt: string }>();
  private monitors = new Map<string, Monitor>();
  private monitorRuns: MonitorRun[] = [];
  private alertState = new Map<string, MonitorAlertState>();
  /** By monitor and page: the time of the last no. */
  /** By monitor, page and the run of the no: since when. */
  private awaitingYes = new Map<string, Map<string, Map<string, string>>>();
  /** By history. */
  /** The addresses and logins that a person had before. */
  private formerNames = new Map<string, Set<string>>();
  private checksOfErasedRuns = new Map<string, { run: Run; due: string }>();
  private knownPages = new Map<string, { history: PageHistory; pages: Set<string> }>();
  private teams = new Map<string, Team>();
  private members = new Map<string, TeamMember>(); // key: `${teamId}:${userId}`
  private invitations = new Map<string, TeamInvitation>(); // key: token
  /** Deleted projects that may still have runs, with the deleted team that has them. */
  private deletedProjects = new Map<string, string>();
  /** With the subscription that each was still linked to. */
  private deletedTeams = new Map<string, string | undefined>();
  private projects = new Map<string, TeamProject>();
  private approvals: BaselineApproval[] = [];
  private activity: TeamActivity[] = [];
  private masks = new Map<string, IgnoreMask>();
  private attachments = new Map<string, RunAttachment>();
  private usageAlertState = new Map<string, { lastTier: number; lastAlertAt: string }>(); // key: `${userId}:${month}`
  private decisions: ScreenshotDecision[] = [];
  private backgroundFailures: BackgroundFailure[] = [];

  async createUser(user: User): Promise<void> {
    if (user.githubId && (await this.getUserByGithubId(user.githubId))) return;
    this.users.set(user.id, { ...user });
  }
  async getUser(id: string): Promise<User | null> {
    return this.users.get(id) ?? null;
  }
  async getUsers(ids: string[]): Promise<User[]> {
    return ids.flatMap((id) => this.users.get(id) ?? []);
  }
  async getUserByGithubId(githubId: string): Promise<User | null> {
    for (const u of this.users.values()) if (u.githubId === githubId) return u;
    return null;
  }
  async updateUserPlan(ids: string | string[], plan: string): Promise<void> {
    for (const u of await this.getUsers([ids].flat())) u.plan = plan;
  }
  async updateUserIdentity(id: string, patch: { email?: string; githubLogin?: string }): Promise<void> {
    const u = this.users.get(id);
    if (!u) return;
    for (const field of ['email', 'githubLogin'] as const) {
      const value = patch[field];
      if (value === undefined) continue;
      for (const other of this.users.values()) {
        const had = other[field]?.toLowerCase();
        if (!had || (other === u ? had === value.toLowerCase() : !other.githubId || had !== value.toLowerCase())) continue;
        this.formerNames.set(other.id, (this.formerNames.get(other.id) ?? new Set()).add(had));
        delete other[field];
      }
      u[field] = value;
    }
  }

  async eraseAccount(
    userId: string,
    blobs?: RunBlobDeleter,
    endSubscriptions?: () => Promise<string | undefined>,
  ): Promise<AccountErasureResult> {
    return withUserMutation(userId, () => this.eraseAccountUnlocked(userId, blobs, endSubscriptions));
  }

  async closeAccountWrites(userId: string): Promise<void> {
    this.closedWrites.set(userId, new Date().toISOString());
  }
  async reopenAccountWrites(userId: string): Promise<void> {
    for (let attempt = 0; attempt < 5; attempt++) {
      await this.flushPendingRunUpdates(userId);
      if (!this.hasPendingRunUpdate(userId)) {
        this.closedWrites.delete(userId);
        await this.flushPendingRunUpdates(userId);
        return;
      }
    }
    await this.flushPendingRunUpdates(userId);
    this.closedWrites.delete(userId);
    await this.flushPendingRunUpdates(userId);
  }
  async accountWritesClosed(userId: string): Promise<boolean> {
    return this.closedWrites.has(userId);
  }
  async accountWriteLockClosedAt(userId: string): Promise<string | null> {
    return this.closedWrites.get(userId) ?? null;
  }
  async listAbandonedErasures(before: string, limit: number): Promise<string[]> {
    return [...this.closedWrites].filter(([id, at]) => at < before && this.users.has(id)).slice(0, limit).map(([id]) => id);
  }
  async listAccountsToSweep(now: string, limit: number): Promise<string[]> {
    return [...this.sweeps].filter(([, due]) => due <= now).slice(0, limit).map(([userId]) => userId);
  }
  async accountSwept(userId: string): Promise<void> {
    this.sweeps.delete(userId);
  }
  async existingRuns(ids: string[]): Promise<Set<string>> {
    return new Set(ids.filter((id) => this.runs.has(id)));
  }
  async commitFinishedRun(
    userId: string,
    run: Run,
    afterWritten?: () => Promise<void>,
  ): Promise<FinishedRunCommit> {
    return withUserMutation(userId, async () => {
      if (!(await this.getUser(userId))) {
        this.pendingRunUpdates.delete(run.id);
        return 'skipped';
      }
      if (this.closedWrites.has(userId)) {
        this.pendingRunUpdates.set(run.id, { userId, run: { ...run } });
      }
      if (!(await this.getUser(userId))) {
        this.pendingRunUpdates.delete(run.id);
        return 'skipped';
      }
      if (!this.closedWrites.has(userId)) {
        this.pendingRunUpdates.delete(run.id);
        await this.updateRun(run.id, run);
        await afterWritten?.();
        return 'written';
      }
      return 'pending';
    });
  }

  /** The addresses and logins of a person in lower case, with the earlier ones that nobody else has now. */
  private namesOf({ id, email, githubLogin }: User): Set<string> {
    const others = new Set([...this.users.values()].flatMap((other) => (other.id === id ? [] : [other.email?.toLowerCase(), other.githubLogin?.toLowerCase()])));
    const former = [...(this.formerNames.get(id) ?? [])].filter((name) => !others.has(name));
    return new Set([email, githubLogin, ...former].flatMap((name) => name?.toLowerCase() || []));
  }

  private hasPendingRunUpdate(userId: string): boolean {
    for (const pending of this.pendingRunUpdates.values()) {
      if (pending.userId === userId) return true;
    }
    return false;
  }

  private waitsToBeStored(runId: string): boolean {
    const userId = this.pendingRunUpdates.get(runId)?.userId;
    return userId !== undefined && this.closedWrites.has(userId);
  }

  private async flushPendingRunUpdates(userId: string): Promise<void> {
    const pending = [...this.pendingRunUpdates.entries()].filter(([, item]) => item.userId === userId);
    for (const [runId, item] of pending) {
      if (this.pendingRunUpdates.get(runId) !== item) continue;
      this.pendingRunUpdates.delete(runId);
      await this.updateRun(runId, item.run);
    }
  }

  private dropPendingRunUpdates(userId: string): void {
    for (const [runId, item] of this.pendingRunUpdates) {
      if (item.userId === userId) this.pendingRunUpdates.delete(runId);
    }
  }

  private async eraseAccountUnlocked(
    userId: string,
    blobs?: RunBlobDeleter,
    endSubscriptions?: () => Promise<string | undefined>,
  ): Promise<AccountErasureResult> {
    const user = this.users.get(userId);
    if (!user) return { erased: false, userId, runs: 0, baselines: 0, reports: 0 };

    const memberships = [...this.members.values()].map((member) => ({
      teamId: member.teamId,
      userId: member.userId,
      role: member.role,
    }));
    if (erasureBlockedBySoleOwnership(userId, memberships)) {
      return { erased: false, userId, runs: 0, baselines: 0, reports: 0, reason: 'sole-owner' };
    }

    // Close writes BEFORE snapshotting owned runs/blobs so concurrent uploads
    // cannot slip past the listing window.
    await this.closeAccountWrites(userId);

    /** Another owner of the team of a project, the one who joined first. A team that goes with the account has none. */
    const heirOf = (projectId: string | undefined): string | undefined => {
      const teamId = projectId && this.projects.get(projectId)?.teamId;
      const owners = [...this.members.values()].filter((m) => m.teamId === teamId && m.role === 'owner' && m.userId !== userId);
      return owners.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.userId.localeCompare(b.userId))[0]?.userId;
    };
    const keptRuns = new Map<string, string>();
    const ownedIds: string[] = [];
    let baselines = 0;
    let reports = 0;
    for (const [id, entry] of this.runs) {
      if (entry.userId !== userId) continue;
      const monitor = this.monitors.get(entry.origin?.monitorId ?? '');
      const isFinished = entry.run.status !== 'queued' && entry.run.status !== 'running';
      const heir = isFinished ? (heirOf(entry.run.projectId) ?? heirOf(monitor?.projectId)) : undefined;
      if (heir) {
        keptRuns.set(id, heir);
        continue;
      }
      ownedIds.push(id);
      if (entry.run.reportHtml) reports++;
      baselines += (this.screenshots.get(id) ?? []).filter((shot) => shot.type === 'baseline').length;
    }

    // Identify solo teams where userId is the only member (so they are deleted cleanly).
    const teamMembersByTeam = new Map<string, TeamMember[]>();
    for (const m of this.members.values()) {
      const list = teamMembersByTeam.get(m.teamId) ?? [];
      list.push(m);
      teamMembersByTeam.set(m.teamId, list);
    }
    const soloTeamIds: string[] = [];
    for (const [teamId, teamMembers] of teamMembersByTeam) {
      if (teamMembers.length === 1 && teamMembers[0]!.userId === userId) {
        soloTeamIds.push(teamId);
      }
    }
    const soloTeamSet = new Set(soloTeamIds);
    const ownedIdSet = new Set(ownedIds);
    const attachmentKeysToDelete = new Set<string>();
    for (const att of this.attachments.values()) {
      if (ownedIdSet.has(att.runId) || att.r2Key.startsWith(`${userId}/`)) {
        attachmentKeysToDelete.add(att.r2Key);
      }
    }
    // Runs that came from an erased account have their images in its folder.
    const elsewhere = ownedIds.flatMap((runId) =>
      [...(this.screenshots.get(runId) ?? []), ...[...this.attachments.values()].filter((att) => att.runId === runId)]
        .map(({ r2Key }) => r2Key)
        .filter((key) => !key.startsWith(`${this.runs.get(runId)!.userId}/`)),
    );

    if (blobs) {
      try {
        await blobs.deleteMany([...attachmentKeysToDelete, ...elsewhere]);
        await blobs.deletePrefix(`${userId}/`, keepsImagesOf(new Set(keptRuns.keys())));
        await blobs.deletePrefix(`cas/${userId}/`);
      } catch {
        await this.reopenAccountWrites(userId);
        return {
          erased: false,
          userId,
          runs: ownedIds.length,
          baselines,
          reports,
          reason: 'blob-delete-failed',
        };
      }
    }

    const stillCharged = await endSubscriptions?.();
    if (stillCharged) {
      await this.reopenAccountWrites(userId);
      return { erased: false, userId, runs: 0, baselines: 0, reports: 0, reason: 'subscription-active', error: stillCharged };
    }

    // Ownership again, right before the rows go. From here to the membership of this account nothing waits.
    const latest = [...this.members.values()];
    if (erasureBlockedBySoleOwnership(userId, latest)) {
      await this.reopenAccountWrites(userId);
      return { erased: false, userId, runs: 0, baselines: 0, reports: 0, reason: 'sole-owner' };
    }
    const mine = latest.filter((member) => member.userId === userId && !soloTeamSet.has(member.teamId));
    // The other owner has left a team since it was looked at above, so that the team goes with this account now.
    if (mine.some(({ teamId }) => !latest.some((member) => member.teamId === teamId && member.userId !== userId))) {
      return this.eraseAccountUnlocked(userId, blobs, endSubscriptions);
    }

    deleteCasMemoryPrefix(`cas/${userId}/`);

    const names = this.namesOf(user);
    // What belongs to a project of a team that stays goes over to another owner of the team. What is left of the
    // person's is deleted below. Nobody starts to pay for a monitor by this: without a paid team it is turned off.
    for (const monitor of this.monitors.values()) {
      const heir = monitor.userId === userId ? heirOf(monitor.projectId) : undefined;
      if (!heir) continue;
      const isPaid = this.teams.get(this.projects.get(monitor.projectId!)!.teamId)!.plan !== 'free';
      const { email: addresses, ...others } = monitor.alerts ?? {};
      let emails = addresses?.filter((address) => !names.has(address.toLowerCase())) ?? [];
      // Somebody has to hear of it, when it told only the person who leaves.
      const heirEmail = this.users.get(heir)?.email;
      if (addresses?.length && emails.length === 0 && !hasChannel({ alerts: others }) && heirEmail) emails = [heirEmail];
      if (!isPaid) this.stopNow(monitor, newStop(STOPPED_WITH_ACCOUNT, new Date()));
      Object.assign(monitor, {
        userId: heir,
        ...(addresses ? { alerts: { ...others, ...(emails.length > 0 ? { email: emails } : {}) } } : {}),
      });
      for (const name of names) delete this.alertState.get(monitor.id)?.told?.channels[`email:${name}`];
      this.activity.push({
        id: crypto.randomUUID(),
        teamId: this.projects.get(monitor.projectId!)!.teamId,
        userId: heir,
        action: 'monitor.taken_over',
        target: monitor.id,
        metadata: JSON.stringify({ name: monitor.name }),
        createdAt: new Date().toISOString(),
      });
      this.monitorRuns = this.monitorRuns.map((check) => (check.monitorId === monitor.id ? { ...check, userId: heir } : check));
    }
    for (const [id, heir] of keptRuns) {
      const entry = this.runs.get(id)!;
      this.runs.set(id, { ...entry, userId: heir, ...(entry.origin ? { origin: { ...entry.origin, idempotencyKey: undefined } } : {}) });
    }
    for (const mask of this.masks.values()) if (mask.userId === userId) mask.userId = heirOf(mask.scope) ?? userId;
    for (const [key, member] of this.members) {
      if (member.userId === userId && !soloTeamSet.has(member.teamId)) this.members.delete(key);
    }

    for (const id of ownedIds) this.noteBaseline(this.runs.get(id)!);
    for (const id of ownedIds) {
      const entry = this.runs.get(id)!;
      const check = checkOfErasedRun(entry, new Date());
      if (check) this.checksOfErasedRuns.set(id, check);
      if (entry.run.status === 'queued' && entry.job?.teamId) await refundRun(this, userId, entry.job);
      await this.deleteRun(id, userId);
      this.runVersions.delete(id);
    }
    // Delete any cross-user attachments uploaded by this user on other runs.
    for (const [attId, att] of this.attachments) {
      if (att.r2Key.startsWith(`${userId}/`)) this.attachments.delete(attId);
    }

    this.approvals = this.approvals.filter((approval) => approval.reviewerUserId !== userId);
    this.decisions = this.decisions.filter((decision) => decision.userId !== userId);
    for (const [hash, key] of this.apiKeys) {
      if (key.userId === userId) this.apiKeys.delete(hash);
    }
    for (const key of [...this.usage.keys()]) {
      if (key.startsWith(`${userId}:`)) this.usage.delete(key);
    }
    for (const key of [...this.usageAlertState.keys()]) {
      if (key.startsWith(`${userId}:`)) this.usageAlertState.delete(key);
    }
    for (const [id, mask] of this.masks) {
      if (mask.userId === userId) this.masks.delete(id);
    }

    const monitorIds = [...this.monitors.values()].filter((monitor) => monitor.userId === userId).map((monitor) => monitor.id);
    for (const id of monitorIds) {
      this.monitors.delete(id);
      this.forgetPages('monitorId', id);
      this.monitorVersions.delete(id);
      this.alertState.delete(id);
      this.awaitingYes.delete(id);
    }
    const monitorIdSet = new Set(monitorIds);
    this.monitorRuns = this.monitorRuns.filter(
      (run) => run.userId !== userId && !monitorIdSet.has(run.monitorId),
    );

    // Delete solo teams cleanly (including Stripe ids, projects, usage, activity).
    for (const soloTeamId of soloTeamIds) {
      await this.deleteTeam(soloTeamId);
    }
    for (const [key, member] of this.members) {
      if (member.userId === userId) this.members.delete(key);
    }

    // Remove activity authored by userId and redact PII from other teams' activity targets.
    this.activity = this.activity
      .filter((entry) => entry.userId !== userId)
      .map((entry) => {
        if (entry.target === userId || names.has(entry.target?.toLowerCase() ?? '')) {
          return { ...entry, target: '[erased]', metadata: undefined };
        }
        return entry;
      });

    // Delete invitations matching either email or github_login.
    for (const [token, invitation] of this.invitations) {
      if (names.has(invitation.email?.toLowerCase() ?? '') || names.has(invitation.githubLogin?.toLowerCase() ?? '')) this.invitations.delete(token);
    }

    this.backgroundFailures = this.backgroundFailures.filter(
      (failure) =>
        failure.userId !== userId && !ownedIdSet.has(failure.sourceId) && !monitorIdSet.has(failure.sourceId),
    );
    this.dropPendingRunUpdates(userId);
    this.users.delete(userId);
    this.formerNames.delete(userId);
    this.forgetPages('userId', userId);
    this.repositories.delete(userId);
    this.sweeps.set(userId, new Date(Date.now() + SWEEP_AFTER_MINUTES * 60_000).toISOString());
    return { erased: true, userId, runs: ownedIds.length, baselines, reports };
  }

  async createApiKey(key: ApiKeyRecord, limit = Infinity): Promise<boolean> {
    if ([...this.apiKeys.values()].filter((k) => k.userId === key.userId).length >= limit) return false;
    this.apiKeys.set(key.keyHash, { ...key });
    return true;
  }
  async getApiKey(keyHash: string): Promise<ApiKeyRecord | null> {
    return this.apiKeys.get(keyHash) ?? null;
  }
  async listApiKeys(userId: string): Promise<ApiKeyRecord[]> {
    return [...this.apiKeys.values()].filter((k) => k.userId === userId);
  }
  async deleteApiKey(keyHash: string, userId: string): Promise<boolean> {
    const k = this.apiKeys.get(keyHash);
    if (k && k.userId === userId) return this.apiKeys.delete(keyHash);
    return false;
  }
  async touchApiKey(keyHash: string, at: string): Promise<void> {
    const k = this.apiKeys.get(keyHash);
    if (k) k.lastUsedAt = at;
  }

  async createRun(run: Run, userId: string, job?: RunJob, origin?: RunOrigin): Promise<void> {
    if (origin?.idempotencyKey && (await this.getRunByIdempotencyKey(userId, origin.idempotencyKey))) {
      throw new Error('This idempotency key is already used');
    }
    this.runs.set(run.id, { run: { ...run }, userId, job, origin, checkDue: job?.checkRunId ? run.createdAt : undefined });
    this.runVersions.set(run.id, 0);
  }
  async getStoredRun(id: string): Promise<StoredRun | null> {
    const entry = this.runs.get(id);
    return entry ? { run: { ...entry.run }, userId: entry.userId, job: entry.job, ...(entry.checkDue ? { isCheckDue: true } : {}) } : null;
  }
  async startRun(id: string, at: string): Promise<boolean> {
    const entry = this.runs.get(id);
    if (entry?.run.status !== 'queued' || this.isHidden(entry.run)) return false;
    entry.run.status = 'running';
    entry.startedAt = at;
    return true;
  }
  async listStaleRuns(queuedBefore: string, startedBefore: string, limit: number): Promise<string[]> {
    return [...this.runs.values()]
      .filter(({ run, startedAt }) =>
        run.status === 'queued'
          ? run.createdAt < queuedBefore || this.isHidden(run)
          : run.status === 'running' && (startedAt ?? run.createdAt) < startedBefore && !this.waitsToBeStored(run.id),
      )
      .slice(0, limit)
      .map(({ run }) => run.id);
  }
  async failUnfinishedRun(id: string, error: string, hasBaseline = false): Promise<boolean> {
    const entry = this.runs.get(id);
    const run = entry?.run;
    if (run?.status !== 'queued' && run?.status !== 'running') return false;
    run.status = 'failed';
    run.error = error;
    if (hasBaseline) run.hasBaseline = true;
    if (entry?.job) await refundRun(this, entry.userId, entry.job);
    return true;
  }
  async listChecksDue(limit: number): Promise<string[]> {
    return [...this.runs.values()]
      .filter(({ run, checkDue }) => checkDue && (run.status === 'completed' || run.status === 'failed'))
      .sort((a, b) => a.checkDue!.localeCompare(b.checkDue!))
      .slice(0, limit)
      .map(({ run }) => run.id);
  }
  async setCheckDue(id: string, triedAt: string | null): Promise<void> {
    const entry = this.runs.get(id);
    if (entry) entry.checkDue = triedAt ?? undefined;
    const erased = this.checksOfErasedRuns.get(id);
    if (erased && triedAt) erased.due = triedAt;
    else this.checksOfErasedRuns.delete(id);
  }
  async getRun(id: string): Promise<Run | null> {
    const run = this.runs.get(id)?.run;
    return run && !this.isHidden(run) ? run : null;
  }
  async getRunOwner(id: string): Promise<string | null> {
    const entry = this.runs.get(id);
    return entry && !this.isHidden(entry.run) ? entry.userId : null;
  }
  async getRunMonitor(id: string): Promise<string | null> {
    return this.runs.get(id)?.origin?.monitorId ?? null;
  }
  async listRuns(userId: string, opts: ListRunsOptions = {}): Promise<Run[]> {
    const { limit = 50, teamIds = [], includeOwn = true } = opts;
    const safeLimit = clampLimit(limit, 50, 200);
    const teamSet = new Set(teamIds);
    const teamProjectIds = new Set(
      [...this.projects.values()].filter((p) => teamSet.has(p.teamId)).map((p) => p.id),
    );
    return [...this.runs.values()]
      .filter((entry) => {
        const projectId = entry.run.projectId;
        const isRegisteredProject = projectId != null && this.projects.has(projectId);
        if (isRegisteredProject) {
          return teamProjectIds.has(projectId);
        }
        if (this.isHidden(entry.run)) return false;
        return includeOwn && entry.userId === userId;
      })
      .map((entry) => {
        const { reportHtml: _omit, ...summary } = entry.run;
        return summary;
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, safeLimit);
  }
  async updateRun(id: string, patch: Partial<Run>): Promise<void> {
    const maxRetries = 5;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const entry = this.runs.get(id);
      if (!entry) return;
      const expected = this.runVersions.get(id) ?? 0;
      await Promise.resolve();
      if ((this.runVersions.get(id) ?? 0) !== expected) continue;
      Object.assign(entry.run, patch, this.isHidden(entry.run) ? { projectId: entry.run.projectId } : {});
      this.runVersions.set(id, expected + 1);
      return;
    }
    throw new Error(`optimistic concurrency conflict: run ${id}`);
  }
  async deleteRun(id: string, userId: string): Promise<boolean> {
    const entry = this.runs.get(id);
    if (!entry || entry.userId !== userId) return false;
    this.runs.delete(id);
    this.screenshots.delete(id);
    for (const [attId, att] of this.attachments) {
      if (att.runId === id) this.attachments.delete(attId);
    }
    this.decisions = this.decisions.filter((d) => d.runId !== id);
    this.approvals = this.approvals.filter((a) => a.runId !== id);
    for (const r of this.monitorRuns) {
      if (r.runId !== id) continue;
      delete r.screenshots;
      delete r.runId;
    }
    return true;
  }
  async deleteRuns(ids: string[]): Promise<void> {
    for (const id of ids) await this.deleteRun(id, this.runs.get(id)?.userId ?? '');
  }
  async hideRun(id: string): Promise<void> {
    const entry = this.runs.get(id);
    if (!entry) return;
    this.noteBaseline(entry);
    entry.run.projectId = `${DELETED}${id}`;
    this.hide([entry.run.projectId], entry.run.projectId);
  }
  async listHiddenRuns(limit: number): Promise<HiddenRun[]> {
    return [...this.runs.values()]
      .filter(({ run, checkDue }) => this.isHidden(run) && !checkDue && (run.status === 'completed' || run.status === 'failed'))
      .slice(0, limit)
      .map(({ run: { id }, userId }) => {
        const images = [...(this.screenshots.get(id) ?? []), ...[...this.attachments.values()].filter((att) => att.runId === id)];
        return { id, userId, elsewhere: images.map(({ r2Key }) => r2Key).filter((key) => !key.startsWith(`${userId}/${id}/`)) };
      });
  }
  async listHiddenQueuedRuns(limit: number): Promise<string[]> {
    return [...this.runs.values()]
      .filter(({ run }) => run.status === 'queued' && this.isHidden(run))
      .slice(0, limit)
      .map(({ run }) => run.id);
  }
  async listChecksOfErasedRuns(now: string, limit: number): Promise<Run[]> {
    return [...this.checksOfErasedRuns.values()]
      .filter(({ due }) => due <= now)
      .sort((a, b) => a.due.localeCompare(b.due))
      .slice(0, limit)
      .map(({ run }) => run);
  }
  /** Notes on an unfinished run that it may have a baseline, before that cannot be found out any more. */
  private noteBaseline({ run, userId }: { run: Run; userId: string }): void {
    if (run.status !== 'queued' && run.status !== 'running') return;
    const isInProject = !!run.projectId && this.projects.has(run.projectId);
    const site = isInProject ? run.projectId : runIdentity(run);
    if (!site) return;
    const history = isInProject ? { projectId: site } : { userId, site };
    if (this.knownPages.has(historyKey(history)) || this.projectRuns(site, userId).some((other) => other.baselinesApproved)) run.hasBaseline = true;
  }
  /** Its project was deleted. */
  private isHidden({ projectId }: Run): boolean {
    return !!projectId && this.deletedProjects.has(projectId);
  }
  /** Leaves these projects to the deleted team `teamId`, so that only their runs are left. */
  private hide(projectIds: string[], teamId: string): void {
    this.deletedTeams.set(teamId, this.teams.get(teamId.slice(DELETED.length))?.stripeSubscriptionId ?? this.deletedTeams.get(teamId));
    const ids = new Set(projectIds);
    for (const entry of this.runs.values()) if (ids.has(entry.run.projectId ?? '')) this.noteBaseline(entry);
    for (const id of ids) {
      this.deletedProjects.set(id, teamId);
      this.projects.delete(id);
      this.forgetPages('projectId', id);
    }
    // Mirror D1 ON DELETE SET NULL on monitors.project_id.
    for (const monitor of this.monitors.values()) if (monitor.projectId && ids.has(monitor.projectId)) delete monitor.projectId;
    for (const [maskId, m] of this.masks) if (m.scope && ids.has(m.scope)) this.masks.delete(maskId);
    this.approvals = this.approvals.filter((a) => !a.projectId || !ids.has(a.projectId));
    for (const { run, origin } of this.runs.values()) {
      if (!run.projectId || !ids.has(run.projectId)) continue;
      delete origin?.idempotencyKey;
      for (const check of this.monitorRuns) {
        if (check.runId !== run.id) continue;
        delete check.screenshots;
        delete check.runId;
      }
    }
  }

  async addScreenshot(rec: ScreenshotRecord): Promise<void> {
    await this.addScreenshots([rec]);
  }
  async addScreenshots(records: readonly ScreenshotRecord[]): Promise<void> {
    for (const rec of records) {
      const list = this.screenshots.get(rec.runId) ?? [];
      if (!list.some(({ id }) => id === rec.id)) list.push({ ...rec });
      this.screenshots.set(rec.runId, list);
    }
  }
  async listScreenshots(runId: string): Promise<ScreenshotRecord[]> {
    return this.screenshots.get(runId) ?? [];
  }
  async savePictures(runId: string, ids: string[], newLooks: string[] = []): Promise<void> {
    const shotsNow = (this.screenshots.get(runId) ?? []).map(({ acceptedIn, ...shot }) => (acceptedIn && !newLooks.includes(shot.id) ? { ...shot, acceptedIn } : shot));
    if (shotsNow.length > 0) this.screenshots.set(runId, shotsNow);
    const wasApproved = Boolean(this.runs.get(runId)?.run.baselinesApproved);
    const shots = this.setLeftOut(runId, (shot) => !ids.includes(shot.id) && (!wasApproved || Boolean(shot.leftOut)));
    this.setApproved(runId, shots.length === 0 || shots.some((shot) => !shot.leftOut));
  }
  async leaveOut(runId: string, ids: string[]): Promise<boolean> {
    if (!this.runs.get(runId)?.run.baselinesApproved) return false;
    const before = this.screenshots.get(runId) ?? [];
    const shots = this.setLeftOut(runId, (shot) => Boolean(shot.leftOut) || ids.includes(shot.id));
    const isApproved = shots.some((shot) => !shot.leftOut);
    if (!isApproved) this.setApproved(runId, false);
    return !isApproved || shots.some((shot, i) => shot.leftOut !== before[i]!.leftOut);
  }
  private setLeftOut(runId: string, isLeftOut: (shot: ScreenshotRecord) => boolean): ScreenshotRecord[] {
    const next = (this.screenshots.get(runId) ?? []).map((shot) => {
      const { leftOut: _leftOut, ...rest } = shot;
      return isLeftOut(shot) ? { ...rest, leftOut: true } : rest;
    });
    if (next.length > 0) this.screenshots.set(runId, next);
    return next;
  }
  private setApproved(runId: string, baselinesApproved: boolean): void {
    const entry = this.runs.get(runId);
    if (!entry) return;
    entry.run.baselinesApproved = baselinesApproved;
    this.runVersions.set(runId, (this.runVersions.get(runId) ?? 0) + 1);
  }

  private async withUsageLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.usageLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.usageLocks.set(key, prev.then(() => gate));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private async withMonitorClaimLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.monitorClaimLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.monitorClaimLocks.set(key, prev.then(() => gate));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private async withTeamUsageLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.teamUsageLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.teamUsageLocks.set(key, prev.then(() => gate));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async incrementUsage(userId: string, month: string, runs: number, screenshots: number): Promise<void> {
    const key = `${userId}:${month}`;
    await this.withUsageLock(key, async () => {
      const cur = this.usage.get(key) ?? {
        userId,
        month,
        runsCount: 0,
        screenshotsCount: 0,
        sandboxMinutesUsed: 0,
        aiCallsUsed: 0,
      };
      cur.runsCount += runs;
      cur.screenshotsCount += screenshots;
      this.usage.set(key, cur);
    });
  }

  async tryReserveRun(userId: string, month: string, limit: number): Promise<boolean> {
    const key = `${userId}:${month}`;
    return this.withUsageLock(key, async () => {
      const cur = this.usage.get(key) ?? {
        userId,
        month,
        runsCount: 0,
        screenshotsCount: 0,
        sandboxMinutesUsed: 0,
        aiCallsUsed: 0,
      };
      if (cur.runsCount >= limit) return false;
      cur.runsCount += 1;
      this.usage.set(key, cur);
      return true;
    });
  }

  async tryReserveScreenshots(
    userId: string,
    month: string,
    limit: number,
    amount: number,
  ): Promise<boolean> {
    if (amount <= 0) return true;
    const key = `${userId}:${month}`;
    return this.withUsageLock(key, async () => {
      const cur = this.usage.get(key) ?? {
        userId,
        month,
        runsCount: 0,
        screenshotsCount: 0,
        sandboxMinutesUsed: 0,
        aiCallsUsed: 0,
      };
      if (cur.screenshotsCount + amount > limit) return false;
      cur.screenshotsCount += amount;
      this.usage.set(key, cur);
      return true;
    });
  }
  async tryReserveTeamRun(teamId: string, month: string, limit: number): Promise<boolean> {
    const key = `${teamId}:${month}`;
    return this.withTeamUsageLock(key, async () => {
      const cur = this.teamUsage.get(key) ?? {
        teamId,
        month,
        runsCount: 0,
        screenshotsCount: 0,
        sandboxMinutesUsed: 0,
        aiCallsUsed: 0,
      };
      if (cur.runsCount >= limit) return false;
      cur.runsCount += 1;
      this.teamUsage.set(key, cur);
      return true;
    });
  }

  async tryReserveTeamScreenshots(
    teamId: string,
    month: string,
    limit: number,
    amount: number,
  ): Promise<boolean> {
    if (amount <= 0) return true;
    const key = `${teamId}:${month}`;
    return this.withTeamUsageLock(key, async () => {
      const cur = this.teamUsage.get(key) ?? {
        teamId,
        month,
        runsCount: 0,
        screenshotsCount: 0,
        sandboxMinutesUsed: 0,
        aiCallsUsed: 0,
      };
      if (cur.screenshotsCount + amount > limit) return false;
      cur.screenshotsCount += amount;
      this.teamUsage.set(key, cur);
      return true;
    });
  }

  async incrementTeamUsage(teamId: string, month: string, runs: number, screenshots: number): Promise<void> {
    const key = `${teamId}:${month}`;
    await this.withTeamUsageLock(key, async () => {
      const cur = this.teamUsage.get(key) ?? {
        teamId,
        month,
        runsCount: 0,
        screenshotsCount: 0,
        sandboxMinutesUsed: 0,
        aiCallsUsed: 0,
      };
      cur.runsCount += runs;
      cur.screenshotsCount += screenshots;
      this.teamUsage.set(key, cur);
    });
  }

  async addSandboxMinutes(userId: string, month: string, minutes: number): Promise<void> {
    const delta = Math.max(0, Math.ceil(minutes));
    if (delta <= 0) return;
    const key = `${userId}:${month}`;
    await this.withUsageLock(key, async () => {
      const cur = this.usage.get(key) ?? {
        userId,
        month,
        runsCount: 0,
        screenshotsCount: 0,
        sandboxMinutesUsed: 0,
        aiCallsUsed: 0,
      };
      cur.sandboxMinutesUsed = (cur.sandboxMinutesUsed ?? 0) + delta;
      this.usage.set(key, cur);
    });
  }

  async addTeamSandboxMinutes(teamId: string, month: string, minutes: number): Promise<void> {
    const delta = Math.max(0, Math.ceil(minutes));
    if (delta <= 0) return;
    const key = `${teamId}:${month}`;
    await this.withTeamUsageLock(key, async () => {
      const cur = this.teamUsage.get(key) ?? {
        teamId,
        month,
        runsCount: 0,
        screenshotsCount: 0,
        sandboxMinutesUsed: 0,
        aiCallsUsed: 0,
      };
      cur.sandboxMinutesUsed += delta;
      this.teamUsage.set(key, cur);
    });
  }

  async tryReserveAiCalls(userId: string, month: string, limit: number, amount: number): Promise<boolean> {
    if (amount <= 0) return true;
    const key = `${userId}:${month}`;
    return this.withUsageLock(key, async () => {
      const cur = this.usage.get(key) ?? {
        userId,
        month,
        runsCount: 0,
        screenshotsCount: 0,
        sandboxMinutesUsed: 0,
        aiCallsUsed: 0,
      };
      const used = cur.aiCallsUsed ?? 0;
      if (used + amount > limit) return false;
      cur.aiCallsUsed = used + amount;
      this.usage.set(key, cur);
      return true;
    });
  }

  async tryReserveTeamAiCalls(teamId: string, month: string, limit: number, amount: number): Promise<boolean> {
    if (amount <= 0) return true;
    const key = `${teamId}:${month}`;
    return this.withTeamUsageLock(key, async () => {
      const cur = this.teamUsage.get(key) ?? {
        teamId,
        month,
        runsCount: 0,
        screenshotsCount: 0,
        sandboxMinutesUsed: 0,
        aiCallsUsed: 0,
      };
      if (cur.aiCallsUsed + amount > limit) return false;
      cur.aiCallsUsed += amount;
      this.teamUsage.set(key, cur);
      return true;
    });
  }

  async incrementAiCalls(userId: string, month: string, amount: number): Promise<void> {
    if (amount === 0) return;
    const key = `${userId}:${month}`;
    await this.withUsageLock(key, async () => {
      const cur = this.usage.get(key) ?? {
        userId,
        month,
        runsCount: 0,
        screenshotsCount: 0,
        sandboxMinutesUsed: 0,
        aiCallsUsed: 0,
      };
      cur.aiCallsUsed = Math.max(0, (cur.aiCallsUsed ?? 0) + amount);
      this.usage.set(key, cur);
    });
  }

  async incrementTeamAiCalls(teamId: string, month: string, amount: number): Promise<void> {
    if (amount === 0) return;
    const key = `${teamId}:${month}`;
    await this.withTeamUsageLock(key, async () => {
      const cur = this.teamUsage.get(key) ?? {
        teamId,
        month,
        runsCount: 0,
        screenshotsCount: 0,
        sandboxMinutesUsed: 0,
        aiCallsUsed: 0,
      };
      cur.aiCallsUsed = Math.max(0, cur.aiCallsUsed + amount);
      this.teamUsage.set(key, cur);
    });
  }

  async nameOfRepository(userId: string, githubId: number, repository: string): Promise<string> {
    const names = this.repositories.get(userId) ?? new Map<number, string>();
    this.repositories.set(userId, names);
    if (!names.has(githubId)) names.set(githubId, [...names.values()].includes(repository) ? `${repository}#${githubId}` : repository);
    return names.get(githubId)!;
  }

  async getInstallationId(): Promise<string> {
    return this.installationId;
  }
  async applyStripeEvent(
    teamId: string,
    event: BillingEvent,
    activity?: TeamActivity,
  ): Promise<'applied' | 'duplicate' | 'stale'> {
    if (event.eventId) {
      if (this.stripeEvents.has(event.eventId)) return 'duplicate';
      this.stripeEvents.set(event.eventId, {
        eventType: event.type,
        created: event.created ?? 0,
        teamId,
        processedAt: new Date().toISOString(),
      });
    }
    if (activity) this.activity.push({ ...activity });
    const team = this.teams.get(teamId);
    if (!team || (event.created && event.created < (team.stripeLastEventCreated ?? 0))) return 'stale';
    if (team.stripeSubscriptionId && event.subscriptionId && event.subscriptionId !== team.stripeSubscriptionId) {
      return 'stale';
    }
    // Stripe counts in seconds: an update may come after the end it was sent before.
    if (/^customer\.subscription\.(created|updated)$/.test(event.type) && !team.stripeSubscriptionId && event.created && event.created === team.stripeLastEventCreated) {
      return 'stale';
    }
    if (event.plan) {
      team.plan = event.plan;
      team.stripeCustomerId = event.customerId ?? team.stripeCustomerId;
      if (event.cancel) team.stripeSubscriptionId = undefined;
      // A failed payment does not start a subscription.
      else if (event.subscriptionId && !event.paymentFailed) team.stripeSubscriptionId = event.subscriptionId;
      // Only plan changes move the time: it orders them, and an earlier one may still arrive.
      team.stripeLastEventCreated = event.created ?? team.stripeLastEventCreated;
    }
    this.teamVersions.set(teamId, (this.teamVersions.get(teamId) ?? 0) + 1);
    return 'applied';
  }

  async getTeamVersion(teamId: string): Promise<number | null> {
    return this.teams.has(teamId) ? (this.teamVersions.get(teamId) ?? 0) : null;
  }
  async applySubscription(
    teamId: string,
    version: number,
    event: BillingEvent,
    next: TeamBilling,
    activity?: TeamActivity,
  ): Promise<'applied' | 'duplicate' | 'conflict'> {
    if (event.eventId && this.stripeEvents.has(event.eventId)) return 'duplicate';
    const team = this.teams.get(teamId);
    if (!team || (this.teamVersions.get(teamId) ?? 0) !== version) return 'conflict';
    if (event.eventId) {
      this.stripeEvents.set(event.eventId, { eventType: event.type, created: event.created ?? 0, teamId, processedAt: new Date().toISOString() });
    }
    if (activity) this.activity.push({ ...activity });
    team.plan = next.plan;
    team.stripeCustomerId = next.customerId;
    team.stripeSubscriptionId = next.subscriptionId;
    team.stripeLastEventCreated = next.lastEventCreated;
    this.teamVersions.set(teamId, version + 1);
    return 'applied';
  }

  async getUsage(userId: string, month: string): Promise<UsageRecord> {
    const cur = this.usage.get(`${userId}:${month}`);
    return (
      cur ?? {
        userId,
        month,
        runsCount: 0,
        screenshotsCount: 0,
        sandboxMinutesUsed: 0,
        aiCallsUsed: 0,
      }
    );
  }
  async getUsageAlertState(userId: string, month: string): Promise<UsageAlertState | null> {
    const state = this.usageAlertState.get(`${userId}:${month}`);
    return state ? { userId, month, ...state, lastTier: state.lastTier === 80 || state.lastTier === 95 ? state.lastTier : 0 } : null;
  }
  async claimUsageWarning(userId: string, month: string, tier: 80 | 95, at: string): Promise<boolean> {
    const key = `${userId}:${month}`;
    if ((this.usageAlertState.get(key)?.lastTier ?? 0) >= tier) return false;
    this.usageAlertState.set(key, { lastTier: tier, lastAlertAt: at });
    return true;
  }
  async releaseUsageWarning(userId: string, month: string, tier: 80 | 95): Promise<void> {
    const key = `${userId}:${month}`;
    const state = this.usageAlertState.get(key);
    if (state?.lastTier === tier) this.usageAlertState.set(key, { ...state, lastTier: tier - 1 });
  }

  // Masks --------------------------------------------------------------------
  async createMask(m: IgnoreMask): Promise<void> {
    this.masks.set(m.id, { ...m });
  }
  async listMasks(userId: string): Promise<IgnoreMask[]> {
    return [...this.masks.values()]
      .filter((m) => m.userId === userId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }
  async listVisibleMasks(userId: string): Promise<IgnoreMask[]> {
    return [...this.masks.values()]
      .filter((m) => {
        const project = m.scope ? this.projects.get(m.scope) : undefined;
        return project ? this.members.has(`${project.teamId}:${userId}`) : m.userId === userId;
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }
  async listMasksForTargets(userId: string, routes: readonly string[], viewports: readonly number[], scope?: string): Promise<IgnoreMask[]> {
    const pages = new Set(routes.map(pageName));
    return [...this.masks.values()].filter(
      (m) =>
        pages.has(pageName(m.route)) &&
        viewports.includes(m.viewport) &&
        ((m.userId === userId && (!m.scope || m.scope === scope)) ||
          (scope !== undefined && m.scope === scope && this.projects.has(scope))),
    );
  }
  async deleteMask(id: string, userId: string): Promise<boolean> {
    const m = this.masks.get(id);
    if (m && m.userId === userId) return this.masks.delete(id);
    return false;
  }

  // Attachments --------------------------------------------------------------
  async addAttachment(att: RunAttachment): Promise<void> {
    this.attachments.set(att.id, { ...att });
  }
  async listAttachments(runId: string): Promise<RunAttachment[]> {
    return [...this.attachments.values()]
      .filter((a) => a.runId === runId)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }
  async getAttachment(id: string): Promise<RunAttachment | null> {
    return this.attachments.get(id) ?? null;
  }
  async deleteAttachment(id: string): Promise<boolean> {
    return this.attachments.delete(id);
  }

  // Screenshot decisions -----------------------------------------------------
  async addScreenshotDecision(d: ScreenshotDecision): Promise<void> {
    await this.addScreenshotDecisions([d]);
  }
  async addScreenshotDecisions(decisions: readonly ScreenshotDecision[]): Promise<void> {
    this.decisions.push(...decisions.map((d) => ({ ...d })));
  }
  async listScreenshotDecisions(runId: string): Promise<ScreenshotDecision[]> {
    return this.decisions
      .filter((d) => d.runId === runId)
      .reverse()
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  // Monitors -----------------------------------------------------------------
  async createMonitor(m: Monitor): Promise<void> {
    this.monitors.set(m.id, { ...m });
    this.monitorVersions.set(m.id, 0);
  }
  async getMonitor(id: string): Promise<Monitor | null> {
    const m = this.monitors.get(id);
    return m ? namedMonitor(m) : null;
  }
  async getMonitors(ids: string[]): Promise<Monitor[]> {
    return ids.flatMap((id) => this.monitors.get(id) ?? []).map(namedMonitor);
  }
  async listMonitors(userId: string): Promise<Monitor[]> {
    return [...this.monitors.values()].filter((m) => m.userId === userId).map(namedMonitor);
  }
  async updateMonitor(id: string, patch: Partial<Monitor>): Promise<void> {
    const maxRetries = 5;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const m = this.monitors.get(id);
      if (!m) return;
      const expected = this.monitorVersions.get(id) ?? 0;
      await Promise.resolve();
      if ((this.monitorVersions.get(id) ?? 0) !== expected) continue;
      const { also, alerts } = changeOfMonitor(m, { ...m, ...patch });
      const changes = { ...patch, ...also };
      if ('leasedUntil' in changes) delete m.unfinishedChecks;
      Object.assign(m, changes);
      for (const [key, value] of Object.entries(changes)) if (value === undefined) delete m[key as keyof Monitor];
      if (also.addressSince) this.awaitingYes.delete(id);
      if (alerts) this.changeAlerts(id, alerts);
      this.monitorVersions.set(id, expected + 1);
      return;
    }
    throw new Error(`optimistic concurrency conflict: monitor ${id}`);
  }
  private changeAlerts(id: string, change: NonNullable<ChangeOfMonitor['alerts']>): void {
    const state = this.alertState.get(id);
    if (!state) return;
    const { stop, news } = state;
    this.alertState.set(id, {
      ...state,
      stop: change === 'paused' ? undefined : change === 'resumed' && stop ? { ...stop, isOver: true } : stop,
      news: change === 'paused' || change === 'resumed' ? undefined
        : change === 'channels' ? news && { ...news, ...newNews(new Date()) }
        : news?.isAboutStop ? news : undefined,
    });
  }
  async releaseLease(id: string, lease: string | undefined): Promise<void> {
    const monitor = this.monitors.get(id);
    if (!monitor || monitor.leasedUntil !== lease) return;
    delete monitor.leasedUntil;
    delete monitor.unfinishedChecks;
    this.monitorVersions.set(id, (this.monitorVersions.get(id) ?? 0) + 1);
  }
  async releaseLeases(ids: string[], lease: string | undefined): Promise<void> {
    for (const id of ids) await this.releaseLease(id, lease);
  }
  async stopMonitor(id: string, stop: MonitorStop, opts: { staysOn?: boolean } = {}): Promise<boolean> {
    const monitor = this.monitors.get(id);
    if (!monitor || (opts.staysOn && this.isStopped(id))) return false;
    const isStopped = this.stopNow(monitor, stop, opts);
    if (!opts.staysOn) delete monitor.projectId;
    return isStopped;
  }
  async stopMonitors(ids: string[], stop: MonitorStop): Promise<void> {
    for (const id of ids) await this.stopMonitor(id, stop);
  }
  /** A stop that somebody ended by a resume leaves room for another one. */
  private isStopped(id: string): boolean {
    const stop = this.alertState.get(id)?.stop;
    return !!stop && !stop.isOver;
  }
  async finishCheck(id: string, lease: string | undefined, result: { lastRunAt: string; lastStatus: MonitorRunStatus }, news: MonitorNews): Promise<boolean> {
    const monitor = this.monitors.get(id);
    if (!monitor?.enabled || monitor.leasedUntil !== lease) return false;
    this.alertState.set(id, { ...this.alertState.get(id), monitorId: id, stop: undefined, news: structuredClone(news) });
    Object.assign(monitor, result);
    delete monitor.leasedUntil;
    delete monitor.unfinishedChecks;
    this.monitorVersions.set(id, (this.monitorVersions.get(id) ?? 0) + 1);
    return true;
  }
  private stopNow(monitor: Monitor, stop: MonitorStop, { staysOn = false } = {}): boolean {
    if (!monitor.enabled) return false;
    const { id, userId } = monitor;
    const { reason: error, since } = stop;
    this.monitorRuns.push({ id: crypto.randomUUID(), monitorId: id, userId, status: 'error', regressionsCount: 0, attempts: 0, error, createdAt: since, completedAt: since });
    this.alertState.set(id, { ...this.alertState.get(id), monitorId: id, stop: { ...stop }, news: newsOfStop(stop) });
    delete monitor.leasedUntil;
    delete monitor.unfinishedChecks;
    this.monitorVersions.set(id, (this.monitorVersions.get(id) ?? 0) + 1);
    if (!staysOn) Object.assign(monitor, { enabled: false, lastStatus: 'error' });
    return true;
  }
  async deleteMonitor(id: string, userId: string): Promise<boolean> {
    const m = this.monitors.get(id);
    if (m && m.userId === userId) {
      this.monitors.delete(id);
      this.forgetPages('monitorId', id);
      this.monitorVersions.delete(id);
      this.alertState.delete(id);
      this.awaitingYes.delete(id);
      this.monitorRuns = this.monitorRuns.filter((r) => r.monitorId !== id);
      return true;
    }
    return false;
  }
  async getRunByIdempotencyKey(userId: string, key: string): Promise<Run | null> {
    const found = [...this.runs.values()].find((r) => r.userId === userId && r.origin?.idempotencyKey === key);
    return found ? { ...found.run } : null;
  }
  async listLeftoverMonitorRuns(limit: number, before: string): Promise<StoredRun[]> {
    return [...this.runs.values()]
      .filter(
        ({ run, origin }) =>
          origin?.monitorId &&
          (!this.monitors.has(origin.monitorId) ||
            (run.createdAt < before && !run.baselinesApproved && !this.monitorRuns.some((r) => r.runId === run.id))) &&
          (run.status === 'completed' || run.status === 'failed'),
      )
      .slice(0, limit)
      .map(({ run, userId }) => ({ run: { ...run }, userId }));
  }
  async detachRunFromMonitor(runId: string): Promise<void> {
    delete this.runs.get(runId)?.origin?.monitorId;
  }
  async listDueMonitors(now: Date): Promise<DueMonitor[]> {
    return [...this.monitors.values()]
      .filter((m) => this.isDue(m, now) && !(m.leasedUntil && m.leasedUntil > now.toISOString()))
      .map((m) => ({ ...namedMonitor(m), ...(isMonitorDue(m, now) || this.alertState.get(m.id)?.stop ? {} : { wasSkipped: true as const }) }));
  }
  private isDue(m: Monitor, now: Date): boolean {
    if (isMonitorDue(m, now)) return true;
    const newest = this.monitorRuns.filter((r) => r.monitorId === m.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    return m.enabled && (!!this.alertState.get(m.id)?.stop || (!!newest && !checkedSomething(newest)));
  }
  async tryClaimDueMonitor(id: string, now: Date, leaseTtlMs: number): Promise<Monitor | null> {
    return this.withMonitorClaimLock(id, async () => {
      const m = this.monitors.get(id);
      if (!m || !this.isDue(m, now)) return null;
      if (m.leasedUntil && new Date(m.leasedUntil).getTime() > now.getTime()) return null;
      const leasedUntil = new Date(now.getTime() + leaseTtlMs).toISOString();
      m.leasedUntil = leasedUntil;
      const version = this.monitorVersions.get(id) ?? 0;
      this.monitorVersions.set(id, version + 1);
      return namedMonitor(m);
    });
  }
  async tryClaimDueMonitors(ids: string[], now: Date, leaseTtlMs: number): Promise<Monitor[]> {
    return (await Promise.all(ids.map((id) => this.tryClaimDueMonitor(id, now, leaseTtlMs)))).flatMap((monitor) => monitor ?? []);
  }
  async startCheck(id: string, lease: string, now: Date, leaseTtlMs: number): Promise<Monitor | null> {
    return this.withMonitorClaimLock(id, async () => {
      const m = this.monitors.get(id);
      if (!m?.enabled || m.leasedUntil !== lease || lease < now.toISOString()) return null;
      m.leasedUntil = new Date(now.getTime() + leaseTtlMs).toISOString();
      m.unfinishedChecks = (m.unfinishedChecks ?? 0) + 1;
      this.monitorVersions.set(id, (this.monitorVersions.get(id) ?? 0) + 1);
      return namedMonitor(m);
    });
  }
  async addMonitorRun(run: MonitorRun): Promise<void> {
    this.monitorRuns.push({ ...run });
  }
  async listMonitorRuns(monitorId: string, limit = 50, before?: string): Promise<MonitorRun[]> {
    const safeLimit = clampLimit(limit, 50, 200);
    return this.monitorRuns
      .filter((r) => r.monitorId === monitorId && (!before || r.createdAt < before))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, safeLimit);
  }
  async listRecentOutcomes(
    userId: string,
    perMonitor: number,
  ): Promise<Map<string, Array<Pick<MonitorRun, 'status' | 'attempts' | 'createdAt'>>>> {
    const byMonitor = new Map<string, Array<Pick<MonitorRun, 'status' | 'attempts' | 'createdAt'>>>();
    for (const monitor of this.monitors.values()) {
      if (monitor.userId !== userId) continue;
      const checks = (await this.listMonitorRuns(monitor.id, 200)).filter((check) => checkedSomething(check) && isOfThisAddress(monitor, check));
      if (checks.length > 0) byMonitor.set(monitor.id, checks.slice(0, perMonitor).map(({ status, attempts, createdAt }) => ({ status, attempts, createdAt })));
    }
    return byMonitor;
  }
  private isApproved(r: MonitorRun): boolean {
    return Boolean(this.runs.get(r.runId ?? '')?.run.baselinesApproved);
  }
  async listMonitorBaselines(monitorId: string, fixed: boolean): Promise<{ approved: MonitorRun[]; passed: MonitorRun[] }> {
    const time = (r: { createdAt: string }) => new Date(r.createdAt).getTime();
    const monitor = this.monitors.get(monitorId);
    const all = this.monitorRuns.filter((r) => r.monitorId === monitorId && (!monitor || isOfThisAddress(monitor, r))).sort((a, b) => time(b) - time(a));
    /** The first of `checks` for each page. */
    const best = (checks: MonitorRun[], usable: (shot: MonitorScreenshotRef | string, check: MonitorRun) => boolean) => {
      const found = new Map<string, MonitorRun>();
      for (const r of checks) {
        for (const shot of (r.screenshots ?? []).filter((shot) => usable(shot, r))) {
          const page = typeof shot === 'string' ? '' : pageOf(shot);
          if (!found.has(page)) found.set(page, r);
        }
      }
      const chosen = new Set(found.values());
      return checks.filter((r) => chosen.has(r));
    };
    return {
      approved: best(all.filter((r) => this.isApproved(r)), (shot) => typeof shot === 'string' || !shot.leftOut),
      passed: best(
        fixed ? [...all].reverse() : [...all].sort((a, b) => Number(b.status === 'passed') - Number(a.status === 'passed')),
        (shot, r) =>
          typeof shot === 'string' ? r.status !== 'regression' : !shot.rejected && (r.status !== 'regression' || Boolean(shot.first)),
      ),
    };
  }
  async listMonitorsOfRun(runId: string): Promise<Array<{ id: string; isCheck: boolean }>> {
    const projectId = this.runs.get(runId)?.run.projectId;
    const ids = this.monitorRuns.filter((r) => r.runId === runId).map((r) => r.monitorId);
    if (projectId) {
      for (const m of this.monitors.values()) if (m.projectId === projectId) ids.push(m.id);
      for (const { run, origin } of this.runs.values()) if (run.projectId === projectId && origin?.monitorId) ids.push(origin.monitorId);
    }
    for (const [id, pages] of this.awaitingYes) if ([...pages.values()].some((noes) => noes.has(runId))) ids.push(id);
    const isCheck = (id: string) => this.monitorRuns.some((r) => r.runId === runId && r.monitorId === id && r.screenshots);
    return [...new Set(ids)].map((id) => ({ id, isCheck: isCheck(id) }));
  }
  async listPicturedChecks(
    monitorIds: string[],
    since: string,
    after: Pick<MonitorRun, 'monitorId' | 'createdAt' | 'id'> | undefined,
    limit: number,
  ): Promise<Array<{ check: MonitorRun; approved: boolean }>> {
    const order = (a: Pick<MonitorRun, 'monitorId' | 'createdAt' | 'id'>, b: typeof a) =>
      a.monitorId.localeCompare(b.monitorId) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
    return this.monitorRuns
      .filter((r) => monitorIds.includes(r.monitorId) && r.createdAt >= since && r.screenshots)
      .filter((r) => !after || order(r, after) > 0)
      .sort(order)
      .slice(0, limit)
      .map((r) => ({ check: { ...r }, approved: this.isApproved(r) }));
  }
  async setCheckScreenshots(changes: Map<string, PictureChange[]>): Promise<void> {
    for (const r of this.monitorRuns) {
      const change = new Map(changes.get(r.id)?.map((picture) => [picture.from.r2Key, picture]));
      if (!r.screenshots || change.size === 0) continue;
      r.screenshots = r.screenshots.flatMap((shot) => {
        const picture = change.get(typeof shot === 'string' ? shot : shot.r2Key);
        if (typeof shot === 'string') return picture ? [picture.to] : [];
        return [picture && picture.from.answer === shot.answer ? picture.to : shot];
      });
    }
  }
  async awaitYes(pages: PagesOfMonitors, since: string, runId: string): Promise<void> {
    for (const [monitorId, some] of pages) {
      if (!this.monitors.has(monitorId)) continue;
      const waiting = this.awaitingYes.get(monitorId) ?? new Map<string, Map<string, string>>();
      for (const page of some.map(pageKey)) waiting.set(page, (waiting.get(page) ?? new Map<string, string>()).set(runId, since));
      this.awaitingYes.set(monitorId, waiting);
    }
  }
  async stopAwaitingYes(pages: PagesOfMonitors, until?: string): Promise<void> {
    this.dropNoes(pages, (_, since) => until === undefined || since <= until);
  }
  async stopAwaitingYesTo(runId: string, pages: PagesOfMonitors): Promise<void> {
    this.dropNoes(pages, (id) => id === runId);
  }
  private dropNoes(pages: PagesOfMonitors, isOver: (runId: string, since: string) => boolean): void {
    for (const [monitorId, some] of pages) {
      const waiting = this.awaitingYes.get(monitorId);
      for (const page of some.map(pageKey)) {
        const noes = waiting?.get(page);
        for (const [runId, since] of noes ?? []) if (isOver(runId, since)) noes!.delete(runId);
        if (noes?.size === 0) waiting!.delete(page);
      }
    }
  }
  async listAllPagesAwaitingYes(userId: string): Promise<Map<string, Set<string>>> {
    const all = new Map<string, Set<string>>();
    for (const [id, pages] of this.awaitingYes) if (pages.size > 0 && this.monitors.get(id)?.userId === userId) all.set(id, new Set(pages.keys()));
    return all;
  }
  async listPagesAwaitingYes(monitorId: string): Promise<Set<string>> {
    return new Set(this.awaitingYes.get(monitorId)?.keys());
  }
  async rememberPages(history: PageHistory, pages: string[]): Promise<void> {
    const isThere =
      'projectId' in history ? this.projects.has(history.projectId) : 'monitorId' in history ? this.monitors.has(history.monitorId) : this.users.has(history.userId);
    if (!isThere) return;
    const known = this.knownPages.get(historyKey(history)) ?? { history, pages: new Set<string>() };
    for (const page of pages) known.pages.add(pageKey(page));
    this.knownPages.set(historyKey(history), known);
  }
  async listKnownPages(histories: PageHistory[]): Promise<Set<string>> {
    return new Set(histories.flatMap((history) => [...(this.knownPages.get(historyKey(history))?.pages ?? [])]));
  }
  /** As the foreign keys of D1 do. */
  private forgetPages(of: 'projectId' | 'monitorId' | 'userId', id: string): void {
    for (const [key, { history }] of this.knownPages) if ((history as Record<string, string>)[of] === id) this.knownPages.delete(key);
  }
  async pruneMonitorRuns(userId: string, cutoff: string, fixed: boolean): Promise<number> {
    const cut = new Date(cutoff).getTime();
    const before = this.monitorRuns.length;
    const keep = new Set<MonitorRun>();
    for (const monitor of this.monitors.values()) {
      for (const run of (await this.listMonitorBaselines(monitor.id, fixed)).passed) keep.add(run);
    }
    this.monitorRuns = this.monitorRuns.filter(
      (r) =>
        r.userId !== userId ||
        new Date(r.createdAt).getTime() >= cut ||
        keep.has(r) ||
        this.isApproved(r),
    );
    return before - this.monitorRuns.length;
  }
  async getAlertState(monitorId: string): Promise<MonitorAlertState | null> {
    return this.alertState.get(monitorId) ?? null;
  }
  async getAlertStates(monitorIds: string[]): Promise<Map<string, MonitorAlertState>> {
    const states = await Promise.all(monitorIds.map((id) => this.getAlertState(id)));
    return new Map(states.flatMap((state) => (state ? [[state.monitorId, state]] : [])));
  }
  async setAlertState(state: MonitorAlertState): Promise<void> {
    this.alertState.set(state.monitorId, { ...this.alertState.get(state.monitorId), ...structuredClone(state) });
  }
  async startTelling(monitorId: string, now: string, until: string): Promise<MonitorAlertState | null> {
    const state = this.alertState.get(monitorId);
    if (!state || (state.tellingUntil ?? '') > now) return null;
    state.tellingUntil = until;
    return structuredClone(state);
  }
  async saveTold({ news, ...told }: MonitorAlertState): Promise<boolean> {
    const state = this.alertState.get(told.monitorId);
    if (state) await this.setAlertState({ ...told, ...(news && news.id === state.news?.id ? { news } : {}) });
    return state !== undefined;
  }
  private isWithout(plans: string[], { userId }: Monitor): boolean {
    return !plans.includes(this.users.get(userId)?.plan ?? '');
  }
  async listMonitorsWithoutPlan(plans: string[], now: Date, limit: number): Promise<Monitor[]> {
    const lastDue = (m: Monitor) => Math.max(...[m.lastRunAt, m.changedAt, m.createdAt].map((at) => Date.parse(at ?? '') || 0)) + m.intervalMinutes * 60_000;
    return [...this.monitors.values()]
      .filter((m) => m.enabled && this.isWithout(plans, m) && !this.closedWrites.has(m.userId) && !this.isStopped(m.id))
      .filter((m) => lastDue(m) >= now.getTime() - 2 * 86_400_000)
      .slice(0, limit)
      .map(namedMonitor);
  }
  async listMonitorsWithNews(plans: string[], now: string, limit: number): Promise<Monitor[]> {
    const dueAt = ({ id }: Monitor) => this.alertState.get(id)?.news?.nextTryAt;
    const canHear = (m: Monitor) => {
      const { news, snoozedUntil = '' } = this.alertState.get(m.id)!;
      return !!news!.isAboutStop === (!m.enabled || this.isWithout(plans, m)) && !(news!.isHeld && snoozedUntil > now) && (!!news!.isAboutStop || (m.leasedUntil ?? '') <= now);
    };
    return [...this.monitors.values()]
      .filter((m) => (dueAt(m) ?? '~') <= now && canHear(m))
      .sort((a, b) => dueAt(a)!.localeCompare(dueAt(b)!))
      .slice(0, limit)
      .map(namedMonitor);
  }
  async listStoppedMonitorsWithIncidents(plans: string[], limit: number): Promise<Monitor[]> {
    const isOpen = ({ id, alerts }: Monitor) => {
      const { told, lastFingerprint, news } = this.alertState.get(id) ?? {};
      if (news?.isAboutStop && news.nextTryAt) return false;
      return told ? told.incidents.some((incident) => !incident.isAboutStop || !this.isStopped(id)) : !!lastFingerprint && !!alerts?.pagerduty;
    };
    return [...this.monitors.values()]
      .filter((m) => (!m.enabled || this.isWithout(plans, m)) && isOpen(m))
      .slice(0, limit)
      .map((m) => ({ ...m }));
  }

  // Background failures (OPS-3) ----------------------------------------------
  async recordBackgroundFailure(failure: BackgroundFailure): Promise<void> {
    if (failure.userId && !this.users.has(failure.userId)) return;
    this.backgroundFailures.push({ ...failure, context: failure.context ? { ...failure.context } : undefined });
  }
  async listBackgroundFailures(opts: ListBackgroundFailuresOptions = {}): Promise<BackgroundFailure[]> {
    const { kind, sourceId, limit = 50 } = opts;
    const safeLimit = clampLimit(limit, 50, 200);
    return this.backgroundFailures
      .filter((f) => (kind == null || f.kind === kind) && (sourceId == null || f.sourceId === sourceId))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, safeLimit);
  }

  // Teams --------------------------------------------------------------------
  async createTeam(team: Team, ownerUserId: string): Promise<void> {
    this.teams.set(team.id, { ...team });
    this.teamVersions.set(team.id, 0);
    const member: TeamMember = {
      teamId: team.id,
      userId: ownerUserId,
      role: 'owner',
      createdAt: team.createdAt,
    };
    this.members.set(`${team.id}:${ownerUserId}`, member);
  }
  async getTeam(id: string): Promise<Team | null> {
    return this.teams.get(id) ?? null;
  }
  async getTeamByStripeSubscriptionId(subscriptionId: string): Promise<Team | null> {
    for (const team of this.teams.values()) {
      if (team.stripeSubscriptionId === subscriptionId) return team;
    }
    return null;
  }
  async getTeamByStripeCustomerId(customerId: string): Promise<Team | null> {
    for (const team of this.teams.values()) {
      if (team.stripeCustomerId === customerId) return team;
    }
    return null;
  }
  async updateTeam(id: string, patch: Partial<Team>): Promise<void> {
    const maxRetries = 5;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const t = this.teams.get(id);
      if (!t) return;
      const expected = this.teamVersions.get(id) ?? 0;
      await Promise.resolve();
      if ((this.teamVersions.get(id) ?? 0) !== expected) continue;
      Object.assign(t, patch);
      this.teamVersions.set(id, expected + 1);
      return;
    }
    throw new Error(`optimistic concurrency conflict: team ${id}`);
  }
  async deleteTeam(id: string): Promise<boolean> {
    if (!this.teams.has(id)) return false;
    const owners = [...this.members.values()].filter((m) => m.teamId === id && m.role === 'owner');
    this.hide([...this.projects.values()].filter((p) => p.teamId === id).map((p) => p.id), `${DELETED}${id}`);
    this.activity = this.activity.filter((a) => a.teamId !== id);
    for (const key of [...this.teamUsage.keys()]) {
      if (key.startsWith(`${id}:`)) this.teamUsage.delete(key);
    }
    for (const [key, m] of this.members) if (m.teamId === id) this.members.delete(key);
    for (const [key, inv] of this.invitations) if (inv.teamId === id) this.invitations.delete(key);
    this.teamVersions.delete(id);
    this.sweeps.set(`${DELETED}${id}`, new Date(Date.now() + SWEEP_AFTER_MINUTES * 60_000).toISOString());
    this.teams.delete(id);
    for (const { userId } of owners) this.planOfOwned(userId);
    return true;
  }
  /** Gives a person the best plan of the teams they own. */
  private planOfOwned(userId: string): void {
    const user = this.users.get(userId);
    const owned = [...this.members.values()].filter((m) => m.userId === userId && m.role === 'owner');
    if (user) user.plan = highestPlanId(owned.map(({ teamId }) => this.teams.get(teamId)?.plan));
  }
  async listSubscriptionsOfDeletedTeams(limit: number): Promise<Array<{ teamId: string; subscriptionId: string }>> {
    return [...this.deletedTeams].flatMap(([teamId, subscriptionId]) => (subscriptionId ? { teamId, subscriptionId } : [])).slice(0, limit);
  }
  async unlinkSubscription(teamId: string, subscriptionId: string): Promise<void> {
    const team = this.teams.get(teamId);
    if (team?.stripeSubscriptionId === subscriptionId) await this.updateTeam(teamId, { stripeSubscriptionId: undefined });
    if (this.deletedTeams.get(teamId) === subscriptionId) this.deletedTeams.set(teamId, undefined);
  }
  async listEmptyDeletedTeams(limit: number): Promise<string[]> {
    const inUse = new Set([...this.runs.values()].flatMap(({ run }) => this.deletedProjects.get(run.projectId ?? '') ?? []));
    return [...this.deletedTeams].flatMap(([id, subscriptionId]) => (inUse.has(id) || subscriptionId ? [] : id)).slice(0, limit);
  }
  async forgetDeletedTeams(ids: string[]): Promise<void> {
    for (const id of ids) this.deletedTeams.delete(id);
    for (const [project, team] of this.deletedProjects) if (ids.includes(team)) this.deletedProjects.delete(project);
  }
  async listPlansOf(userIds: string[]): Promise<Map<string, string>> {
    const plans = new Map<string, string>();
    for (const id of userIds) {
      const user = await this.getUser(id);
      if (user && !(await this.accountWritesClosed(id))) plans.set(id, user.plan);
    }
    return plans;
  }
  async readPayers(): Promise<PayerReads> {
    return this;
  }
  async listTeamsForUser(userId: string): Promise<Array<Team & { role: TeamRole }>> {
    const out: Array<Team & { role: TeamRole }> = [];
    for (const m of this.members.values()) {
      if (m.userId === userId) {
        const t = this.teams.get(m.teamId);
        if (t) out.push({ ...t, role: m.role });
      }
    }
    const key = (t: Team) => `${t.createdAt} ${t.id}`;
    return out.sort((a, b) => (key(a) < key(b) ? -1 : 1));
  }

  async addMember(member: TeamMember): Promise<void> {
    // Match D1 ON CONFLICT semantics: update role on an existing membership
    // but preserve the original reviewer flag and createdAt.
    const key = `${member.teamId}:${member.userId}`;
    const existing = this.members.get(key);
    if (existing) {
      existing.role = member.role;
    } else {
      this.members.set(key, { ...member });
    }
  }
  async getMember(teamId: string, userId: string): Promise<TeamMember | null> {
    return this.members.get(`${teamId}:${userId}`) ?? null;
  }
  async listMembers(...teamIds: string[]): Promise<TeamMember[]> {
    return [...this.members.values()].filter((m) => teamIds.includes(m.teamId));
  }
  private isLastOwner(member: TeamMember): boolean {
    return (
      member.role === 'owner' &&
      ![...this.members.values()].some(
        (m) => m.teamId === member.teamId && m.role === 'owner' && m.userId !== member.userId,
      )
    );
  }
  async updateMemberRole(teamId: string, userId: string, role: TeamRole): Promise<boolean> {
    const m = this.members.get(`${teamId}:${userId}`);
    if (!m || (role !== 'owner' && this.isLastOwner(m))) return false;
    const concernsOwner = m.role === 'owner' || role === 'owner';
    m.role = role;
    this.closeInvitations(teamId, userId);
    if (concernsOwner) this.planOfOwned(userId);
    return true;
  }
  async setReviewer(teamId: string, userId: string, reviewer: boolean): Promise<void> {
    const m = this.members.get(`${teamId}:${userId}`);
    if (m) m.reviewer = reviewer;
  }
  async removeMember(teamId: string, userId: string): Promise<boolean> {
    const m = this.members.get(`${teamId}:${userId}`);
    if (!m || this.isLastOwner(m)) return false;
    this.members.delete(`${teamId}:${userId}`);
    this.closeInvitations(teamId, userId);
    if (m.role === 'owner') this.planOfOwned(userId);
    return true;
  }
  /** Closes what else invites this person, which would bring them back or give them their old role again. */
  private closeInvitations(teamId: string, userId: string, upTo: TeamRole = 'owner'): void {
    const user = this.users.get(userId) ?? null;
    for (const inv of this.invitations.values()) {
      if (inv.teamId === teamId && !inv.acceptedAt && userMatchesInvitation(user, inv) && roleAtLeast(upTo, inv.role)) inv.acceptedAt = new Date().toISOString();
    }
  }

  async createInvitation(inv: TeamInvitation): Promise<void> {
    this.invitations.set(inv.token, { ...inv });
  }
  async getInvitationByToken(token: string): Promise<TeamInvitation | null> {
    return this.invitations.get(token) ?? null;
  }
  async listInvitations(teamId: string): Promise<TeamInvitation[]> {
    const now = Date.now();
    return [...this.invitations.values()].filter(
      (i) =>
        i.teamId === teamId &&
        !i.acceptedAt &&
        Boolean(i.expiresAt && new Date(i.expiresAt).getTime() > now),
    );
  }
  async acceptInvitation(
    token: string,
    at: string,
    join?: { userId: string; memberLimit: number | null },
  ): Promise<TeamInvitation | null> {
    const inv = this.invitations.get(token);
    if (!inv || inv.acceptedAt) return null;
    if (!inv.expiresAt || new Date(inv.expiresAt) <= new Date(at)) return null;
    if (join) {
      const key = `${inv.teamId}:${join.userId}`;
      const existing = this.members.get(key);
      const count = [...this.members.values()].filter((m) => m.teamId === inv.teamId).length;
      if (!existing && join.memberLimit !== null && count >= join.memberLimit) return null;
      if (!existing) {
        this.members.set(key, { teamId: inv.teamId, userId: join.userId, role: inv.role, createdAt: at });
      } else if (!roleAtLeast(existing.role, inv.role)) {
        existing.role = inv.role;
      }
    }
    inv.acceptedAt = at;
    if (join) this.closeInvitations(inv.teamId, join.userId, this.members.get(`${inv.teamId}:${join.userId}`)!.role);
    return inv;
  }
  async revokeInvitation(id: string, teamId: string): Promise<boolean> {
    for (const [token, inv] of this.invitations) {
      if (inv.id === id && inv.teamId === teamId && !inv.acceptedAt) {
        this.invitations.delete(token);
        return true;
      }
    }
    return false;
  }

  async createProject(project: TeamProject): Promise<void> {
    this.projects.set(project.id, { ...project });
  }
  async getProjects(ids: string[]): Promise<TeamProject[]> {
    return ids.flatMap((id) => this.projects.get(id) ?? []);
  }
  async getProjectById(id: string): Promise<TeamProject | null> {
    return this.projects.get(id) ?? null;
  }
  async listProjects(teamId: string): Promise<TeamProject[]> {
    return [...this.projects.values()].filter((p) => p.teamId === teamId);
  }
  async deleteProject(id: string, teamId: string): Promise<boolean> {
    if (this.projects.get(id)?.teamId !== teamId) return false;
    this.hide([id], `${DELETED}${id}`);
    return true;
  }

  async listProjectRuns(projectId: string, limit = 50, offset = 0, userId?: string): Promise<Run[]> {
    const safeLimit = clampLimit(limit, 50, 500);
    const safeOffset = clampOffset(offset);
    return this.projectRuns(projectId, userId).slice(safeOffset, safeOffset + safeLimit);
  }
  async getProjectBaseline(projectId: string, userId?: string): Promise<Run | null> {
    return this.projectRuns(projectId, userId).find((run) => run.baselinesApproved) ?? null;
  }
  async listProjectBaselineScreenshots(projectId: string, userId?: string): Promise<ScreenshotRecord[]> {
    const newest = new Map<string, ScreenshotRecord>();
    for (const run of this.projectRuns(projectId, userId)) {
      if (!run.baselinesApproved) continue;
      for (const shot of selectApprovedBaselineScreenshots((this.screenshots.get(run.id) ?? []).filter((shot) => !shot.leftOut))) {
        // Runs from before `pagesOfRun` can have a folder in their url, and name the page inside it.
        const route = pagePath(run, shot.route);
        const page = shotKey({ ...shot, route });
        if (!newest.has(page)) newest.set(page, { ...shot, route });
      }
    }
    return [...newest.values()];
  }
  /** Newest first. A registered project's runs belong to its team, any other name to one user. */
  private projectRuns(projectId: string, userId?: string): Run[] {
    const shared = !userId || this.projects.has(projectId);
    return [...this.runs.values()]
      .filter(({ run, userId: owner, origin }) =>
        shared
          ? run.projectId === projectId
          : owner === userId &&
            !origin?.monitorId &&
            !(run.projectId && this.projects.has(run.projectId)) &&
            runIdentity(run) === projectId,
      )
      .map(({ run: { reportHtml: _omit, ...summary } }) => summary)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  async addApproval(approval: BaselineApproval): Promise<void> {
    this.approvals.push({ ...approval });
  }
  async listApprovals(runId: string): Promise<BaselineApproval[]> {
    return this.approvals
      .filter((a) => a.runId === runId)
      .reverse()
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  async recordActivity(activity: TeamActivity): Promise<void> {
    this.activity.push({ ...activity });
  }
  async listActivity(teamId: string, limit = 50): Promise<TeamActivity[]> {
    const safeLimit = clampLimit(limit, 50, 200);
    return this.activity
      .filter((a) => a.teamId === teamId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, safeLimit);
  }

  async addTeamMemberUsage(
    teamId: string,
    userId: string,
    month: string,
    runs: number,
    screenshots: number,
  ): Promise<void> {
    const key = `${teamId}:${userId}:${month}`;
    const cur = this.teamMemberUsage.get(key);
    this.teamMemberUsage.set(key, {
      runsCount: Math.max(0, (cur?.runsCount ?? 0) + runs),
      screenshotsCount: Math.max(0, (cur?.screenshotsCount ?? 0) + screenshots),
    });
  }

  async claimTeamUsageWarning(teamId: string, month: string, tier: number): Promise<boolean> {
    const key = `${teamId}:${month}`;
    if ((this.teamWarnings.get(key) ?? 0) >= tier) return false;
    this.teamWarnings.set(key, tier);
    return true;
  }

  async releaseTeamUsageWarning(teamId: string, month: string, tier: number): Promise<void> {
    const key = `${teamId}:${month}`;
    if (this.teamWarnings.get(key) === tier) this.teamWarnings.set(key, tier - 1);
  }

  async getTeamUsage(teamId: string, month: string): Promise<TeamUsage> {
    const members = await this.listMembers(teamId);
    const pool = (this.teams.get(teamId)?.plan ?? 'free') !== 'free';
    const perMember = await Promise.all(
      members.map(async (m) => {
        const u = pool
          ? (this.teamMemberUsage.get(`${teamId}:${m.userId}:${month}`) ?? { runsCount: 0, screenshotsCount: 0 })
          : await this.getUsage(m.userId, month);
        return { userId: m.userId, runsCount: u.runsCount, screenshotsCount: u.screenshotsCount };
      }),
    );
    const pooled = this.teamUsage.get(`${teamId}:${month}`);
    return {
      month,
      runsCount: pooled?.runsCount ?? 0,
      screenshotsCount: pooled?.screenshotsCount ?? 0,
      sandboxMinutesUsed: pooled?.sandboxMinutesUsed ?? 0,
      aiCallsUsed: pooled?.aiCallsUsed ?? 0,
      memberCount: members.length,
      perMember,
    };
  }

  /** Test helper: wipe all data. */
  clear(): void {
    this.users.clear();
    this.closedWrites.clear();
    this.sweeps.clear();
    this.pendingRunUpdates.clear();
    this.apiKeys.clear();
    this.runs.clear();
    this.runVersions.clear();
    this.monitorVersions.clear();
    this.teamVersions.clear();
    this.screenshots.clear();
    this.usage.clear();
    this.teamUsage.clear();
    this.teamMemberUsage.clear();
    this.teamWarnings.clear();
    this.stripeEvents.clear();
    this.monitors.clear();
    this.monitorRuns = [];
    this.alertState.clear();
    this.awaitingYes.clear();
    this.teams.clear();
    this.members.clear();
    this.invitations.clear();
    this.projects.clear();
    this.deletedProjects.clear();
    this.deletedTeams.clear();
    this.approvals = [];
    this.activity = [];
    this.masks.clear();
    this.attachments.clear();
    this.usageAlertState.clear();
    this.decisions = [];
    this.backgroundFailures = [];
  }
}

/** Convenience: current month as `YYYY-MM`. */
export function currentMonth(date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export type { Run, RunResult };
export type {
  Monitor,
  MonitorAlerts,
  MonitorStore,
  MonitorRun,
  MonitorConfig,
  MonitorRunStatus,
  MonitorAlertState,
} from './monitors.js';
export type {
  Team,
  TeamMember,
  TeamInvitation,
  TeamProject,
  TeamRole,
  TeamStore,
  BaselineApproval,
  TeamActivity,
  TeamUsage,
} from './teams.js';
export type { IgnoreMask, MaskStore } from './masks.js';
export type { RunAttachment, AttachmentKind, AttachmentStore } from './attachments.js';

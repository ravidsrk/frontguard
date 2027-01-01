/**
 * Fixture erasure for one account, including the baselines and reports it owns.
 * Uses the in-process SQLite test database. No production database is touched.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { D1Store } from '../src/db/d1-store.js';
import { InMemoryStore } from '../src/db/store.js';
import type { Store } from '../src/db/store.js';
import { migrate } from '../src/db/migrate.js';
import { createSqliteD1 } from './helpers/sqlite-d1.js';
import { MemoryScreenshotStore, screenshotKey } from '../src/storage/screenshots.js';
import { persistScreenshots } from '../src/storage/persist-screenshots.js';
import { reopenAbandonedErasures } from '../src/deletions.js';
import { app } from '../src/index.js';
import { getMemoryStore, resetMemoryStore } from '../src/db/factory.js';
import { getMemoryScreenshotStore, resetMemoryScreenshotStore } from '../src/storage/screenshots.js';
import type { Run } from '../src/types.js';
import { allocateDemoUserId } from '../src/auth/demo-user.js';
import { recordDeadLetter } from '../src/dead-letter.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makeRun(id: string, reportHtml: string): Run {
  return {
    id,
    status: 'completed',
    url: 'https://example.com',
    routes: [{ path: '/' }],
    viewports: [1440],
    browsers: ['chromium'],
    threshold: 0.01,
    ai: null,
    createdAt: '2026-01-02T00:00:00Z',
    results: null,
    reportUrl: `/v1/reports/${id}`,
    reportHtml,
  };
}

async function seedFixture(
  store: Store,
  blobs: MemoryScreenshotStore,
  secondOwner = true,
): Promise<void> {
  await store.createUser({
    id: 'fixture-a',
    email: 'a@example.com',
    plan: 'free',
    createdAt: '2026-01-01T00:00:00Z',
  });
  await store.createUser({
    id: 'fixture-b',
    email: 'b@example.com',
    plan: 'free',
    createdAt: '2026-01-01T00:00:00Z',
  });
  await store.createTeam(
    { id: 'team-1', name: 'Shared', plan: 'free', createdAt: '2026-01-01T00:00:00Z' },
    'fixture-a',
  );
  await store.addMember({
    teamId: 'team-1',
    userId: 'fixture-b',
    role: 'member',
    createdAt: '2026-01-01T00:00:00Z',
  });
  if (secondOwner) {
    await store.createUser({
      id: 'fixture-c',
      email: 'c@example.com',
      plan: 'free',
      createdAt: '2026-01-01T00:00:00Z',
    });
    await store.addMember({
      teamId: 'team-1',
      userId: 'fixture-c',
      role: 'owner',
      createdAt: '2026-01-01T00:00:00Z',
    });
  }
  await store.createInvitation({
    id: 'inv-a',
    teamId: 'team-1',
    email: 'a@example.com',
    role: 'member',
    token: 'tok-a',
    createdAt: '2026-01-01T00:00:00Z',
    expiresAt: '2099-01-01T00:00:00Z',
  });
  await store.createInvitation({
    id: 'inv-b',
    teamId: 'team-1',
    email: 'b@example.com',
    role: 'member',
    token: 'tok-b',
    createdAt: '2026-01-01T00:00:00Z',
    expiresAt: '2099-01-01T00:00:00Z',
  });

  await store.createRun(makeRun('run-a', "Alice's report"), 'fixture-a');
  await store.createRun(makeRun('run-b', "Bob's report"), 'fixture-b');
  await store.addApproval({
    id: 'ap-a',
    runId: 'run-b',
    reviewerUserId: 'fixture-a',
    status: 'approved',
    createdAt: '2026-01-02T00:00:00Z',
  });
  await store.createApiKey({
    keyHash: 'hash-a',
    userId: 'fixture-a',
    name: 'ci',
    createdAt: '2026-01-01T00:00:00Z',
  });
  await store.createMask({
    id: 'mask-a',
    userId: 'fixture-a',
    route: '/',
    viewport: 1440,
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    createdAt: '2026-01-01T00:00:00Z',
  });
  await store.createMonitor({
    id: 'mon-a',
    userId: 'fixture-a',
    name: 'Home',
    url: 'https://example.com',
    routes: ['/'],
    viewports: [1440],
    intervalMinutes: 60,
    alertThreshold: 0.05,
    enabled: true,
    createdAt: '2026-01-01T00:00:00Z',
  });
  await store.recordActivity({
    id: 'act-a',
    teamId: 'team-1',
    userId: 'fixture-a',
    action: 'run.submitted',
    target: 'run-a',
    createdAt: '2026-01-02T00:00:00Z',
  });
  await store.recordBackgroundFailure({
    id: 'bf-a',
    kind: 'run',
    sourceId: 'run-a',
    userId: 'fixture-a',
    error: 'old failure',
    attempt: 1,
    createdAt: '2026-01-02T00:00:00Z',
  });

  const keyA = screenshotKey('fixture-a', 'run-a', 'baseline', '/', 1440, 'chromium');
  const keyB = screenshotKey('fixture-b', 'run-b', 'baseline', '/', 1440, 'chromium');
  await blobs.put(keyA, PNG);
  await blobs.put(keyB, PNG);
  await store.addScreenshot({
    id: 'shot-a',
    runId: 'run-a',
    route: '/',
    viewport: 1440,
    browser: 'chromium',
    type: 'baseline',
    r2Key: keyA,
    createdAt: '2026-01-02T00:00:00Z',
  });
  await store.addScreenshot({
    id: 'shot-b',
    runId: 'run-b',
    route: '/',
    viewport: 1440,
    browser: 'chromium',
    type: 'baseline',
    r2Key: keyB,
    createdAt: '2026-01-02T00:00:00Z',
  });
}

async function expectErased(store: Store, blobs: MemoryScreenshotStore): Promise<void> {
  const result = await store.eraseAccount('fixture-a', blobs);
  expect(result).toEqual({ erased: true, userId: 'fixture-a', runs: 1, baselines: 1, reports: 1 });

  expect(await store.getUser('fixture-a')).toBeNull();
  expect(await store.getRun('run-a')).toBeNull();
  expect(await store.listScreenshots('run-a')).toEqual([]);
  expect(await store.getApiKey('hash-a')).toBeNull();
  expect(await store.listMasks('fixture-a')).toEqual([]);
  expect(await store.getMonitor('mon-a')).toBeNull();
  expect(await store.getInvitationByToken('tok-a')).toBeNull();
  expect(await store.listApprovals('run-b')).toEqual([]);
  expect(await store.listActivity('team-1')).toEqual([]);
  expect(await store.listBackgroundFailures({ sourceId: 'run-a' })).toEqual([]);
  expect(await blobs.get(screenshotKey('fixture-a', 'run-a', 'baseline', '/', 1440, 'chromium'))).toBeNull();

  expect((await store.getUser('fixture-b'))?.email).toBe('b@example.com');
  expect((await store.getRun('run-b'))?.reportHtml).toBe("Bob's report");
  expect((await store.listScreenshots('run-b')).map((shot) => shot.type)).toEqual(['baseline']);
  expect(await blobs.get(screenshotKey('fixture-b', 'run-b', 'baseline', '/', 1440, 'chromium'))).toEqual(PNG);
  expect(await store.getMember('team-1', 'fixture-b')).toMatchObject({ role: 'member' });
  expect(await store.getMember('team-1', 'fixture-c')).toMatchObject({ role: 'owner' });
  expect((await store.getTeam('team-1'))?.name).toBe('Shared');
  expect((await store.getInvitationByToken('tok-b'))?.email).toBe('b@example.com');
}

describe('eraseAccount — fixture account', () => {
  it('erases one sqlite fixture account, including its baselines and report', async () => {
    const { db } = createSqliteD1();
    await migrate(db);
    const store = new D1Store(db);
    const blobs = new MemoryScreenshotStore();
    await seedFixture(store, blobs);
    await expectErased(store, blobs);
    expect(await store.eraseAccount('fixture-a', blobs)).toMatchObject({ erased: false, runs: 0 });
    expect((await store.getRun('run-b'))?.reportHtml).toBe("Bob's report");
  });

  it('erases one in-memory fixture account without deleting the other account', async () => {
    const store = new InMemoryStore();
    const blobs = new MemoryScreenshotStore();
    await seedFixture(store, blobs);
    await expectErased(store, blobs);
  });
});

async function openStore(kind: 'sqlite' | 'memory'): Promise<Store> {
  if (kind === 'memory') return new InMemoryStore();
  const { db } = createSqliteD1();
  await migrate(db);
  return new D1Store(db);
}

describe('eraseAccount — what belongs to a team', () => {
  const at = '2026-01-01T00:00:00Z';

  /** Ann owned the team first, Cleo owns it too, Bob is a member. Everything is Bob's, and one more project is of his own team. */
  async function seedTeam(store: Store, blobs: MemoryScreenshotStore, plan = 'business') {
    for (const id of ['ann', 'bob', 'cleo']) await store.createUser({ id, email: `${id}@example.com`, plan: 'business', createdAt: at });
    await store.createTeam({ id: 't', name: 'Acme', plan, createdAt: at }, 'ann');
    await store.addMember({ teamId: 't', userId: 'cleo', role: 'owner', createdAt: '2026-01-02T00:00:00Z' });
    await store.addMember({ teamId: 't', userId: 'bob', role: 'member', createdAt: at });
    await store.createProject({ id: 'p', teamId: 't', name: 'shop', createdAt: at });
    await store.createTeam({ id: 'own', name: 'Bob', plan, createdAt: at }, 'bob');
    await store.createProject({ id: 'mine', teamId: 'own', name: 'mine', createdAt: at });
    const monitor = { url: 'https://example.com', routes: ['/'], viewports: [1440], intervalMinutes: 60, alertThreshold: 0.05, enabled: true, createdAt: at };
    await store.createMonitor({ ...monitor, id: 'watch', userId: 'bob', name: 'Shop', projectId: 'p', alerts: { slack: 'https://hooks.example.com/x', email: ['Bob@example.com', 'ops@example.com'] } });
    await store.createMonitor({ ...monitor, id: 'private', userId: 'bob', name: 'Private' });
    for (const [id, options, origin] of [
      ['shop', { projectId: 'p', baselinesApproved: true }, { idempotencyKey: 'once' }], ['check', {}, { monitorId: 'watch' }], ['waiting', { projectId: 'p', status: 'queued' }, {}],
      ['own', { projectId: 'mine' }, {}], ['alone', {}, {}], ['private', {}, { monitorId: 'private' }],
    ] as const) {
      await store.createRun({ ...makeRun(id, 'report'), ...options }, 'bob', undefined, origin);
      const r2Key = screenshotKey('bob', id, 'baseline', '/', 1440, 'chromium');
      await blobs.put(r2Key, PNG);
      await store.addScreenshot({ id: `shot-${id}`, runId: id, route: '/', viewport: 1440, browser: 'chromium', type: 'baseline', r2Key, createdAt: at });
    }
    await store.addMonitorRun({ id: 'c1', monitorId: 'watch', userId: 'bob', runId: 'check', status: 'passed', regressionsCount: 0, attempts: 1, createdAt: at });
    for (const scope of ['p', 'https://example.com']) await store.createMask({ id: `mask-${scope}`, userId: 'bob', route: '/', viewport: 1440, x: 0, y: 0, width: 1, height: 1, createdAt: at, scope });
    for (const [id, user] of [['his', 'bob'], ['hers', 'ann']] as const) {
      const r2Key = `${user}/shop/attachments/${id}`;
      await blobs.put(r2Key, PNG);
      await store.addAttachment({ id, runId: 'shop', kind: 'other', name: id, r2Key, createdAt: at });
    }
  }
  const left = async (store: Store) => {
    const runs = await Promise.all(['shop', 'check', 'waiting', 'own', 'alone', 'private'].map(async (id) => [id, await store.getRunOwner(id)]));
    return Object.fromEntries(runs.filter(([, owner]) => owner));
  };

  it.each(['sqlite', 'memory'] as const)('goes over to the owner who joined first (%s)', async (kind) => {
    const store = await openStore(kind);
    const blobs = new MemoryScreenshotStore();
    await seedTeam(store, blobs);
    expect(await store.eraseAccount('bob', blobs)).toEqual({ erased: true, userId: 'bob', runs: 4, baselines: 4, reports: 4 });
    expect(await left(store)).toEqual({ shop: 'ann', check: 'ann' });
    expect((await store.listProjectBaselineScreenshots('p', 'ann')).map((shot) => shot.runId)).toEqual(['shop']);
    expect(await store.getRunByIdempotencyKey('ann', 'once')).toBeNull();
    // The images stay where they are. What the person uploaded goes.
    for (const id of ['shop', 'check']) expect(await blobs.get(screenshotKey('bob', id, 'baseline', '/', 1440, 'chromium'))).toEqual(PNG);
    expect((await store.listAttachments('shop')).map(({ id }) => id)).toEqual(['hers']);
    expect(blobs.size()).toBe(3);
    expect(await store.getMonitor('private')).toBeNull();
    expect(await store.getMonitor('watch')).toMatchObject({ userId: 'ann', enabled: true, alerts: { slack: 'https://hooks.example.com/x', email: ['ops@example.com'] } });
    expect(await store.listMonitorRuns('watch')).toEqual([expect.objectContaining({ userId: 'ann', runId: 'check' })]);
    expect((await store.listMasks('ann')).map((mask) => mask.scope)).toEqual(['p']);
    expect(await store.listMasks('bob')).toEqual([]);
  });

  it.each(['sqlite', 'memory'] as const)('is deleted with its images later, also when it changed hands twice (%s)', async (kind) => {
    const store = await openStore(kind);
    const blobs = new MemoryScreenshotStore();
    await seedTeam(store, blobs);
    await store.eraseAccount('bob', blobs);
    expect(await store.eraseAccount('ann', blobs)).toMatchObject({ erased: true, runs: 0 });
    expect(await left(store)).toEqual({ shop: 'cleo', check: 'cleo' });
    expect(blobs.size()).toBe(2);
    // Now she is alone in the team, so it goes with her.
    expect(await store.eraseAccount('cleo', blobs)).toMatchObject({ erased: true, runs: 2 });
    expect(await left(store)).toEqual({});
    expect(blobs.size()).toBe(0);
  });

  it.each(['sqlite', 'memory'] as const)('tells the new owner of a monitor that told only the person, and the team can read it (%s)', async (kind) => {
    const alertsAfter = async (alerts: object | undefined, heirEmail?: string) => {
      const store = await openStore(kind);
      const blobs = new MemoryScreenshotStore();
      await seedTeam(store, blobs);
      await store.updateMonitor('watch', { alerts } as never);
      if (heirEmail !== undefined) await store.updateUserIdentity('ann', { email: heirEmail });
      await store.setAlertState({ monitorId: 'watch', told: { channels: { 'email:bob@example.com': 'k', 'email:ops@example.com': 'k' }, incidents: [] } });
      await store.eraseAccount('bob', blobs);
      expect((await store.getAlertState('watch'))!.told).toEqual({ channels: { 'email:ops@example.com': 'k' }, incidents: [] });
      const activity = (await store.listActivity('t')).filter(({ action }) => action === 'monitor.taken_over');
      expect(activity).toMatchObject([{ teamId: 't', userId: 'ann', target: 'watch', metadata: '{"name":"Shop"}' }]);
      return (await store.getMonitor('watch'))!.alerts;
    };
    expect(await alertsAfter({ email: ['Bob@example.com'] })).toEqual({ email: ['ann@example.com'] });
    expect(await alertsAfter({ email: ['bob@example.com', 'ops@example.com'] })).toEqual({ email: ['ops@example.com'] });
    expect(await alertsAfter({ email: ['bob@example.com'], pagerduty: 'key' })).toEqual({ pagerduty: 'key' });
    expect(await alertsAfter({ email: ['bob@example.com'] }, '')).toEqual({});
    // Nobody was told before, and nobody starts to get mail.
    expect(await alertsAfter({ email: [] })).toEqual({});
    expect(await alertsAfter(undefined)).toBeUndefined();
  });

  it.each(['sqlite', 'memory'] as const)('makes nobody pay for a monitor who did not before (%s)', async (kind) => {
    const store = await openStore(kind);
    const blobs = new MemoryScreenshotStore();
    await seedTeam(store, blobs, 'free');
    await store.eraseAccount('bob', blobs);
    expect(await store.getMonitor('watch')).toMatchObject({ userId: 'ann', enabled: false });
  });

  it.each(['sqlite', 'memory'] as const)('stays when the person left the team before, or only the owner changes (%s)', async (kind) => {
    const store = await openStore(kind);
    const blobs = new MemoryScreenshotStore();
    await seedTeam(store, blobs);
    const baselines = async () => (await store.listProjectBaselineScreenshots('p', 'cleo')).map((shot) => shot.runId);
    await store.removeMember('t', 'bob');
    expect(await baselines()).toEqual(['shop']);
    await store.updateMemberRole('t', 'ann', 'member');
    expect(await baselines()).toEqual(['shop']);
    await store.eraseAccount('bob', blobs);
    expect(await baselines()).toEqual(['shop']);
    expect(await store.getRunOwner('shop')).toBe('cleo');
    expect(await store.getMonitor('watch')).toMatchObject({ userId: 'cleo' });
  });
});

describe('eraseAccount — refusal', () => {
  it.each(['sqlite', 'memory'] as const)(
    'keeps the %s account when blob deletion fails',
    async (kind) => {
      const store = await openStore(kind);
      const blobs = new MemoryScreenshotStore();
      await seedFixture(store, blobs);
      const key = screenshotKey('fixture-a', 'run-a', 'baseline', '/', 1440, 'chromium');
      blobs.deletePrefix = async () => {
        throw new Error('object store unavailable');
      };
      const result = await store.eraseAccount('fixture-a', blobs);
      expect(result).toMatchObject({ erased: false, userId: 'fixture-a', reason: 'blob-delete-failed' });
      expect(await store.getUser('fixture-a')).not.toBeNull();
      expect(await store.getRun('run-a')).not.toBeNull();
      expect(await blobs.get(key)).toEqual(PNG);
      expect(await store.accountWritesClosed('fixture-a')).toBe(false);
    },
  );

  it.each(['sqlite', 'memory'] as const)(
    'refuses to erase the sole %s owner while another member remains',
    async (kind) => {
      const store = await openStore(kind);
      const blobs = new MemoryScreenshotStore();
      await seedFixture(store, blobs, false);
      const key = screenshotKey('fixture-a', 'run-a', 'baseline', '/', 1440, 'chromium');
      const result = await store.eraseAccount('fixture-a', blobs);
      expect(result).toMatchObject({ erased: false, userId: 'fixture-a', reason: 'sole-owner' });
      expect(await store.getUser('fixture-a')).not.toBeNull();
      expect(await store.getMember('team-1', 'fixture-a')).toMatchObject({ role: 'owner' });
      expect(await store.getMember('team-1', 'fixture-b')).toMatchObject({ role: 'member' });
      expect(await blobs.get(key)).toEqual(PNG);
    },
  );

  it('drops a screenshot that was uploading when erasure started', async () => {
    const store = new InMemoryStore();
    const blobs = new MemoryScreenshotStore();
    await store.createUser({
      id: 'fixture-a',
      email: 'a@example.com',
      plan: 'free',
      createdAt: '2026-01-01T00:00:00Z',
    });
    await store.createRun(makeRun('run-a', "Alice's report"), 'fixture-a');
    let releasePut: () => void = () => {};
    const putEntered = new Promise<void>((resolve) => {
      const original = blobs.put.bind(blobs);
      blobs.put = async (key, bytes) => {
        resolve();
        await new Promise<void>((release) => {
          releasePut = release;
        });
        await original(key, bytes);
      };
    });
    const pending = persistScreenshots(store, blobs, 'fixture-a', 'run-a', [
      { name: 'home_1440_chromium_0_current', type: 'current', bytes: PNG },
    ]);
    await putEntered;
    const erasing = store.eraseAccount('fixture-a', blobs);
    releasePut();
    const [count, result] = await Promise.all([pending, erasing]);
    // The erasure has its turn after the put and before the row, so the image is not kept.
    expect([count, await store.listScreenshots('run-a')]).toEqual([0, []]);
    expect(result.erased).toBe(true);
    expect(blobs.size()).toBe(0);
    expect(await store.getUser('fixture-a')).toBeNull();
  });

  it('does not put screenshots after writes are closed', async () => {
    const { db } = createSqliteD1();
    await migrate(db);
    const store = new D1Store(db);
    const blobs = new MemoryScreenshotStore();
    await store.createUser({
      id: 'fixture-a',
      email: 'a@example.com',
      plan: 'free',
      createdAt: '2026-01-01T00:00:00Z',
    });
    await store.closeAccountWrites('fixture-a');
    const count = await persistScreenshots(store, blobs, 'fixture-a', 'run-a', [
      { name: 'home_1440_chromium_0_current', type: 'current', bytes: PNG },
    ]);
    expect(count).toBe(0);
    expect(blobs.size()).toBe(0);
  });
});

describe('DELETE /v1/account', () => {
  beforeEach(() => {
    resetMemoryStore();
    resetMemoryScreenshotStore();
  });

  it('erases the caller and leaves another account in the store', async () => {
    const create = await app.request('/v1/run', {
      method: 'POST',
      headers: { Authorization: 'Bearer erase-me', 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com' }),
    });
    expect(create.status).toBe(202);
    const { id } = (await create.json()) as { id: string };
    await new Promise((resolve) => setTimeout(resolve, 30));

    const store = getMemoryStore();
    const userId = await store.getRunOwner(id);
    expect(userId).toBeTruthy();
    await store.updateRun(id, { reportHtml: "Alice's report", status: 'completed' });
    const key = screenshotKey(userId!, id, 'baseline', '/', 1440, 'chromium');
    const blobs = getMemoryScreenshotStore();
    await blobs.put(key, PNG);
    await store.addScreenshot({
      id: 'shot-http',
      runId: id,
      route: '/',
      viewport: 1440,
      browser: 'chromium',
      type: 'baseline',
      r2Key: key,
      createdAt: '2026-01-02T00:00:00Z',
    });
    await store.createUser({ id: 'fixture-b', email: 'b@example.com', plan: 'free', createdAt: 'now' });
    await store.createRun(makeRun('run-b', "Bob's report"), 'fixture-b');

    const res = await app.request('/v1/account', {
      method: 'DELETE',
      headers: { Authorization: 'Bearer erase-me' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { erased: boolean; userId: string; runs: number; baselines: number; reports: number };
    expect(body.erased).toBe(true);
    expect(body.userId).toBe(userId);
    expect(body.runs).toBe(1);
    expect(body.baselines).toBe(1);
    expect(body.reports).toBe(1);
    expect(await store.getUser(userId!)).toBeNull();
    expect(await store.getRun(id)).toBeNull();
    expect(await blobs.get(key)).toBeNull();
    expect((await store.getRun('run-b'))?.reportHtml).toBe("Bob's report");
  });
});

describe('erasure races a finished run', () => {
  it.each(['sqlite', 'memory'] as const)(
    'applies a parked %s run when writes reopen',
    async (kind) => {
      const store = await openStore(kind);
      await store.createUser({ id: 'fixture-a', plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
      const queued = makeRun('run-parked', '');
      queued.status = 'queued';
      queued.reportHtml = undefined;
      await store.createRun(queued, 'fixture-a');
      await store.closeAccountWrites('fixture-a');

      const finished = makeRun('run-parked', 'done');
      expect(await store.commitFinishedRun('fixture-a', finished)).toBe('pending');
      expect((await store.getRun('run-parked'))?.status).toBe('queued');

      await store.reopenAccountWrites('fixture-a');
      expect(await store.accountWritesClosed('fixture-a')).toBe(false);
      expect((await store.getRun('run-parked'))?.status).toBe('completed');
      expect((await store.getRun('run-parked'))?.reportHtml).toBe('done');
    },
  );

  it.each(['sqlite', 'memory'] as const)(
    'drops a parked %s run when erasure succeeds and does not reuse the locked id',
    async (kind) => {
      const store = await openStore(kind);
      const token = `erase-${kind}`;
      const first = await allocateDemoUserId(store, token);
      await store.createUser({ id: first, plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
      const queued = makeRun('run-gone', '');
      queued.status = 'queued';
      await store.createRun(queued, first);
      await store.closeAccountWrites(first);
      expect(await store.commitFinishedRun(first, makeRun('run-gone', 'late'))).toBe('pending');

      const erased = await store.eraseAccount(first);
      expect(erased.erased).toBe(true);
      expect(await store.getRun('run-gone')).toBeNull();
      expect(await store.accountWritesClosed(first)).toBe(true);

      const second = await allocateDemoUserId(store, token);
      const third = await allocateDemoUserId(store, token);
      expect(second).toBe(third);
      expect(second).not.toBe(first);
      await store.createUser({ id: second, plan: 'free', createdAt: '2026-01-02T00:00:00Z' });
      await store.createRun(makeRun('run-new', 'fresh'), second);
      expect(await store.commitFinishedRun(second, makeRun('run-new', 'fresh'))).toBe('written');
      expect((await store.getRun('run-new'))?.reportHtml).toBe('fresh');
      expect(await store.accountWritesClosed(first)).toBe(true);
    },
  );

  it.each(['sqlite', 'memory'] as const)(
    'holds the %s dead letter inside the finished-run write until erasure can delete it',
    async (kind) => {
      const store = await openStore(kind);
      await store.createUser({ id: 'fixture-a', plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
      const failed = makeRun('run-fail', '');
      failed.status = 'failed';
      failed.error = 'sandbox exploded';
      await store.createRun(failed, 'fixture-a');

      let releaseRecord!: () => void;
      const recordGate = new Promise<void>((resolve) => {
        releaseRecord = resolve;
      });
      let recording = false;
      const original = store.recordBackgroundFailure.bind(store);
      store.recordBackgroundFailure = async (failure) => {
        recording = true;
        await recordGate;
        return original(failure);
      };

      const commit = store.commitFinishedRun('fixture-a', failed, async () => {
        await recordDeadLetter(store, {
          kind: 'run',
          sourceId: failed.id,
          userId: 'fixture-a',
          error: failed.error ?? 'background run failed',
        });
      });

      while (!recording) await new Promise((resolve) => setTimeout(resolve, 5));
      let erased = false;
      const erase = store.eraseAccount('fixture-a').then((result) => {
        erased = true;
        return result;
      });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(erased).toBe(false);

      releaseRecord();
      expect(await commit).toBe('written');
      expect((await erase).erased).toBe(true);
      expect(await store.listBackgroundFailures({ kind: 'run', sourceId: failed.id })).toEqual([]);
      expect(await store.getUser('fixture-a')).toBeNull();
    },
  );

  it.each(['sqlite', 'memory'] as const)(
    'does not recreate a %s dead letter after the user row is gone',
    async (kind) => {
      const store = await openStore(kind);
      await store.createUser({ id: 'fixture-a', plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
      expect((await store.eraseAccount('fixture-a')).erased).toBe(true);
      await store.recordBackgroundFailure({
        id: 'late-failure',
        kind: 'run',
        sourceId: 'run-fail',
        userId: 'fixture-a',
        error: 'sandbox exploded',
        attempt: 1,
        createdAt: '2026-01-02T00:00:00Z',
      });
      expect(await store.listBackgroundFailures({ sourceId: 'run-fail' })).toEqual([]);
    },
  );
});

// R-1352
describe.each(['sqlite', 'memory'] as const)('an erasure that ended without an answer (%s)', (kind) => {
  it('leaves the account closed for an hour at most, and an erased one for good', async () => {
    const store = await openStore(kind);
    for (const id of ['stuck', 'gone']) await store.createUser({ id, plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
    await store.closeAccountWrites('stuck');
    expect((await store.eraseAccount('gone')).erased).toBe(true);
    const closed = async () => [await store.accountWritesClosed('stuck'), await store.accountWritesClosed('gone')];
    await reopenAbandonedErasures(store, new Date(Date.now() + 59 * 60_000));
    expect(await closed()).toEqual([true, true]);
    await reopenAbandonedErasures(store, new Date(Date.now() + 61 * 60_000));
    expect(await closed()).toEqual([false, true]);
  });

  // R-1375
  it('does not fail a run that ended while the account was closed', async () => {
    const store = await openStore(kind);
    await store.createUser({ id: 'stuck', plan: 'free', createdAt: '2026-01-01T00:00:00Z' });
    await store.createRun({ ...makeRun('ended', 'late'), status: 'running' }, 'stuck');
    await store.createRun({ ...makeRun('lost', 'late'), status: 'running' }, 'stuck');
    await store.closeAccountWrites('stuck');
    expect(await store.commitFinishedRun('stuck', { ...makeRun('ended', 'late'), status: 'completed' })).toBe('pending');
    const later = '2099-01-01T00:00:00Z';
    expect(await store.listStaleRuns(later, later, 9)).toEqual(['lost']);
    await reopenAbandonedErasures(store, new Date(Date.now() + 61 * 60_000));
    expect((await store.getRun('ended'))?.status).toBe('completed');
    expect(await store.listStaleRuns(later, later, 9)).toEqual(['lost']);
  });
});

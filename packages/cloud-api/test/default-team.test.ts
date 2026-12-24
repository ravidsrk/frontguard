/** Paid users who do not name a team (C-06). */
import { beforeEach, expect, it } from 'vitest';
import { allocateDemoUserId } from '../src/auth/demo-user.js';
import { getMemoryStore, resetMemoryStore } from '../src/db/factory.js';
import { currentMonth } from '../src/db/store.js';
import { app } from '../src/index.js';
import { runMonitor } from '../src/scheduler.js';

const at = '2026-01-01T00:00:00Z';
let user: string;
beforeEach(async () => {
  resetMemoryStore();
  const store = getMemoryStore();
  user = await allocateDemoUserId(store, 'k');
  await store.createUser({ id: user, plan: 'pro', createdAt: at });
  await store.createTeam({ id: 'free-team', name: 'F', plan: 'free', createdAt: at }, user);
  await store.createTeam({ id: 'pro-team', name: 'P', plan: 'pro', createdAt: at }, user);
});
const submit = (query = '') =>
  app.request(`/v1/run${query}`, {
    method: 'POST',
    headers: { Authorization: 'Bearer k', 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://example.com' }),
  });
const runsOf = async (team: string) => (await getMemoryStore().getTeamUsage(team, currentMonth())).runsCount;

it('counts the checks of a monitor without a project in the same place as runs', async () => {
  const monitor = {
    id: 'm', userId: user, name: 'Home', url: 'https://example.com', routes: ['/'], viewports: [1440],
    intervalMinutes: 60, alertThreshold: 0.05, enabled: true, createdAt: at,
  };
  await getMemoryStore().createMonitor(monitor);
  await runMonitor({}, getMemoryStore(), monitor, new Date());
  expect(await runsOf('pro-team')).toBe(1);
  expect((await getMemoryStore().getUsage(user, currentMonth())).runsCount).toBe(0);
});

it('uses the only paid team', async () => {
  expect((await submit()).status).toBe(202);
  expect(await runsOf('pro-team')).toBe(1);
});

it('asks when there are several', async () => {
  await getMemoryStore().createTeam({ id: 'other', name: 'O', plan: 'business', createdAt: at }, user);
  const res = await submit();
  expect(res.status).toBe(400);
  expect(JSON.stringify(await res.json())).toContain('teamId');
  expect((await submit('?teamId=other')).status).toBe(202);
  expect(await runsOf('other')).toBe(1);
});

it('does not count teams where the user may only look', async () => {
  const store = getMemoryStore();
  await store.createUser({ id: 'boss', plan: 'pro', createdAt: at });
  await store.createTeam({ id: 'theirs', name: 'T', plan: 'pro', createdAt: at }, 'boss');
  await store.addMember({ teamId: 'theirs', userId: user, role: 'viewer', createdAt: at });
  expect((await submit()).status).toBe(202);
  expect(await runsOf('pro-team')).toBe(1);
});

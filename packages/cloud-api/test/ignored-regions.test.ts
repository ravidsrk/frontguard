/** Ignored regions belong to a project or site. */
import { beforeEach, describe as describeBase, expect, it } from 'vitest';
import { InMemoryStore } from '../src/db/store.js';
import { masksForRun } from '../src/run-pipeline.js';
import { makeRun, setupApp } from './helpers/d1-app.js';
import { nodeSqliteAvailable } from './helpers/node-sqlite-d1.js';

const describe = nodeSqliteAvailable ? describeBase : describeBase.skip;
let ctx: Awaited<ReturnType<typeof setupApp>>;
beforeEach(async () => {
  ctx = await setupApp();
});

const region = { route: '/', viewport: '1440', x: '1', y: '2', width: '30', height: '40' };
/** Saves a region in the browser and returns the answer. */
async function save(user: string, run?: string) {
  const res = await ctx.visit(user, '/dashboard/masks', { ...region, ...(run ? { run } : {}) });
  return { status: res.status, body: (await res.json()) as { mask: { id: string; scope?: string } } };
}
const skipped = async (user: string, over = {}) => (await masksForRun(ctx.store, makeRun('next', over), user)).length;
const page = async (user: string) => (await ctx.visit(user, '/dashboard/settings/masks')).text();

describe('an ignored region', () => {
  it('drawn in a project applies to the runs of the whole team there, and nowhere else', async () => {
    await ctx.store.createRun(makeRun('r1', { projectId: 'p' }), 'ann');
    expect((await save('bob', 'r1')).body.mask.scope).toBe('p');
    expect(await skipped('ann', { projectId: 'p' })).toBe(1);
    expect(await skipped('bob', { url: 'https://unrelated.example' })).toBe(0);
  });

  it('drawn on a site applies to that site of its owner', async () => {
    await ctx.store.createRun(makeRun('r1', { url: 'https://shop.example/' }), 'ann');
    expect((await save('ann', 'r1')).body.mask.scope).toBe('https://shop.example');
    expect(await skipped('ann', { url: 'https://shop.example' })).toBe(1);
    expect(await skipped('ann', { url: 'https://docs.example' })).toBe(0);
    expect(await skipped('eve', { url: 'https://shop.example' })).toBe(0);
  });

  it('saved without a run applies to all sites of its owner, as before', async () => {
    expect((await save('ann')).body.mask.scope).toBeUndefined();
    expect(await skipped('ann', { url: 'https://any.example' })).toBe(1);
    expect(await skipped('ann', { projectId: 'p' })).toBe(1);
    expect(await skipped('bob', { projectId: 'p' })).toBe(0);
  });

  it('is refused on a run of others, and to people who may only look', async () => {
    await ctx.store.createRun(makeRun('r1', { projectId: 'p' }), 'ann');
    expect((await save('eve', 'r1')).status).toBe(404);
    await ctx.store.updateMemberRole('t', 'bob', 'viewer');
    expect((await save('bob', 'r1')).status).toBe(403);
  });

  it('of a project can be seen and deleted by the team, also when its author left', async () => {
    await ctx.store.createRun(makeRun('r1', { projectId: 'p' }), 'ann');
    const { id } = (await save('bob', 'r1')).body.mask;
    await ctx.store.removeMember('t', 'bob');
    expect(await page('ann')).toContain('For shop.');
    expect(await page('bob')).toContain('No ignored regions yet');
    await ctx.visit('bob', `/dashboard/settings/masks/${id}/delete`, {});
    expect(await skipped('ann', { projectId: 'p' })).toBe(1);
    await ctx.visit('ann', `/dashboard/settings/masks/${id}/delete`, {});
    expect(await skipped('ann', { projectId: 'p' })).toBe(0);
  });

  // R-1049
  it('of a project is only looked at by a viewer', async () => {
    await ctx.store.createRun(makeRun('r1', { projectId: 'p' }), 'ann');
    const { id } = (await save('ann', 'r1')).body.mask;
    const path = `/dashboard/settings/masks/${id}/delete`;
    expect(await page('bob')).toContain(path);
    await ctx.store.updateMemberRole('t', 'bob', 'viewer');
    expect(await page('bob')).toContain('For shop.');
    expect(await page('bob')).not.toContain(path);
    for (const answer of [await ctx.visit('bob', path), await ctx.visit('bob', path, {})]) {
      expect(answer.status).toBe(403);
      expect(await answer.text()).toContain('Your role in this team can only look');
    }
    expect(await skipped('ann', { projectId: 'p' })).toBe(1);
  });

  it('goes with its project', async () => {
    await ctx.store.createRun(makeRun('r1', { projectId: 'p' }), 'ann');
    await save('bob', 'r1');
    expect(await ctx.store.deleteProject('p', 't')).toBe(true);
    expect(await ctx.store.listMasks('bob')).toEqual([]);
  });
});

it('is looked up the same way in the memory store', async () => {
  const store = new InMemoryStore();
  await store.createTeam({ id: 't', name: 'Acme', plan: 'pro', createdAt: 'now' }, 'ann');
  await store.createProject({ id: 'p', teamId: 't', name: 'shop', createdAt: 'now' });
  const mask = { route: '/', viewport: 1440, x: 0, y: 0, width: 1, height: 1, createdAt: '2026-01-01T00:00:00Z' };
  await store.createMask({ ...mask, id: 'old', userId: 'bob' });
  await store.createMask({ ...mask, id: 'team', userId: 'bob', scope: 'p' });
  await store.createMask({ ...mask, id: 'site', userId: 'bob', scope: 'https://a.example' });
  const ids = async (user: string, scope: string) => (await store.listMasksForTargets(user, ['/'], [1440], scope)).map((m) => m.id);
  expect(await ids('ann', 'p')).toEqual(['team']);
  expect(await ids('bob', 'p')).toEqual(['old', 'team']);
  expect(await ids('bob', 'https://a.example')).toEqual(['old', 'site']);
  expect(await ids('ann', 'https://a.example')).toEqual([]);
  expect((await store.listVisibleMasks('ann')).map((m) => m.id)).toEqual(['team']);
  expect((await store.listVisibleMasks('bob')).map((m) => m.id)).toEqual(['old', 'site']);
});

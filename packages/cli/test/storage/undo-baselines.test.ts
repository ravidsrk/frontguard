import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitOrphanStorage } from '../../src/storage/git-orphan.js';
import { undoLastBaselines } from '../../src/storage/undo-baselines.js';
import { applyBaselinePrune } from '../../src/storage/prune-baselines.js';

describe('undoLastBaselines', () => {
  let dir: string;
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fg-undo-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.com');
    writeFileSync(join(dir, 'app.txt'), 'mine');
    git('add', '.');
    git('commit', '-qm', 'App');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  async function save(body: string, route = '/checkout'): Promise<void> {
    const storage = new GitOrphanStorage(dir, { mode: 'update' });
    await storage.init();
    await storage.writeBaselines([{ route, viewport: 390, buffer: Buffer.from(body) }]);
  }
  async function saved(route = '/checkout'): Promise<string | undefined> {
    const storage = new GitOrphanStorage(dir);
    await storage.init();
    return (await storage.readBaseline(route, 390, 'chromium'))?.toString();
  }

  it('brings back what was saved before, and goes one save further each time', async () => {
    await save('one');
    await save('two');
    await save('three');
    const tip = git('rev-parse', 'frontguard-baselines');

    const undone = await undoLastBaselines(dir);
    expect(undone).toMatchObject({ subject: 'Update 1 baseline(s)', date: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) });
    expect(undone!.files).toEqual([expect.stringContaining('checkout')]);
    expect(undone!.removed).toEqual([]);
    expect(await saved()).toBe('two');
    // On top of the old tip, so a normal push is enough.
    expect(git('rev-parse', 'frontguard-baselines^')).toBe(tip);

    await undoLastBaselines(dir);
    expect(await saved()).toBe('one');
    await save('four');
    await undoLastBaselines(dir);
    expect(await saved()).toBe('one');
    // The next one takes back the very first save.
    const first = await undoLastBaselines(dir);
    expect(first!.removed).toContainEqual(expect.stringContaining('checkout'));
    expect(await saved()).toBeUndefined();
    expect(await undoLastBaselines(dir)).toBeNull();
  });

  it('skips a save that changed no picture', async () => {
    await save('one');
    await save('two');
    const storage = new GitOrphanStorage(dir, { mode: 'update' });
    await storage.init();
    await storage.writeBaselines([{ route: '/checkout', viewport: 390, buffer: Buffer.from('two') }], (current) => ({
      ...current,
      sourceCommitSha: 'f'.repeat(40),
    }));
    expect((await undoLastBaselines(dir))!.files).toContainEqual(expect.stringContaining('checkout'));
    expect(await saved()).toBe('one');
  });

  it('skips a save that only gave the files their new names', async () => {
    await save('one', '/über');
    await save('two', '/über');
    // As an older version named it.
    const old = join(dir, 'old');
    git('worktree', 'add', '-q', old, 'frontguard-baselines');
    const file = git('ls-tree', '-r', '--name-only', 'frontguard-baselines').split('\n').find((name) => name.endsWith('.png'))!;
    const renamed = join(old, file.replace('_C3_BCber', '_ber'));
    mkdirSync(dirname(renamed), { recursive: true });
    renameSync(join(old, file), renamed);
    execFileSync('git', ['add', '-A'], { cwd: old });
    execFileSync('git', ['commit', '-qm', 'Names'], { cwd: old });
    git('worktree', 'remove', '--force', old);

    const undone = await undoLastBaselines(dir);
    expect(undone!.subject).toBe('Update 1 baseline(s)');
    expect(await saved('/über')).toBe('one');
  });

  it('goes further back after pruning gave the commits new names, in a fresh clone', async () => {
    for (const body of ['zero', 'one', 'two', 'three']) await save(body);
    await undoLastBaselines(dir);
    // What `prune-baselines --apply` does when the oldest commit goes.
    const ids = git('rev-list', '--reverse', 'frontguard-baselines').split('\n');
    applyBaselinePrune(dir, {
      tipId: ids.at(-1)!,
      staleShots: [],
      dropCommitIds: [ids[0]!],
      keepCommitIdsOldestFirst: ids.slice(1),
      keptForApproval: [],
      unreachableImageHashes: [],
      unreachableApprovalHashes: [],
    });
    const clone = join(dir, 'clone');
    git('clone', '-q', `file://${dir}`, clone);

    expect(await undoLastBaselines(clone)).not.toBeNull();
    const storage = new GitOrphanStorage(clone);
    await storage.init();
    expect((await storage.readBaseline('/checkout', 390, 'chromium'))?.toString()).toBe('one');
  });

  it('leaves the files in the project alone', async () => {
    await save('one');
    writeFileSync(join(dir, 'app.txt'), 'not committed');
    await undoLastBaselines(dir);
    expect(git('status', '--porcelain')).toBe('M app.txt');
    expect(git('branch', '--show-current')).toBe('main');
  });

  it('says there is nothing to undo when nothing was saved, without making the branch', async () => {
    expect(await undoLastBaselines(dir)).toBeNull();
    expect(git('branch', '--list', 'frontguard-baselines')).toBe('');
  });
});

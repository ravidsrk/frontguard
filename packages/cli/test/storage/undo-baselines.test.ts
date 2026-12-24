import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitOrphanStorage } from '../../src/storage/git-orphan.js';
import { undoLastBaselines } from '../../src/storage/undo-baselines.js';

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
    expect(await saved()).toBe('two');
    // On top of the old tip, so a normal push is enough.
    expect(git('rev-parse', 'frontguard-baselines^')).toBe(tip);

    await undoLastBaselines(dir);
    expect(await saved()).toBe('one');
    await save('four');
    await undoLastBaselines(dir);
    expect(await saved()).toBe('one');
    // The next one takes back the very first save.
    await undoLastBaselines(dir);
    expect(await saved()).toBeUndefined();
    expect(await undoLastBaselines(dir)).toBeNull();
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

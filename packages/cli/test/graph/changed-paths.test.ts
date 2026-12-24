/** Real git repositories. A change that is left out here is a page that is not checked. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FrontguardConfig } from '../../src/core/types.js';
import { smartFilter } from '../../src/graph/filter.js';
import { getChangedPaths } from '../../src/graph/resolver.js';

let dir: string;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function write(files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

function commit(files: Record<string, string>): string {
  write(files);
  git('add', '-A');
  git('commit', '--quiet', '-m', 'change');
  return git('rev-parse', 'HEAD');
}

function changed(env: NodeJS.ProcessEnv = {}): string[] {
  return getChangedPaths(dir, env).present.map((file) => file.slice(dir.length + 1)).sort();
}

async function checkedRoutes(...routes: string[]): Promise<string[]> {
  const previous = process.cwd();
  process.chdir(dir);
  try {
    const result = await smartFilter(routes.map((path) => ({ path })), { smartRender: true } as FrontguardConfig);
    return result.filtered.map((route) => route.path);
  } finally {
    process.chdir(previous);
  }
}

const page = (text: string): string => `export default function Page() { return <p>${text}</p>; }\n`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fg-changed-'));
  git('init', '--quiet', '--initial-branch=master');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  commit({
    'app/layout.tsx': 'export default function Layout({ children }) { return children; }\n',
    'app/page.tsx': page('home'),
    'app/about/page.tsx': page('about'),
    'app/(shop)/cart/page.tsx': page('cart'),
    'app/blog/[slug]/page.tsx': page('post'),
  });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('changed files', () => {
  it('counts committed, uncommitted and new files together', () => {
    git('checkout', '--quiet', '-b', 'feature');
    commit({ 'app/page.tsx': page('new home') });
    write({
      'app/about/page.tsx': page('new about'),
      'app/team page/page.tsx': page('team'),
      'frontguard-report/images/a.png': 'png',
    });
    expect(changed()).toEqual(['app/about/page.tsx', 'app/page.tsx', 'app/team page/page.tsx']);
  });

  it('compares with a default branch that is not called main', () => {
    git('checkout', '--quiet', '-b', 'feature');
    commit({ 'app/about/page.tsx': page('new about') });
    commit({ 'app/page.tsx': page('new home') });
    expect(changed()).toEqual(['app/about/page.tsx', 'app/page.tsx']);
  });

  it("compares with the pull request's target branch", () => {
    git('checkout', '--quiet', '-b', 'release');
    commit({ 'release.txt': 'release' });
    git('update-ref', 'refs/remotes/origin/release', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD~1');
    git('checkout', '--quiet', '-b', 'feature');
    commit({ 'app/page.tsx': page('new home') });
    expect(changed({ GITHUB_BASE_REF: 'release' })).toEqual(['app/page.tsx']);
  });

  it('counts every commit of a push to the default branch', () => {
    const before = git('rev-parse', 'HEAD');
    commit({ 'app/about/page.tsx': page('new about') });
    commit({ 'app/page.tsx': page('new home') });
    const event = join(dir, '.git', 'event.json');
    writeFileSync(event, JSON.stringify({ before }));
    const env = { GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: event, GITHUB_WORKSPACE: dir };
    expect(changed(env)).toEqual(['app/about/page.tsx', 'app/page.tsx']);
  });

  it('says so when there is nothing to compare with', () => {
    git('branch', '-m', 'master', 'trunk');
    commit({ 'app/page.tsx': page('new home') });
    expect(getChangedPaths(dir, {}).unknownBase).toMatch(/no base branch.*rendering all routes/);
  });
});

describe('smart filter', () => {
  it('checks pages in route groups and with parameters when their own source changed', async () => {
    commit({
      'app/page.tsx': page('new home'),
      'app/(shop)/cart/page.tsx': page('new cart'),
      'app/blog/[slug]/page.tsx': page('new post'),
    });
    expect(await checkedRoutes('/', '/about', '/cart', '/blog/hello')).toEqual(['/', '/cart', '/blog/hello']);
  });

  it('checks every page when a Sass partial changed that the graph does not follow', async () => {
    commit({
      'app/about/about.scss': "@use './partial';\n",
      'app/about/_partial.scss': '.a { color: red; }\n',
      'app/about/page.tsx': `import './about.scss';\n${page('about')}`,
    });
    commit({ 'app/page.tsx': page('new home'), 'app/about/_partial.scss': '.a { color: blue; }\n' });
    expect(await checkedRoutes('/', '/about')).toEqual(['/', '/about']);
  });

  it('still skips pages when only a test or a script changed beside a page', async () => {
    commit({ 'app/page.tsx': page('new home'), 'app/page.test.tsx': 'test\n', 'scripts/x.ts': 'x\n' });
    expect(await checkedRoutes('/', '/about')).toEqual(['/']);
  });
});

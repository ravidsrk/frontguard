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

describe('an app in a folder of a monorepo', () => {
  const root = (): string => dir;
  async function checkedInApp(...routes: string[]): Promise<string[]> {
    const top = root();
    dir = join(top, 'apps/web');
    try {
      return await checkedRoutes(...routes);
    } finally {
      dir = top;
    }
  }

  beforeEach(() => {
    commit({
      'package.json': '{"private":true,"workspaces":["apps/*","packages/*"]}',
      'apps/web/package.json': '{"name":"web","dependencies":{"@acme/ui":"*"}}',
      'apps/web/app/page.tsx': page('home'),
      'apps/web/app/about/page.tsx': page('about'),
      'packages/ui/button.tsx': page('button'),
    });
    git('checkout', '--quiet', '-b', 'feature');
  });

  it('finds the changed files, and checks only their pages', async () => {
    commit({ 'apps/web/app/about/page.tsx': page('new about') });
    const { present, removed } = getChangedPaths(join(dir, 'apps/web'), {});
    expect(present).toEqual([join(dir, 'apps/web/app/about/page.tsx')]);
    expect(removed).toEqual([]);
    expect(await checkedInApp('/', '/about')).toEqual(['/about']);
  });

  it('does so with diff.relative in the git settings', async () => {
    git('config', 'diff.relative', 'true');
    commit({ 'apps/web/app/about/page.tsx': page('new about') });
    expect(await checkedInApp('/', '/about')).toEqual(['/about']);
  });

  it.each([
    ['a package beside the app', 'packages/ui/button.tsx'],
    ['the root package.json', 'package.json'],
    ['a new file in a package', 'packages/ui/new.tsx'],
  ])('checks every page after a change to %s', async (_what, file) => {
    write({ [file]: file.endsWith('.json') ? '{"private":true}' : page('changed') });
    expect(await checkedInApp('/', '/about')).toEqual(['/', '/about']);
  });
});

describe('Astro', () => {
  beforeEach(() => {
    commit({
      'src/pages/index.astro': "---\nimport Base from '../layouts/Base.astro';\n---\n<Base>Home</Base>\n",
      'src/pages/contact.astro': '<p>Contact</p>\n',
      'src/pages/posts/[slug].astro': '<p>Post</p>\n',
      'src/pages/terms.md': "---\ntitle: Terms\nlayout: '../layouts/Legal.astro'\n---\n\n```js\nimport a from './no-such-file';\n```\n",
      'src/layouts/Base.astro': "---\nimport '../styles/base.css';\n---\n<slot />\n",
      'src/layouts/Legal.astro': '<slot />\n',
      'src/styles/base.css': 'p { color: red }\n',
    });
    git('checkout', '--quiet', '-b', 'feature');
  });

  it.each([
    ['src/layouts/Legal.astro', '/terms'],
    ['src/layouts/Base.astro', '/'],
    ['src/styles/base.css', '/'],
    ['src/pages/terms.md', '/terms'],
    ['src/pages/posts/[slug].astro', '/posts/hello'],
  ])('checks after a change to %s only %s', async (file, route) => {
    commit({ [file]: '<b>changed</b>\n' });
    expect(await checkedRoutes('/', '/contact', '/terms', '/posts/hello')).toEqual([route]);
  });

  it('checks every page after a change to a component that no page is known to use', async () => {
    commit({ 'src/components/Card.astro': '<b>new</b>\n' });
    expect(await checkedRoutes('/', '/contact')).toEqual(['/', '/contact']);
  });

  it('checks every page when the layout of a page cannot be found', async () => {
    commit({ 'src/pages/terms.md': '---\nlayout: "#layouts/Legal.astro"\n---\n' });
    expect(await checkedRoutes('/', '/contact')).toEqual(['/', '/contact']);
  });
});

describe('text with the name of a project file', () => {
  it.each(['content/security.md', 'content/legal/license.md', 'content/changelog.md', 'data/components.json', 'docs/components.md'])(
    'checks every page after a change to %s',
    async (file) => {
      commit({ 'package.json': '{}' });
      commit({ [file]: '{}' });
      expect(await checkedRoutes('/', '/about')).toEqual(['/', '/about']);
    },
  );

  it.each(['SECURITY.md', 'CHANGELOG.md', 'docs/README.md', 'packages/ui/LICENSE.md', 'app/AGENTS.md'])(
    'does not count %s',
    async (file) => {
      commit({ 'package.json': '{}', 'packages/ui/package.json': '{}' });
      git('checkout', '--quiet', '-b', 'feature');
      commit({ [file]: 'text', 'app/about/page.tsx': page('new about') });
      expect(await checkedRoutes('/', '/about')).toEqual(['/about']);
    },
  );
});

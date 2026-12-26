/** Real git repositories. A change that is left out here is a page that is not checked. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FrontguardConfig, Route } from '../../src/core/types.js';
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

async function checkedRoutes(...routes: (string | Route)[]): Promise<string[]> {
  const previous = process.cwd();
  process.chdir(dir);
  // On the default branch only a person can say what to compare with. These tests ask about their last commit.
  if (git('rev-parse', '--abbrev-ref', 'HEAD') === 'master') vi.stubEnv('FRONTGUARD_DIFF_BASE', 'HEAD~1');
  try {
    const result = await smartFilter(routes.map((route) => (typeof route === 'string' ? { path: route } : route)), { onlyChanged: true } as FrontguardConfig);
    return result.filtered.map((route) => route.path);
  } finally {
    process.chdir(previous);
    vi.unstubAllEnvs();
  }
}

/** A package.json that says which framework makes the pages. */
const project = (framework: string): string => JSON.stringify({ name: 'web', dependencies: { [framework]: '1', '@acme/ui': '*', vite: '6' } });

const page = (text: string): string => `export default function Page() { return <p>${text}</p>; }\n`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fg-changed-'));
  git('init', '--quiet', '--initial-branch=master');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  commit({
    'package.json': project('next'),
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

  it('does not guess on the default branch, where the last commit is not all that is new', () => {
    commit({ 'app/about/page.tsx': page('new about') });
    commit({ 'app/page.tsx': page('new home') });
    expect(getChangedPaths(dir, {}).unknownBase).toMatch(/rendering all routes/);
    git('checkout', '--quiet', '--detach');
    expect(getChangedPaths(dir, {}).unknownBase).toMatch(/rendering all routes/);
    git('checkout', '--quiet', '-b', 'feature');
    write({ 'app/page.tsx': page('newer home') });
    expect(changed()).toEqual(['app/page.tsx']);
  });

  // R-962: a clone with depth 1 on a branch looks like a repository with one commit. A file that CI writes is not all that differs.
  it.each([[[]], [['--detach']]])('does not take a clone that was cut off for the whole history (%j)', (detach) => {
    git('checkout', '--quiet', '-b', 'pr');
    commit({ 'app/page.tsx': page('new home') });
    git('checkout', '--quiet', 'master');
    const clone = mkdtempSync(join(tmpdir(), 'fg-shallow-'));
    execFileSync('git', ['clone', '--quiet', '--depth', '1', '--branch', 'pr', `file://${dir}`, clone]);
    if (detach.length > 0) execFileSync('git', ['checkout', '--quiet', ...detach], { cwd: clone });
    writeFileSync(join(clone, 'generated.css'), 'a{}');
    expect(getChangedPaths(clone, { GITHUB_BASE_REF: 'master' }).unknownBase).toMatch(/does not have the history.*fetch-depth: 0.*rendering all routes/);
    rmSync(clone, { recursive: true, force: true });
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

  it('still skips pages when only a test changed beside a page, but not after a script, which can write anything', async () => {
    commit({ 'app/page.tsx': page('new home'), 'app/page.test.tsx': 'test\n', 'e2e/a.ts': 'x\n' });
    expect(await checkedRoutes('/', '/about')).toEqual(['/']);
    commit({ 'scripts/x.ts': 'x\n' });
    expect(await checkedRoutes('/', '/about')).toEqual(['/', '/about']);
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
      'apps/web/package.json': project('next'),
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
    rmSync(join(dir, 'app'), { recursive: true });
    commit({
      'package.json': project('astro'),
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
  it.each(['content/security.md', 'content/legal/license.md', 'content/changelog.md', 'data/components.json', 'docs/components.md', 'docs/README.md', 'content/agents.md', 'content/coverage/plans.json', 'app/test-results/table.tsx'])(
    'checks every page after a change to %s',
    async (file) => {
      commit({ 'README.md': 'x' });
      commit({ [file]: '{}', 'app/about/page.tsx': page('new about') });
      expect(await checkedRoutes('/', '/about')).toEqual(['/', '/about']);
    },
  );

  it.each(['SECURITY.md', 'CHANGELOG.md', 'AGENTS.md', 'packages/ui/README.md', 'packages/ui/LICENSE.md', 'coverage/index.html'])(
    'does not count %s',
    async (file) => {
      commit({ 'packages/ui/package.json': '{}' });
      git('checkout', '--quiet', '-b', 'feature');
      commit({ [file]: 'text', 'app/about/page.tsx': page('new about') });
      expect(await checkedRoutes('/', '/about')).toEqual(['/about']);
    },
  );
});

/** Each case: a file that one page imports in plain sight, and that `/hidden` loads in a way that no import shows. */
describe('a file that a page loads out of sight', () => {
  const SEEN = "import '../lib/used';\n";
  const next = (hidden: Record<string, string>): Record<string, string> => ({
    'package.json': project('next'),
    'app/seen/page.tsx': `import '../../lib/used';\n${page('seen')}`,
    'app/hidden/page.tsx': page('hidden'),
    'lib/used.ts': 'export const a = 1;\n',
    ...hidden,
  });
  const astro = (hidden: Record<string, string>): Record<string, string> => ({
    'package.json': project('astro'),
    'src/pages/seen.astro': `---\n${SEEN}---\n`,
    'src/pages/plain.astro': '<p>Plain</p>\n',
    'src/lib/used.ts': 'export const a = 1;\n',
    ...hidden,
  });
  const CONTENT = "---\nimport { getCollection } from 'astro:content';\n---\n";
  const IN_POST = "import '../../lib/used';\n\n# Post\n";
  const nuxt = (hidden: Record<string, string>): Record<string, string> => ({
    'package.json': project('nuxt'),
    'nuxt.config.ts': 'export default defineNuxtConfig({});\n',
    'pages/seen.vue': "<script setup>import '../lib/used';</script>\n",
    'pages/hidden.vue': '<template><TheCard /></template>\n',
    'lib/used.ts': 'export const a = 1;\n',
    ...hidden,
  });
  const svelte = (hidden: Record<string, string>): Record<string, string> => ({
    'package.json': project('@sveltejs/kit'),
    'src/routes/seen/+page.svelte': "<script>import '$lib/used';</script>\n",
    'src/routes/hidden/+page.svelte': '<p>Hidden</p>\n',
    'src/lib/used.ts': 'export const a = 1;\n',
    ...hidden,
  });

  const cases: Array<[string, Record<string, string>, string?]> = [
    ['a post of an Astro collection', astro({ 'src/pages/hidden.astro': CONTENT, 'src/content/blog/a.mdx': IN_POST }), 'src/lib/used.ts'],
    ['a post in a folder that content.config names', astro({
      'src/pages/hidden.astro': CONTENT,
      'src/content.config.ts': "import { glob } from 'astro/loaders';\nexport const blog = { loader: glob({ pattern: '**/*.mdx', base: './src/data/blog' }) };\n",
      'src/data/blog/a.mdx': IN_POST,
    }), 'src/lib/used.ts'],
    ['a post in a folder that content.config works out', astro({
      'src/pages/hidden.astro': CONTENT,
      'src/content.config.ts': "import { glob } from 'astro/loaders';\nconst base = ['src', 'data'].join('/');\nexport const blog = { loader: glob({ pattern: '**/*.mdx', base }) };\n",
      'src/data/a.mdx': "import '../lib/used';\n",
    }), 'src/lib/used.ts'],
    ['an Astro action', astro({
      'src/pages/hidden.astro': "---\nimport { actions } from 'astro:actions';\n---\n",
      'src/actions/index.ts': SEEN,
    }), 'src/lib/used.ts'],
    ['Astro middleware', astro({ 'src/pages/hidden.astro': '<p>Hidden</p>\n', 'src/middleware.ts': "import './lib/used';\n" }), 'src/lib/used.ts'],
    ['an Astro script with src', astro({ 'src/pages/hidden.astro': '<script src="../lib/used.ts"></script>\n' }), 'src/lib/used.ts'],
    ['an endpoint', astro({ 'src/pages/hidden.astro': "<script>fetch('/api/a.json')</script>\n", 'astro.config.mjs': '', 'src/pages/api/a.json.ts': "import '../../lib/used';\n" }), 'src/lib/used.ts'],
    ['fs.readFileSync', next({ 'app/hidden/page.tsx': `import fs from 'node:fs';\nfs.readFileSync(process.cwd() + '/lib/used.ts');\n${page('hidden')}` })],
    ['fs in a helper', next({
      'app/hidden/page.tsx': `import '../../lib/read';\n${page('hidden')}`,
      'lib/read.ts': "import { readFile } from 'fs/promises';\n",
    })],
    ['import.meta.glob', next({ 'app/hidden/page.tsx': "const all = import.meta.glob('../../lib/*.ts');\n" })],
    ['require.context', next({ 'app/hidden/page.tsx': "const all = require.context('../../lib', true, /ts$/);\n" })],
    ['next/dynamic', next({ 'app/hidden/page.tsx': "const A = dynamic(() => import('../../lib/used').then((m) => m.A), { ssr: false });\n" })],
    ['a worker', next({ 'app/hidden/page.tsx': "new Worker(new URL('../../lib/used.ts', import.meta.url));\n" })],
    ['a URL with a variable', next({ 'app/hidden/page.tsx': 'const url = new URL(`../../lib/${name}.ts`, import.meta.url);\n' })],
    ['mdx-components', next({ 'app/hidden/page.mdx': '# Hidden\n', 'mdx-components.tsx': "import './lib/used';\n" })],
    ['middleware', next({ 'src/middleware.ts': "import '../lib/used';\n" })],
    ['the config of the bundler', next({ 'tailwind.config.ts': "import './lib/used';\n" })],
    ['a path in the config of the bundler', next({ 'next.config.mjs': "export default withIntl('./lib/used.ts');\n" })],
    ['a route handler', next({ 'app/api/a/route.ts': "import '../../../lib/used';\n" })],
    ['files that a tool generated from others', next({
      'app/hidden/page.tsx': "import { posts } from 'contentlayer/generated';\n",
      'tsconfig.json': '{"compilerOptions":{"paths":{"contentlayer/generated":["./.contentlayer/generated"]}}}',
      'package.json': '{"dependencies":{"next":"16","contentlayer":"1"}}',
    })],
    ['an unknown virtual module', next({ 'app/hidden/page.tsx': "import x from 'virtual:x';\n" })],
    ['an icon module', next({ 'app/hidden/page.tsx': "import x from '~icons/my/x';\n" })],
    ['a stylesheet with a query', next({
      'app/seen/page.tsx': "import '../../lib/used.css';\n",
      'app/hidden/page.tsx': "import css from '../../lib/used.css?inline';\n",
      'lib/used.css': 'a {}\n',
    }), 'lib/used.css'],
    ['a Sass partial that a partial uses', next({
      'app/seen/page.tsx': "import '../../lib/used.scss';\n",
      'app/hidden/page.tsx': "import './hidden.scss';\n",
      'app/hidden/hidden.scss': "@use 'sass:math';\n@use './more' as *;\n",
      'app/hidden/_more.scss': "@import '../../lib/other', '../../lib/used';\n",
      'lib/_other.scss': '',
      'lib/used.scss': 'a { b: c }\n',
    }), 'lib/used.scss'],
    ['url() in CSS', next({
      'app/seen/page.tsx': "import a from '../../lib/my a.png';\n",
      'app/hidden/page.tsx': "import './hidden.css';\n",
      'app/hidden/hidden.css': 'a { background: url("../../lib/my a.png") }\n',
      'lib/my a.png': 'png',
    }), 'lib/my a.png'],
    ['a picture in Markdown', next({
      'app/seen/page.tsx': "import a from '../../lib/a.png';\n",
      'app/hidden/page.mdx': '![A](../../lib/a.png)\n',
      'lib/a.png': 'png',
    }), 'lib/a.png'],
    ['a component that Nuxt imports by itself', nuxt({ 'components/TheCard.vue': "<script setup>import '../lib/used';</script>\n" })],
    ['such a component that a page also imports', nuxt({
      'pages/seen.vue': "<script setup>import C from '../components/TheCard.vue';</script>\n",
      'components/TheCard.vue': '<p>Card</p>\n',
    }), 'components/TheCard.vue'],
    ['a component in a folder that nuxt.config names', nuxt({ 'nuxt.config.ts': "export default defineNuxtConfig({ components: ['~/lib'] });\n" })],
    ['a Nuxt plugin', nuxt({ 'plugins/a.ts': SEEN })],
    ['a component that a Vite plugin imports by itself', next({ 'package.json': '{"devDependencies":{"next":"16","unplugin-vue-components":"1"}}' })],
    ['a SvelteKit layout on the server', svelte({ 'src/routes/+layout.server.ts': '', 'src/routes/hidden/+page.server.ts': "import '$lib/used';\n" }), 'src/lib/used.ts'],
    ['SvelteKit hooks', svelte({ 'src/hooks.server.ts': "import './lib/used';\n" }), 'src/lib/used.ts'],
    ['a SvelteKit endpoint', svelte({ 'src/routes/api/+server.ts': "import '$lib/used';\n" }), 'src/lib/used.ts'],
    ['a Markdown page of SvelteKit', svelte({ 'src/routes/hidden/+page.md': "<script>\n  import '$lib/used';\n</script>\n# Hidden\n" }), 'src/lib/used.ts'],
    ['a script of a Svelte component', svelte({ 'src/routes/hidden/+page.svelte': '<script src="../../lib/used.ts"></script>\n' }), 'src/lib/used.ts'],
    ['a helper beside the pages that an endpoint uses', next({
      'app/api/a/route.ts': "import '../../db';\n",
      'app/db.ts': "import '../lib/used';\n",
    })],
    ['the shell around the pages of a Vite app', {
      'src/pages/seen.tsx': SEEN,
      'src/pages/hidden.tsx': page('hidden'),
      'src/lib/used.ts': '',
      'src/main.tsx': "import App from './App';\n",
      'src/App.tsx': "import './lib/used';\nimport Hidden from './pages/hidden';\n",
    }, 'src/lib/used.ts'],
  ];

  it.each(cases)('%s', async (_what, files, file = 'lib/used.ts') => {
    rmSync(join(dir, 'app'), { recursive: true });
    commit(files);
    git('checkout', '--quiet', '-b', 'feature');
    commit({ [file]: `${files[file]}\n/* new */\n` });
    expect(await checkedRoutes('/seen', '/hidden')).toEqual(['/seen', '/hidden']);
  });

  it('a package of the same repository', async () => {
    rmSync(join(dir, 'app'), { recursive: true });
    commit(Object.fromEntries(Object.entries({
      ...next({
        'app/seen/page.tsx': "import '../../../../packages/tokens/a';\n",
        'app/hidden/page.tsx': "import '@acme/ui';\n",
      }),
      '../../packages/ui/index.ts': "import '@acme/tokens';\n",
      '../../packages/tokens/a.ts': '',
    }).map(([path, text]) => [join('apps/web', path), text])));
    mkdirSync(join(dir, 'node_modules/@acme'), { recursive: true });
    symlinkSync(join(dir, 'packages/ui'), join(dir, 'node_modules/@acme/ui'));
    git('checkout', '--quiet', '-b', 'feature');
    commit({ 'packages/tokens/a.ts': 'new' });
    const top = dir;
    dir = join(top, 'apps/web');
    try {
      expect(await checkedRoutes('/seen', '/hidden')).toEqual(['/seen', '/hidden']);
    } finally {
      dir = top;
    }
  });

  it.each([
    ['a redirect', "import { redirect } from 'next/navigation';\nexport default () => redirect('/seen');\n"],
    ['a redirect with another name', "import { redirect as leave } from 'next/navigation';\nexport default () => leave('/seen');\n"],
    ['the router that next/router exports', "import Router from 'next/router';\nuseEffect(() => { Router.push('/seen'); }, []);\n"],
    ['the same under another name', "import { default as go } from 'next/router';\nuseEffect(() => { go.replace('/seen'); }, []);\n"],
    ['a router in an effect', "const router = useRouter();\nuseEffect(() => router.replace('/seen'), [router]);\n"],
    ['the text of the other page', 'export default async () => (await fetch(`${process.env.URL}/seen`)).text();\n'],
  ])('a page that shows another one through %s', async (_name, code) => {
    commit({
      'app/seen/page.tsx': "import '../../lib/used';\n",
      'app/other/page.tsx': page('other'),
      'app/hidden/page.tsx': code,
      'lib/used.ts': '',
    });
    git('checkout', '--quiet', '-b', 'feature');
    commit({ 'lib/used.ts': 'new' });
    expect(await checkedRoutes('/seen', '/hidden', '/other')).toEqual(['/seen', '/hidden']);
  });

  it.each([
    ['a frame with an address from data', '<iframe src={demo.url} />', '/other'],
    ['a frame with an address that code puts together', '<iframe src={`/${name}`} />', '/other'],
    ['an embed', '<embed src={demo.url} />', '/other'],
    ['an object', '<object data={demo.url} />', '/other'],
    ['text from an address that comes from a helper', '{await (await fetch(urlOf(demo))).text()}', '/other'],
  ])('%s, which can be any page', async (_name, code) => {
    commit({
      'app/seen/page.tsx': "import '../../lib/used';\n",
      'app/other/page.tsx': page('other'),
      'app/hidden/page.tsx': `export default async () => <p>${code}</p>;\n`,
      'lib/used.ts': '',
    });
    git('checkout', '--quiet', '-b', 'feature');
    commit({ 'lib/used.ts': 'new' });
    expect(await checkedRoutes('/seen', '/hidden', '/other')).toEqual(['/seen', '/hidden']);
  });

  /** `@acme/auth` stands for a package such as Clerk, whose `protect()` can answer with the sign-in page. */
  it.each([
    ['a call into a package that can redirect', "import { auth } from '@acme/auth/server';\nexport default async () => { await auth.protect(); return null; };\n", ['/seen', '/hidden']],
    ['a component that redirects', "import { RedirectToSignIn } from '@acme/auth';\nexport default () => <RedirectToSignIn />;\n", ['/seen', '/hidden']],
    ['not a component that only shows something', "import { UserButton } from '@acme/auth';\nexport default () => <UserButton />;\n", ['/seen']],
    ['not a package without a way to the framework', "import { format } from 'dates';\nexport default () => <p>{format(1)}</p>;\n", ['/seen']],
  ])('%s', async (_name, code, expected) => {
    commit({
      '.gitignore': 'node_modules\n',
      'app/seen/page.tsx': "import '../../lib/used';\n",
      'app/other/page.tsx': page('other'),
      'app/hidden/page.tsx': code,
      'lib/used.ts': '',
    });
    write({
      'node_modules/@acme/auth/package.json': '{"name":"@acme/auth","peerDependencies":{"next":"*"}}',
      'node_modules/@acme/auth/index.js': "import { redirect } from 'next/navigation';\nexport const auth = { protect: () => redirect(signIn) };\n",
      'node_modules/dates/package.json': '{"name":"dates"}',
      'node_modules/dates/index.js': 'export const format = String;\n',
    });
    git('checkout', '--quiet', '-b', 'feature');
    commit({ 'lib/used.ts': 'new' });
    expect(await checkedRoutes('/seen', '/hidden', '/other')).toEqual(expected);
  });

  it.each([
    ['Tailwind', { 'package.json': '{"dependencies":{"next":"16"},"devDependencies":{"tailwindcss":"4"}}' }],
    ['Tailwind that only PostCSS names', { 'postcss.config.mjs': "export default { plugins: ['@tailwindcss/postcss'] };\n" }],
    ['UnoCSS', { 'package.json': '{"dependencies":{"next":"16"},"devDependencies":{"unocss":"66"}}' }],
    ['Panda', { 'package.json': '{"dependencies":{"next":"16"},"devDependencies":{"@pandacss/dev":"1"}}' }],
    ['WindiCSS', { 'windi.config.ts': 'export default {};\n' }],
  ])('any page, where %s collects the classes of all files', async (_name, files) => {
    commit(files as Record<string, string>);
    git('checkout', '--quiet', '-b', 'feature');
    commit({ 'app/page.tsx': page('new home') });
    expect(await checkedRoutes('/', '/about')).toEqual(['/', '/about']);
  });

  it('whatever a click leads to', async () => {
    git('checkout', '--quiet', '-b', 'feature');
    commit({ 'app/page.tsx': page('new home') });
    const actions: Route['actions'] = [{ type: 'click', selector: 'nav a' }];
    expect(await checkedRoutes('/', '/about')).toEqual(['/']);
    expect(await checkedRoutes('/', { path: '/about', actions })).toEqual(['/', '/about']);
  });

  it('any page, where the routes are written in code', async () => {
    rmSync(join(dir, 'app'), { recursive: true });
    commit({
      'package.json': '{"dependencies":{"react-router-dom":"6","vite":"6"}}',
      'src/pages/seen.tsx': "import '../lib/used';\n",
      'src/pages/hidden.tsx': page('hidden'),
      'src/lib/used.ts': '',
      'src/App.tsx': "import Seen from './pages/seen';\nimport Hidden from './pages/hidden';\n",
    });
    git('checkout', '--quiet', '-b', 'feature');
    commit({ 'src/lib/used.ts': 'new' });
    expect(await checkedRoutes('/seen', '/hidden')).toEqual(['/seen', '/hidden']);
  });

  it('does not make other pages part of a change', async () => {
    rmSync(join(dir, 'app'), { recursive: true });
    commit({
      ...astro({
        'src/pages/hidden.astro': CONTENT,
        'src/content/blog/a.mdx': IN_POST,
        'src/middleware.ts': '',
        'astro.config.mjs': '',
      }),
    });
    git('checkout', '--quiet', '-b', 'feature');
    commit({ 'src/lib/used.ts': 'new' });
    expect(await checkedRoutes('/seen', '/hidden', '/plain')).toEqual(['/seen', '/hidden']);
    commit({ 'src/lib/used.ts': 'export const a = 1;\n', 'src/pages/plain.astro': 'new' });
    expect(await checkedRoutes('/seen', '/hidden', '/plain')).toEqual(['/plain']);
    commit({ 'src/pages/plain.astro': '<p>Plain</p>\n', 'src/content/blog/a.mdx': '# New\n' });
    expect(await checkedRoutes('/seen', '/hidden', '/plain')).toEqual(['/hidden']);
  });
});

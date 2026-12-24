/**
 * One small app per framework, and for every file in it the pages that a change to that file can
 * show on, written down by hand. A page that is missing from the answer is a change nobody sees.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FrontguardConfig } from '../../src/core/types.js';
import { smartFilter } from '../../src/graph/filter.js';
import { createTempDir, writeFiles } from '../fixtures/helpers.js';

const ROUTES = ['/', '/about', '/shop', '/posts/hello'];
const ALL = ROUTES;
type Row = [content: string, showsOn: string[]];
type Table = Record<string, Row>;

const uses = (...paths: string[]): string => paths.map((path, i) => `import x${i} from '${path}';\n`).join('');
const jsx = (...paths: string[]): string => `${uses(...paths)}export default function Page() { return <p>Text</p>; }\n`;
const vue = (...paths: string[]): string => `<script setup>\n${uses(...paths)}</script>\n<template><p>Text</p></template>\n`;
const svelte = (...paths: string[]): string => `<script>\n${uses(...paths)}</script>\n<p>Text</p>\n`;
const astro = (...paths: string[]): string => `---\n${uses(...paths)}---\n<p>Text</p>\n`;
const project = (dependencies: object): string => JSON.stringify({ name: 'shop', scripts: { dev: 'x' }, dependencies });

/** What an app has whatever it is made with. */
const COMMON: Table = {
  'public/hero.png': ['png', ALL],
  '.env.production': ['PUBLIC_NAME=Shop\n', ALL],
  'patches/react+19.patch': ['diff\n', ALL],
  'vendor/data.bin': ['1\n', ALL],
  'scripts/seed.ts': ['export {};\n', ALL],
  'tsconfig.json': ['{ "compilerOptions": { "paths": { "~/*": ["./app/*"] } } }', ALL],
  'package-lock.json': ['{}', ALL],
  'README.md': ['# Shop\n', []],
  'LICENSE': ['MIT\n', []],
  'CHANGELOG.md': ['# 1.0\n', []],
  '.github/workflows/ci.yml': ['on: push\n', []],
  'e2e/shop.spec.ts': [uses('@playwright/test'), []],
  'playwright.config.ts': [uses('@playwright/test'), []],
  '.prettierrc': ['{}', []],
};

const APPS: Record<string, Table> = {
  'Next.js, App Router': {
    ...COMMON,
    'package.json': [project({ next: '16', react: '19' }), ALL],
    'next.config.ts': ['export default { reactStrictMode: true };\n', ALL],
    'postcss.config.mjs': ["export default { plugins: ['autoprefixer'] };\n", ALL],
    'app/layout.tsx': [jsx('./globals.css', '../components/Header'), ALL],
    'app/globals.css': ["@import '../styles/tokens.css';\n", ALL],
    'styles/tokens.css': [':root { --ink: #111 }\n', ALL],
    'components/Header.tsx': [jsx('./Icon'), ALL],
    'components/Icon.tsx': [jsx(), ALL],
    'app/page.tsx': [jsx('../components/Card', './home.module.css', '../assets/home.svg'), ['/']],
    'app/home.module.css': ['.a { color: red }\n', ['/']],
    'assets/home.svg': ['<svg/>', ['/']],
    'app/about/page.tsx': [jsx('../../components/Card', '../../data/team.json'), ['/about']],
    'data/team.json': ['[]', ['/about']],
    'components/Card.tsx': [jsx(), ['/', '/about']],
    'app/(store)/layout.tsx': [jsx('../../components/Cart.client'), ['/shop']],
    'app/(store)/shop/page.tsx': [`import { load } from '../../../lib/api.js';\n${jsx()}`, ['/shop']],
    'components/Cart.client.tsx': [jsx(), ['/shop']],
    'lib/api.ts': ['export const load = 1;\n', ['/shop']],
    'app/posts/[slug]/page.tsx': [jsx('../../../lib/posts'), ['/posts/hello']],
    'lib/posts.ts': ['export default [];\n', ['/posts/hello']],
    'app/api/search/route.ts': ["import { rows } from '../../../lib/rows';\nexport const GET = rows;\n", ALL],
    'lib/rows.ts': ['export const rows = 1;\n', ALL],
    'middleware.ts': [`import { NextResponse } from 'next/server';\n${uses('./lib/agent')}export default () => NextResponse.next();\n`, ALL],
    'lib/agent.ts': ['export default 1;\n', ALL],
    'content/news.mdx': ['# News\n', ALL],
    'app/account/[id]/page.tsx': [jsx('../../../components/Card'), ALL],
  },
  'Next.js, with code that reads files': {
    ...COMMON,
    'package.json': [project({ next: '16', react: '19' }), ALL],
    'app/api/terms/route.ts': ["import { readFileSync } from 'node:fs';\nexport const GET = () => readFileSync('SECURITY.md');\n", ALL],
    'SECURITY.md': ['Mail us\n', ALL],
    'scripts/size.mjs': ["import { readFileSync } from 'node:fs';\nconsole.log(readFileSync('styles/print.css').length);\n", ALL],
    'styles/print.css': ['a {}\n', ALL],
    'app/layout.tsx': [jsx(), ALL],
    'app/page.tsx': [jsx('../components/Card', './home.module.css'), ['/']],
    'app/about/page.tsx': [jsx('../../components/Card', '../../data/team.json'), ['/about']],
    'app/shop/page.tsx': [jsx(), ['/shop']],
    'app/posts/[slug]/page.tsx': [jsx(), ['/posts/hello']],
    // Nothing that reads files names this kind of file or its folder.
    'components/Card.tsx': [jsx(), ['/', '/about']],
    // The script reads a .css file, and data can be anything that it reads.
    'app/home.module.css': ['a {}\n', ALL],
    'data/team.json': ['[]', ALL],
  },
  'Next.js, Pages Router': {
    ...COMMON,
    'package.json': [project({ next: '16', react: '19' }), ALL],
    'next.config.js': ['module.exports = {};\n', ALL],
    'pages/_app.tsx': [jsx('../styles/base.css', '../components/Header'), ALL],
    'pages/_document.tsx': [jsx(), ALL],
    'styles/base.css': ['a {}\n', ALL],
    'components/Header.tsx': [jsx(), ALL],
    'pages/index.tsx': [jsx('../components/Card', '../styles/home.module.scss'), ['/']],
    'styles/home.module.scss': ["@use './mixins';\n", ['/']],
    'styles/_mixins.scss': ['$a: 1;\n', ['/']],
    // The code of /shop opens /about, and no text tells whether a click or the page itself does that.
    'pages/about.tsx': [jsx('../components/Card', '../data/team.json'), ['/about', '/shop']],
    'data/team.json': ['[]', ['/about', '/shop']],
    'components/Card.tsx': [jsx(), ['/', '/about', '/shop']],
    'pages/shop/index.tsx': [jsx('../../components/Buy'), ['/shop']],
    'components/Buy.tsx': [`import { useRouter } from 'next/router';\nexport default function Buy() { const router = useRouter(); return <b onClick={() => router.push('/about')} />; }\n`, ['/shop']],
    'pages/posts/[slug].tsx': [jsx(), ['/posts/hello']],
    'pages/api/search.ts': [uses('../../lib/rows'), ALL],
    'lib/rows.ts': ['export default 1;\n', ALL],
  },
  SvelteKit: {
    ...COMMON,
    'package.json': [project({ '@sveltejs/kit': '2', svelte: '5' }), ALL],
    'svelte.config.js': ['export default { kit: {} };\n', ALL],
    'vite.config.ts': ["import { sveltekit } from '@sveltejs/kit/vite';\nexport default { plugins: [sveltekit()] };\n", ALL],
    'src/app.html': ['<div>%sveltekit.body%</div>\n', ALL],
    'static/hero.png': ['png', ALL],
    'src/hooks.server.ts': [`${uses('$lib/session')}export const handle = 1;\n`, ALL],
    'src/lib/session.ts': ['export default 1;\n', ALL],
    'src/routes/+layout.svelte': [svelte('$lib/Header.svelte', '../base.css'), ALL],
    'src/base.css': ['a {}\n', ALL],
    'src/lib/Header.svelte': [svelte(), ALL],
    'src/routes/+page.svelte': [svelte('$lib/Card.svelte'), ['/']],
    'src/routes/about/+page.svelte': [svelte('$lib/Card.svelte'), ['/about']],
    'src/routes/about/+page.server.ts': [uses('$lib/server/team'), ['/about']],
    'src/lib/server/team.ts': ['export default 1;\n', ['/about']],
    'src/lib/Card.svelte': [svelte(), ['/', '/about']],
    'src/routes/(store)/+layout.svelte': [svelte('$lib/Cart.svelte'), ['/shop']],
    'src/routes/(store)/shop/+page.svelte': [svelte(), ['/shop']],
    'src/lib/Cart.svelte': [svelte(), ['/shop']],
    'src/routes/posts/[slug]/+page.svelte': [svelte(), ['/posts/hello']],
    'src/routes/api/+server.ts': [uses('$lib/rows'), ALL],
    'src/lib/rows.ts': ['export default 1;\n', ALL],
  },
  Astro: {
    ...COMMON,
    'package.json': [project({ astro: '5' }), ALL],
    'astro.config.mjs': ["import { defineConfig } from 'astro/config';\nexport default defineConfig({});\n", ALL],
    'src/pages/index.astro': [astro('../layouts/Base.astro', '../components/Card.astro'), ['/']],
    'src/pages/about.astro': [`${astro('../layouts/Base.astro', '../components/Card.astro')}<script src="../scripts/menu.ts"></script>\n`, ['/about']],
    'src/scripts/menu.ts': ['export {};\n', ['/about']],
    'src/layouts/Base.astro': [astro('../styles/base.css'), ['/', '/about']],
    'src/styles/base.css': ['a {}\n', ['/', '/about']],
    'src/components/Card.astro': [astro(), ['/', '/about']],
    'src/pages/shop.astro': ['<link rel="stylesheet" href="/src/styles/shop.css">\n', ['/shop']],
    'src/styles/shop.css': ['a {}\n', ALL],
    'src/pages/posts/[slug].astro': ["---\nimport { getCollection } from 'astro:content';\n---\n", ['/posts/hello']],
    'src/content/posts/hello.md': ['# Hello\n', ['/posts/hello']],
    'src/pages/feed.json.ts': [uses('../lib/rows'), ALL],
    'src/lib/rows.ts': ['export default 1;\n', ALL],
  },
  Remix: {
    ...COMMON,
    'package.json': [project({ '@remix-run/dev': '2', '@remix-run/react': '2' }), ALL],
    'vite.config.ts': ["import { vitePlugin as remix } from '@remix-run/dev';\nexport default { plugins: [remix()] };\n", ALL],
    'app/root.tsx': [jsx('~/components/Header', './base.css'), ALL],
    'app/base.css': ['a {}\n', ALL],
    'app/entry.server.tsx': [jsx('./lib/agent'), ALL],
    'app/lib/agent.ts': ['export default 1;\n', ALL],
    'app/components/Header.tsx': [jsx(), ALL],
    'app/routes/_index.tsx': [jsx('~/components/Card'), ['/']],
    'app/routes/about.tsx': [jsx('~/components/Card', '../data/team.json'), ['/about']],
    'app/data/team.json': ['[]', ['/about']],
    'app/components/Card.tsx': [jsx(), ['/', '/about']],
    'app/routes/_store.tsx': [jsx('~/components/Cart'), ['/shop']],
    'app/routes/_store.shop.tsx': [jsx(), ['/shop']],
    'app/components/Cart.tsx': [jsx(), ['/shop']],
    'app/routes/posts.$slug.tsx': [jsx(), ['/posts/hello']],
    'app/routes/api.search.ts': [`${uses('~/lib/rows')}export const loader = () => x0;\n`, ALL],
    'app/lib/rows.ts': ['export default 1;\n', ALL],
  },
  Nuxt: {
    ...COMMON,
    'package.json': [project({ nuxt: '3' }), ALL],
    'nuxt.config.ts': ["export default defineNuxtConfig({ css: ['~/assets/base.css'] });\n", ALL],
    'app.vue': [vue(), ALL],
    'assets/base.css': ['a {}\n', ALL],
    'layouts/default.vue': [vue(), ALL],
    'components/Card.vue': [vue(), ALL],
    'composables/useCart.ts': ['export default 1;\n', ALL],
    'plugins/time.ts': ['export default defineNuxtPlugin(() => {});\n', ALL],
    'server/api/search.ts': ['export default 1;\n', ALL],
    'pages/index.vue': [vue('../components/Card.vue'), ['/']],
    'pages/about.vue': [vue(), ['/about']],
    'pages/shop.vue': [vue(), ['/shop']],
    'pages/posts/[slug].vue': [vue(), ['/posts/hello']],
  },
  'Nuxt 4': {
    ...COMMON,
    'package.json': [project({ nuxt: '4' }), ALL],
    'nuxt.config.ts': ["export default defineNuxtConfig({ css: ['~/assets/base.css'] });\n", ALL],
    'app/app.vue': [vue(), ALL],
    'app/assets/base.css': ['a {}\n', ALL],
    'app/layouts/default.vue': [vue(), ALL],
    'app/components/Card.vue': [vue(), ALL],
    'app/composables/useCart.ts': ['export default 1;\n', ALL],
    'app/plugins/time.ts': ['export default defineNuxtPlugin(() => {});\n', ALL],
    'app/middleware/auth.global.ts': ['export default defineNuxtRouteMiddleware(() => {});\n', ALL],
    'shared/prices.ts': ['export default 1;\n', ALL],
    'server/api/search.ts': ['export default 1;\n', ALL],
    'app/pages/index.vue': [vue('../components/Card.vue'), ['/']],
    'app/pages/about.vue': [vue(), ['/about']],
    'app/pages/shop.vue': [vue(), ['/shop']],
    'app/pages/posts/[slug].vue': [vue(), ['/posts/hello']],
  },
  'Nuxt with a srcDir': {
    ...COMMON,
    'package.json': [project({ nuxt: '3' }), ALL],
    'nuxt.config.ts': ["export default defineNuxtConfig({ srcDir: 'client/' });\n", ALL],
    'client/app.vue': [vue(), ALL],
    'client/layouts/default.vue': [vue(), ALL],
    'client/components/Card.vue': [vue(), ALL],
    'client/pages/index.vue': [vue(), ['/']],
    'client/pages/about.vue': [vue(), ['/about']],
    'client/pages/shop.vue': [vue(), ['/shop']],
    'client/pages/posts/[slug].vue': [vue(), ['/posts/hello']],
  },
};

describe.each(Object.entries(APPS))('%s', (_name, table) => {
  let dir: string;
  let cleanup: () => void;
  const previous = process.cwd();
  /** A page that changes together with the file, as in most pull requests. */
  const [ownPage] = Object.entries(table).find(([path, [, shows]]) => shows.length === 1 && shows[0] === '/posts/hello' && path.includes('slug'))!;

  beforeAll(() => {
    ({ dir, cleanup } = createTempDir());
    writeFiles(dir, Object.fromEntries(Object.entries(table).map(([path, [content]]) => [path, content])));
    const git = (...args: string[]): void => void execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
    git('init', '--quiet', '--initial-branch=main');
    git('add', '-A');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'app');
    git('checkout', '--quiet', '-b', 'feature');
    process.chdir(dir);
  });
  afterAll(() => {
    process.chdir(previous);
    cleanup();
  });

  async function checkedAfter(...changed: string[]): Promise<string[]> {
    const before = changed.map((path) => (existsSync(join(dir, path)) ? readFileSync(join(dir, path)) : null));
    changed.forEach((path) => writeFiles(dir, { [path]: `${table[path]?.[0] ?? 'new'}\n` }));
    try {
      const result = await smartFilter(ROUTES.map((path) => ({ path })), { onlyChanged: true, baseUrl: 'http://localhost:3000' } as FrontguardConfig);
      return result.filtered.map(({ path }) => path);
    } finally {
      changed.forEach((path, i) => (before[i] ? writeFileSync(join(dir, path), before[i]) : rmSync(join(dir, path))));
    }
  }

  it.each(Object.entries(table).map(([path, [, shows]]) => [path, shows] as const))('%s', async (path, shows) => {
    const withPage = ROUTES.filter((route) => shows.includes(route) || route === '/posts/hello');
    if (path !== ownPage) expect(await checkedAfter(path, ownPage)).toEqual(withPage);
    // Without a change that shows, there is nothing to choose by.
    expect(await checkedAfter(path)).toEqual(shows.length === 0 ? ALL : shows);
  });

  it('checks every page after a change to a file that nobody knows, wherever it is', async () => {
    // Astro reads all of src/content, so what is there belongs to the pages that ask for it.
    const folders = [...new Set(Object.keys(table).map((path) => dirname(path)).filter((path) => !/^(?:\.github|e2e|src\/content)/.test(path)))];
    const names = ['zig.wgsl', 'model.onnx', '.hidden', 'Makefile', 'words.po', 'a.b.c', 'new.ts', 'new.css', 'new.json', 'notes.txt'];
    for (const [i, name] of names.entries()) {
      for (const folder of [folders[(i * 7) % folders.length]!, `${folders[(i * 3) % folders.length]!}/unheard-of`]) {
        const path = join(folder, name);
        expect(await checkedAfter(path, ownPage), path).toEqual(ALL);
      }
    }
  });
});

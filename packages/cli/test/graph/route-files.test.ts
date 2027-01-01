/** Which source files stand behind a route, by each framework's own naming rules. */
import { afterEach, describe, expect, it } from 'vitest';
import { mapRoutesToFiles } from '../../src/graph/resolver.js';
import { createTempDir, writeFiles } from '../fixtures/helpers.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function filesFor(route: string, files: string[], baseUrl?: string): string[] {
  const { dir, cleanup } = createTempDir();
  cleanups.push(cleanup);
  writeFiles(dir, Object.fromEntries(files.map((file) => [file, 'export default 1;\n'])));
  return mapRoutesToFiles([{ path: route }], dir, baseUrl)
    .get(route)!
    .map((file) => file.slice(dir.length + 1).replace(/\\/g, '/'))
    .sort();
}

describe('an app under a path, as with basePath in Next.js', () => {
  const files = ['app/layout.tsx', 'app/cart/page.tsx', 'app/about/page.tsx'];
  it.each(['/cart', '/shop/cart'])('finds the page of %s', (route) => {
    expect(filesFor(route, files, 'http://localhost:3000/shop/')).toEqual(['app/cart/page.tsx', 'app/layout.tsx']);
  });

  it('finds a page in a folder with the name of the path', () => {
    expect(filesFor('/cart', ['app/shop/cart/page.tsx'], 'http://localhost:3000/shop')).toEqual(['app/shop/cart/page.tsx']);
  });
});

describe('Next.js App Router', () => {
  it('sees through route groups', () => {
    expect(filesFor('/cart', ['app/layout.tsx', 'app/page.tsx', 'app/(shop)/layout.tsx', 'app/(shop)/cart/page.tsx'])).toEqual([
      'app/(shop)/cart/page.tsx',
      'app/(shop)/layout.tsx',
      'app/layout.tsx',
    ]);
  });

  it.each([
    ['/blog/hello', 'app/blog/[slug]/page.tsx'],
    ['/docs/a/b', 'app/docs/[...path]/page.tsx'],
    ['/shop', 'app/shop/[[...filter]]/page.tsx'],
    ['/shop/red/xl', 'app/shop/[[...filter]]/page.tsx'],
    ['/caf%C3%A9', 'app/café/page.mdx'],
  ])('finds the page of %s', (route, page) => {
    expect(filesFor(route, ['app/layout.tsx', page])).toEqual(['app/layout.tsx', page].sort());
  });

  it('collects the layouts and templates on the way to a nested page', () => {
    expect(
      filesFor('/shop/cart', [
        'app/layout.tsx',
        'app/shop/layout.tsx',
        'app/shop/template.tsx',
        'app/shop/cart/page.tsx',
        'app/shop/cart/loading.tsx',
        'app/account/layout.tsx',
      ]),
    ).toEqual([
      'app/layout.tsx',
      'app/shop/cart/loading.tsx',
      'app/shop/cart/page.tsx',
      'app/shop/layout.tsx',
      'app/shop/template.tsx',
    ]);
  });

  it('includes parallel routes, but does not take one for the page', () => {
    const files = ['app/layout.tsx', 'app/@side/default.tsx', 'app/@side/team/page.tsx'];
    expect(filesFor('/team', [...files, 'app/team/page.tsx'])).toEqual([...files, 'app/team/page.tsx'].sort());
    expect(filesFor('/team', files)).toEqual([]);
  });

  it('leaves a route unknown when only a layout was found', () => {
    expect(filesFor('/pricing', ['app/layout.tsx', 'app/page.tsx'])).toEqual([]);
  });
});

describe('other routers', () => {
  it('finds SvelteKit groups, parameters and layouts', () => {
    const files = [
      'src/routes/+layout.svelte',
      'src/routes/(app)/+layout.server.ts',
      'src/routes/(app)/blog/[slug]/+page.svelte',
      'src/routes/(app)/blog/[slug]/+page.ts',
      'src/routes/about/+page@.svelte',
    ];
    expect(filesFor('/blog/hello', files)).toEqual(files.slice(0, 4).sort());
    expect(filesFor('/about', files)).toEqual(['src/routes/+layout.svelte', 'src/routes/about/+page@.svelte']);
  });

  it('finds Next.js Pages Router parameters', () => {
    const files = ['pages/_app.tsx', 'pages/posts/[id].tsx', 'pages/docs/[...path].tsx', 'pages/index.tsx'];
    expect(filesFor('/posts/7', files)).toEqual(['pages/_app.tsx', 'pages/posts/[id].tsx']);
    expect(filesFor('/docs/a/b', files)).toEqual(['pages/_app.tsx', 'pages/docs/[...path].tsx']);
  });

  it('finds Nuxt parent pages and every layout a page may name', () => {
    const files = ['nuxt.config.ts', 'pages/users.vue', 'pages/users/[id].vue', 'layouts/admin.vue', 'app.vue'];
    expect(filesFor('/users/7', files)).toEqual(['app.vue', 'layouts/admin.vue', 'pages/users.vue', 'pages/users/[id].vue']);
  });

  it('finds Remix parameters, pathless layouts, folder routes and a trailing underscore', () => {
    const files = [
      'app/root.tsx',
      'app/routes/_auth.tsx',
      'app/routes/_auth.login.tsx',
      'app/routes/blog.tsx',
      'app/routes/blog.$slug.tsx',
      'app/routes/about/route.tsx',
      'app/routes/about/helpers.tsx',
      'app/routes/concerts.tsx',
      'app/routes/concerts_.mine.tsx',
    ];
    expect(filesFor('/login', files)).toEqual(['app/root.tsx', 'app/routes/_auth.login.tsx', 'app/routes/_auth.tsx']);
    expect(filesFor('/blog/hi', files)).toEqual(['app/root.tsx', 'app/routes/blog.$slug.tsx', 'app/routes/blog.tsx']);
    expect(filesFor('/about', files)).toEqual(['app/root.tsx', 'app/routes/about/route.tsx']);
    expect(filesFor('/concerts/mine', files)).toEqual(['app/root.tsx', 'app/routes/concerts_.mine.tsx']);
    expect(filesFor('/', files)).toEqual([]);
  });
});

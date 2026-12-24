import { describe, it, expect, afterEach } from 'vitest';
import { discoverRoutesFromFilesystem } from '../../src/discovery/filesystem.js';
import { createTempDir, writeFiles } from '../fixtures/helpers.js';

describe('discoverRoutesFromFilesystem', () => {
  let tempDir: string;
  let cleanup: () => void;

  afterEach(() => {
    cleanup?.();
  });

  it('discovers Next.js App Router routes', () => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, {
      'next.config.js': 'module.exports = {};',
      'app/layout.tsx': 'export default function Layout({ children }) { return children; }',
      'app/page.tsx': 'export default function Home() { return <div>Home</div>; }',
      'app/checkout/page.tsx': 'export default function Checkout() { return <div>Checkout</div>; }',
      'app/about/page.tsx': 'export default function About() { return <div>About</div>; }',
    });

    const routes = discoverRoutesFromFilesystem(tempDir);

    expect(routes).not.toBeNull();
    const paths = routes!.map((r) => r.path);
    expect(paths).toContain('/checkout');
    expect(paths).toContain('/about');
    expect(paths).toContain('/');

    // All routes should have discoveredVia = 'filesystem'
    for (const route of routes!) {
      expect(route.discoveredVia).toBe('filesystem');
    }
  });

  // Most apps need no config file. `frontguard init` knew these, and discovery did not (R-335).
  it.each([
    ['next', { 'app/page.tsx': '', 'app/docs/page.tsx': '' }],
    ['next', { 'src/pages/index.tsx': '', 'src/pages/docs.tsx': '' }],
    ['nuxt', { 'pages/index.vue': '', 'pages/docs.vue': '' }],
    ['@sveltejs/kit', { 'src/routes/+page.svelte': '', 'src/routes/docs/+page.svelte': '' }],
    ['@remix-run/react', { 'app/routes/_index.tsx': '', 'app/routes/docs.tsx': '' }],
  ])('finds the routes of an app that only names %s in package.json', (dependency, files) => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, { 'package.json': JSON.stringify({ dependencies: { [dependency]: '1.0.0' } }), ...files });
    expect(discoverRoutesFromFilesystem(tempDir)?.map((route) => route.path).sort()).toEqual(['/', '/docs']);
  });

  it('discovers Next.js Pages Router routes', () => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, {
      'next.config.js': 'module.exports = {};',
      'pages/index.tsx': 'export default function Home() {}',
      'pages/about.tsx': 'export default function About() {}',
      'pages/contact.tsx': 'export default function Contact() {}',
    });

    const routes = discoverRoutesFromFilesystem(tempDir);

    expect(routes).not.toBeNull();
    const paths = routes!.map((r) => r.path);
    expect(paths).toContain('/about');
    expect(paths).toContain('/contact');
    expect(paths).toContain('/');
  });

  it.each([
    [
      'Next.js App Router folders with a common code name',
      {
        'next.config.js': '',
        'app/page.tsx': '',
        'app/docs/api/page.tsx': '',
        'app/docs/hooks/page.tsx': '',
        'app/components/page.tsx': '',
        'app/components/Button.tsx': '',
        'app/_lib/page.tsx': '',
        'app/api/users/route.ts': '',
      },
      ['/', '/components', '/docs/api', '/docs/hooks'],
    ],
    [
      'Next.js pages below docs/api, but not the API itself',
      { 'next.config.js': '', 'pages/index.tsx': '', 'pages/api/users.ts': '', 'pages/docs/api/index.tsx': '' },
      ['/', '/docs/api'],
    ],
    [
      'Remix folder routes, their helpers and a trailing underscore',
      {
        'app/routes/_index.tsx': '',
        'app/routes/about/route.tsx': '',
        'app/routes/about/helpers.tsx': '',
        'app/routes/about/parts/logo.tsx': '',
        'app/routes/app.projects/route.tsx': '',
        'app/routes/concerts_.mine.tsx': '',
        'app/routes/concerts.$id.tsx': '',
        'app/routes/blog/new.tsx': '',
      },
      ['/', '/about', '/app/projects', '/blog/new', '/concerts/mine'],
    ],
    [
      'SvelteKit pages with another layout',
      {
        'svelte.config.js': '',
        'src/routes/+page.svelte': '',
        'src/routes/login/+page@.svelte': '',
        'src/routes/(app)/admin/+page@(app).svelte': '',
        'src/routes/docs/lib/+page.svelte': '',
        'src/routes/api/users/+server.ts': '',
      },
      ['/', '/admin', '/docs/lib', '/login'],
    ],
    [
      'the pages of both Next.js routers',
      {
        'next.config.js': '',
        'app/layout.tsx': '',
        'app/page.tsx': '',
        'app/shop/page.tsx': '',
        'pages/_app.tsx': '',
        'pages/about.tsx': '',
        'pages/shop.tsx': '',
      },
      ['/', '/about', '/shop'],
    ],
    [
      'Next.js pages when every root layout is in a group',
      { 'next.config.js': '', 'app/(site)/layout.tsx': '', 'app/(site)/news/page.tsx': '', 'pages/old.tsx': '' },
      ['/', '/news', '/old'],
    ],
    [
      'Next.js pages only at the top when both places have some',
      { 'next.config.js': '', 'app/page.tsx': '', 'src/app/lost/page.tsx': '', 'src/pages/old.tsx': '' },
      ['/'],
    ],
    [
      'no Next.js pages in src when only pages/ is at the top',
      { 'next.config.js': '', 'pages/index.tsx': '', 'src/app/lost/page.tsx': '' },
      ['/'],
    ],
    [
      'no Markdown among Next.js pages',
      { 'next.config.js': '', 'app/page.tsx': '', 'app/notes/page.mdx': '', 'pages/readme.md': '', 'pages/about.jsx': '' },
      ['/', '/about'],
    ],
    [
      'the Next.js pages that pageExtensions names',
      {
        'next.config.mjs': "export default { pageExtensions: ['page.tsx', 'mdx'] };\n",
        'pages/index.page.tsx': '',
        'pages/about.page.tsx': '',
        'pages/helper.tsx': '',
        'pages/notes.mdx': '',
      },
      ['/', '/about', '/notes'],
    ],
    [
      'the pages of Nuxt 4',
      { 'nuxt.config.ts': 'export default {}', 'app/app.vue': '', 'app/pages/index.vue': '', 'app/pages/about.vue': '' },
      ['/', '/about'],
    ],
    [
      'the pages of Nuxt in the folder that srcDir names',
      { 'nuxt.config.ts': "export default { srcDir: 'client/' }", 'client/pages/index.vue': '', 'client/pages/about.vue': '', 'pages/lost.vue': '' },
      ['/', '/about'],
    ],
    [
      'React Router routes that follow the file names',
      {
        'app/routes.ts': "import { flatRoutes } from '@react-router/fs-routes';\nexport default flatRoutes();\n",
        'app/routes/_index.tsx': '',
        'app/routes/about.tsx': '',
      },
      ['/', '/about'],
    ],
  ])('finds %s', (_name, files, expected) => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, files as unknown as Record<string, string>);
    expect(discoverRoutesFromFilesystem(tempDir)!.map((r) => r.path).sort()).toEqual(expected);
  });

  it('invents no routes from file names when app/routes.ts lists them', () => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, {
      'app/routes.ts': "import { index, route } from '@react-router/dev/routes';\nexport default [index('routes/home.tsx'), route('us', 'routes/about.tsx')];\n",
      'app/routes/home.tsx': '',
      'app/routes/about.tsx': '',
    });
    expect(discoverRoutesFromFilesystem(tempDir)).toBeNull();
  });

  it('invents no routes when pageExtensions is made up as the config runs', () => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, { 'next.config.mjs': 'export default { pageExtensions: extensions() };\n', 'pages/index.tsx': '' });
    expect(discoverRoutesFromFilesystem(tempDir)).toBeNull();
  });

  it('returns null when no framework is detected', () => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, {
      'index.html': '<html><body>Hello</body></html>',
      'style.css': 'body { color: red; }',
    });

    const routes = discoverRoutesFromFilesystem(tempDir);
    expect(routes).toBeNull();
  });

  it('skips dynamic segments like [id]', () => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, {
      'next.config.js': 'module.exports = {};',
      'app/layout.tsx': 'export default function Layout({ children }) { return children; }',
      'app/page.tsx': 'export default function Home() {}',
      'app/products/page.tsx': 'export default function Products() {}',
      'app/products/[id]/page.tsx': 'export default function Product() {}',
      'app/blog/[...slug]/page.tsx': 'export default function Blog() {}',
    });

    const routes = discoverRoutesFromFilesystem(tempDir);

    expect(routes).not.toBeNull();
    const paths = routes!.map((r) => r.path);

    // Static routes should be found
    expect(paths).toContain('/products');
    expect(paths).toContain('/');

    // Dynamic segments should NOT be present
    const dynamicRoutes = paths.filter((p) => p.includes('['));
    expect(dynamicRoutes).toHaveLength(0);
  });

  it('skips internal framework files like layout and _app', () => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, {
      'next.config.js': 'module.exports = {};',
      'pages/index.tsx': 'export default function Home() {}',
      'pages/_app.tsx': 'export default function App() {}',
      'pages/_document.tsx': 'export default function Doc() {}',
      'pages/dashboard.tsx': 'export default function Dashboard() {}',
    });

    const routes = discoverRoutesFromFilesystem(tempDir);

    expect(routes).not.toBeNull();
    const paths = routes!.map((r) => r.path);
    expect(paths).toContain('/dashboard');
    expect(paths).toContain('/');

    // _app and _document should not be routes
    const internalRoutes = paths.filter((p) => p.includes('_app') || p.includes('_document'));
    expect(internalRoutes).toHaveLength(0);
  });

  it('discovers routes from src/app for Next.js App Router', () => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, {
      'next.config.js': 'module.exports = {};',
      'src/app/layout.tsx': 'export default function Layout({ children }) { return children; }',
      'src/app/page.tsx': 'export default function Home() {}',
      'src/app/settings/page.tsx': 'export default function Settings() {}',
    });

    const routes = discoverRoutesFromFilesystem(tempDir);

    expect(routes).not.toBeNull();
    const paths = routes!.map((r) => r.path);
    expect(paths).toContain('/');
    expect(paths).toContain('/settings');
  });

  it('returns root route even if no page file exists at root', () => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, {
      'next.config.js': 'module.exports = {};',
      'app/layout.tsx': 'export default function Layout({ children }) { return children; }',
      'app/pricing/page.tsx': 'export default function Pricing() {}',
    });

    const routes = discoverRoutesFromFilesystem(tempDir);

    expect(routes).not.toBeNull();
    const paths = routes!.map((r) => r.path);
    // Root route should be auto-added
    expect(paths).toContain('/');
    expect(paths).toContain('/pricing');
  });

  it('maps root app/page.tsx to "/" without generating "/page"', () => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, {
      'next.config.js': 'module.exports = {};',
      'app/layout.tsx': 'export default function Layout({ children }) { return children; }',
      'app/page.tsx': 'export default function Home() { return <div>Home</div>; }',
    });

    const routes = discoverRoutesFromFilesystem(tempDir);
    expect(routes).not.toBeNull();
    const paths = routes!.map((r) => r.path);
    expect(paths).toEqual(['/']);
    expect(paths).not.toContain('/page');
  });

  it('strips route groups and ignores parallel route slots and intercepting routes in Next.js App Router', () => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, {
      'next.config.js': 'module.exports = {};',
      'app/layout.tsx': 'export default function Layout({ children }) { return children; }',
      'app/(marketing)/page.tsx': 'export default function Home() {}',
      'app/(marketing)/pricing/page.tsx': 'export default function Pricing() {}',
      'app/@modal/login/page.tsx': 'export default function ModalLogin() {}',
      'app/feed/(..)photo/page.tsx': 'export default function InterceptedPhoto() {}',
    });

    const routes = discoverRoutesFromFilesystem(tempDir);
    expect(routes).not.toBeNull();
    const paths = routes!.map((r) => r.path);
    expect(paths).toContain('/');
    expect(paths).toContain('/pricing');
    expect(paths).not.toContain('/(marketing)/pricing');
    expect(paths).not.toContain('/@modal/login');
    expect(paths).not.toContain('/login');
    expect(paths).not.toContain('/feed/(..)photo');
    expect(paths).not.toContain('/feed/photo');
  });

  it('handles Remix _index, nested _index, and pathless layout prefixes', () => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, {
      'remix.config.js': 'module.exports = {};',
      'app/routes/_index.tsx': 'export default function Index() {}',
      'app/routes/dashboard._index.tsx': 'export default function DashboardIndex() {}',
      'app/routes/_auth.login.tsx': 'export default function Login() {}',
      'app/routes/_auth.tsx': 'export default function AuthLayout() {}',
    });

    const routes = discoverRoutesFromFilesystem(tempDir);
    expect(routes).not.toBeNull();
    const paths = routes!.map((r) => r.path);
    expect(paths).toContain('/');
    expect(paths).toContain('/dashboard');
    expect(paths).toContain('/login');
    expect(paths).not.toContain('/_index');
    expect(paths).not.toContain('/dashboard/_index');
    expect(paths).not.toContain('/_auth/login');
    expect(paths).not.toContain('/_auth');
  });
});


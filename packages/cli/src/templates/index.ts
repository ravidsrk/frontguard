/**
 * Framework templates for `frontguard init`.
 *
 * Each template carries the metadata needed to generate a sensible starter
 * config: the default dev-server port, the typical dev command, and a set of
 * routes that are likely to exist in a fresh project of that framework.
 *
 * @module templates
 */

/** Rich metadata describing a detected framework. */
export interface FrameworkInfo {
  /** Canonical framework name (e.g. `'Next.js'`). */
  name: string;
  /** package.json dependencies that identify this framework. */
  dependencyNames: readonly string[];
  /** Its config file, without the ending. */
  configFile?: string;
  /** A folder that has to be there too, when the config file alone does not prove it. */
  configNeeds?: string;
  /** Default dev-server port. */
  defaultPort: number;
  /** Command that starts the dev server. */
  devCommand: string;
  /** Existing package.json scripts that can start this framework in CI. */
  ciScripts: readonly string[];
  /** Routes commonly present in a fresh project. */
  typicalRoutes: string[];
  /** Whether routes are conventionally auto-discoverable (file-system routing). */
  fileSystemRouting: boolean;
  /** One-line note rendered as a comment in the generated config. */
  note: string;
}

/**
 * Framework metadata keyed by the canonical framework name returned by
 * {@link detectFramework}. The `generic` entry is the fallback.
 */
export const FRAMEWORK_TEMPLATES: Record<string, FrameworkInfo> = {
  'Next.js': {
    name: 'Next.js',
    dependencyNames: ['next'],
    configFile: 'next.config',
    defaultPort: 3000,
    devCommand: 'next dev',
    ciScripts: ['dev'],
    typicalRoutes: ['/', '/about'],
    fileSystemRouting: true,
    note: 'Next.js — routes are file-system based (pages/ or app/). Use discover for auto-crawl.',
  },
  Remix: {
    name: 'Remix',
    dependencyNames: ['@remix-run/react', '@remix-run/node', '@remix-run/dev'],
    configFile: 'remix.config',
    defaultPort: 3000,
    devCommand: 'remix dev',
    ciScripts: ['dev'],
    typicalRoutes: ['/', '/about'],
    fileSystemRouting: true,
    note: 'Remix — routes live in app/routes. Use discover for auto-crawl.',
  },
  'React Router': {
    name: 'React Router',
    dependencyNames: ['@react-router/dev'],
    configFile: 'react-router.config',
    defaultPort: 5173,
    devCommand: 'react-router dev',
    ciScripts: ['dev'],
    typicalRoutes: ['/', '/about'],
    fileSystemRouting: true,
    note: 'React Router — routes live in app/routes, or in app/routes.ts. Use discover for auto-crawl.',
  },
  Nuxt: {
    name: 'Nuxt',
    dependencyNames: ['nuxt', 'nuxt3', 'nuxt-nightly', 'nuxt-edge'],
    configFile: 'nuxt.config',
    defaultPort: 3000,
    devCommand: 'nuxt dev',
    ciScripts: ['dev'],
    typicalRoutes: ['/', '/about'],
    fileSystemRouting: true,
    note: 'Nuxt — routes are file-system based (pages/). Use discover for auto-crawl.',
  },
  SvelteKit: {
    name: 'SvelteKit',
    dependencyNames: ['@sveltejs/kit'],
    // Svelte without SvelteKit has the same file.
    configFile: 'svelte.config',
    configNeeds: 'src/routes',
    defaultPort: 5173,
    devCommand: 'vite dev',
    ciScripts: ['dev'],
    typicalRoutes: ['/', '/about'],
    fileSystemRouting: true,
    note: 'SvelteKit — routes live in src/routes. Use discover for auto-crawl.',
  },
  Astro: {
    name: 'Astro',
    dependencyNames: ['astro'],
    configFile: 'astro.config',
    defaultPort: 4321,
    devCommand: 'astro dev',
    ciScripts: ['dev'],
    typicalRoutes: ['/', '/about'],
    fileSystemRouting: true,
    note: 'Astro — routes are file-system based (src/pages).',
  },
  Gatsby: {
    name: 'Gatsby',
    dependencyNames: ['gatsby'],
    configFile: 'gatsby-config',
    defaultPort: 8000,
    devCommand: 'gatsby develop',
    ciScripts: ['develop'],
    typicalRoutes: ['/', '/about'],
    fileSystemRouting: true,
    note: 'Gatsby — routes are file-system based (src/pages).',
  },
  Angular: {
    name: 'Angular',
    dependencyNames: ['@angular/core'],
    defaultPort: 4200,
    devCommand: 'ng serve',
    ciScripts: ['start'],
    typicalRoutes: ['/'],
    fileSystemRouting: false,
    note: 'Angular — define routes explicitly; they are not file-system based.',
  },
  Vite: {
    name: 'Vite',
    dependencyNames: ['vite'],
    defaultPort: 5173,
    devCommand: 'vite',
    ciScripts: ['dev'],
    typicalRoutes: ['/'],
    fileSystemRouting: false,
    note: 'Vite — single-page app; define routes explicitly.',
  },
  'Create React App': {
    name: 'Create React App',
    dependencyNames: ['react-scripts'],
    defaultPort: 3000,
    devCommand: 'react-scripts start',
    ciScripts: ['start'],
    typicalRoutes: ['/'],
    fileSystemRouting: false,
    note: 'Create React App — single-page app; define routes explicitly.',
  },
  generic: {
    name: 'generic',
    dependencyNames: [],
    defaultPort: 3000,
    devCommand: 'npm run dev',
    ciScripts: ['dev', 'start', 'develop'],
    typicalRoutes: ['/', '/about', '/contact'],
    fileSystemRouting: false,
    note: 'No framework detected — using sensible defaults.',
  },
};

/**
 * Returns the {@link FrameworkInfo} for a framework name, falling back to the
 * `generic` template when the name is unknown or `null`.
 */
export function getFrameworkInfo(framework: string | null | undefined): FrameworkInfo {
  if (framework && FRAMEWORK_TEMPLATES[framework]) {
    return FRAMEWORK_TEMPLATES[framework];
  }
  return FRAMEWORK_TEMPLATES.generic;
}

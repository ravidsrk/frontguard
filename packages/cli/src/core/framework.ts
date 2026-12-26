/**
 * Which framework a project uses. `frontguard init`, route discovery and the dependency graph
 * all ask here, or read the same names, so that they cannot disagree.
 *
 * @module core/framework
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseJson } from '../utils/text.js';

interface FrameworkSigns {
  /** Packages in package.json that name it. */
  packages: readonly string[];
  /** Its config file, without the ending. */
  configFile?: string;
  /** A folder that has to be there too, when the config file alone does not prove it. */
  configNeeds?: string;
}

/** What tells a framework, in the order in which they are looked for. What `init` writes for each is in `templates`. */
export const FRAMEWORKS: Readonly<Record<string, FrameworkSigns>> = {
  'Next.js': { packages: ['next'], configFile: 'next.config' },
  Remix: { packages: ['@remix-run/react', '@remix-run/node', '@remix-run/dev'], configFile: 'remix.config' },
  'React Router': { packages: ['@react-router/dev'], configFile: 'react-router.config' },
  Nuxt: { packages: ['nuxt', 'nuxt3', 'nuxt-nightly', 'nuxt-edge'], configFile: 'nuxt.config' },
  // Svelte without SvelteKit has the same file.
  SvelteKit: { packages: ['@sveltejs/kit'], configFile: 'svelte.config', configNeeds: 'src/routes' },
  Astro: { packages: ['astro'], configFile: 'astro.config' },
  Gatsby: { packages: ['gatsby'], configFile: 'gatsby-config' },
  Angular: { packages: ['@angular/core'] },
  Vite: { packages: ['vite'] },
  'Create React App': { packages: ['react-scripts'] },
};

const CONFIG_EXTENSIONS = ['ts', 'js', 'mjs', 'cjs', 'mts'];

/** The packages that `package.json` names. None when there is no file, or when it is broken. */
function packagesOf(proj: string): Set<string> {
  try {
    const pkg = parseJson(readFileSync(join(proj, 'package.json'), 'utf-8')) as Record<string, unknown> | null;
    return new Set([pkg?.dependencies, pkg?.devDependencies].flatMap((deps) => (deps && typeof deps === 'object' ? Object.keys(deps) : [])));
  } catch {
    return new Set();
  }
}

/**
 * Detects the framework of a project by its config file, or else by its packages. Most frameworks
 * need no config file, and in a monorepo the packages can be in another `package.json`.
 *
 * @param projectDir - Absolute or relative path to the project root.
 * @returns The name of the framework in {@link FRAMEWORKS}, or `null` if none is known.
 */
export function detectFramework(projectDir: string): string | null {
  const proj = resolve(projectDir);
  const packages = packagesOf(proj);
  const frameworks = Object.entries(FRAMEWORKS);
  const found =
    frameworks.find(
      ([, { configFile, configNeeds }]) =>
        configFile !== undefined &&
        CONFIG_EXTENSIONS.some((ext) => existsSync(join(proj, `${configFile}.${ext}`))) &&
        (configNeeds === undefined || existsSync(join(proj, configNeeds))),
    ) ?? frameworks.find(([, framework]) => framework.packages.some((name) => packages.has(name)));
  return found?.[0] ?? null;
}

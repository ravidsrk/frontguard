/**
 * Which framework a project uses. `frontguard init`, route discovery and the dependency graph
 * all ask here, or read the same names, so that they cannot disagree.
 *
 * @module core/framework
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { FRAMEWORK_TEMPLATES } from '../templates/index.js';

const CONFIG_EXTENSIONS = ['ts', 'js', 'mjs', 'cjs', 'mts'];

/** The packages that `package.json` names. None when there is no file, or when it is broken. */
function packagesOf(proj: string): Set<string> {
  try {
    const pkg = JSON.parse(readFileSync(join(proj, 'package.json'), 'utf-8')) as Record<string, unknown> | null;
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
 * @returns The name of the framework in {@link FRAMEWORK_TEMPLATES}, or `null` if none is known.
 */
export function detectFramework(projectDir: string): string | null {
  const proj = resolve(projectDir);
  const packages = packagesOf(proj);
  const templates = Object.values(FRAMEWORK_TEMPLATES);
  const found =
    templates.find(
      ({ configFile, configNeeds }) =>
        configFile !== undefined &&
        CONFIG_EXTENSIONS.some((ext) => existsSync(join(proj, `${configFile}.${ext}`))) &&
        (configNeeds === undefined || existsSync(join(proj, configNeeds))),
    ) ?? templates.find(({ dependencyNames }) => dependencyNames.some((name) => packages.has(name)));
  return found?.name ?? null;
}

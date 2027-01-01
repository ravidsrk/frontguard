/**
 * Turns a repo's configuration file into settings for a cloud run. Reads data
 * (YAML, JSON) only: a TypeScript or JavaScript file would have to be executed.
 *
 * @module repo-config
 */

import { parse } from 'yaml';
import type { RepoConfig } from './github-api.js';

/** The part of `POST /v1/run` a repo can configure. The API validates the values. */
export interface CloudRunConfig {
  settings: { routes?: unknown; viewports?: unknown; browsers?: unknown; threshold?: unknown; maxHeight?: unknown; viewportHeight?: unknown; projectId?: unknown };
  /** Which preview to test: the environment of the deployment or its host, with `*` for any text. */
  previewMatch?: string;
  /** What the check has to say about the file. */
  note?: string;
}

const SETTINGS = ['routes', 'viewports', 'browsers', 'threshold', 'maxHeight', 'viewportHeight', 'projectId'] as const;
/** The most that the Cloud API checks of a page. The CLI, which can read the same file, allows more. */
const MAX_CHECKED_HEIGHT = 20_000;
/** Keys without a meaning for a cloud run: it always tests the preview. */
const SILENT = ['version', 'baseUrl', '$schema'];

/** Throws with a message for the check when the file cannot be used. */
export function readRepoConfig(file: RepoConfig | null): CloudRunConfig {
  if (!file) return { settings: {} };
  if (file.format === 'code') {
    return {
      settings: {},
      note:
        `\`${file.path}\` was not read, because the GitHub App does not execute code from a repository. ` +
        'This check used the default settings. To change them, add `.github/frontguard.yml` with ' +
        '`routes`, `viewports`, `browsers`, `threshold`, `maxHeight`, `viewportHeight` or `projectId`.',
    };
  }

  let data: unknown;
  try {
    // JSON is valid YAML. YAML also takes a package.json that npm refuses.
    data = file.path === 'package.json' ? JSON.parse(file.content) : parse(file.content);
  } catch (err) {
    throw new Error(`\`${file.path}\` could not be parsed: ${err instanceof Error ? err.message : err}`);
  }
  if (data == null) return { settings: {} };
  if (typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`\`${file.path}\` must contain settings such as \`routes:\` at its top level.`);
  }

  const config = data as Record<string, unknown>;
  const settings: CloudRunConfig['settings'] = {};
  for (const key of SETTINGS) if (config[key] != null) settings[key] = config[key];
  if (Array.isArray(settings.routes)) {
    // The CLI also accepts plain paths and calls a name `label`.
    settings.routes = settings.routes.map((route) =>
      typeof route === 'string' ? { path: route } : { path: route?.path, name: route?.name ?? route?.label },
    );
  }
  const notes: string[] = [];
  if (typeof settings.maxHeight === 'number' && settings.maxHeight > MAX_CHECKED_HEIGHT) {
    notes.push(`Cloud runs check at most the first ${MAX_CHECKED_HEIGHT} pixels of a page, and not the ${settings.maxHeight} of \`maxHeight\` in \`${file.path}\`.`);
    settings.maxHeight = MAX_CHECKED_HEIGHT;
  }
  const { previewMatch } = config;
  if (previewMatch != null && (typeof previewMatch !== 'string' || !previewMatch.trim())) {
    throw new Error(`\`previewMatch\` in \`${file.path}\` must be text: the environment of a deployment or its host, such as \`"*web*"\`.`);
  }
  const unused = Object.keys(config).filter((key) => ![...SETTINGS, ...SILENT, 'previewMatch'].includes(key));
  if (unused.length) notes.push(`Cloud runs do not use these settings from \`${file.path}\`: ${unused.map((key) => `\`${key}\``).join(', ')}.`);
  return {
    settings,
    ...(typeof previewMatch === 'string' ? { previewMatch: previewMatch.trim() } : {}),
    note: notes.join(' ') || undefined,
  };
}

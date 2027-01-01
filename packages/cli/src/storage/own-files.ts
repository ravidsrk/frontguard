/**
 * The files that Frontguard writes into a project: reports, histories and its own folder. They say nothing about the work of
 * a person, so they do not make a project uncommitted.
 *
 * @module storage/own-files
 */

import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const BY_NAME = [
  /(?:^|\/)\.frontguard(?:-debug)?\//,
  // Pictures of a report, and those that `imageUpload` puts there.
  /(?:^|\/)images\/\d+_.+_\d+_(?:baseline|current|diff)\.png$/,
  /(?:^|\/)images\/[^/]+\/[^/]+\/[^/]+-\d+(?:-[^/]+)?-(?:chromium|firefox|webkit)-(?:baseline|current|diff)\.png$/,
  // One check of a monitor.
  /\/\d{13}\.json$/,
];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Names that other tools use too, and what is in the ones of Frontguard. */
const BY_CONTENT: Record<string, (data: Record<string, unknown>) => boolean> = {
  'review.json': ({ shots }) => Array.isArray(shots) && shots.every((shot) => isObject(shot) && 'route' in shot && 'viewport' in shot && 'browser' in shot),
  'last-run.json': ({ timestamp, alerts }) => typeof timestamp === 'string' && Array.isArray(alerts),
  'inventory.json': (data) => Object.values(data).every((value) => Array.isArray(value) && value.every((origin) => /^https?:\/\//.test(String(origin)))),
  'metrics.json': (data) => Object.values(data).every((value) => isObject(value) && ('lcp' in value || 'ttfb' in value || 'pageWeight' in value)),
};

/** Whether Frontguard wrote this file. `top` is the folder that `path` is relative to. */
export function isOwnFile(top: string, path: string): boolean {
  if (BY_NAME.some((name) => name.test(path))) return true;
  const name = basename(path);
  // `report.html`, and `report.json` in CI, are next to the list of the screenshots.
  if (name === 'report.html' || name === 'report.json') return isOwnFile(top, join(dirname(path), 'review.json'));
  const isOurs = BY_CONTENT[name];
  if (!isOurs) return false;
  try {
    const data: unknown = JSON.parse(readFileSync(join(top, path), 'utf8'));
    return isObject(data) && isOurs(data);
  } catch {
    return false;
  }
}

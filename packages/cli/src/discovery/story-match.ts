/**
 * Shared story include/exclude matching for Storybook, Ladle, and Histoire.
 *
 * A pattern matches when it equals the story id, globs the id, title, or
 * `title/name`, or is a case-insensitive prefix of the title.
 *
 * @module discovery/story-match
 */

import { logger } from '../utils/logger.js';

/** True if the pattern is `*` or `**` (match everything). */
function isWildcard(pattern: string): boolean {
  return pattern === '*' || pattern === '**';
}

/**
 * Glob-ish matcher: `*` matches any run of characters that isn't `/`,
 * `**` matches anything (including `/`). Anchored to the full string.
 */
function globMatch(pattern: string, candidate: string): boolean {
  if (isWildcard(pattern)) return true;

  const escaped = pattern
    .replace(/[\\.+^${}()|[\]]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLESTAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/::DOUBLESTAR::/g, '.*')
    .replace(/\?/g, '.');
  try {
    return new RegExp(`^${escaped}$`, 'i').test(candidate);
  } catch {
    return false;
  }
}

export interface StoryMatchTarget {
  id: string;
  title?: string;
  name?: string;
}

/**
 * True when a story matches any of the supplied patterns.
 */
export function matchesAny(story: StoryMatchTarget, patterns: string[]): boolean {
  if (patterns.length === 0) return false;
  const title = story.title ?? '';
  const titleAndName = `${title}/${story.name ?? ''}`;
  for (const raw of patterns) {
    const pattern = raw.trim();
    if (!pattern) continue;
    if (pattern === story.id) return true;
    if (globMatch(pattern, story.id)) return true;
    if (globMatch(pattern, title)) return true;
    if (globMatch(pattern, titleAndName)) return true;
    if (title.toLowerCase().startsWith(pattern.toLowerCase())) return true;
  }
  return false;
}

type StorySettings = { stories?: string[]; exclude?: string[] };
type Runner = 'storybook' | 'ladle' | 'histoire';

/**
 * Why the settings leave a story out, or nothing when a run compares it. Discovery and `prune-baselines` both ask here.
 * `targets` are all the names of the story.
 */
export function whyLeftOut(runner: Runner, { stories = [], exclude = [] }: StorySettings, targets: readonly StoryMatchTarget[]): string | undefined {
  if (targets.some((target) => matchesAny(target, exclude))) return `${runner}.exclude leaves it out`;
  if (stories.length > 0 && !targets.some((target) => matchesAny(target, stories))) return `${runner}.stories does not name it`;
  return undefined;
}

/** Why a story with this setting of its own is not checked. */
export const SKIPPED = 'frontguard.skip is set on it';

/** The stories of an index by path, with the names that patterns are compared with, and why some are not compared. */
export interface StoryIndex {
  targets: Map<string, StoryMatchTarget[]>;
  leftOut: Map<string, string>;
}

/** Names the patterns of `stories` and `exclude` that match no story, because a typo there changes nothing that anybody sees. */
export function warnAboutUselessPatterns(
  runner: Runner,
  config: StorySettings,
  stories: StoryMatchTarget[],
): void {
  if (stories.length === 0) return;
  for (const setting of ['stories', 'exclude'] as const) {
    for (const pattern of config[setting] ?? []) {
      if (!stories.some((story) => matchesAny(story, [pattern]))) logger.warn(`${runner}.${setting} has "${pattern}", but it matches no story. It can be an id, a title or its start, or a glob such as "Forms/*".`);
    }
  }
}

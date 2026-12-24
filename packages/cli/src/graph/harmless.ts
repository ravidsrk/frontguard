/**
 * The files that no page can show, in any framework.
 *
 * Everything that is not here, and that no page is known to use, checks every page. So a line
 * belongs in this list only when it holds for every framework, also for one nobody here has
 * seen. When in doubt, leave it out: that costs a few screenshots, and not a missed change.
 *
 * Not here on purpose: `.env`, which ends up in the page. `.gitignore`, which tells Tailwind what to read.
 * `scripts/`, which can write what a page reads. `turbo.json`, `Dockerfile` and `vercel.json`, which decide how the
 * app is built. Our own config, which decides how a page is captured.
 *
 * @module graph/harmless
 */

import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

/** Written about the project, and by name never a page of it. A page that reads one says so in its code. */
const ABOUT_THE_PROJECT = /^(?:readme|agents|claude)(?:\.[\w-]+)?(?:\.(?:md|mdx|txt|rst))?$/i;
/** The same, where a project starts. In any other folder it is a page: `content/security.md`. */
const ABOUT_THE_PROJECT_AT_THE_TOP =
  /^(?:changelog|contributing|licen[cs]e|notice|authors|codeowners|security|support|code_of_conduct)(?:\.(?:md|txt|rst))?$/i;

/** Folders for GitHub, editors, agents and git, where a repository starts. */
const TOOL_FOLDERS = /^\.(?:github|gitlab|circleci|vscode|idea|zed|cursor|claude|husky|changeset|devcontainer)\//;
/** Tests in a folder of their own, where a project starts. `app/test/` is a page. */
const TEST_FOLDERS = /^(?:tests?|e2e|cypress|__tests__|\.storybook)\//;
const TEST_FILES = /(?:\.(?:test|spec|cy|stories|story)\.[cm]?[jt]sx?|\.snap|\.d\.[cm]?ts)$|(?:^|\/)(?:__tests__|__mocks__|__snapshots__)\//;

/** Settings of test tools, linters and formatters. */
const TOOL_SETTINGS =
  /^(?:(?:playwright|vitest|jest|eslint|cypress|stylelint|commitlint|prettier|lint-staged|release)(?:\.[\w-]+)*\.config\.[cm]?[jt]s|vitest\.(?:workspace|setup)\.[cm]?[jt]s|\.(?:eslint|prettier|stylelint|commitlint|lintstaged|markdownlint)(?:rc|ignore)?(?:\.[cm]?js|\.jsonc?|\.ya?ml)?|\.editorconfig|biome\.jsonc?|renovate\.json5?|\.gitlab-ci\.yml|\.DS_Store)$/;

/** What tools leave behind. */
const OUTPUT = /(?:^|\/)(?:frontguard-report|\.frontguard|\.frontguard-debug|node_modules|test-results|playwright-report|coverage)\/|\.log$/;

const startsAProject = (dir: string): boolean => ['package.json', '.git'].some((entry) => existsSync(join(dir, entry)));

/** The path from the folder where its project starts: `src/a.ts` for `packages/ui/src/a.ts`. */
function fromItsProject(file: string, projectDir: string): string {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (dir === projectDir || startsAProject(dir)) return file.slice(dir.length + 1).replaceAll('\\', '/');
    // Outside of any project nothing starts here, so no rule for a top folder applies.
    if (dir === dirname(dir)) return file.replaceAll('\\', '/');
  }
}

/** True when no page can show `file`. It says nothing about a file that a page imports. */
export function isHarmless(file: string, projectDir: string): boolean {
  const name = basename(file);
  if (ABOUT_THE_PROJECT.test(name) || name === 'CHANGELOG.md' || TOOL_SETTINGS.test(name)) return true;
  if (TEST_FILES.test(file.replaceAll('\\', '/')) || isOutput(file)) return true;
  const path = fromItsProject(file, resolve(projectDir));
  return TOOL_FOLDERS.test(path) || TEST_FOLDERS.test(path) || (path === name && ABOUT_THE_PROJECT_AT_THE_TOP.test(name));
}

/** True for a report, a log or anything else that a tool wrote. */
export const isOutput = (file: string): boolean => OUTPUT.test(file.replaceAll('\\', '/'));

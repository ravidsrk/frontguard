/**
 * Compile-time verification of the bootstrap config the GitHub App plants
 * via {@link bootstrapConfigPr}.
 *
 * TypeScript checks the planted settings against a small stub of the
 * `@frontguard/cli` package, so that a wrong key or type cannot reach a repo.
 */

import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { parse } from 'yaml';
import { generateGitHubActionsWorkflow } from '../../../packages/cli/src/templates/github-actions.js';
import { DEFAULT_CONFIG_JSON, DEFAULT_WORKFLOW_YML, ACTION_REF } from '../src/github-api.js';
import { readRepoConfig } from '../src/repo-config.js';

/** Repo-root `action.yml` (the shim that makes `uses: <owner>/<repo>@<ref>` resolve). */
const ROOT_ACTION_YML = fileURLToPath(new URL('../../../action.yml', import.meta.url));
/** Canonical sub-path manifest the root shim mirrors. */
const CLI_ACTION_YML = fileURLToPath(new URL('../../../packages/cli/action.yml', import.meta.url));

/**
 * Extracts the top-level keys under an action.yml's `inputs:` block without a
 * YAML parser — the github-app package declares none, and we don't want a
 * phantom dependency in a regression guard. Relies only on the well-formed
 * two-space indentation both action.yml files use (input names at two spaces,
 * their properties at four).
 */
function actionInputKeys(yml: string): string[] {
  const keys: string[] = [];
  let inInputs = false;
  for (const line of yml.split('\n')) {
    if (/^inputs:\s*$/.test(line)) {
      inInputs = true;
      continue;
    }
    if (!inInputs) continue;
    // A non-indented, non-blank line ends the block (e.g. `outputs:` / `runs:`).
    if (/^\S/.test(line)) break;
    const m = line.match(/^ {2}([A-Za-z][\w-]*):/);
    if (m) keys.push(m[1]);
  }
  return keys.sort();
}

/** Minimal `.d.ts` for `@frontguard/cli` matching the real public surface. */
const CLI_DTS = `
declare module '@frontguard/cli' {
  export interface UserFrontguardConfig {
    version?: number;
    baseUrl: string;
    routes?: Array<string | { path: string; threshold?: number; label?: string }>;
    viewports?: number[];
    browsers?: Array<'chromium' | 'firefox' | 'webkit'>;
    threshold?: number;
    smartRender?: boolean;
    workers?: number;
    pageTimeout?: number;
    maxHeight?: number;
    outputDir?: string;
  }
  export function defineConfig(config: UserFrontguardConfig): UserFrontguardConfig;
}
`;

/**
 * Compiles a single TypeScript source string in a throwaway directory with a
 * stub `@frontguard/cli` declaration. Returns the diagnostics array.
 */
function compile(source: string, fileName = 'frontguard.config.ts'): readonly ts.Diagnostic[] {
  const dir = mkdtempSync(join(tmpdir(), 'fg-bootstrap-'));
  try {
    const cliDir = join(dir, 'node_modules', '@frontguard', 'cli');
    mkdirSync(cliDir, { recursive: true });
    writeFileSync(
      join(cliDir, 'package.json'),
      JSON.stringify({ name: '@frontguard/cli', types: 'index.d.ts' }),
    );
    writeFileSync(join(cliDir, 'index.d.ts'), CLI_DTS);
    const filePath = join(dir, fileName);
    writeFileSync(filePath, source);

    const program = ts.createProgram({
      rootNames: [filePath],
      options: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ES2022,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        strict: true,
        noEmit: true,
        esModuleInterop: true,
        skipLibCheck: true,
      },
    });
    return ts.getPreEmitDiagnostics(program);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The planted settings, checked with the CLI's own type. */
const TYPED_CONFIG = `import { defineConfig } from '@frontguard/cli';\nexport default defineConfig(${DEFAULT_CONFIG_JSON});`;

describe('DEFAULT_CONFIG_JSON', () => {
  it('is data that both the CLI and the app can read', () => {
    expect(readRepoConfig({ path: 'frontguard.config.json', format: 'data', content: DEFAULT_CONFIG_JSON })).toEqual({
      settings: { routes: [{ path: '/' }], viewports: [375, 768, 1440], threshold: 0.01 },
      note: undefined,
    });
    expect(DEFAULT_WORKFLOW_YML).toContain('config: ./frontguard.config.json');
  });

  it('may say how much of a page is checked (R-1410)', () => {
    expect(readRepoConfig({ path: 'f.yml', format: 'data', content: 'maxHeight: 9000\nviewportHeight: 2000' })).toEqual({
      settings: { maxHeight: 9000, viewportHeight: 2000 },
      note: undefined,
    });
  });

  it('takes the heights that only the CLI allows as the most that a cloud run checks (R-1414)', () => {
    const { settings, note } = readRepoConfig({ path: 'frontguard.config.json', format: 'data', content: '{"maxHeight":30000,"workers":2}' });
    expect(settings).toEqual({ maxHeight: 20_000 });
    expect(note).toBe('Cloud runs check at most the first 20000 pixels of a page, and not the 30000 of `maxHeight` in `frontguard.config.json`. Cloud runs do not use these settings from `frontguard.config.json`: `workers`.');
  });

  it('TypeScript-compiles against @frontguard/cli with zero errors', () => {
    const diagnostics = compile(TYPED_CONFIG);
    const formatted = diagnostics
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
      .join('\n');
    expect(formatted, formatted).toBe('');
    expect(diagnostics.length).toBe(0);
  });

  it('catches a regression to the old import', () => {
    // Sanity check: if we swap the import back to @frontguard/core (the bug),
    // the compile should fail. This proves the compile step is doing work.
    const broken = TYPED_CONFIG.replace('@frontguard/cli', '@frontguard/core');
    const diagnostics = compile(broken);
    expect(diagnostics.length).toBeGreaterThan(0);
  });

  it('rejects an obviously-wrong config (negative-control)', () => {
    const broken = `
      import { defineConfig } from '@frontguard/cli';
      // baseUrl is required — this should fail to type-check.
      export default defineConfig({ routes: ['/'] });
    `;
    const diagnostics = compile(broken);
    expect(diagnostics.length).toBeGreaterThan(0);
  });
});

describe('DEFAULT_WORKFLOW_YML', () => {
  it('pins to the tagged action ref (not @main)', () => {
    expect(ACTION_REF).toBe('ravidsrk/frontguard@v0');
    expect(DEFAULT_WORKFLOW_YML).toContain(`uses: ${ACTION_REF}`);
    expect(DEFAULT_WORKFLOW_YML).not.toContain('@main');
  });

  it('pins the bootstrap workflow to a major tag that resolves to a repo-root action.yml', () => {
    // Regression guard for int-3: the bootstrap workflow used to pin `@v1`
    // (no such tag) against a repo with no repo-root action.yml, so every
    // fresh install got a Day-1 red CI run.

    // 1. The ref must be a bare major tag (`@v0`, `@v1`, …) — never `@main`,
    //    never a non-existent `@v1`, never a sub-path/SHA form.
    expect(ACTION_REF).toMatch(/^ravidsrk\/frontguard@v\d+$/);

    // 2. A repo-root action.yml must exist for the ref to resolve at all —
    //    GitHub does not honour the sub-path packages/cli/action.yml here.
    expect(existsSync(ROOT_ACTION_YML)).toBe(true);
    expect(existsSync(CLI_ACTION_YML)).toBe(true);

    // 3. The root shim must expose the same inputs as the canonical manifest,
    //    so a user pinning the major tag gets identical behaviour to the
    //    sub-path form.
    const rootInputs = actionInputKeys(readFileSync(ROOT_ACTION_YML, 'utf8'));
    const cliInputs = actionInputKeys(readFileSync(CLI_ACTION_YML, 'utf8'));
    expect(rootInputs.length).toBeGreaterThan(0);
    expect(rootInputs).toEqual(cliInputs);
  });

  it('triggers on the PR actions we care about', () => {
    for (const action of ['opened', 'synchronize', 'reopened', 'ready_for_review']) {
      expect(DEFAULT_WORKFLOW_YML).toContain(action);
    }
  });

  it('checks out the repo before running the action', () => {
    expect(DEFAULT_WORKFLOW_YML).toContain('actions/checkout@v7');
  });

  it('fetches the orphan baseline ref that default checkout omits', () => {
    expect(DEFAULT_WORKFLOW_YML).toContain(
      'git fetch --no-tags origin +refs/heads/frontguard-baselines:refs/remotes/origin/frontguard-baselines',
    );
    expect(DEFAULT_WORKFLOW_YML).toContain('elif [ "$status" -eq 2 ]');
    expect(DEFAULT_WORKFLOW_YML.indexOf('actions/checkout@v7')).toBeLessThan(
      DEFAULT_WORKFLOW_YML.indexOf('Fetch Frontguard baselines'),
    );
    expect(DEFAULT_WORKFLOW_YML.indexOf('Fetch Frontguard baselines')).toBeLessThan(
      DEFAULT_WORKFLOW_YML.indexOf(`uses: ${ACTION_REF}`),
    );
  });

  describe('says the same as the workflow of `frontguard init --ci` and the one in the docs', () => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const read = (yml: string): any => parse(yml);
    const docs = readFileSync(fileURLToPath(new URL('../../../apps/web/src/lib/docs-content.ts', import.meta.url)), 'utf8');
    // The page builds its fetch step from a variable, which is not YAML.
    const inDocs = /'\.github\/workflows\/frontguard\.yml',\s*`([^`]*)`/.exec(docs)![1]!.replace(/^\$\{npmFetch.*?\)\}/m, '');
    const planted = read(DEFAULT_WORKFLOW_YML);
    const init = read(generateGitHubActionsWorkflow());
    const job = (workflow: any) => workflow.jobs['visual-regression'];
    const step = (workflow: any, uses: string) => job(workflow).steps.find((s: any) => s.uses?.startsWith(uses) || s.name === uses);
    const action = read(readFileSync(ROOT_ACTION_YML, 'utf8'));

    it.each([['init', init], ['the docs', read(inDocs)]])('%s: permissions and checkout', (_name, other) => {
      expect(planted.permissions).toEqual({ contents: 'read', 'pull-requests': 'write' });
      expect(planted.permissions).toEqual(other.permissions);
      expect(Object.keys(planted.on)).toEqual(Object.keys(other.on));
      expect(step(planted, 'actions/checkout').uses).toBe(step(other, 'actions/checkout').uses);
      expect(step(planted, 'actions/checkout').with).toEqual(step(other, 'actions/checkout').with);
      expect(job(planted)['runs-on']).toBe(job(other)['runs-on']);
    });

    it('init: one run per pull request, its time limit, and the baselines it fetches', () => {
      expect(planted.concurrency).toEqual(init.concurrency);
      expect(job(planted)['timeout-minutes']).toBe(job(init)['timeout-minutes']);
      const fetchOf = (workflow: any) => step(workflow, 'Fetch Frontguard baselines').run.replace(/echo ".*"/g, 'echo');
      expect(fetchOf(planted)).toBe(fetchOf(init));
    });

    it('the action does the rest: it comments and uploads the report', () => {
      const steps: any[] = action.runs.steps;
      expect(action.inputs['github-token'].default).toBe('${{ github.token }}');
      for (const [other, name] of [[init, 'Upload Frontguard report'], [read(inDocs), 'actions/upload-artifact']] as const) {
        expect(steps.some((s) => s.uses === step(other, name).uses)).toBe(true);
      }
    });
  });
});

/**
 * Resolve per-story `parameters.frontguard` for Storybook 8 entries.
 *
 * Storybook 8 `/index.json` omits `parameters`, so discovery falls back to:
 *   1. Static CSF parse of the story file referenced by `importPath`
 *   2. Reading merged parameters from the live preview iframe
 *
 * @module discovery/storybook-parameters
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { CsfFile } from 'storybook/internal/csf-tools';
import type { IgnoreRule } from '../core/types.js';
import { launchBrowser } from '../render/launch.js';
import { certificateOptions } from '../utils/local-https.js';
import { logger } from '../utils/logger.js';

/** Per-story Frontguard overrides from `parameters.frontguard`. */
export interface StoryFrontguardParameters {
  viewports?: number[];
  threshold?: number;
  ignore?: IgnoreRule[];
  skip?: boolean;
  label?: string;
}

function storyIframePath(storyId: string): string {
  return `/iframe.html?id=${encodeURIComponent(storyId)}&viewMode=story`;
}

// ---------------------------------------------------------------------------
// AST helpers — extract statically-known literals from CSF annotations
// ---------------------------------------------------------------------------

interface AstNode {
  type: string;
  value?: unknown;
  properties?: Array<{ type?: string; key?: AstNode; value?: AstNode; argument?: AstNode }>;
  elements?: Array<AstNode | null>;
  name?: string;
  init?: AstNode | null;
  expression?: AstNode;
  callee?: AstNode;
  object?: AstNode;
  property?: AstNode;
}

function extractStaticValue(node: AstNode | undefined | null): unknown {
  if (!node) return undefined;
  switch (node.type) {
    case 'StringLiteral':
    case 'NumericLiteral':
    case 'BooleanLiteral':
    case 'Literal':
      return node.value;
    case 'ObjectExpression': {
      const obj: Record<string, unknown> = {};
      for (const prop of node.properties ?? []) {
        const key =
          prop.key?.type === 'Identifier'
            ? prop.key.name
            : prop.key?.type === 'StringLiteral'
              ? prop.key.value
              : undefined;
        if (typeof key === 'string') {
          const val = extractStaticValue(prop.value);
          if (val !== undefined) obj[key] = val;
        }
      }
      return obj;
    }
    case 'ArrayExpression':
      return (node.elements ?? [])
        .map((el) => extractStaticValue(el))
        .filter((v) => v !== undefined);
    default:
      return undefined;
  }
}

export function normalizeFrontguardParams(raw: unknown): StoryFrontguardParameters | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const src = raw as Record<string, unknown>;
  const next: StoryFrontguardParameters = {};

  if (Array.isArray(src.viewports)) {
    const viewports = src.viewports.filter(
      (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0,
    );
    if (viewports.length > 0) next.viewports = viewports;
  }
  if (
    typeof src.threshold === 'number' &&
    Number.isFinite(src.threshold) &&
    src.threshold >= 0 &&
    src.threshold <= 1
  ) {
    next.threshold = src.threshold;
  }
  if (Array.isArray(src.ignore)) {
    const ignore = src.ignore.filter(
      (r: IgnoreRule | null): r is IgnoreRule =>
        typeof r?.selector === 'string' ||
        [r?.rect?.x, r?.rect?.y, r?.rect?.width, r?.rect?.height].every((side) => typeof side === 'number'),
    );
    if (ignore.length > 0) next.ignore = ignore;
  }
  // `false` counts too: a story can undo the `skip` of its component.
  if (typeof src.skip === 'boolean') next.skip = src.skip;
  if (typeof src.label === 'string' && src.label.trim()) next.label = src.label.trim();

  return Object.keys(next).length > 0 ? next : undefined;
}

function isAstFullyStatic(node: AstNode | undefined | null): boolean {
  if (!node) return false;
  switch (node.type) {
    case 'StringLiteral':
    case 'NumericLiteral':
    case 'BooleanLiteral':
    case 'Literal':
      return true;
    case 'ObjectExpression':
      return (node.properties ?? []).every(
        (prop) =>
          prop.type !== 'SpreadElement' &&
          (prop.key?.type === 'Identifier' || prop.key?.type === 'StringLiteral') &&
          isAstFullyStatic(prop.value),
      );
    case 'ArrayExpression':
      return (node.elements ?? []).every((el) => el !== null && isAstFullyStatic(el));
    default:
      return false;
  }
}

function isParametersNodeStaticallyResolved(node: AstNode | undefined | null): boolean {
  if (!node) return true;
  if (node.type !== 'ObjectExpression') return false;
  for (const prop of node.properties ?? []) {
    if (prop.type === 'SpreadElement') return false;
    const key =
      prop.key?.type === 'Identifier'
        ? prop.key.name
        : prop.key?.type === 'StringLiteral'
          ? String(prop.key.value)
          : undefined;
    if (key === 'frontguard') {
      return isAstFullyStatic(prop.value);
    }
  }
  return true;
}

/** True when an annotation object takes settings from something that `isKnown` does not cover. */
function mayInherit(node: AstNode | undefined | null, isKnown: (source?: AstNode) => boolean): boolean {
  switch (node?.type) {
    case 'VariableDeclarator':
      return mayInherit(node.init, isKnown);
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
      return mayInherit(node.expression, isKnown);
    case 'ObjectExpression':
      return (node.properties ?? []).some((prop) => prop.type === 'SpreadElement' && !isKnown(prop.argument));
    case 'Identifier':
      return !isKnown(node);
    case 'CallExpression':
      return node.callee?.property?.name === 'extend' && !isKnown(node.callee.object);
    default:
      return false;
  }
}

/** @param title - The story file's title in the index. Storybook makes one from the path when the file has none. */
async function parseFrontguardFromCsfFile(filePath: string, title: string): Promise<{
  params: Map<string, StoryFrontguardParameters>;
  staticallyCompleteIds: Set<string>;
}> {
  const params = new Map<string, StoryFrontguardParameters>();
  const staticallyCompleteIds = new Set<string>();
  const code = readFileSync(filePath, 'utf-8');
  const { loadCsf } = await import('storybook/internal/csf-tools');
  const csf: CsfFile = loadCsf(code, { makeTitle: (userTitle) => userTitle || title });
  csf.parse();

  const { _metaAnnotations: metaAnnotations, _metaNode: metaNode, _storyExports: storyExports } = csf as unknown as {
    _metaAnnotations?: { parameters?: AstNode };
    _metaNode?: AstNode;
    _storyExports: Record<string, AstNode>;
  };
  const metaParamsAst = metaAnnotations?.parameters;
  const metaResolved =
    isParametersNodeStaticallyResolved(metaParamsAst) && !mayInherit(metaNode, () => false);
  const metaParameters = metaParamsAst
    ? (extractStaticValue(metaParamsAst) as Record<string, unknown> | undefined)
    : undefined;
  const metaFrontguard = normalizeFrontguardParams(metaParameters?.frontguard);

  const stories = csf._stories as Record<
    string,
    { id?: string; parameters?: Record<string, unknown> }
  >;
  const annotations = csf._storyAnnotations as Record<string, { parameters?: AstNode }>;

  // `{ ...Primary }` copies the settings of Primary. There are none if the file never names them.
  const settled = new Set<string>();
  const isSettledStory = (source?: AstNode): boolean =>
    source?.type === 'Identifier' && settled.has(source.name!) && !code.includes('frontguard');

  for (const [exportName, story] of Object.entries(stories)) {
    const storyId = story.id ?? exportName;
    const annotation = annotations[exportName];
    const parametersAst = annotation?.parameters;
    const storyResolved =
      isParametersNodeStaticallyResolved(parametersAst) && !mayInherit(storyExports[exportName], isSettledStory);
    if (storyResolved) settled.add(exportName);
    const parameters = parametersAst
      ? (extractStaticValue(parametersAst) as Record<string, unknown> | undefined)
      : undefined;
    const storyFrontguard = normalizeFrontguardParams(parameters?.frontguard);
    const merged =
      metaFrontguard || storyFrontguard
        ? { ...(metaFrontguard ?? {}), ...(storyFrontguard ?? {}) }
        : undefined;
    if (merged && Object.keys(merged).length > 0) {
      params.set(storyId, merged);
    }
    if (metaResolved && storyResolved) {
      staticallyCompleteIds.add(storyId);
    }
  }

  return { params, staticallyCompleteIds };
}

// ---------------------------------------------------------------------------
// File resolution
// ---------------------------------------------------------------------------

const STORYBOOK_MAIN_CANDIDATES = [
  '.storybook/main.ts',
  '.storybook/main.mts',
  '.storybook/main.js',
  '.storybook/main.mjs',
  '.storybook/main.cjs',
];

/** Collect directories that may contain Storybook source (for `importPath`). */
export function collectStorybookSearchRoots(explicitRoot?: string): string[] {
  const roots: string[] = [];
  const seen = new Set<string>();

  const add = (dir: string) => {
    const resolved = resolve(dir);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      roots.push(resolved);
    }
  };

  if (explicitRoot) add(explicitRoot);

  let dir = resolve(process.cwd());
  while (true) {
    add(dir);
    if (STORYBOOK_MAIN_CANDIDATES.some((rel) => existsSync(join(dir, rel)))) {
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return roots;
}

function resolveStoryFile(importPath: string, searchRoots: string[]): string | null {
  if (!importPath || importPath.includes('\0') || isAbsolute(importPath)) return null;
  for (const root of searchRoots) {
    const base = resolve(root);
    const candidate = resolve(base, importPath);
    const rel = relative(base, candidate);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue;
    if (!existsSync(candidate)) continue;
    try {
      const realBase = realpathSync(base);
      const realCand = realpathSync(candidate);
      const realRel = relative(realBase, realCand);
      if (!realRel || realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
        continue;
      }
      return realCand;
    } catch {
      continue;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Preview enrichment (Storybook 8 — parameters only exist at runtime)
// ---------------------------------------------------------------------------

interface PreviewWindow {
  __STORYBOOK_PREVIEW__?: {
    ready?: () => Promise<unknown>;
    loadStory?: (args: { storyId: string }) => Promise<{ parameters?: Record<string, unknown> }>;
    currentRender?: { story?: { parameters?: Record<string, unknown> } };
  };
}

/** Runs in the preview. One open page can load every story, so the first page usually answers for all. */
async function readParametersInPage([ids, timeoutMs]: [string[], number]): Promise<{
  answers: Array<{ id: string; frontguard?: unknown; error?: string }>;
}> {
  const preview = (window as unknown as PreviewWindow).__STORYBOOK_PREVIEW__;
  if (typeof preview?.loadStory !== 'function') {
    const story = preview?.currentRender?.story;
    const id = ids[0]!;
    return { answers: [story ? { id, frontguard: story.parameters?.frontguard } : { id, error: 'the page shows no story' }] };
  }
  await preview.ready?.();
  const answers = [];
  for (const id of ids) {
    try {
      const late = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('it did not load in time')), timeoutMs);
      });
      const story = await Promise.race([preview.loadStory({ storyId: id }), late]);
      answers.push({ id, frontguard: story?.parameters?.frontguard });
    } catch (err) {
      answers.push({ id, error: (err as Error).message });
    }
  }
  return { answers };
}

/** The settings of each story that the preview could load, or `undefined` for one that has none. */
async function enrichFromPreview(
  baseUrl: string,
  storyIds: string[],
  timeoutMs: number,
): Promise<Map<string, StoryFrontguardParameters | undefined>> {
  const map = new Map<string, StoryFrontguardParameters | undefined>();
  if (storyIds.length === 0) return map;

  let browser;
  try {
    const { chromium } = await import('playwright');
    browser = await launchBrowser(chromium, 'chromium');
  } catch (err) {
    logger.debug(
      `Storybook preview browser launch failed: ${(err as Error).message}`,
    );
    return map;
  }

  try {
    const context = await browser.newContext(certificateOptions(baseUrl));
    const page = await context.newPage();

    for (let left = storyIds; left.length > 0; ) {
      const storyId = left[0]!;
      let answered = 1;
      try {
        await page.goto(`${baseUrl.replace(/\/$/, '')}${storyIframePath(storyId)}`, {
          waitUntil: 'networkidle',
          timeout: timeoutMs,
        });
        const { answers } = await page.evaluate(readParametersInPage, [left, timeoutMs] as [string[], number]);
        answered = answers.length;
        for (const { id, frontguard, error } of answers) {
          if (error === undefined) map.set(id, normalizeFrontguardParams(frontguard));
          else logger.debug(`Storybook preview parameter fetch failed for ${id}: ${error}`);
        }
      } catch (err) {
        logger.debug(
          `Storybook preview parameter fetch failed for ${storyId}: ${(err as Error).message}`,
        );
      }
      left = left.slice(answered);
    }

    await context.close();
  } finally {
    await browser.close();
  }

  return map;
}

// ---------------------------------------------------------------------------
// Public resolver
// ---------------------------------------------------------------------------

export interface StorybookEntryRef {
  id: string;
  title?: string;
  importPath?: string;
  parameters?: {
    frontguard?: StoryFrontguardParameters;
    [key: string]: unknown;
  };
}

/**
 * Resolve `parameters.frontguard` for index entries.
 *
 * Index payloads are used when present (Storybook 7 and test fixtures).
 * Storybook 8 entries are enriched via CSF static parse and, when needed,
 * a live preview read against the running Storybook server.
 */
export async function resolveStoryFrontguardParameters(
  baseUrl: string,
  entries: StorybookEntryRef[],
  options: {
    storybookMajor: 7 | 8;
    projectRoot?: string;
    fetchTimeoutMs?: number;
  },
): Promise<Map<string, StoryFrontguardParameters>> {
  const resolved = new Map<string, StoryFrontguardParameters>();
  const needsEnrichment: string[] = [];

  for (const entry of entries) {
    const fromIndex = normalizeFrontguardParams(entry.parameters?.frontguard);
    if (fromIndex) {
      resolved.set(entry.id, fromIndex);
      continue;
    }
    if (entry.parameters?.frontguard !== undefined) continue;
    needsEnrichment.push(entry.id);
  }

  if (needsEnrichment.length === 0) return resolved;

  const searchRoots = collectStorybookSearchRoots(options.projectRoot);
  /** Story file, and its title in the index. */
  const byFile = new Map<string, string>();
  const staticallyInspectedIds = new Set<string>();
  /** What a file says when it does not say everything. Used if the preview has no answer. */
  const partial = new Map<string, StoryFrontguardParameters>();

  for (const entry of entries) {
    if (resolved.has(entry.id) || !entry.importPath) continue;
    const filePath = resolveStoryFile(entry.importPath, searchRoots);
    if (!filePath) continue;
    if (!byFile.has(filePath)) byFile.set(filePath, entry.title ?? '');
  }

  const previewCandidates = [
    '.storybook/preview.ts',
    '.storybook/preview.tsx',
    '.storybook/preview.js',
    '.storybook/preview.jsx',
    '.storybook/preview.mjs',
    '.storybook/preview.cjs',
  ];
  const hasGlobalPreviewFrontguard = searchRoots.some((root) =>
    previewCandidates.some((rel) => {
      const p = join(root, rel);
      try {
        return existsSync(p) && readFileSync(p, 'utf-8').includes('frontguard');
      } catch {
        return false;
      }
    }),
  );

  for (const [filePath, title] of byFile) {
    try {
      const fromCsf = await parseFrontguardFromCsfFile(filePath, title);
      // The settings of .storybook/preview are merged into every story when it runs.
      const completeIds = hasGlobalPreviewFrontguard ? new Set<string>() : fromCsf.staticallyCompleteIds;
      for (const id of completeIds) staticallyInspectedIds.add(id);
      for (const [storyId, params] of fromCsf.params) {
        if (!resolved.has(storyId)) (completeIds.has(storyId) ? resolved : partial).set(storyId, params);
      }
    } catch (err) {
      logger.debug(`CSF parameter parse failed for ${filePath}: ${(err as Error).message}`);
    }
  }

  const indexIncludesParameters = entries.some((e) => e.parameters !== undefined);
  const stillMissing =
    options.storybookMajor === 8 && !indexIncludesParameters
      ? entries
          .map((e) => e.id)
          .filter((id) => !resolved.has(id) && !staticallyInspectedIds.has(id))
      : [];

  if (stillMissing.length > 0) {
    const fromPreview = await enrichFromPreview(
      baseUrl,
      stillMissing,
      options.fetchTimeoutMs ?? 15_000,
    );
    for (const [storyId, params] of fromPreview) {
      partial.delete(storyId);
      if (params) resolved.set(storyId, params);
    }
    if (partial.size > 0) {
      logger.warn(
        `Storybook could not load ${[...partial.keys()].join(', ')}, so only the part of parameters.frontguard that is written out in the story file counts.`,
      );
    }
  }
  for (const [storyId, params] of partial) resolved.set(storyId, params);

  return resolved;
}
